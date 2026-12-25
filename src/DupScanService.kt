package com.myeco.app

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Matrix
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
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

class DupScanService : Service() {

    companion object {
        const val ACTION_START = "com.myeco.app.ACTION_DUP_SCAN_START"
        const val ACTION_CANCEL = "com.myeco.app.ACTION_DUP_SCAN_CANCEL"

        const val NOTIFY_PROGRESS_ID = 48202
        const val NOTIFY_DONE_ID = 48203

        const val JOB_FILE = "/sdcard/MyEco/tmp/dup_scan_job.json"
        const val RESULT_FILE = "/sdcard/MyEco/tmp/dup_scan_result.json"
        const val DEFAULT_CACHE_DB = "/sdcard/MyEco/data/dup_cache.db"

        private const val WORKER_THREADS = 4
        private val SCAN_IMAGE_EXTS = setOf("jpg", "jpeg", "png", "webp", "bmp", "heic", "heif", "avif")

        @Volatile
        var isRunning = false
            private set

        @Volatile
        var listener: ((event: String, detail: JSONObject) -> Unit)? = null

        private val lastProgress = JSONObject()

        fun getStateJson(): JSONObject = JSONObject().apply {
            put("running", isRunning)
            synchronized(lastProgress) {
                if (lastProgress.length() > 0) {
                    put("progress", JSONObject(lastProgress.toString()))
                }
            }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var scanJob: Job? = null

    @Volatile
    private var cancelRequested = false
    private var wakeLock: PowerManager.WakeLock? = null
    private val dbManager = DbManager.shared

    private val cosTable: Array<DoubleArray> = Array(32) { x ->
        DoubleArray(9) { u ->
            cos(((2 * x + 1) * u * PI) / 64.0)
        }
    }

    private data class CandidateFile(
        val path: String,
        val name: String,
        val dir: String,
        val size: Long,
        val mtime: Long,
        val ext: String
    )

    private data class IndexedImage(
        val path: String,
        val name: String,
        val dir: String,
        val size: Long,
        val mtime: Long,
        val width: Int,
        val height: Int,
        val ext: String,
        val dateTaken: String,
        val dhash: Long,
        val phash: Long,
        val colorSig: IntArray
    )

    override fun onCreate() {
        super.onCreate()
        NotificationHelper.ensureChannel(
            this,
            NotificationHelper.PROGRESS_CHANNEL,
            "Фоновая обработка Vault",
            NotificationManager.IMPORTANCE_LOW,
            "Тихий прогресс сканирования и сжатия"
        )
        NotificationHelper.ensureChannel(this, NotificationHelper.DEFAULT_CHANNEL)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_CANCEL) {
            cancelRequested = true
            updateProgressNotification("Поиск дублей: отмена...", "Остановка сканирования", 0, 0, true)
            return START_NOT_STICKY
        }

        val initialNote = buildProgressNotification("Поиск дублей", "Подготовка списка файлов...", 0, 0, true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFY_PROGRESS_ID, initialNote, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIFY_PROGRESS_ID, initialNote)
        }

        if (scanJob?.isActive != true) {
            cancelRequested = false
            isRunning = true
            acquireWakeLock()
            emitState("Подготовка...", 0, 0)
            scanJob = scope.launch {
                try {
                    runScan()
                } catch (t: Throwable) {
                    writeErrorResult(t.message ?: t.javaClass.simpleName)
                } finally {
                    isRunning = false
                    synchronized(lastProgress) {
                        while (lastProgress.keys().hasNext()) {
                            lastProgress.remove(lastProgress.keys().next())
                        }
                    }
                    emitState("", 0, 0)
                    releaseWakeLock()
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        cancelRequested = true
        stopSelf()
    }

    override fun onDestroy() {
        cancelRequested = true
        isRunning = false
        releaseWakeLock()
        scope.cancel()
        super.onDestroy()
    }

    private fun acquireWakeLock() {
        try {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MyEco:DupScan")
                wakeLock?.setReferenceCounted(false)
            }
            if (wakeLock?.isHeld != true) wakeLock?.acquire(120 * 60 * 1000L)
        } catch (_: Throwable) {}
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Throwable) {}
    }

    private suspend fun runScan() {
        val jobFile = File(JOB_FILE)
        require(jobFile.exists()) { "Файл задания не найден: $JOB_FILE" }
        val job = JSONObject(jobFile.readText(Charsets.UTF_8))

        val dirsArr = job.optJSONArray("dirs") ?: JSONArray()
        val preset = job.optString("preset", "balance")
        val cacheDbPath = job.optString("cacheDbPath", DEFAULT_CACHE_DB).ifBlank { DEFAULT_CACHE_DB }
        val includeSubdirs = job.optBoolean("includeSubdirs", true)

        val scanDirs = ArrayList<Pair<String, Boolean>>()
        for (i in 0 until dirsArr.length()) {
            val item = dirsArr.get(i)
            if (item is JSONObject) {
                val p = item.optString("path", "").trim().trimEnd('/')
                val sub = item.optBoolean("includeSubdirs", includeSubdirs)
                if (p.isNotBlank()) scanDirs.add(p to sub)
            } else {
                val p = item.toString().trim().trimEnd('/')
                if (p.isNotBlank()) scanDirs.add(p to includeSubdirs)
            }
        }
        require(scanDirs.isNotEmpty()) { "Не выбраны папки для сканирования" }

        dbManager.ensureOpen("dup_cache", cacheDbPath)
        ensureCacheSchema()

        updateProgressNotification("Поиск дублей", "Поиск изображений в папках...", 0, 0, true)
        emitState("Поиск изображений в папках...", 0, 0)

        val seenPaths = HashSet<String>()
        val candidates = ArrayList<CandidateFile>()
        for ((rootPath, sub) in scanDirs) {
            if (cancelRequested) break
            val root = File(rootPath)
            if (!root.exists() || !root.isDirectory) continue
            collectImages(root, sub, 0, seenPaths, candidates)
        }

        if (cancelRequested) {
            writeResult(JSONObject().put("ok", false).put("canceled", true).put("groups", JSONArray()))
            return
        }

        val cachedRows = loadCacheMap()
        val indexed = ArrayList<IndexedImage>(candidates.size)
        val toHash = ArrayList<CandidateFile>()

        for (c in candidates) {
            val cached = cachedRows[c.path]
            if (cached != null && cached.optLong("size") == c.size && cached.optLong("mtime") == c.mtime) {
                val colorArr = parseColorSig(cached.optString("color_sig", ""))
                if (colorArr != null && cached.optInt("width", 0) > 0 && cached.optInt("height", 0) > 0) {
                    indexed.add(
                        IndexedImage(
                            path = c.path,
                            name = c.name,
                            dir = c.dir,
                            size = c.size,
                            mtime = c.mtime,
                            width = cached.getInt("width"),
                            height = cached.getInt("height"),
                            ext = c.ext,
                            dateTaken = cached.optString("date_taken", ""),
                            dhash = cached.getLong("dhash"),
                            phash = cached.getLong("phash"),
                            colorSig = colorArr
                        )
                    )
                    continue
                }
            }
            toHash.add(c)
        }

        val totalToHash = toHash.size
        val hashedCounter = AtomicInteger(0)
        val cachedHits = indexed.size

        if (totalToHash > 0) {
            val pool = Executors.newFixedThreadPool(WORKER_THREADS).asCoroutineDispatcher()
            try {
                val nextIdx = AtomicInteger(0)
                val doneCount = AtomicInteger(0)
                val batch = ArrayList<IndexedImage>(48)
                val batchLock = Any()
                val progressLock = Any()
                var lastReportedDir = ""

                val workerJobs = (0 until WORKER_THREADS).map {
                    scope.launch(pool) {
                        while (!cancelRequested) {
                            val idx = nextIdx.getAndIncrement()
                            if (idx >= totalToHash) break
                            val c = toHash[idx]

                            val item = computeImageHashes(c)
                            val curDone = doneCount.incrementAndGet()

                            var shouldReport = false
                            synchronized(progressLock) {
                                if (c.dir != lastReportedDir || curDone == 1 || curDone % 8 == 0 || curDone == totalToHash) {
                                    lastReportedDir = c.dir
                                    shouldReport = true
                                }
                            }
                            if (shouldReport) {
                                val title = "Индексация: $curDone/$totalToHash"
                                updateProgressNotification(title, c.dir, curDone, totalToHash, false)
                                emitState(c.dir, curDone, totalToHash)
                            }

                            if (item != null) {
                                var flushList: List<IndexedImage>? = null
                                synchronized(batchLock) {
                                    indexed.add(item)
                                    hashedCounter.incrementAndGet()
                                    batch.add(item)
                                    if (batch.size >= 40) {
                                        flushList = batch.toList()
                                        batch.clear()
                                    }
                                }
                                flushList?.let { upsertBatch(it) }
                            }
                        }
                    }
                }
                workerJobs.joinAll()

                val rem = synchronized(batchLock) {
                    val copy = batch.toList()
                    batch.clear()
                    copy
                }
                if (rem.isNotEmpty()) {
                    upsertBatch(rem)
                }
            } finally {
                pool.close()
            }
        }

        val hashedCount = hashedCounter.get()

        if (cancelRequested) {
            writeResult(
                JSONObject()
                    .put("ok", false)
                    .put("canceled", true)
                    .put("scannedCount", indexed.size)
                    .put("groups", JSONArray())
            )
            return
        }

        updateProgressNotification("Поиск дублей", "Сравнение ${indexed.size} фото...", totalToHash, totalToHash.coerceAtLeast(1), true)
        emitState("Сравнение ${indexed.size} фото...", indexed.size, indexed.size)

        val ignoredMap = loadIgnoredPairsMap()
        val groups = clusterImages(indexed, preset, ignoredMap)

        val resultJson = JSONObject()
            .put("ok", true)
            .put("canceled", false)
            .put("preset", preset)
            .put("scannedCount", indexed.size)
            .put("newlyIndexed", hashedCount)
            .put("fromCache", cachedHits)
            .put("groupCount", groups.length())
            .put("finishedAt", System.currentTimeMillis())
            .put("groups", groups)

        writeResult(resultJson)

        val doneText = if (groups.length() > 0) {
            "Проверено ${indexed.size} фото · найдено групп: ${groups.length()}"
        } else {
            "Проверено ${indexed.size} фото · дублей не найдено"
        }
        NotificationHelper.showBasic(
            context = this,
            id = NOTIFY_DONE_ID,
            channelId = NotificationHelper.PROGRESS_CHANNEL,
            title = scaledText("Поиск дублей завершён", 0.88f),
            text = scaledText(doneText, 0.88f),
            ongoing = false,
            autoCancel = true,
            onlyAlertOnce = false
        )
    }

    private fun collectImages(
        dir: File,
        includeSubdirs: Boolean,
        depth: Int,
        seen: HashSet<String>,
        out: ArrayList<CandidateFile>
    ) {
        if (cancelRequested || depth > 14) return
        val list = dir.listFiles() ?: return
        val files = ArrayList<File>()
        val subdirs = ArrayList<File>()
        for (f in list) {
            if (f.name.startsWith(".")) continue
            if (f.isDirectory) {
                if (includeSubdirs && !f.name.endsWith("_files")) subdirs.add(f)
            } else if (f.isFile) {
                files.add(f)
            }
        }
        files.sortBy { it.name.lowercase(Locale.US) }
        subdirs.sortBy { it.name.lowercase(Locale.US) }

        for (f in files) {
            if (cancelRequested) return
            val ext = f.name.substringAfterLast('.', "").lowercase(Locale.US)
            if (SCAN_IMAGE_EXTS.contains(ext)) {
                val abs = f.absolutePath
                if (seen.add(abs)) {
                    out.add(
                        CandidateFile(
                            path = abs,
                            name = f.name,
                            dir = dir.absolutePath,
                            size = f.length(),
                            mtime = f.lastModified(),
                            ext = ext
                        )
                    )
                }
            }
        }
        for (sub in subdirs) {
            if (cancelRequested) return
            collectImages(sub, true, depth + 1, seen, out)
        }
    }

    private suspend fun ensureCacheSchema() {
        dbManager.execute(
            "dup_cache",
            """
            CREATE TABLE IF NOT EXISTS media_hashes (
                path TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                dir TEXT NOT NULL,
                size INTEGER NOT NULL,
                mtime INTEGER NOT NULL,
                width INTEGER NOT NULL DEFAULT 0,
                height INTEGER NOT NULL DEFAULT 0,
                ext TEXT NOT NULL DEFAULT '',
                date_taken TEXT NOT NULL DEFAULT '',
                dhash INTEGER NOT NULL,
                phash INTEGER NOT NULL,
                color_sig TEXT NOT NULL,
                deleted_at TEXT NOT NULL DEFAULT '',
                deleted_to TEXT NOT NULL DEFAULT '',
                duplicate_of TEXT NOT NULL DEFAULT ''
            );
            """.trimIndent(),
            null
        )
        dbManager.execute(
            "dup_cache",
            "CREATE INDEX IF NOT EXISTS idx_media_hashes_dir ON media_hashes(dir);",
            null
        )
        dbManager.execute(
            "dup_cache",
            """
            CREATE TABLE IF NOT EXISTS ignored_pairs (
                path_a TEXT NOT NULL,
                path_b TEXT NOT NULL,
                sig_a TEXT NOT NULL DEFAULT '',
                sig_b TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (path_a, path_b)
            );
            """.trimIndent(),
            null
        )
    }

    private suspend fun loadIgnoredPairsMap(): HashMap<String, Pair<String, String>> {
        val map = HashMap<String, Pair<String, String>>()
        val rows = dbManager.query(
            "dup_cache",
            "SELECT path_a, path_b, sig_a, sig_b FROM ignored_pairs",
            null
        )
        for (i in 0 until rows.length()) {
            val r = rows.getJSONObject(i)
            val pa = r.getString("path_a")
            val pb = r.getString("path_b")
            map["$pa\n$pb"] = r.optString("sig_a", "") to r.optString("sig_b", "")
        }
        return map
    }

    private suspend fun loadCacheMap(): HashMap<String, JSONObject> {
        val map = HashMap<String, JSONObject>()
        val rows = dbManager.query(
            "dup_cache",
            "SELECT path, size, mtime, width, height, date_taken, dhash, phash, color_sig, deleted_at FROM media_hashes",
            null
        )
        for (i in 0 until rows.length()) {
            val r = rows.getJSONObject(i)
            map[r.getString("path")] = r
        }
        return map
    }

    private suspend fun upsertBatch(batch: List<IndexedImage>) {
        val stmts = JSONArray()
        val sql = """
            INSERT INTO media_hashes (path, name, dir, size, mtime, width, height, ext, date_taken, dhash, phash, color_sig, deleted_at, deleted_to, duplicate_of)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '')
            ON CONFLICT(path) DO UPDATE SET
                name = excluded.name,
                dir = excluded.dir,
                size = excluded.size,
                mtime = excluded.mtime,
                width = excluded.width,
                height = excluded.height,
                ext = excluded.ext,
                date_taken = excluded.date_taken,
                dhash = excluded.dhash,
                phash = excluded.phash,
                color_sig = excluded.color_sig,
                deleted_at = '',
                deleted_to = '',
                duplicate_of = '';
        """.trimIndent()

        for (item in batch) {
            val params = JSONArray()
                .put(item.path)
                .put(item.name)
                .put(item.dir)
                .put(item.size)
                .put(item.mtime)
                .put(item.width)
                .put(item.height)
                .put(item.ext)
                .put(item.dateTaken)
                .put(item.dhash)
                .put(item.phash)
                .put(item.colorSig.joinToString(","))
            stmts.put(JSONObject().put("sql", sql).put("params", params))
        }
        dbManager.transaction("dup_cache", stmts)
    }

    private fun computeImageHashes(c: CandidateFile): IndexedImage? {
        var bmp32: Bitmap? = null
        return try {
            var origW = 0
            var origH = 0
            var dateFromExif: String? = null
            val file = File(c.path)
            val isJpeg = c.ext == "jpg" || c.ext == "jpeg"

            if (isJpeg) {
                val decoded = decodeJpegFast32(file)
                if (decoded != null) {
                    bmp32 = decoded.bmp32
                    origW = decoded.origW
                    origH = decoded.origH
                    dateFromExif = decoded.exifDate
                }
            }

            if (bmp32 == null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    val src = ImageDecoder.createSource(file)
                    bmp32 = ImageDecoder.decodeBitmap(src) { decoder, info, _ ->
                        origW = info.size.width
                        origH = info.size.height
                        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                        decoder.setTargetSize(32, 32)
                    }
                } else {
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeFile(c.path, bounds)
                    origW = bounds.outWidth
                    origH = bounds.outHeight
                    if (origW <= 0 || origH <= 0) return null
                    var sample = 1
                    while (min(origW, origH) / (sample * 2) >= 64) sample *= 2
                    val opts = BitmapFactory.Options().apply {
                        inSampleSize = sample
                        inPreferredConfig = Bitmap.Config.ARGB_8888
                    }
                    val raw = BitmapFactory.decodeFile(c.path, opts) ?: return null
                    bmp32 = Bitmap.createScaledBitmap(raw, 32, 32, true)
                    if (bmp32 !== raw) raw.recycle()
                }
            }

            if (origW <= 0 || origH <= 0 || bmp32 == null) return null
            if (bmp32.config != Bitmap.Config.ARGB_8888) {
                val copy = bmp32.copy(Bitmap.Config.ARGB_8888, false)
                bmp32.recycle()
                bmp32 = copy
            }
            val safeBmp = bmp32 ?: return null

            val pixels = IntArray(32 * 32)
            safeBmp.getPixels(pixels, 0, 32, 0, 0, 32, 32)

            val lum = DoubleArray(32 * 32)
            for (i in 0 until 1024) {
                val p = pixels[i]
                lum[i] = 0.299 * Color.red(p) + 0.587 * Color.green(p) + 0.114 * Color.blue(p)
            }

            val dhash = calcDHashFromLum32(lum)
            val phash = calcPHashFromLum32(lum)
            val colorSig = calcColorSigFromPixels32(pixels)

            val dateTaken = parseDateFromFilename(c.name)
                ?: dateFromExif
                ?: readDateTakenFromExif(file, c.mtime)

            IndexedImage(
                path = c.path,
                name = c.name,
                dir = c.dir,
                size = c.size,
                mtime = c.mtime,
                width = origW,
                height = origH,
                ext = c.ext,
                dateTaken = dateTaken,
                dhash = dhash,
                phash = phash,
                colorSig = colorSig
            )
        } catch (_: Throwable) {
            null
        } finally {
            try { bmp32?.recycle() } catch (_: Throwable) {}
        }
    }

