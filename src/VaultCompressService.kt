package com.myeco.app

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.MediaMetadataRetriever
import android.media.MediaScannerConnection
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.text.SpannableString
import android.text.Spanned
import android.text.style.RelativeSizeSpan
import androidx.core.app.NotificationCompat
import androidx.exifinterface.media.ExifInterface
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

class VaultCompressService : Service() {

    companion object {
        const val ACTION_START = "com.myeco.app.ACTION_VAULT_COMPRESS_START"
        const val ACTION_CANCEL = "com.myeco.app.ACTION_VAULT_COMPRESS_CANCEL"

        const val NOTIFY_PROGRESS_ID = 48102
        const val NOTIFY_DONE_ID = 48103

        const val ROOT_TMP = "/sdcard/MyEco/tmp"
        const val PHOTO_JOBS_DIR = "$ROOT_TMP/photo_jobs"
        const val VIDEO_JOBS_DIR = "$ROOT_TMP/video_jobs"
        const val AVIF_WORK_DIR = "$ROOT_TMP/avif_work"
        const val SUMMARIES_DIR = "$ROOT_TMP/vault_summaries"

        private const val TERMUX_PKG = "com.termux"
        private const val TERMUX_SERVICE = "com.termux.app.RunCommandService"
        private const val TERMUX_BASH = "/data/data/com.termux/files/usr/bin/bash"
        private const val TERMUX_HOME = "/data/data/com.termux/files/home"
        private const val TERMUX_WORKER_SCRIPT = "$TERMUX_HOME/.myeco/vault_video_worker.sh"

        private val AVIF_CONVERT_EXTS = setOf("jpg", "jpeg", "heic", "heif", "bmp", "png", "webp")
        private val EXIF_EXTS = setOf("jpg", "jpeg", "heic", "heif", "webp", "png")
        private val VIDEO_EXTS = setOf("mp4", "mov", "mkv", "m4v", "avi", "3gp", "webm", "mts", "m2ts", "ts", "flv", "wmv")

        @Volatile
        var isRunning = false
            private set

        @Volatile
        var photoActive = false
            private set

        @Volatile
        var videoActive = false
            private set

        @Volatile
        var currentVideoInfo: JSONObject? = null
            private set

        @Volatile
        var listener: ((event: String, detail: JSONObject) -> Unit)? = null

        fun getStateJson(): JSONObject = JSONObject().apply {
            put("running", isRunning)
            put("photoActive", photoActive)
            put("videoActive", videoActive)
            currentVideoInfo?.let { put("videoInfo", it) }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var workerJob: Job? = null

    @Volatile
    private var cancelRequested = false

    private var wakeLock: PowerManager.WakeLock? = null
    private val triggeredVideoJobs = HashSet<String>()
    private lateinit var avifHelper: AvifHelper
    private lateinit var fsHelper: FsHelper
    private val dbManager = DbManager.shared

    override fun onCreate() {
        super.onCreate()
        avifHelper = AvifHelper(this)
        fsHelper = FsHelper(this)
        NotificationHelper.ensureChannel(
            this,
            NotificationHelper.PROGRESS_CHANNEL,
            "Фоновая обработка Vault",
            NotificationManager.IMPORTANCE_LOW,
            "Тихий прогресс сжатия фото и видео"
        )
        NotificationHelper.ensureChannel(this, NotificationHelper.DEFAULT_CHANNEL)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_CANCEL) {
            requestCancel()
            return START_NOT_STICKY
        }

        val initialNote = buildProgressNotification("to AVIF / AV1", "Подготовка...", 0, 0, true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFY_PROGRESS_ID, initialNote, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIFY_PROGRESS_ID, initialNote)
        }

        if (workerJob?.isActive != true) {
            cancelRequested = false
            isRunning = true
            acquireWakeLock()
            emitState()
            workerJob = scope.launch {
                try {
                    runLoop()
                } catch (t: Throwable) {
                    NotificationHelper.showBasic(context = this@VaultCompressService, id = NOTIFY_DONE_ID, channelId = NotificationHelper.PROGRESS_CHANNEL, title = scaledText("Ошибка фоновой обработки", 0.86f), text = scaledText(t.message ?: t.javaClass.simpleName, 0.86f), ongoing = false, autoCancel = true, onlyAlertOnce = false)
                } finally {
                    photoActive = false
                    videoActive = false
                    currentVideoInfo = null
                    isRunning = false
                    emitState()
                    releaseWakeLock()
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        requestCancel()
        stopSelf()
    }

    override fun onDestroy() {
        cancelRequested = true
        isRunning = false
        photoActive = false
        videoActive = false
        currentVideoInfo = null
        emitState()
        releaseWakeLock()
        scope.cancel()
        super.onDestroy()
    }

    private fun acquireWakeLock() {
        try {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MyEco:VaultCompress")
                wakeLock?.setReferenceCounted(false)
            }
            if (wakeLock?.isHeld != true) {
                wakeLock?.acquire(120 * 60 * 1000L)
            }
        } catch (_: Throwable) {}
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Throwable) {}
    }

    private fun requestCancel() {
        cancelRequested = true
        writeCancelFlagsToVideoJobs()
        updateProgressNotification(
            "Остановка...",
            "Завершаем текущий файл",
            0, 0, true
        )
    }

    private fun writeCancelFlagsToVideoJobs() {
        try {
            val vRoot = File(VIDEO_JOBS_DIR)
            if (!vRoot.exists() || !vRoot.isDirectory) return
            vRoot.listFiles()?.forEach { jd ->
                if (jd.isDirectory && !jd.name.startsWith(".")) {
                    val fin = File(jd, "job_finished.json")
                    val flag = File(jd, "cancel.flag")
                    if (!fin.exists() && !flag.exists()) {
                        try { flag.writeText(System.currentTimeMillis().toString()) } catch (_: Throwable) {}
                    }
                }
            }
        } catch (_: Throwable) {}
    }

    private suspend fun runLoop() {
        while (true) {
            val nextPhotoJob = findNextPhotoJob()
            if (nextPhotoJob != null) {
                photoActive = true
                videoActive = false
                currentVideoInfo = null
                emitState()
                processPhotoJob(nextPhotoJob)
                photoActive = false
                emitState()
                continue
            }

            val hasVideo = hasPendingVideoJobs()
            if (hasVideo) {
                videoActive = true
                emitState()
                processVideoJobsPass()
                if (hasPendingVideoJobs()) {
                    delay(2000)
                    continue
                }
                videoActive = false
                currentVideoInfo = null
                emitState()
                continue
            }

            break
        }
    }

    private fun findNextPhotoJob(): File? {
        val dir = File(PHOTO_JOBS_DIR)
        if (!dir.exists() || !dir.isDirectory) return null
        return dir.listFiles()
            ?.filter { it.isDirectory && !it.name.startsWith(".") && File(it, "manifest.json").exists() }
            ?.sortedBy { it.name }
            ?.firstOrNull()
    }

    private fun hasPendingVideoJobs(): Boolean {
        val dir = File(VIDEO_JOBS_DIR)
        if (!dir.exists() || !dir.isDirectory) return false
        return dir.listFiles()?.any {
            it.isDirectory && !it.name.startsWith(".") && File(it, "manifest.json").exists()
        } == true
    }

    private fun resolveArchivariusDbPath(manifest: JSONObject): String {
        val fromM = manifest.optString("dbPath", "").trim()
        if (fromM.isNotEmpty()) return fromM
        val core = ConfigManager(this).load()
        val fromP = try { val f = File(core.pluginsPath, "to_vault/settings.json"); if (f.exists()) JSONObject(f.readText(Charsets.UTF_8)).optString("dbPath", "").trim() else "" } catch (_: Throwable) { "" }
        if (fromP.isNotEmpty()) return fromP
        val fromC = try { core.toJson().optJSONObject("extra")?.optJSONObject("databases")?.optString("archivarius", "")?.trim().orEmpty() } catch (_: Throwable) { "" }
        if (fromC.isNotEmpty()) return fromC
        return "/sdcard/MyEco/data/archivarius.db"
    }

    private suspend fun processPhotoJob(jobDir: File) {
        val manifestFile = File(jobDir, "manifest.json")
        val manifest = try {
            JSONObject(manifestFile.readText(Charsets.UTF_8))
        } catch (_: Throwable) {
            jobDir.deleteRecursively()
            return
        }

        val dbPath = resolveArchivariusDbPath(manifest)
        val vaultDir = manifest.optString("vaultDir", "").trimEnd('/')
        val vaultTrashDir = manifest.optString("vaultTrashDir", "").trimEnd('/')
        val inPlace = manifest.optBoolean("inPlace", true)
        val useAvif = manifest.optBoolean("useAvif", true)
        val quality = manifest.optInt("quality", 75).coerceIn(1, 100)
        val maxRatio = manifest.optDouble("maxRatio", 0.90)
        val moveOrigToTrash = manifest.optBoolean("moveOrigToTrash", false)
        val baseDir = manifest.optString("baseDir", "")
        val baseRelPath = manifest.optString("baseRelPath", "")
        val trashDirDisplay = manifest.optString("trashDirDisplay", "")
        val tasks = manifest.optJSONArray("tasks") ?: JSONArray()

        dbManager.ensureOpen("archivarius", dbPath)
        val tableCols = getArchivariusCols()
        File(AVIF_WORK_DIR).mkdirs()

        val total = tasks.length()
        var moved = 0
        var avifCount = 0
        var skippedDisk = 0
        var totalOrigBytes = 0L
        var totalFinalBytes = 0L
        var trashUsedCount = 0
        val movedNames = JSONArray()
        val notes = JSONArray()
        val touchedDirs = HashSet<String>()
        val scanListAccum = ArrayList<String>()
        var wasCanceled = false

        updateProgressNotification(
            "to AVIF 0/$total",
            tasks.optJSONObject(0)?.optString("origName", "") ?: "",
            0, total, total == 0
        )

        for (i in 0 until total) {
            if (cancelRequested) {
                wasCanceled = true
                notes.put("Остановлено пользователем ($i из $total)")
                break
            }

            val t = tasks.getJSONObject(i)
            val srcPath = t.getString("srcPath")
            val origName = t.optString("origName", File(srcPath).name)
            val origSize = t.optLong("origSize", 0L)
            val mtimeMs = t.optLong("mtimeMs", System.currentTimeMillis())
            val stem = t.optString("stem", origName.substringBeforeLast('.'))
            val ext = t.optString("ext", origName.substringAfterLast('.', "").lowercase(Locale.US))

            updateProgressNotification(
                "to AVIF ${formatProgress(i, total, totalOrigBytes, totalFinalBytes)}",
                origName,
                i, total, false
            )

            val srcFile = File(srcPath)
            if (!srcFile.exists() || !srcFile.isFile) {
                notes.put("Файл не найден: $origName")
                continue
            }

            if (inPlace) {
                val itemDir = srcFile.parentFile?.absolutePath ?: ""
                val relDir = getRelDirFromVault(itemDir, vaultDir)
                val tmpAvif = File(AVIF_WORK_DIR, "tmp_${System.currentTimeMillis()}_$i.avif")

                val conv = avifHelper.convertToAvif(srcPath, tmpAvif.absolutePath, quality, maxRatio)
                if (conv.optBoolean("converted", false)) {
                    var trashPathUsed = ""
                    if (moveOrigToTrash && vaultTrashDir.isNotBlank()) {
                        trashPathUsed = moveFileToTrash(srcFile, relDir, vaultTrashDir)
                        trashUsedCount++
                    } else {
                        srcFile.delete()
                    }

                    val unique = resolveUniqueDest(itemDir, stem, "avif", null)
                    moveFileVerified(File(conv.getString("destPath")), File(unique.destPath))
                    val finalSize = conv.optLong("avifSize", File(unique.destPath).length())

                    updateOrInsertArchiveRow(
                        tableCols = tableCols,
                        origName = origName,
                        relPath = relDir,
                        finalName = unique.fileName,
                        finalSize = finalSize,
                        mtimeMs = mtimeMs,
                        fullPath = unique.destPath
                    )

                    scanListAccum.add(unique.destPath)
                    scanListAccum.add(srcPath)
                    if (trashPathUsed.isNotBlank()) scanListAccum.add(trashPathUsed)

                    touchedDirs.add(itemDir)
                    moved++
                    avifCount++
                    totalOrigBytes += origSize.takeIf { it > 0 } ?: conv.optLong("origSize", 0L)
                    totalFinalBytes += finalSize
                    movedNames.put(unique.fileName)
                    if (unique.renamed) notes.put("Переименован: ${unique.fileName}")
                } else {
                    try { if (tmpAvif.exists()) tmpAvif.delete() } catch (_: Throwable) {}
                    when (conv.optString("reason")) {
                        "limit" -> {
                            addTagToArchiveRow(tableCols, origName, relDir, conv.optString("tag", "avif_limit"))
                            notes.put("Лимит AVIF (тег avif_limit): $origName")
                        }
                        "ratio" -> notes.put("AVIF > 90% (оставлен оригинал): $origName")
                        "animated" -> notes.put("Анимация (оставлен оригинал): $origName")
                        else -> {
                            val err = conv.optString("error", "")
                            if (err.isNotBlank()) notes.put("$err: $origName")
                        }
                    }
                }
            } else {
                val targetDir = t.getString("targetDir")
                val relPath = t.optString("relPath", "")
                val createdStr = t.optString("createdStr", formatSqlDate(mtimeMs))
                val changedStr = t.optString("changedStr", formatSqlDate(mtimeMs))
                val addedStr = formatSqlDate(System.currentTimeMillis())
                val commonTags = t.optString("commonTags", "")
                val folderTags = t.optString("folderTags", "")
                val indivTags = t.optString("indivTags", "")
                val gpsTag = t.optString("gpsTag", "")

                var finalName = ""
                var finalPath = ""
                var finalSize = origSize
                var extraAutoTag = ""
                var wasConverted = false

                if (useAvif && AVIF_CONVERT_EXTS.contains(ext)) {
                    val avifTarget = resolveUniqueDest(targetDir, stem, "avif", null)
                    val conv = avifHelper.convertToAvif(srcPath, avifTarget.destPath, quality, maxRatio)
                    if (conv.optBoolean("converted", false)) {
                        wasConverted = true
                        avifCount++
                        finalName = avifTarget.fileName
                        finalPath = conv.getString("destPath")
                        finalSize = conv.optLong("avifSize", File(finalPath).length())
                        totalOrigBytes += origSize
                        totalFinalBytes += finalSize
                        if (avifTarget.renamed) notes.put("Переименован: $finalName")
                    } else {
                        when (conv.optString("reason")) {
                            "limit" -> {
                                extraAutoTag = conv.optString("tag", "avif_limit")
                                notes.put("Лимит AVIF (перенесён оригинал, тег $extraAutoTag): $origName")
                            }
                            "ratio" -> notes.put("AVIF > 90% (перенесён оригинал): $origName")
                            "animated" -> notes.put("Анимация (перенесён оригинал): $origName")
                            else -> {
                                val err = conv.optString("error", "")
                                if (err.isNotBlank()) notes.put("$err (перенесён оригинал): $origName")
                            }
                        }
                    }
                }

                if (!wasConverted) {
                    val origTarget = resolveUniqueDest(targetDir, stem, ext, origSize)
                    if (origTarget.skippedDisk) {
                        skippedDisk++
                        notes.put("Пропущен (есть на диске с тем же размером): ${origTarget.fileName}")
                        continue
                    }
                    if (origTarget.renamed) notes.put("Переименован при конфликте: ${origTarget.fileName}")
                    moveFileVerified(srcFile, File(origTarget.destPath))
                    finalName = origTarget.fileName
                    finalPath = origTarget.destPath
                    finalSize = origSize
                }

                var tagsStr = prepareTags("$commonTags $folderTags $indivTags $extraAutoTag")
                if (gpsTag.isNotBlank()) {
                    tagsStr = if (tagsStr.isNotBlank()) "$tagsStr $gpsTag" else gpsTag
                }

                insertArchiveRow(
                    tableCols = tableCols,
                    finalName = finalName,
                    relPath = relPath,
                    finalSize = finalSize,
                    createdStr = createdStr,
                    changedStr = changedStr,
                    addedStr = addedStr,
                    tagsStr = tagsStr
                )

                if (wasConverted && srcFile.exists()) {
                    srcFile.delete()
                }

                scanListAccum.add(finalPath)
                scanListAccum.add(srcPath)
                srcFile.parentFile?.absolutePath?.let { touchedDirs.add(it) }
                touchedDirs.add(targetDir)
                moved++
                movedNames.put(finalName)
            }
            if (!cancelRequested && i + 1 < total) {
                delay(200)
            }
        }

        if (!wasCanceled) {
            manifest.optJSONObject("followUpVideos")?.let { fVid ->
                try {
                    enqueueFollowUpVideoJob(fVid)
                    val vCount = fVid.optJSONArray("tasks")?.length() ?: 0
                    if (vCount > 0) notes.put("Видео отправлено в фоновую очередь AV1: $vCount")
                } catch (t: Throwable) {
                    notes.put("Видео не запущено: ${t.message}")
                }
            }
        }

        if (scanListAccum.isNotEmpty()) {
            scanMedia(scanListAccum)
        }
        val titleText = if (inPlace) "Сжато в AVIF ($avifCount)" else "Перенос $moved ${pluralFiles(moved)}"
        val summary = JSONObject()
            .put("titleText", titleText)
            .put("moved", moved)
            .put("skippedUser", manifest.optInt("skippedUser", 0))
            .put("skippedDisk", skippedDisk)
            .put("avifCount", avifCount)
            .put("codecLabel", "AVIF")
            .put("totalOrigBytes", totalOrigBytes)
            .put("totalFinalBytes", totalFinalBytes)
            .put("relPath", baseRelPath)
            .put("movedNames", movedNames)
            .put("trashDir", if (trashUsedCount > 0) trashDirDisplay else "")
            .put("notes", notes)

        saveSummaryAndNotify(summary, touchedDirs, hasMoreWork = hasPendingVideoJobs())
        jobDir.deleteRecursively()
    }

    private fun enqueueFollowUpVideoJob(fVid: JSONObject) {
        val jobId = "job_${System.currentTimeMillis()}"
        val vJobDir = File(VIDEO_JOBS_DIR, jobId)
        vJobDir.mkdirs()

        val tasks = fVid.optJSONArray("tasks") ?: JSONArray()
        val tsv = fVid.optString("tsvText", "")
        val vManifest = JSONObject()
            .put("jobId", jobId)
            .put("createdAt", System.currentTimeMillis())
            .put("inPlace", fVid.optBoolean("inPlace", true))
            .put("dbPath", fVid.optString("dbPath", ""))
            .put("vaultDir", fVid.optString("vaultDir", ""))
            .put("vaultTrashDir", fVid.optString("vaultTrashDir", ""))
            .put("baseRelPath", fVid.optString("baseRelPath", ""))
            .put("trashDirDisplay", fVid.optString("trashDirDisplay", ""))
            .put("tasks", tasks)

        File(vJobDir, "manifest.json").writeText(vManifest.toString(), Charsets.UTF_8)
        File(vJobDir, "tasks.tsv").writeText(tsv, Charsets.UTF_8)
        triggeredVideoJobs.add(jobId)
        triggerTermuxWorker()
    }

    private fun triggerTermuxWorker() {
        val intent = Intent("com.termux.RUN_COMMAND").apply {
            `package` = TERMUX_PKG
            component = ComponentName(TERMUX_PKG, TERMUX_SERVICE)
            putExtra("com.termux.RUN_COMMAND_PATH", TERMUX_BASH)
            putExtra("com.termux.RUN_COMMAND_WORKDIR", TERMUX_HOME)
            putExtra("com.termux.RUN_COMMAND_BACKGROUND", true)
            putExtra("com.termux.RUN_COMMAND_ARGUMENTS", arrayOf(TERMUX_WORKER_SCRIPT))
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(intent)
        } else {
            startService(intent)
        }
    }

    private suspend fun processVideoJobsPass() {
        val root = File(VIDEO_JOBS_DIR)
        if (!root.exists() || !root.isDirectory) return
        val jobDirs = root.listFiles()
            ?.filter { it.isDirectory && !it.name.startsWith(".") }
            ?.sortedBy { it.name }
            ?: return

        if (jobDirs.isEmpty()) return

        var tableCols: Set<String>? = null
        var totalRemaining = 0
        var activeDisplay: JSONObject? = null
        val touchedDirs = HashSet<String>()

        for (jobDir in jobDirs) {
            val manifestFile = File(jobDir, "manifest.json")
            if (!manifestFile.exists()) continue

            val manifest = try {
                JSONObject(manifestFile.readText(Charsets.UTF_8))
            } catch (_: Throwable) {
                continue
            }

            val statusFileCheck = File(jobDir, "status.json")
            val finFileCheck = File(jobDir, "job_finished.json")
            val cancelFileCheck = File(jobDir, "cancel.flag")

            if (!finFileCheck.exists() && !cancelFileCheck.exists() && !statusFileCheck.exists() && !triggeredVideoJobs.contains(jobDir.name)) {
                triggeredVideoJobs.add(jobDir.name)
                try {
                    triggerTermuxWorker()
                } catch (t: Throwable) {
                    try {
                        finFileCheck.writeText(
                            JSONObject().put("canceled", true).put("error", "Termux не запустился: ${t.message}").toString(),
                            Charsets.UTF_8
                        )
                    } catch (_: Throwable) {}
                }
            }

            if (cancelRequested && !cancelFileCheck.exists() && !finFileCheck.exists()) {
                try { cancelFileCheck.writeText(System.currentTimeMillis().toString()) } catch (_: Throwable) {}
            }

            if (!finFileCheck.exists() && cancelFileCheck.exists()) {
                val ageMs = System.currentTimeMillis() - cancelFileCheck.lastModified()
                if (ageMs > 8_000L) {
                    try {
                        finFileCheck.writeText(
                            JSONObject().put("canceled", true).put("forced", true).toString(),
                            Charsets.UTF_8
                        )
                    } catch (_: Throwable) {}
                }
            }

            val tasks = manifest.optJSONArray("tasks") ?: JSONArray()
            val dbPath = resolveArchivariusDbPath(manifest)
            val vaultDir = manifest.optString("vaultDir", "/sdcard/ARHIVARIUS/DATA").trimEnd('/')
            val vaultTrashDir = manifest.optString("vaultTrashDir", "/sdcard/MyEco/vault_trash").trimEnd('/')

            val doneFiles = jobDir.listFiles()
                ?.filter { it.isFile && Regex("""^done_\d+\.json$""").matches(it.name) }
                ?.sortedBy { it.name }
                ?: emptyList()

            val movedNames = manifest.optJSONArray("movedNames") ?: JSONArray()
            val notes = manifest.optJSONArray("notes") ?: JSONArray()
            val finishedSet = HashSet<Int>()
            val finArr = manifest.optJSONArray("finishedIndices")
            if (finArr != null) {
                for (k in 0 until finArr.length()) finishedSet.add(finArr.getInt(k))
            }

            var processedCount = manifest.optInt("processedCount", 0)
            var convertedCount = manifest.optInt("convertedCount", 0)
            var skippedDisk = manifest.optInt("skippedDisk", 0)
            var totalOrigBytes = manifest.optLong("totalOrigBytes", 0L)
            var totalFinalBytes = manifest.optLong("totalFinalBytes", 0L)
            var trashUsedCount = manifest.optInt("trashUsedCount", 0)

            for (df in doneFiles) {
                val res = try {
                    JSONObject(df.readText(Charsets.UTF_8))
                } catch (_: Throwable) {
                    continue
                }
                val idx = res.optInt("idx", -1)
                val task = if (idx in 0 until tasks.length()) tasks.getJSONObject(idx) else null
                if (task == null) {
                    df.delete()
                    continue
                }

                if (tableCols == null) {
                    dbManager.ensureOpen("archivarius", dbPath)
                    tableCols = getArchivariusCols()
                }
                val cols = tableCols!!

                val inPlace = task.optBoolean("inPlace", manifest.optBoolean("inPlace", false))
                val srcPath = task.getString("srcPath")
                val origName = task.optString("origName", File(srcPath).name)
                val targetDir = task.getString("targetDir")
                val relPath = task.optString("relPath", "")
                val stem = task.optString("stem", origName.substringBeforeLast('.'))
                val ext = task.optString("ext", origName.substringAfterLast('.', "").lowercase(Locale.US))
                val origSize = task.optLong("origSize", 0L)
                val mtimeMs = task.optLong("mtimeMs", System.currentTimeMillis())
                val status = res.optString("status", "error")
                val outPath = res.optString("outPath", "")

                if (inPlace) {
                    if (status == "converted" && outPath.isNotBlank() && File(outPath).let { it.exists() && it.length() > 0L }) {
                        val srcFile = File(srcPath)
                        var trashPathUsed = ""
                        if (srcFile.exists()) {
                            if (task.optBoolean("moveOrigToTrash", false) && vaultTrashDir.isNotBlank()) {
                                trashPathUsed = moveFileToTrash(srcFile, relPath, vaultTrashDir)
                                trashUsedCount++
                            } else {
                                srcFile.delete()
                            }
                        }
                        val unique = resolveUniqueDest(targetDir, stem, "mp4", null)
                        moveFileVerified(File(outPath), File(unique.destPath))
                        val finalSize = File(unique.destPath).length()

                        updateOrInsertArchiveRow(
                            tableCols = cols,
                            origName = origName,
                            relPath = relPath,
                            finalName = unique.fileName,
                            finalSize = finalSize,
                            mtimeMs = mtimeMs,
                            fullPath = unique.destPath
                        )

                        convertedCount++
                        processedCount++
                        totalOrigBytes += origSize
                        totalFinalBytes += finalSize
                        movedNames.put(unique.fileName)
                        if (unique.renamed) notes.put("Переименован: ${unique.fileName}")

                        val scanList = mutableListOf(unique.destPath, srcPath)
                        if (trashPathUsed.isNotBlank()) scanList.add(trashPathUsed)
                        scanMedia(scanList)
                        touchedDirs.add(targetDir)
                    } else {
                        when (status) {
                            "skip_av1" -> notes.put("Уже в AV1: $origName")
                            "skip_ratio" -> notes.put("AV1 > 90% (оставлен оригинал): $origName")
                            "error" -> {
                                addTagToArchiveRow(cols, origName, relPath, "av1_err")
                                notes.put("${res.optString("note", "Ошибка кодирования")} (оставлен оригинал, тег av1_err): $origName")
                            }
                        }
                    }
                } else {
                    var finalName = ""
                    var finalPath = ""
                    var finalSize = origSize
                    var extraTag = ""
                    var rowSkipped = false
                    var movedOk = false
                    var renamedName = ""

                    if (status == "converted" && outPath.isNotBlank() && File(outPath).let { it.exists() && it.length() > 0L }) {
                        val unique = resolveUniqueDest(targetDir, stem, "mp4", null)
                        moveFileVerified(File(outPath), File(unique.destPath))
                        finalName = unique.fileName
                        finalPath = unique.destPath
                        finalSize = File(finalPath).length()
                        if (unique.renamed) renamedName = unique.fileName
                        movedOk = true
                    }

                    if (!movedOk) {
                        val srcFile = File(srcPath)
                        if (srcFile.exists()) {
                            val unique = resolveUniqueDest(targetDir, stem, ext, origSize)
                            if (unique.skippedDisk) {
                                rowSkipped = true
                                skippedDisk++
                                notes.put("Пропущен (есть на диске с тем же размером): ${unique.fileName}")
                            } else {
                                moveFileVerified(srcFile, File(unique.destPath))
                                finalName = unique.fileName
                                finalPath = unique.destPath
                                finalSize = srcFile.length().takeIf { it > 0 } ?: origSize
                                if (unique.renamed) renamedName = unique.fileName
                                movedOk = true
                            }
                        }
                        if (status == "error") extraTag = "av1_err"
                    }

                    if (movedOk && !rowSkipped) {
                        val createdStr = task.optString("createdStr", formatSqlDate(mtimeMs))
                        val changedStr = task.optString("changedStr", formatSqlDate(mtimeMs))
                        val addedStr = formatSqlDate(System.currentTimeMillis())
                        var tagsStr = prepareTags("${task.optString("commonTags", "")} ${task.optString("folderTags", "")} ${task.optString("indivTags", "")} $extraTag")
                        val gpsTag = task.optString("gpsTag", "")
                        if (gpsTag.isNotBlank()) {
                            tagsStr = if (tagsStr.isNotBlank()) "$tagsStr $gpsTag" else gpsTag
                        }
                        insertArchiveRow(
                            tableCols = cols,
                            finalName = finalName,
                            relPath = relPath,
                            finalSize = finalSize,
                            createdStr = createdStr,
                            changedStr = changedStr,
                            addedStr = addedStr,
                            tagsStr = tagsStr
                        )

                        if (status == "converted") {
                            try { File(srcPath).delete() } catch (_: Throwable) {}
                            convertedCount++
                            totalOrigBytes += origSize
                            totalFinalBytes += finalSize
                            if (renamedName.isNotBlank()) notes.put("Переименован: $renamedName")
                        } else {
                            when (status) {
                                "skip_av1" -> notes.put("Уже в AV1 (перенесён оригинал): $origName")
                                "skip_ratio" -> notes.put("AV1 > 90% (перенесён оригинал): $origName")
                                "error" -> notes.put("${res.optString("note", "Ошибка кодирования")} (перенесён оригинал, тег av1_err): $origName")
                            }
                            if (renamedName.isNotBlank()) notes.put("Переименован при конфликте: $renamedName")
                        }

                        scanMedia(listOf(finalPath, srcPath))
                        File(srcPath).parentFile?.absolutePath?.let { touchedDirs.add(it) }
                        touchedDirs.add(targetDir)
                        processedCount++
                        movedNames.put(finalName)
                    }
                }

                finishedSet.add(idx)
                df.delete()
            }

            manifest.put("movedNames", movedNames)
            manifest.put("notes", notes)
            manifest.put("processedCount", processedCount)
            manifest.put("convertedCount", convertedCount)
            manifest.put("skippedDisk", skippedDisk)
            manifest.put("totalOrigBytes", totalOrigBytes)
            manifest.put("totalFinalBytes", totalFinalBytes)
            manifest.put("trashUsedCount", trashUsedCount)
            val newFinArr = JSONArray()
            finishedSet.sorted().forEach { newFinArr.put(it) }
            manifest.put("finishedIndices", newFinArr)
            manifestFile.writeText(manifest.toString(), Charsets.UTF_8)

            val finFile = File(jobDir, "job_finished.json")
            if (finFile.exists()) {
                val finInfo = try {
                    JSONObject(finFile.readText(Charsets.UTF_8))
                } catch (_: Throwable) {
                    JSONObject()
                }
                val errMsg = finInfo.optString("error", "")
                if (errMsg.isNotBlank()) {
                    notes.put(errMsg)
                }
                val isCanceled = finInfo.optBoolean("canceled", false)
                if (isCanceled) {
                    notes.put("Очередь остановлена ($processedCount из ${tasks.length()})")
                }
                val baseRelPath = manifest.optString("baseRelPath", tasks.optJSONObject(0)?.optString("relPath", "") ?: "")
                val summary = JSONObject()
                    .put("titleText", if (manifest.optBoolean("inPlace", false)) "Сжато видео AV1 ($convertedCount)" else "Перенос $processedCount ${pluralFiles(processedCount)}")
                    .put("moved", processedCount)
                    .put("skippedUser", 0)
                    .put("skippedDisk", skippedDisk)
                    .put("avifCount", convertedCount)
                    .put("codecLabel", "AV1")
                    .put("totalOrigBytes", totalOrigBytes)
                    .put("totalFinalBytes", totalFinalBytes)
                    .put("relPath", baseRelPath)
                    .put("movedNames", movedNames)
                    .put("trashDir", if (trashUsedCount > 0) manifest.optString("trashDirDisplay", "") else "")
                    .put("notes", notes)

                saveSummaryAndNotify(summary, touchedDirs, hasMoreWork = false)
                triggeredVideoJobs.remove(jobDir.name)
                jobDir.deleteRecursively()
                cancelRequested = false
            } else {
                val left = (tasks.length() - finishedSet.size).coerceAtLeast(1)
                totalRemaining += left
                if (activeDisplay == null) {
                    val statusFile = File(jobDir, "status.json")
                    val statusObj = if (statusFile.exists()) {
                        try { JSONObject(statusFile.readText(Charsets.UTF_8)) } catch (_: Throwable) { null }
                    } else null
                    val curIdx = statusObj?.optInt("index", 0)?.takeIf { it > 0 } ?: (finishedSet.size + 1)
                    val curName = statusObj?.optString("name", "")?.ifBlank { null }
                        ?: tasks.optJSONObject(0)?.optString("origName", "видео")
                        ?: "видео"
                    activeDisplay = JSONObject()
                        .put("jobDir", jobDir.absolutePath)
                        .put("curIdx", curIdx)
                        .put("total", tasks.length())
                        .put("curName", curName)
                        .put("origBytes", totalOrigBytes)
                        .put("finalBytes", totalFinalBytes)
                        .put("isCanceling", File(jobDir, "cancel.flag").exists())
                }
            }
        }

        if (touchedDirs.isNotEmpty()) {
            val arr = JSONArray()
            touchedDirs.forEach { arr.put(it) }
            listener?.invoke("vault:dir-touched", JSONObject().put("dirs", arr))
        }

        if (activeDisplay != null) {
            activeDisplay.put("totalRemaining", totalRemaining)
            currentVideoInfo = activeDisplay
            val curIdx = activeDisplay.getInt("curIdx")
            val total = activeDisplay.getInt("total")
            val origB = activeDisplay.getLong("origBytes")
            val finalB = activeDisplay.getLong("finalBytes")
            val curName = activeDisplay.getString("curName")
            val isCanceling = activeDisplay.getBoolean("isCanceling")
            val title = if (isCanceling) "Остановка видео..." else "AV1 видео ${formatProgress(curIdx, total, origB, finalB)}"
            updateProgressNotification(title, curName, curIdx, total, false)
            emitState()
        } else {
            currentVideoInfo = null
        }
    }

    private fun saveSummaryAndNotify(summary: JSONObject, touchedDirs: Set<String>, hasMoreWork: Boolean) {
        val sumDir = File(SUMMARIES_DIR)
        sumDir.mkdirs()
        File(sumDir, "sum_${System.currentTimeMillis()}.json").writeText(summary.toString(), Charsets.UTF_8)

        if (touchedDirs.isNotEmpty()) {
            val arr = JSONArray()
            touchedDirs.forEach { arr.put(it) }
            listener?.invoke("vault:dir-touched", JSONObject().put("dirs", arr))
        }
        listener?.invoke("vault:job-finished", summary)

        if (!hasMoreWork) {
            val cnt = summary.optInt("avifCount", 0)
            val orig = summary.optLong("totalOrigBytes", 0L)
            val fin = summary.optLong("totalFinalBytes", 0L)
            val label = summary.optString("codecLabel", "AVIF")
            val text = if (cnt > 0 && orig > 0) {
                val pct = kotlin.math.round((fin.toDouble() / orig.toDouble()) * 100.0).toInt()
                "Сжато $label ($cnt): ${formatNotifySize(orig)} > ${formatNotifySize(fin)} / $pct%"
            } else {
                summary.optString("titleText", "Обработка завершена")
            }
            NotificationHelper.showBasic(
                context = this,
                id = NOTIFY_DONE_ID,
                channelId = NotificationHelper.PROGRESS_CHANNEL,
                title = scaledText("To Vault: готово", 0.86f),
                text = scaledText(text, 0.86f),
                ongoing = false,
                autoCancel = true,
                onlyAlertOnce = false
            )
        }
    }

    private fun emitState() {
        listener?.invoke("vault:state", getStateJson())
    }

    private fun buildProgressNotification(
        title: String,
        text: String,
        progress: Int,
        max: Int,
        indeterminate: Boolean
    ): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val openPi = PendingIntent.getActivity(this, 10, openIntent, piFlags)

        val cancelIntent = Intent(this, VaultCompressService::class.java).apply {
            action = ACTION_CANCEL
        }
        val cancelPi = PendingIntent.getService(this, 11, cancelIntent, piFlags)

        return NotificationCompat.Builder(this, NotificationHelper.PROGRESS_CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(scaledText(title, 0.82f))
            .setContentText(scaledText(text, 0.90f))
            .setOngoing(true)
            .setAutoCancel(false)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setContentIntent(openPi)
            .setProgress(max.coerceAtLeast(0), progress.coerceAtLeast(0), indeterminate)
            .addAction(0, "Отмена", cancelPi)
            .build()
    }

    private fun updateProgressNotification(
        title: String,
        text: String,
        progress: Int,
        max: Int,
        indeterminate: Boolean
    ) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFY_PROGRESS_ID, buildProgressNotification(title, text, progress, max, indeterminate))
    }

    private suspend fun getArchivariusCols(): Set<String> {
        val rows = dbManager.query("archivarius", "PRAGMA table_info(archivarius)", null)
        val set = HashSet<String>()
        for (i in 0 until rows.length()) {
            set.add(rows.getJSONObject(i).getString("name"))
        }
        require(set.isNotEmpty()) { "Таблица archivarius не найдена в БД" }
        return set
    }

    private data class DestResult(val skippedDisk: Boolean, val fileName: String, val destPath: String, val renamed: Boolean)

    private fun resolveUniqueDest(targetDir: String, stem: String, ext: String, origSize: Long?): DestResult {
        var idx = 0
        while (true) {
            val name = if (idx == 0) {
                if (ext.isNotBlank()) "$stem.$ext" else stem
            } else {
                if (ext.isNotBlank()) "${stem}_$idx.$ext" else "${stem}_$idx"
            }
            val full = File(targetDir, name)
            if (!full.exists()) {
                return DestResult(false, name, full.absolutePath, idx > 0)
            }
            if (idx == 0 && origSize != null && full.isFile && full.length() == origSize) {
                return DestResult(true, name, full.absolutePath, false)
            }
            idx++
        }
    }

    private fun moveFileVerified(src: File, dst: File) {
        require(src.exists()) { "Source not found: ${src.absolutePath}" }
        if (src.canonicalFile == dst.canonicalFile) return
        dst.parentFile?.let { if (!it.exists()) it.mkdirs() }
        if (!src.renameTo(dst)) {
            val srcLen = src.length()
            src.copyTo(dst, overwrite = true)
            if (!dst.exists() || dst.length() != srcLen) {
                dst.delete()
                throw IllegalStateException("Move verification failed: ${dst.absolutePath}")
            }
            src.delete()
        }
    }

    private fun moveFileToTrash(src: File, relDirFromVault: String, vaultTrashDir: String): String {
        val cleanTrash = vaultTrashDir.trimEnd('/')
        val destDir = if (relDirFromVault.isNotBlank()) "$cleanTrash/$relDirFromVault" else cleanTrash
        File(destDir).mkdirs()
        val name = src.name
        val stem = name.substringBeforeLast('.', name)
        val ext = name.substringAfterLast('.', "").lowercase(Locale.US)
        val unique = resolveUniqueDest(destDir, stem, if (name.contains('.')) ext else "", null)
        moveFileVerified(src, File(unique.destPath))
        return unique.destPath
    }

    private fun getRelDirFromVault(dirPath: String, vaultDir: String): String {
        val cleanV = vaultDir.trimEnd('/')
        val cleanD = dirPath.trimEnd('/')
        if (!cleanD.startsWith(cleanV)) return ""
        return cleanD.removePrefix(cleanV).trimStart('/')
    }

    private fun getPathCandidates(relDir: String): List<String> {
        return if (relDir.isBlank()) listOf("", "/") else listOf("$relDir/", "/$relDir/", relDir)
    }

    private suspend fun insertArchiveRow(
        tableCols: Set<String>,
        finalName: String,
        relPath: String,
        finalSize: Long,
        createdStr: String,
        changedStr: String,
        addedStr: String,
        tagsStr: String
    ) {
        val dbRelPath = if (relPath.isNotBlank()) "$relPath/" else ""
        val cols = mutableListOf("name", "path", "size", "created", "changed", "added", "tags")
        val vals = JSONArray().apply {
            put(finalName)
            put(dbRelPath)
            put(finalSize)
            put(createdStr)
            put(changedStr)
            put(addedStr)
            put(tagsStr)
        }
        if (tableCols.contains("old_file_name")) { cols.add("old_file_name"); vals.put("") }
        if (tableCols.contains("title")) { cols.add("title"); vals.put("") }
        if (tableCols.contains("upd_at")) { cols.add("upd_at"); vals.put(addedStr) }

        val placeholders = cols.joinToString(", ") { "?" }
        dbManager.execute(
            "archivarius",
            "INSERT INTO archivarius (${cols.joinToString(", ")}) VALUES ($placeholders)",
            vals
        )
    }

    private suspend fun updateOrInsertArchiveRow(
        tableCols: Set<String>,
        origName: String,
        relPath: String,
        finalName: String,
        finalSize: Long,
        mtimeMs: Long,
        fullPath: String
    ) {
        val cands = getPathCandidates(relPath)
        val qParams = JSONArray().apply {
            put(origName)
            cands.forEach { put(it) }
        }
        val placeholders = cands.joinToString(",") { "?" }
        val rows = dbManager.query(
            "archivarius",
            "SELECT id FROM archivarius WHERE name = ? AND path IN ($placeholders)",
            qParams
        )
        val updStr = formatSqlDate(System.currentTimeMillis())

        if (rows.length() > 0) {
            for (i in 0 until rows.length()) {
                val id = rows.getJSONObject(i).getLong("id")
                if (tableCols.contains("upd_at")) {
                    dbManager.execute(
                        "archivarius",
                        "UPDATE archivarius SET name = ?, size = ?, upd_at = ? WHERE id = ?",
                        JSONArray().put(finalName).put(finalSize).put(updStr).put(id)
                    )
                } else {
                    dbManager.execute(
                        "archivarius",
                        "UPDATE archivarius SET name = ?, size = ? WHERE id = ?",
                        JSONArray().put(finalName).put(finalSize).put(id)
                    )
                }
            }
            return
        }

        val ext = finalName.substringAfterLast('.', "").lowercase(Locale.US)
        val meta = extractMediaDateAndGps(fullPath, ext)
        val createdStr = meta.first ?: parseDateFromFilename(origName) ?: formatSqlDate(mtimeMs)
        val changedStr = formatSqlDate(mtimeMs)
        var tagsStr = prepareTags(relPath.replace('/', ' '))
        meta.second?.let { gps ->
            tagsStr = if (tagsStr.isNotBlank()) "$tagsStr $gps" else gps
        }
        insertArchiveRow(tableCols, finalName, relPath, finalSize, createdStr, changedStr, updStr, tagsStr)
    }

    private suspend fun addTagToArchiveRow(tableCols: Set<String>, fileName: String, relPath: String, tag: String) {
        if (tag.isBlank()) return
        val cands = getPathCandidates(relPath)
        val qParams = JSONArray().apply {
            put(fileName)
            cands.forEach { put(it) }
        }
        val placeholders = cands.joinToString(",") { "?" }
        val rows = dbManager.query(
            "archivarius",
            "SELECT id, tags FROM archivarius WHERE name = ? AND path IN ($placeholders)",
            qParams
        )
        val updStr = formatSqlDate(System.currentTimeMillis())
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val id = row.getLong("id")
            val curTags = row.optString("tags", "").split(Regex("\\s+")).map { it.trim() }.filter { it.isNotEmpty() }.toMutableList()
            if (curTags.any { it.equals(tag, ignoreCase = true) }) continue
            curTags.add(tag)
            val nextTags = curTags.joinToString(" ")
            if (tableCols.contains("upd_at")) {
                dbManager.execute(
                    "archivarius",
                    "UPDATE archivarius SET tags = ?, upd_at = ? WHERE id = ?",
                    JSONArray().put(nextTags).put(updStr).put(id)
                )
            } else {
                dbManager.execute(
                    "archivarius",
                    "UPDATE archivarius SET tags = ? WHERE id = ?",
                    JSONArray().put(nextTags).put(id)
                )
            }
        }
    }

    private fun extractMediaDateAndGps(path: String, ext: String): Pair<String?, String?> {
        try {
            if (EXIF_EXTS.contains(ext) || ext == "avif") {
                val exif = ExifInterface(path)
                val raw = exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL) ?: exif.getAttribute(ExifInterface.TAG_DATETIME)
                val date = parseExifOrIsoDate(raw)
                val ll = exif.latLong
                val gps = if (ll != null && (ll[0] != 0.0 || ll[1] != 0.0)) {
                    val lon = kotlin.math.round(ll[1] * 100000.0) / 100000.0
                    val lat = kotlin.math.round(ll[0] * 100000.0) / 100000.0
                    if (lon != 0.0 || lat != 0.0) "@gps:($lon,$lat)" else null
                } else null
                return date to gps
            } else if (VIDEO_EXTS.contains(ext)) {
                val mmr = MediaMetadataRetriever()
                try {
                    mmr.setDataSource(path)
                    val date = parseExifOrIsoDate(mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DATE))
                    val rawLoc = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_LOCATION) ?: ""
                    val m = Regex("""^\s*([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)""").find(rawLoc)
                    val gps = if (m != null) {
                        val lat = m.groupValues[1].toDoubleOrNull()
                        val lon = m.groupValues[2].toDoubleOrNull()
                        if (lat != null && lon != null && (lat != 0.0 || lon != 0.0)) {
                            val rLon = kotlin.math.round(lon * 100000.0) / 100000.0
                            val rLat = kotlin.math.round(lat * 100000.0) / 100000.0
                            "@gps:($rLon,$rLat)"
                        } else null
                    } else null
                    return date to gps
                } finally {
                    try { mmr.release() } catch (_: Throwable) {}
                }
            }
        } catch (_: Throwable) {}
        return null to null
    }

    private fun parseExifOrIsoDate(raw: String?): String? {
        val s = raw?.trim().orEmpty()
        if (s.isEmpty()) return null
        val exifM = Regex("""^(\d{4})[:\-](\d{2})[:\-](\d{2})[T\s]+(\d{2}):(\d{2}):(\d{2})""").find(s)
        if (exifM != null && !s.endsWith("Z")) {
            return "${exifM.groupValues[1]}-${exifM.groupValues[2]}-${exifM.groupValues[3]} ${exifM.groupValues[4]}:${exifM.groupValues[5]}:${exifM.groupValues[6]}"
        }
        val patterns = listOf(
            "yyyyMMdd'T'HHmmss.SSS'Z'" to true,
            "yyyyMMdd'T'HHmmss'Z'" to true,
            "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'" to true,
            "yyyy-MM-dd'T'HH:mm:ss'Z'" to true
        )
        for ((pat, isUtc) in patterns) {
            try {
                val p = SimpleDateFormat(pat, Locale.US).apply {
                    isLenient = false
                    if (isUtc) timeZone = TimeZone.getTimeZone("UTC")
                }
                val dt = p.parse(s) ?: continue
                val cal = Calendar.getInstance().apply { time = dt }
                if (cal.get(Calendar.YEAR) < 1990) return null
                return SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(dt)
            } catch (_: Exception) {}
        }
        return null
    }

    private fun parseDateFromFilename(name: String): String? {
        val m1 = Regex("""(?:IMG|PANO|VID|MVIMG)_?(20\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})""", RegexOption.IGNORE_CASE).find(name)
        if (m1 != null) {
            val g = m1.groupValues
            return "${g[1]}-${g[2]}-${g[3]} ${g[4]}:${g[5]}:${g[6]}"
        }
        val m2 = Regex("""Screenshot_(20\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})""", RegexOption.IGNORE_CASE).find(name)
        if (m2 != null) {
            val g = m2.groupValues
            return "${g[1]}-${g[2]}-${g[3]} ${g[4]}:${g[5]}:${g[6]}"
        }
        return null
    }

    private fun formatSqlDate(ms: Long): String {
        return SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date(ms))
    }

    private fun prepareTags(raw: String): String {
        val cleaned = raw.replace(Regex("""[^\p{L}\p{N}_\s]"""), " ")
        return cleaned.split(Regex("\\s+"))
            .map { it.trim().lowercase(Locale.ROOT) }
            .filter { it.isNotEmpty() }
            .distinct()
            .joinToString(" ")
    }

    private fun scanMedia(paths: List<String>) {
        val arr = paths.filter { it.isNotBlank() }.distinct().toTypedArray()
        if (arr.isNotEmpty()) {
            MediaScannerConnection.scanFile(this, arr, null, null)
        }
    }

    private fun scaledText(s: String, scale: Float): CharSequence {
        if (s.isEmpty()) return s
        return SpannableString(s).apply {
            setSpan(RelativeSizeSpan(scale), 0, s.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
    }

    private fun formatProgress(done: Int, total: Int, origBytes: Long, finalBytes: Long): String {
        if (origBytes > 0) {
            val pct = kotlin.math.round((finalBytes.toDouble() / origBytes.toDouble()) * 100.0).toInt()
            return "$done/$total (${formatNotifySize(origBytes)} > ${formatNotifySize(finalBytes)} / $pct%)"
        }
        return "$done/$total"
    }

    private fun formatNotifySize(bytes: Long): String {
        val kb = 1024.0
        val mb = kb * 1024.0
        val gb = mb * 1024.0
        return when {
            bytes >= gb -> String.format(Locale.US, "%.1f ГБ", bytes / gb)
            bytes >= mb -> "${kotlin.math.round(bytes / mb).toInt()} МБ"
            bytes >= kb -> "${kotlin.math.round(bytes / kb).toInt()} КБ"
            else -> "$bytes Б"
        }
    }

    private fun pluralFiles(n: Int): String {
        val m10 = n % 10
        val m100 = n % 100
        return when {
            m10 == 1 && m100 != 11 -> "файл"
            m10 in 2..4 && (m100 < 10 || m100 >= 20) -> "файла"
            else -> "файлов"
        }
    }
}
