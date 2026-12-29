package com.myeco.app

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

class NotificationHelper(private val context: Context) {

    companion object {
        const val DEFAULT_CHANNEL = "myeco_default"
        const val PROGRESS_CHANNEL = "myeco_progress"
        const val ALARM_NORMAL_CHANNEL = "myeco_alarm_normal_v2"
        const val ALARM_URGENT_CHANNEL = "myeco_alarm_urgent_v2"

        const val EXTRA_ID = "myeco_notify_id"
        const val EXTRA_CHANNEL = "myeco_notify_channel"
        const val EXTRA_TITLE = "myeco_notify_title"
        const val EXTRA_TEXT = "myeco_notify_text"
        const val EXTRA_BIG_TEXT = "myeco_notify_big_text"
        const val EXTRA_PAYLOAD = "myeco_notify_payload"
        const val EXTRA_ACTION_ID = "myeco_notify_action_id"
        const val EXTRA_ONGOING = "myeco_notify_ongoing"
        const val EXTRA_AUTO_CANCEL = "myeco_notify_auto_cancel"
        const val EXTRA_IS_ALARM = "myeco_notify_is_alarm"
        const val REQ_POST_NOTIFICATIONS = 1002

        private const val PREFS_SCHEDULED = "myeco_scheduled_alarms"

        fun ensureChannel(
            context: Context,
            id: String = DEFAULT_CHANNEL,
            name: String = "MyEco",
            importance: Int = NotificationManager.IMPORTANCE_DEFAULT,
            description: String? = null
        ) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(id) == null) {
                val ch = NotificationChannel(id, name, importance).apply {
                    if (!description.isNullOrBlank()) this.description = description
                    if (id == ALARM_NORMAL_CHANNEL) {
                        enableVibration(true)
                        setSound(
                            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                .build()
                        )
                    } else if (id == ALARM_URGENT_CHANNEL) {
                        enableVibration(true)
                        vibrationPattern = longArrayOf(0, 500, 300, 500)
                        setSound(
                            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM),
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_ALARM)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                .build()
                        )
                    }
                }
                nm.createNotificationChannel(ch)
            }
        }

        fun ensureAlarmChannels(context: Context) {
            ensureChannel(
                context,
                ALARM_NORMAL_CHANNEL,
                "Напоминания (обычные)",
                NotificationManager.IMPORTANCE_HIGH,
                "Обычные напоминания со звуком и всплывающим уведомлением"
            )
            ensureChannel(
                context,
                ALARM_URGENT_CHANNEL,
                "Будильники (важные)",
                NotificationManager.IMPORTANCE_HIGH,
                "Важные напоминания с полноэкранным будильником"
            )
        }

        fun showBasic(
            context: Context,
            id: Int,
            channelId: String,
            title: CharSequence,
            text: CharSequence,
            bigText: String? = null,
            payload: String? = null,
            ongoing: Boolean = false,
            autoCancel: Boolean = true,
            progress: Int = -1,
            maxProgress: Int = 100,
            indeterminate: Boolean = false,
            actions: JSONArray? = null,
            onlyAlertOnce: Boolean = false
        ) {
            ensureAlarmChannels(context)
            ensureChannel(context, channelId)
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

            val clickIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(EXTRA_ID, id)
                if (payload != null) putExtra(EXTRA_PAYLOAD, payload)
            }
            val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            val clickPi = PendingIntent.getActivity(context, id * 100, clickIntent, piFlags)

            val builder = NotificationCompat.Builder(context, channelId)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(text)
                .setOngoing(ongoing)
                .setAutoCancel(autoCancel)
                .setOnlyAlertOnce(onlyAlertOnce)
                .setSilent(onlyAlertOnce)
                .setContentIntent(clickPi)

            if (channelId == ALARM_NORMAL_CHANNEL || channelId == ALARM_URGENT_CHANNEL) {
                builder.priority = NotificationCompat.PRIORITY_HIGH
                builder.setCategory(if (channelId == ALARM_URGENT_CHANNEL) NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_REMINDER)
            }

            if (!bigText.isNullOrBlank()) {
                builder.setStyle(NotificationCompat.BigTextStyle().bigText(bigText))
            }
            if (progress >= 0 || indeterminate) {
                builder.setProgress(maxProgress, progress.coerceAtLeast(0), indeterminate)
            }

            if (actions != null) {
                for (i in 0 until actions.length()) {
                    val act = actions.getJSONObject(i)
                    val actId = act.getString("id")
                    val actTitle = act.getString("title")
                    val actIntent = Intent(context, MainActivity::class.java).apply {
                        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                        putExtra(EXTRA_ID, id)
                        putExtra(EXTRA_ACTION_ID, actId)
                        if (payload != null) putExtra(EXTRA_PAYLOAD, payload)
                    }
                    val actPi = PendingIntent.getActivity(context, id * 100 + i + 1, actIntent, piFlags)
                    builder.addAction(0, actTitle, actPi)
                }
            }

            nm.notify(id, builder.build())
        }

        fun removeScheduledFromPrefs(context: Context, id: Int) {
            val prefs = context.getSharedPreferences(PREFS_SCHEDULED, Context.MODE_PRIVATE)
            prefs.edit().remove(id.toString()).apply()
        }

        fun scheduleInternal(context: Context, params: JSONObject) {
            ensureAlarmChannels(context)
            val id = params.optInt("id", (System.currentTimeMillis() % 100000).toInt())
            val triggerAtMs = params.getLong("triggerAtMs")
            val isAlarm = params.optBoolean("isAlarm", false)
            val channelId = params.optString(
                "channelId",
                if (isAlarm) ALARM_URGENT_CHANNEL else ALARM_NORMAL_CHANNEL
            )
            val title = params.optString("title", "MyEco")
            val text = params.optString("text", "")
            val bigText = params.optString("bigText", "")
            val ongoing = params.optBoolean("ongoing", false)
            val autoCancel = params.optBoolean("autoCancel", !ongoing)
            val payloadStr = params.opt("payload")?.toString()

            val savedJson = JSONObject().apply {
                put("id", id)
                put("triggerAtMs", triggerAtMs)
                put("isAlarm", isAlarm)
                put("channelId", channelId)
                put("title", title)
                put("text", text)
                if (bigText.isNotEmpty()) put("bigText", bigText)
                put("ongoing", ongoing)
                put("autoCancel", autoCancel)
                if (payloadStr != null) put("payload", payloadStr)
            }
            context.getSharedPreferences(PREFS_SCHEDULED, Context.MODE_PRIVATE)
                .edit()
                .putString(id.toString(), savedJson.toString())
                .apply()

            val intent = Intent(context, NotificationReceiver::class.java).apply {
                putExtra(EXTRA_ID, id)
                putExtra(EXTRA_CHANNEL, channelId)
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_TEXT, text)
                if (bigText.isNotEmpty()) putExtra(EXTRA_BIG_TEXT, bigText)
                if (payloadStr != null) putExtra(EXTRA_PAYLOAD, payloadStr)
                putExtra(EXTRA_ONGOING, ongoing)
                putExtra(EXTRA_AUTO_CANCEL, autoCancel)
                putExtra(EXTRA_IS_ALARM, isAlarm)
            }
            val pi = PendingIntent.getBroadcast(
                context,
                id,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            if (isAlarm) {
                val showIntent = Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                    putExtra(EXTRA_ID, id)
                    if (payloadStr != null) putExtra(EXTRA_PAYLOAD, payloadStr)
                }
                val showPi = PendingIntent.getActivity(
                    context,
                    id + 900000,
                    showIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                am.setAlarmClock(AlarmManager.AlarmClockInfo(triggerAtMs, showPi), pi)
            } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
            }
        }

        fun rescheduleAllOnBoot(context: Context) {
            ensureAlarmChannels(context)
            val prefs = context.getSharedPreferences(PREFS_SCHEDULED, Context.MODE_PRIVATE)
            val all = prefs.all
            val now = System.currentTimeMillis()
            for ((_, raw) in all) {
                val str = raw as? String ?: continue
                try {
                    val obj = JSONObject(str)
                    val triggerAtMs = obj.getLong("triggerAtMs")
                    if (triggerAtMs > now - 1000L) {
                        scheduleInternal(context, obj)
                    } else {
                        val id = obj.getInt("id")
                        removeScheduledFromPrefs(context, id)
                        val isAlarm = obj.optBoolean("isAlarm", false)
                        val channelId = obj.optString("channelId", ALARM_NORMAL_CHANNEL)
                        val title = obj.optString("title", "MyEco")
                        val text = obj.optString("text", "")
                        val bigText = obj.optString("bigText", "")
                        val payload = obj.optString("payload", "").ifBlank { null }
                        val ongoing = obj.optBoolean("ongoing", false)
                        val autoCancel = obj.optBoolean("autoCancel", !ongoing)
                        if (isAlarm) {
                            val svc = Intent(context, AlarmRingService::class.java).apply {
                                putExtra(EXTRA_ID, id)
                                putExtra(EXTRA_TITLE, title)
                                putExtra(EXTRA_TEXT, text)
                                if (bigText.isNotEmpty()) putExtra(EXTRA_BIG_TEXT, bigText)
                                if (payload != null) putExtra(EXTRA_PAYLOAD, payload)
                            }
                            ContextCompat.startForegroundService(context, svc)
                        } else {
                            showBasic(
                                context = context,
                                id = id,
                                channelId = channelId,
                                title = title,
                                text = text,
                                bigText = bigText.ifBlank { null },
                                payload = payload,
                                ongoing = ongoing,
                                autoCancel = autoCancel
                            )
                        }
                    }
                } catch (_: Throwable) {}
            }
        }
    }

    init {
        ensureChannel(context)
        ensureAlarmChannels(context)
    }

    fun hasPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        } else {
            NotificationManagerCompat.from(context).areNotificationsEnabled()
        }
    }

    fun requestPermission(activity: Activity): JSONObject {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !hasPermission()) {
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_POST_NOTIFICATIONS)
            return JSONObject().put("requested", true)
        }
        return JSONObject().put("granted", hasPermission())
    }

    fun canScheduleExactAlarms(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            am.canScheduleExactAlarms()
        } else {
            true
        }
    }

    fun requestExactAlarmPermission(activity: Activity): JSONObject {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !canScheduleExactAlarms()) {
            try {
                val i = Intent(
                    Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                    Uri.parse("package:${activity.packageName}")
                )
                activity.startActivity(i)
                return JSONObject().put("opened", true)
            } catch (_: Throwable) {}
        }
        return JSONObject().put("granted", canScheduleExactAlarms())
    }

    fun canUseFullScreenIntent(): Boolean {
        return if (Build.VERSION.SDK_INT >= 34) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.canUseFullScreenIntent()
        } else {
            true
        }
    }

    fun requestFullScreenIntentPermission(activity: Activity): JSONObject {
        if (Build.VERSION.SDK_INT >= 34 && !canUseFullScreenIntent()) {
            try {
                val i = Intent(
                    Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                    Uri.parse("package:${activity.packageName}")
                )
                activity.startActivity(i)
                return JSONObject().put("opened", true)
            } catch (_: Throwable) {}
        }
        return JSONObject().put("granted", canUseFullScreenIntent())
    }

    fun createChannel(params: JSONObject): JSONObject {
        val id = params.getString("id")
        val name = params.optString("name", id)
        val desc = params.optString("description", "")
        val imp = when (params.optString("importance", "default").lowercase()) {
            "high" -> NotificationManager.IMPORTANCE_HIGH
            "low" -> NotificationManager.IMPORTANCE_LOW
            "min" -> NotificationManager.IMPORTANCE_MIN
            else -> NotificationManager.IMPORTANCE_DEFAULT
        }
        ensureChannel(context, id, name, imp, desc)
        return JSONObject().put("ok", true)
    }

    fun show(params: JSONObject): JSONObject {
        val id = params.optInt("id", (System.currentTimeMillis() % 100000).toInt())
        val payloadObj = params.opt("payload")
        val payloadStr = payloadObj?.toString()
        showBasic(
            context = context,
            id = id,
            channelId = params.optString("channelId", DEFAULT_CHANNEL),
            title = params.optString("title", "MyEco"),
            text = params.optString("text", ""),
            bigText = params.optString("bigText", ""),
            payload = payloadStr,
            ongoing = params.optBoolean("ongoing", false),
            autoCancel = params.optBoolean("autoCancel", true),
            progress = params.optInt("progress", -1),
            maxProgress = params.optInt("maxProgress", 100),
            indeterminate = params.optBoolean("indeterminate", false),
            actions = params.optJSONArray("actions"),
            onlyAlertOnce = params.optBoolean("onlyAlertOnce", false)
        )
        return JSONObject().put("ok", true).put("id", id)
    }

    fun cancel(id: Int): JSONObject {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(id)
        return JSONObject().put("ok", true)
    }

    fun cancelAll(): JSONObject {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancelAll()
        return JSONObject().put("ok", true)
    }

    fun getActive(): JSONArray {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val arr = JSONArray()
        nm.activeNotifications.forEach { sbn ->
            val extras = sbn.notification.extras
            arr.put(
                JSONObject()
                    .put("id", sbn.id)
                    .put("title", extras.getCharSequence("android.title")?.toString() ?: "")
                    .put("text", extras.getCharSequence("android.text")?.toString() ?: "")
                    .put("postTime", sbn.postTime)
            )
        }
        return arr
    }

    fun schedule(params: JSONObject): JSONObject {
        val id = params.optInt("id", (System.currentTimeMillis() % 100000).toInt())
        val normalized = JSONObject(params.toString()).put("id", id)
        scheduleInternal(context, normalized)
        return JSONObject().put("ok", true).put("id", id)
    }

    fun cancelScheduled(id: Int): JSONObject {
        removeScheduledFromPrefs(context, id)
        val intent = Intent(context, NotificationReceiver::class.java)
        val pi = PendingIntent.getBroadcast(
            context,
            id,
            intent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )
        if (pi != null) {
            val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            am.cancel(pi)
            pi.cancel()
        }
        return JSONObject().put("ok", true)
    }
}