    private data class JpegFastResult(val bmp32: Bitmap, val origW: Int, val origH: Int, val exifDate: String?)

    private fun decodeJpegFast32(file: File): JpegFastResult? {
        var rawBmp: Bitmap? = null
        var scaled: Bitmap? = null
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.absolutePath, bounds)
            val rawW = bounds.outWidth
            val rawH = bounds.outHeight
            if (rawW <= 0 || rawH <= 0) return null

            var sample = 1
            while (min(rawW, rawH) / (sample * 2) >= 64) {
                sample *= 2
            }
            val opts = BitmapFactory.Options().apply {
                inSampleSize = sample
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }
            rawBmp = BitmapFactory.decodeFile(file.absolutePath, opts) ?: return null
            scaled = if (rawBmp.width == 32 && rawBmp.height == 32) {
                rawBmp
            } else {
                Bitmap.createScaledBitmap(rawBmp, 32, 32, true)
            }
            if (scaled !== rawBmp) {
                rawBmp.recycle()
                rawBmp = null
            }

            var orientation = ExifInterface.ORIENTATION_NORMAL
            var exifDate: String? = null
            try {
                val exif = ExifInterface(file.absolutePath)
                orientation = exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
                val rawDate = exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL)
                    ?: exif.getAttribute(ExifInterface.TAG_DATETIME)
                exifDate = parseExifDateStr(rawDate)
            } catch (_: Throwable) {}

            val oriented = applyExifOrientation(scaled!!, orientation)
            scaled = null
            val swap = orientation == ExifInterface.ORIENTATION_TRANSPOSE ||
                orientation == ExifInterface.ORIENTATION_ROTATE_90 ||
                orientation == ExifInterface.ORIENTATION_TRANSVERSE ||
                orientation == ExifInterface.ORIENTATION_ROTATE_270

            JpegFastResult(
                bmp32 = oriented,
                origW = if (swap) rawH else rawW,
                origH = if (swap) rawW else rawH,
                exifDate = exifDate
            )
        } catch (_: Throwable) {
            try { rawBmp?.recycle() } catch (_: Throwable) {}
            try { scaled?.recycle() } catch (_: Throwable) {}
            null
        }
    }

    private fun applyExifOrientation(bmp: Bitmap, orientation: Int): Bitmap {
        val m = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> m.setScale(-1f, 1f)
            ExifInterface.ORIENTATION_ROTATE_180 -> m.setRotate(180f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> m.setScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> {
                m.setRotate(90f)
                m.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_ROTATE_90 -> m.setRotate(90f)
            ExifInterface.ORIENTATION_TRANSVERSE -> {
                m.setRotate(-90f)
                m.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_ROTATE_270 -> m.setRotate(270f)
            else -> return bmp
        }
        val rotated = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, m, true)
        if (rotated !== bmp) bmp.recycle()
        return rotated
    }

    private fun calcDHashFromLum32(lum: DoubleArray): Long {
        val grid = DoubleArray(9 * 8)
        for (gy in 0 until 8) {
            val yStart = gy * 4
            val yEnd = yStart + 4
            for (gx in 0 until 9) {
                val xStart = (gx * 32) / 9
                val xEnd = ((gx + 1) * 32) / 9
                var sum = 0.0
                var cnt = 0
                for (y in yStart until yEnd) {
                    val rowOff = y * 32
                    for (x in xStart until xEnd) {
                        sum += lum[rowOff + x]
                        cnt++
                    }
                }
                grid[gy * 9 + gx] = if (cnt > 0) sum / cnt else 0.0
            }
        }

        var hash = 0L
        var bit = 0
        for (y in 0 until 8) {
            val rowOff = y * 9
            for (x in 0 until 8) {
                if (grid[rowOff + x] > grid[rowOff + x + 1]) {
                    hash = hash or (1L shl bit)
                }
                bit++
            }
        }
        return hash
    }

    private fun calcPHashFromLum32(lum: DoubleArray): Long {
        val temp = Array(32) { DoubleArray(9) }
        for (y in 0 until 32) {
            val rowOff = y * 32
            for (u in 1..8) {
                var sum = 0.0
                for (x in 0 until 32) {
                    sum += lum[rowOff + x] * cosTable[x][u]
                }
                temp[y][u] = sum
            }
        }

        val vals = DoubleArray(64)
        var k = 0
        for (v in 1..8) {
            for (u in 1..8) {
                var sum = 0.0
                for (y in 0 until 32) {
                    sum += temp[y][u] * cosTable[y][v]
                }
                vals[k++] = sum
            }
        }

        val sorted = vals.clone()
        sorted.sort()
        val median = (sorted[31] + sorted[32]) * 0.5

        var hash = 0L
        for (i in 0 until 64) {
            if (vals[i] > median) {
                hash = hash or (1L shl i)
            }
        }
        return hash
    }

    private fun calcColorSigFromPixels32(pixels: IntArray): IntArray {
        val bounds = intArrayOf(0, 11, 21, 32)
        val out = IntArray(27)
        var idx = 0
        for (by in 0 until 3) {
            for (bx in 0 until 3) {
                var rSum = 0
                var gSum = 0
                var bSum = 0
                var cnt = 0
                for (y in bounds[by] until bounds[by + 1]) {
                    val rowOff = y * 32
                    for (x in bounds[bx] until bounds[bx + 1]) {
                        val p = pixels[rowOff + x]
                        rSum += Color.red(p)
                        gSum += Color.green(p)
                        bSum += Color.blue(p)
                        cnt++
                    }
                }
                out[idx++] = rSum / cnt
                out[idx++] = gSum / cnt
                out[idx++] = bSum / cnt
            }
        }
        return out
    }

    private fun parseColorSig(raw: String): IntArray? {
        if (raw.isBlank()) return null
        val parts = raw.split(',')
        if (parts.size != 27) return null
        val arr = IntArray(27)
        for (i in 0 until 27) {
            arr[i] = parts[i].toIntOrNull() ?: return null
        }
        return arr
    }

    private fun parseDateFromFilename(name: String): String? {
        val m1 = Regex("""(?:IMG|PANO|VID|MVIMG|PXL)_?(20\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})""", RegexOption.IGNORE_CASE).find(name)
        if (m1 != null) {
            val g = m1.groupValues
            return "${g[1]}-${g[2]}-${g[3]} ${g[4]}:${g[5]}:${g[6]}"
        }
        val m2 = Regex("""Screenshot_(20\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})""", RegexOption.IGNORE_CASE).find(name)
        if (m2 != null) {
            val g = m2.groupValues
            return "${g[1]}-${g[2]}-${g[3]} ${g[4]}:${g[5]}:${g[6]}"
        }
        val m3 = Regex("""^(20\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})""").find(name)
        if (m3 != null) {
            val g = m3.groupValues
            return "${g[1]}-${g[2]}-${g[3]} ${g[4]}:${g[5]}:${g[6]}"
        }
        return null
    }

    private fun parseExifDateStr(raw: String?): String? {
        val s = raw?.trim().orEmpty()
        if (s.isEmpty()) return null
        val m = Regex("""^(\d{4})[:\-](\d{2})[:\-](\d{2})[T\s]+(\d{2}):(\d{2}):(\d{2})""").find(s) ?: return null
        val g = m.groupValues
        return "${g[1]}-${g[2]}-${g[3]} ${g[4]}:${g[5]}:${g[6]}"
    }

    private fun readDateTakenFromExif(file: File, mtime: Long): String {
        try {
            val exif = ExifInterface(file.absolutePath)
            val raw = exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL)
                ?: exif.getAttribute(ExifInterface.TAG_DATETIME)
            parseExifDateStr(raw)?.let { return it }
        } catch (_: Throwable) {}
        return SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date(mtime))
    }

    private fun clusterImages(items: List<IndexedImage>, preset: String, ignoredMap: Map<String, Pair<String, String>>): JSONArray {
        val n = items.size
        if (n < 2) return JSONArray()

        val (maxD, maxP, maxColor, maxAspectRatio) = when (preset) {
            "strict" -> Quad(4, 4, 22, 1.15)
            "soft" -> Quad(11, 12, 42, 1.40)
            else -> Quad(7, 8, 30, 1.25)
        }

        val dArr = LongArray(n) { items[it].dhash }
        val pArr = LongArray(n) { items[it].phash }
        val aspArr = DoubleArray(n) { items[it].width.toDouble() / items[it].height.coerceAtLeast(1).toDouble() }
        val parent = IntArray(n) { it }
        val bestPairDist = IntArray(n) { 128 }

        fun find(x: Int): Int {
            var cur = x
            while (parent[cur] != cur) {
                parent[cur] = parent[parent[cur]]
                cur = parent[cur]
            }
            return cur
        }

        fun union(a: Int, b: Int, distSum: Int) {
            val ra = find(a)
            val rb = find(b)
            if (ra != rb) {
                val mergedMin = min(min(bestPairDist[ra], bestPairDist[rb]), distSum)
                if (ra < rb) {
                    parent[rb] = ra
                    bestPairDist[ra] = mergedMin
                } else {
                    parent[ra] = rb
                    bestPairDist[rb] = mergedMin
                }
            } else {
                bestPairDist[ra] = min(bestPairDist[ra], distSum)
            }
        }

        for (i in 0 until n) {
            if (cancelRequested) break
            val di = dArr[i]
            val pi = pArr[i]
            val ai = aspArr[i]
            val ci = items[i].colorSig

            for (j in i + 1 until n) {
                val dDist = java.lang.Long.bitCount(di xor dArr[j])
                if (dDist > maxD) continue

                val pDist = java.lang.Long.bitCount(pi xor pArr[j])
                if (pDist > maxP) continue

                val aj = aspArr[j]
                val ratio = if (ai >= aj) ai / aj else aj / ai
                if (ratio > maxAspectRatio) continue

                val cj = items[j].colorSig
                var cDiffSum = 0
                for (k in 0 until 27) {
                    cDiffSum += abs(ci[k] - cj[k])
                }
                if (cDiffSum / 27 > maxColor) continue

                val itemI = items[i]
                val itemJ = items[j]
                val first = if (itemI.path <= itemJ.path) itemI else itemJ
                val second = if (itemI.path <= itemJ.path) itemJ else itemI
                val ign = ignoredMap["${first.path}\n${second.path}"]
                if (ign != null) {
                    val sigA = "${first.size}_${first.mtime}"
                    val sigB = "${second.size}_${second.mtime}"
                    if ((ign.first.isEmpty() || ign.first == sigA) && (ign.second.isEmpty() || ign.second == sigB)) {
                        continue
                    }
                }

                union(i, j, dDist + pDist)
            }
        }

        val clusters = HashMap<Int, ArrayList<Int>>()
        for (i in 0 until n) {
            val r = find(i)
            clusters.getOrPut(r) { ArrayList() }.add(i)
        }

        data class GroupWrapper(val indices: List<Int>, val similarity: Int, val totalBytes: Long)

        val validGroups = ArrayList<GroupWrapper>()
        for ((rootIdx, idxs) in clusters) {
            if (idxs.size < 2) continue
            val minD = bestPairDist[rootIdx].coerceIn(0, 128)
            val sim = round((1.0 - minD.toDouble() / 128.0) * 100.0).toInt().coerceIn(50, 100)
            val sortedIdxs = idxs.sortedWith(
                compareByDescending<Int> { items[it].width.toLong() * items[it].height.toLong() }
                    .thenByDescending { items[it].size }
                    .thenBy { items[it].name }
            )
            val totalB = sortedIdxs.sumOf { items[it].size }
            validGroups.add(GroupWrapper(sortedIdxs, sim, totalB))
        }

        validGroups.sortWith(
            compareByDescending<GroupWrapper> { it.similarity }
                .thenByDescending { it.totalBytes }
        )

        val out = JSONArray()
        for ((gIdx, gw) in validGroups.withIndex()) {
            val itemsArr = JSONArray()
            for (idx in gw.indices) {
                val it = items[idx]
                itemsArr.put(
                    JSONObject()
                        .put("path", it.path)
                        .put("name", it.name)
                        .put("dir", it.dir)
                        .put("size", it.size)
                        .put("mtime", it.mtime)
                        .put("width", it.width)
                        .put("height", it.height)
                        .put("ext", it.ext)
                        .put("dateTaken", it.dateTaken)
                )
            }
            out.put(
                JSONObject()
                    .put("id", gIdx + 1)
                    .put("similarity", gw.similarity)
                    .put("items", itemsArr)
            )
        }
        return out
    }

    private data class Quad(val maxD: Int, val maxP: Int, val maxColor: Int, val maxAspect: Double)

    private fun writeResult(json: JSONObject) {
        val f = File(RESULT_FILE)
        f.parentFile?.mkdirs()
        val tmp = File(f.parentFile, f.name + ".tmp")
        tmp.writeText(json.toString(), Charsets.UTF_8)
        tmp.renameTo(f)
        listener?.invoke("dup:scan-finished", json)
    }

    private fun writeErrorResult(msg: String) {
        val json = JSONObject()
            .put("ok", false)
            .put("error", msg)
            .put("groups", JSONArray())
        try {
            writeResult(json)
        } catch (_: Throwable) {}
    }

    private fun emitState(currentDir: String, done: Int, total: Int) {
        val detail = JSONObject()
            .put("running", isRunning)
            .put("currentDir", currentDir)
            .put("done", done)
            .put("total", total)
        synchronized(lastProgress) {
            lastProgress.put("running", isRunning)
            lastProgress.put("currentDir", currentDir)
            lastProgress.put("done", done)
            lastProgress.put("total", total)
        }
        listener?.invoke("dup:state", detail)
    }

    private fun scaledText(s: String, scale: Float): CharSequence {
        if (s.isEmpty()) return s
        return SpannableString(s).apply {
            setSpan(RelativeSizeSpan(scale), 0, s.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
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
        val openPi = PendingIntent.getActivity(this, 20, openIntent, piFlags)

        val cancelIntent = Intent(this, DupScanService::class.java).apply {
            action = ACTION_CANCEL
        }
        val cancelPi = PendingIntent.getService(this, 21, cancelIntent, piFlags)

        return NotificationCompat.Builder(this, NotificationHelper.PROGRESS_CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(scaledText(title, 0.86f))
            .setContentText(scaledText(text, 0.84f))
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
}
