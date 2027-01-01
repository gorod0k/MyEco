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
import android.util.Base64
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
        val failedCounter = AtomicInteger(0)
        val failedSamples = ArrayList<String>()
        val failLock = Any()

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
                            } else {
                                failedCounter.incrementAndGet()
                                synchronized(failLock) { if (failedSamples.size < 30) failedSamples.add(c.path) }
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
        val groups = if (preset == "pano") {
            val panoItems = indexed.filter { isPanoramaItem(it) }
            val panoMap = loadPanoSigsMap()
            val needPano = panoItems.filter { val ps = panoMap[it.path]; ps == null || ps.size != it.size || ps.mtime != it.mtime }
            if (needPano.isNotEmpty()) {
                val pb = ArrayList<PanoSig>(32)
                for ((pi, pit) in needPano.withIndex()) {
                    if (cancelRequested) break
                    if (pi == 0 || pi % 4 == 0 || pi + 1 == needPano.size) { updateProgressNotification("Анализ панорам: ${pi + 1}/${needPano.size}", pit.dir, pi + 1, needPano.size, false); emitState(pit.dir, pi + 1, needPano.size) }
                    val ps = computePanoSig(pit)
                    if (ps != null) { panoMap[pit.path] = ps; pb.add(ps); if (pb.size >= 32) { upsertPanoSigsBatch(pb.toList()); pb.clear() } }
                    else { failedCounter.incrementAndGet(); synchronized(failLock) { if (failedSamples.size < 30) failedSamples.add("${pit.path} (pano)") } }
                }
                if (pb.isNotEmpty()) upsertPanoSigsBatch(pb)
            }
            clusterPanoramas(panoItems, panoMap, ignoredMap)
        } else clusterImages(indexed, preset, ignoredMap)

        val failedCount = failedCounter.get()
        val failedArr = JSONArray()
        synchronized(failLock) { failedSamples.forEach { failedArr.put(it) } }
        val resultJson = JSONObject()
            .put("ok", true)
            .put("canceled", false)
            .put("preset", preset)
            .put("scannedCount", indexed.size)
            .put("newlyIndexed", hashedCount)
            .put("fromCache", cachedHits)
            .put("groupCount", groups.length())
            .put("failedCount", failedCount)
            .put("failedSamples", failedArr)
            .put("finishedAt", System.currentTimeMillis())
            .put("groups", groups)

        writeResult(resultJson)

        val failSuffix = if (failedCount > 0) " · не прочитано: $failedCount" else ""
        val doneText = if (groups.length() > 0) {
            "Проверено ${indexed.size} фото · найдено групп: ${groups.length()}$failSuffix"
        } else {
            "Проверено ${indexed.size} фото · дублей не найдено$failSuffix"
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
            "CREATE TABLE IF NOT EXISTS pano_sigs (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL, strip_w INTEGER NOT NULL, strip_h INTEGER NOT NULL, luma_strip TEXT NOT NULL, color_hist TEXT NOT NULL, is_vertical INTEGER NOT NULL DEFAULT 0);",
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

    private data class PanoSig(
        val path: String, val size: Long, val mtime: Long,
        val stripW: Int, val stripH: Int, val luma: ByteArray,
        val hist: IntArray, val isVertical: Boolean
    )

    private suspend fun loadPanoSigsMap(): HashMap<String, PanoSig> {
        val map = HashMap<String, PanoSig>()
        val rows = dbManager.query("dup_cache", "SELECT path, size, mtime, strip_w, strip_h, luma_strip, color_hist, is_vertical FROM pano_sigs", null)
        for (i in 0 until rows.length()) {
            val r = rows.getJSONObject(i)
            val luma = try { Base64.decode(r.getString("luma_strip"), Base64.NO_WRAP) } catch (_: Throwable) { continue }
            val hParts = r.optString("color_hist", "").split(',')
            if (hParts.size != 16) continue
            val hist = IntArray(16) { hParts[it].toIntOrNull() ?: 0 }
            val sw = r.getInt("strip_w")
            val sh = r.getInt("strip_h")
            if (luma.size != sw * sh) continue
            val path = r.getString("path")
            map[path] = PanoSig(path, r.getLong("size"), r.getLong("mtime"), sw, sh, luma, hist, r.optInt("is_vertical", 0) != 0)
        }
        return map
    }

    private suspend fun upsertPanoSigsBatch(batch: List<PanoSig>) {
        val stmts = JSONArray()
        val sql = "INSERT INTO pano_sigs (path, size, mtime, strip_w, strip_h, luma_strip, color_hist, is_vertical) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET size=excluded.size, mtime=excluded.mtime, strip_w=excluded.strip_w, strip_h=excluded.strip_h, luma_strip=excluded.luma_strip, color_hist=excluded.color_hist, is_vertical=excluded.is_vertical;"
        for (p in batch) {
            val b64 = Base64.encodeToString(p.luma, Base64.NO_WRAP)
            stmts.put(JSONObject().put("sql", sql).put("params", JSONArray().put(p.path).put(p.size).put(p.mtime).put(p.stripW).put(p.stripH).put(b64).put(p.hist.joinToString(",")).put(if (p.isVertical) 1 else 0)))
        }
        dbManager.transaction("dup_cache", stmts)
    }

    private fun isPanoramaItem(it: IndexedImage): Boolean {
        if (it.width <= 0 || it.height <= 0) return false
        val a = max(it.width, it.height).toDouble() / min(it.width, it.height).toDouble()
        return a >= 1.8
    }

    private fun computePanoSig(it: IndexedImage): PanoSig? {
        var bmp: Bitmap? = null
        return try {
            val isVert = it.height > it.width
            val aspect = max(it.width, it.height).toDouble() / min(it.width, it.height).coerceAtLeast(1).toDouble()
            val stripH = 24
            val stripW = round(stripH * aspect).toInt().coerceIn(44, 192)
            val reqW = if (isVert) stripH else stripW
            val reqH = if (isVert) stripW else stripH
            val file = File(it.path)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                bmp = try {
                    ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { dec, _, _ ->
                        dec.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                        dec.setTargetSize(reqW, reqH)
                    }
                } catch (_: Throwable) { null }
            }
            if (bmp == null) {
                val b = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(it.path, b)
                if (b.outWidth <= 0 || b.outHeight <= 0) return null
                var sm = 1
                while (max(b.outWidth, b.outHeight) / (sm * 2) >= max(reqW, reqH) * 2) sm *= 2
                val raw = BitmapFactory.decodeFile(it.path, BitmapFactory.Options().apply { inSampleSize = sm; inPreferredConfig = Bitmap.Config.ARGB_8888 }) ?: return null
                val sc = Bitmap.createScaledBitmap(raw, reqW, reqH, true)
                if (sc !== raw) raw.recycle()
                val ori = try { ExifInterface(it.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL) } catch (_: Throwable) { ExifInterface.ORIENTATION_NORMAL }
                bmp = applyExifOrientation(sc, ori)
            }
            val cur = bmp ?: return null
            if (cur.config != Bitmap.Config.ARGB_8888) { val cp = cur.copy(Bitmap.Config.ARGB_8888, false); cur.recycle(); bmp = cp }
            var hBmp = bmp ?: return null
            if (hBmp.height > hBmp.width) { val m = Matrix().apply { setRotate(90f) }; val rot = Bitmap.createBitmap(hBmp, 0, 0, hBmp.width, hBmp.height, m, true); if (rot !== hBmp) hBmp.recycle(); hBmp = rot; bmp = rot }
            if (hBmp.width != stripW || hBmp.height != stripH) { val rs = Bitmap.createScaledBitmap(hBmp, stripW, stripH, true); if (rs !== hBmp) hBmp.recycle(); hBmp = rs; bmp = rs }
            val px = IntArray(stripW * stripH)
            hBmp.getPixels(px, 0, stripW, 0, 0, stripW, stripH)
            val luma = ByteArray(px.size)
            val hueD = DoubleArray(12); val satD = DoubleArray(4); val hsv = FloatArray(3)
            for (k in px.indices) {
                val c = px[k]
                luma[k] = round(0.299 * Color.red(c) + 0.587 * Color.green(c) + 0.114 * Color.blue(c)).toInt().coerceIn(0, 255).toByte()
                Color.colorToHSV(c, hsv)
                satD[(hsv[1] * 4f).toInt().coerceIn(0, 3)] += 1.0
                if (hsv[1] >= 0.12f) hueD[((hsv[0] / 30f).toInt()) % 12] += hsv[1].toDouble()
            }
            val hueSum = hueD.sum(); val satSum = satD.sum()
            val hist = IntArray(16)
            for (k in 0 until 12) hist[k] = if (hueSum > 0.0) round((hueD[k] / hueSum) * 1000.0).toInt() else 0
            for (k in 0 until 4) hist[12 + k] = if (satSum > 0.0) round((satD[k] / satSum) * 1000.0).toInt() else 0
            PanoSig(it.path, it.size, it.mtime, stripW, stripH, luma, hist, isVert)
        } catch (_: Throwable) { null } finally { try { bmp?.recycle() } catch (_: Throwable) {} }
    }

    private fun histSim(a: IntArray, b: IntArray): Double {
        var hI = 0; var sI = 0; var hS = 0; var sS = 0
        for (k in 0 until 12) { hI += min(a[k], b[k]); hS += a[k] }
        for (k in 12 until 16) { sI += min(a[k], b[k]); sS += a[k] }
        val satSim = sI / 1000.0
        return if (hS < 100) satSim else (hI / 1000.0) * 0.65 + satSim * 0.35
    }

    private fun slidingZncc(a: PanoSig, b: PanoSig): Double {
        val small = if (a.stripW <= b.stripW) a else b
        val large = if (a.stripW <= b.stripW) b else a
        val h = 24; val th = 20; val twBase = max(24, (small.stripW * 0.70).toInt())
        if (twBase > large.stripW) return 0.0
        val tx0 = (small.stripW - twBase) / 2
        val scales = doubleArrayOf(1.0, 0.88, 1.12)
        var best = -1.0
        for (sc in scales) {
            val tw = round(twBase * sc).toInt().coerceIn(22, min(large.stripW, 180))
            val n = tw * th
            val tpl = DoubleArray(n)
            var sumT = 0.0; var sumTT = 0.0
            for (y in 0 until th) {
                val sy = y + 2
                for (x in 0 until tw) {
                    val sx = (tx0 + (x / sc).toInt()).coerceIn(0, small.stripW - 1)
                    val v = (small.luma[sy * small.stripW + sx].toInt() and 0xFF).toDouble()
                    tpl[y * tw + x] = v; sumT += v; sumTT += v * v
                }
            }
            val meanT = sumT / n; val varT = (sumTT / n) - meanT * meanT
            if (varT < 12.0) continue
            val stdT = kotlin.math.sqrt(varT)
            val maxOx = large.stripW - tw
            for (dy in -1..1) {
                var ox = 0
                while (ox <= maxOx) {
                    var sumL = 0.0; var sumLL = 0.0; var sumLT = 0.0
                    for (y in 0 until th) {
                        val lyOff = (y + 2 + dy) * large.stripW + ox
                        val tyOff = y * tw
                        for (x in 0 until tw) {
                            val lv = (large.luma[lyOff + x].toInt() and 0xFF).toDouble()
                            sumL += lv; sumLL += lv * lv; sumLT += lv * tpl[tyOff + x]
                        }
                    }
                    val meanL = sumL / n; val varL = (sumLL / n) - meanL * meanL
                    if (varL >= 12.0) {
                        val r = ((sumLT / n) - meanT * meanL) / (stdT * kotlin.math.sqrt(varL))
                        if (r > best) best = r
                    }
                    ox += 2
                }
            }
        }
        return best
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

    private fun clusterPanoramas(items: List<IndexedImage>, panoMap: Map<String, PanoSig>, ignoredMap: Map<String, Pair<String, String>>): JSONArray {
        val n = items.size; if (n < 2) return JSONArray()
        val parent = IntArray(n) { it }; val bestSim = DoubleArray(n) { 0.0 }
        fun find(x: Int): Int { var c = x; while (parent[c] != c) { parent[c] = parent[parent[c]]; c = parent[c] }; return c }
        fun union(a: Int, b: Int, sim: Double) { val ra = find(a); val rb = find(b); if (ra != rb) { val m = max(max(bestSim[ra], bestSim[rb]), sim); if (ra < rb) { parent[rb] = ra; bestSim[ra] = m } else { parent[ra] = rb; bestSim[rb] = m } } else { bestSim[ra] = max(bestSim[ra], sim) } }
        for (i in 0 until n) {
            if (cancelRequested) break
            val ii = items[i]; val si = panoMap[ii.path]
            for (j in i + 1 until n) {
                val ij = items[j]
                val first = if (ii.path <= ij.path) ii else ij; val second = if (ii.path <= ij.path) ij else ii
                val ign = ignoredMap["${first.path}\n${second.path}"]
                if (ign != null && (ign.first.isEmpty() || ign.first == "${first.size}_${first.mtime}") && (ign.second.isEmpty() || ign.second == "${second.size}_${second.mtime}")) continue
                val dDist = java.lang.Long.bitCount(ii.dhash xor ij.dhash)
                val pDist = java.lang.Long.bitCount(ii.phash xor ij.phash)
                val ai = ii.width.toDouble() / ii.height.coerceAtLeast(1); val aj = ij.width.toDouble() / ij.height.coerceAtLeast(1)
                val ratio = if (ai >= aj) ai / aj else aj / ai
                var cSum = 0; for (k in 0 until 27) cSum += abs(ii.colorSig[k] - ij.colorSig[k])
                if (dDist <= 7 && pDist <= 8 && ratio <= 1.35 && cSum / 27 <= 30) { union(i, j, 1.0 - (dDist + pDist) / 128.0); continue }
                val sj = panoMap[ij.path] ?: continue; if (si == null || si.isVertical != sj.isVertical) continue
                if (histSim(si.hist, sj.hist) < 0.68) continue
                val zncc = slidingZncc(si, sj)
                if (zncc >= 0.78) union(i, j, zncc)
            }
        }
        val cl = HashMap<Int, ArrayList<Int>>()
        for (i in 0 until n) cl.getOrPut(find(i)) { ArrayList() }.add(i)
        val outList = ArrayList<Triple<List<Int>, Int, Long>>()
        for ((r, idxs) in cl) { if (idxs.size < 2) continue; val sim = round(bestSim[r].coerceIn(0.5, 1.0) * 100.0).toInt(); val srt = idxs.sortedWith(compareByDescending<Int> { items[it].width.toLong() * items[it].height.toLong() }.thenByDescending { items[it].size }.thenBy { items[it].name }); outList.add(Triple(srt, sim, srt.sumOf { items[it].size })) }
        outList.sortWith(compareByDescending<Triple<List<Int>, Int, Long>> { it.second }.thenByDescending { it.third })
        val out = JSONArray()
        for ((gi, g) in outList.withIndex()) {
            val arr = JSONArray(); for (idx in g.first) { val x = items[idx]; arr.put(JSONObject().put("path", x.path).put("name", x.name).put("dir", x.dir).put("size", x.size).put("mtime", x.mtime).put("width", x.width).put("height", x.height).put("ext", x.ext).put("dateTaken", x.dateTaken)) }
            out.put(JSONObject().put("id", gi + 1).put("similarity", g.second).put("items", arr))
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
