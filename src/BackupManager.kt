package com.myeco.app

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Calendar
import java.util.concurrent.TimeUnit

object BackupManager {
    private const val PREFS_NAME = "myeco_backup_prefs"
    private const val KEY_CONFIG = "config_json"
    private const val KEY_SCHED_SIG = "schedule_sig"
    private const val HISTORY_FILE = "backup_history.json"
    private const val OUTBOX_DIR = "backup_outbox"

    const val UNIQUE_DAILY_WORK = "myeco_daily_backup"
    const val UNIQUE_NOW_WORK = "myeco_backup_now"
    const val UNIQUE_UPLOAD_WORK = "myeco_backup_tg_upload"
    const val NOTIFY_BACKUP_ID = 48301
    const val TG_MAX_BYTES = 50L * 1024L * 1024L

    @Volatile
    var listener: ((event: String, detail: JSONObject) -> Unit)? = null

    fun loadConfig(context: Context): JSONObject {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_CONFIG, null)
        return try {
            if (!raw.isNullOrBlank()) JSONObject(raw) else defaultConfig()
        } catch (_: Throwable) {
            defaultConfig()
        }
    }

    fun defaultConfig(): JSONObject = JSONObject().apply {
        put("dataDir", "/sdcard/MyEco/data")
        put("backupDir", "/sdcard/MyEco/backups")
        put("keepCount", 7)
        put("includePluginSettings", true)
        put("includeCoreConfig", true)
        put("extraFiles", JSONArray().put("/sdcard/MyEco/data/dup_deleted.log"))
        put("extraDirs", JSONArray().put("/sdcard/MyEco/data/fin_attach"))
        put("scheduleEnabled", false)
        put("scheduleHour", 3)
        put("scheduleMinute", 0)
        put("tgEnabled", false)
        put("tgBotToken", "")
        put("tgChatId", "")
        put("tgPassword", "")
    }

    fun saveConfig(context: Context, cfg: JSONObject, forceReschedule: Boolean = false): JSONObject {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val enabled = cfg.optBoolean("scheduleEnabled", false)
        val hour = cfg.optInt("scheduleHour", 3).coerceIn(0, 23)
        val minute = cfg.optInt("scheduleMinute", 0).coerceIn(0, 59)
        val sig = "$enabled:$hour:$minute"
        val prevSig = prefs.getString(KEY_SCHED_SIG, "")

        prefs.edit().putString(KEY_CONFIG, cfg.toString()).apply()

        val wm = WorkManager.getInstance(context.applicationContext)
        if (forceReschedule || sig != prevSig) {
            prefs.edit().putString(KEY_SCHED_SIG, sig).apply()
            if (enabled) {
                val delayMs = computeInitialDelayMs(hour, minute)
                val req = PeriodicWorkRequestBuilder<BackupWorker>(24, TimeUnit.HOURS)
                    .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
                    .build()
                wm.enqueueUniquePeriodicWork(
                    UNIQUE_DAILY_WORK,
                    ExistingPeriodicWorkPolicy.CANCEL_AND_REENQUEUE,
                    req
                )
            } else {
                wm.cancelUniqueWork(UNIQUE_DAILY_WORK)
            }
        }
        return JSONObject().put("ok", true).put("nextDelayMs", if (enabled) computeInitialDelayMs(hour, minute) else -1L)
    }

    fun computeInitialDelayMs(hour: Int, minute: Int): Long {
        val now = Calendar.getInstance()
        val target = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, hour)
            set(Calendar.MINUTE, minute)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        if (target.timeInMillis <= now.timeInMillis + 5_000L) {
            target.add(Calendar.DAY_OF_YEAR, 1)
        }
        return (target.timeInMillis - now.timeInMillis).coerceAtLeast(10_000L)
    }

    fun runBackupNow(context: Context) {
        val req = OneTimeWorkRequestBuilder<BackupWorker>().build()
        WorkManager.getInstance(context.applicationContext)
            .enqueueUniqueWork(UNIQUE_NOW_WORK, ExistingWorkPolicy.KEEP, req)
    }

    fun enqueueTelegramUpload(context: Context) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val req = OneTimeWorkRequestBuilder<TelegramUploadWorker>()
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context.applicationContext)
            .enqueueUniqueWork(UNIQUE_UPLOAD_WORK, ExistingWorkPolicy.REPLACE, req)
    }

    fun getOutboxDir(context: Context): File = File(context.filesDir, OUTBOX_DIR).apply { mkdirs() }

    fun getPendingOutboxCount(context: Context): Int {
        val dir = getOutboxDir(context)
        return dir.listFiles()?.count { it.isFile && it.name.endsWith(".json") } ?: 0
    }

    @Synchronized
    fun loadHistoryArray(context: Context): JSONArray {
        val f = File(context.filesDir, HISTORY_FILE)
        if (!f.exists()) return JSONArray()
        return try {
            JSONArray(f.readText(Charsets.UTF_8))
        } catch (_: Throwable) {
            JSONArray()
        }
    }

    @Synchronized
    fun appendHistoryEntry(context: Context, entry: JSONObject) {
        val cur = loadHistoryArray(context)
        val next = JSONArray().apply { put(entry) }
        for (i in 0 until minOf(cur.length(), 49)) {
            next.put(cur.getJSONObject(i))
        }
        File(context.filesDir, HISTORY_FILE).writeText(next.toString(), Charsets.UTF_8)
        emitUpdated(context)
    }

    @Synchronized
    fun updateHistoryEntry(context: Context, id: String, patch: (JSONObject) -> Unit) {
        val cur = loadHistoryArray(context)
        val next = JSONArray()
        for (i in 0 until cur.length()) {
            val obj = cur.getJSONObject(i)
            if (obj.optString("id") == id) {
                patch(obj)
            }
            next.put(obj)
        }
        File(context.filesDir, HISTORY_FILE).writeText(next.toString(), Charsets.UTF_8)
        emitUpdated(context)
    }

    @Synchronized
    fun clearHistory(context: Context) {
        File(context.filesDir, HISTORY_FILE).delete()
        emitUpdated(context)
    }

    fun getHistoryJson(context: Context): JSONObject {
        return JSONObject()
            .put("items", loadHistoryArray(context))
            .put("pendingUploads", getPendingOutboxCount(context))
    }

    fun emitUpdated(context: Context) {
        listener?.invoke("backup:updated", getHistoryJson(context))
    }

    fun showSilentNotify(context: Context, title: String, text: String) {
        NotificationHelper.ensureChannel(
            context,
            NotificationHelper.PROGRESS_CHANNEL,
            "Фоновая обработка Vault",
            android.app.NotificationManager.IMPORTANCE_LOW,
            "Тихий прогресс и результаты"
        )
        NotificationHelper.showBasic(
            context = context,
            id = NOTIFY_BACKUP_ID,
            channelId = NotificationHelper.PROGRESS_CHANNEL,
            title = title,
            text = text,
            ongoing = false,
            autoCancel = true,
            onlyAlertOnce = true
        )
    }
}
