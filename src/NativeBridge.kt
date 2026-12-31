package com.myeco.app

import android.app.Activity
import android.content.Intent
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.WebView
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.core.content.ContextCompat
import androidx.exifinterface.media.ExifInterface
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale

class NativeBridge(
    private val activity: Activity,
    private val webView: WebView,
    private val tabKey: String,
    private val scope: CoroutineScope,
    private val configManager: ConfigManager,
    private val dbManager: DbManager,
    private val fsHelper: FsHelper,
    private val notifyHelper: NotificationHelper,
    private val intentHelper: IntentHelper,
    private val avifHelper: AvifHelper,
    private val httpHelper: HttpHelper,
    private val uiActions: UiActions
) {
    interface UiActions {
        fun openNativePanel(tab: String)
        fun reloadTab(tabKey: String)
        fun reloadAll()
        fun openWebViewTab(id: String, url: String, hidden: Boolean, darkMode: Boolean, desktopUa: Boolean = false, options: JSONObject? = null)
        suspend fun evalInWebView(id: String, script: String, timeoutMs: Long): String
        fun showWebViewTab(id: String)
        fun closeWebViewTab(id: String)
        fun setWebViewDarkMode(id: String, enabled: Boolean)
        fun applyFontZoom(zoom: Int)
        fun setKeepScreenOn(tag: String, enabled: Boolean)
        fun listWebViewTabs(): JSONObject
        fun setMenuItems(items: JSONArray, activeId: String)
        fun setActiveMenuId(activeId: String)
        fun getLogsSnapshot(): List<String>
        fun clearLogs()
        fun consumePendingShare(): JSONObject?
        fun setShareTempDir(path: String)
        fun log(level: String, message: String)
    }

    @JavascriptInterface
    fun logError(msg: String) {
        uiActions.log("JS_ERR[$tabKey]", msg)
    }

    @JavascriptInterface
    fun postMessage(rawJson: String) {
        scope.launch(Dispatchers.IO) {
            var id = ""
            try {
                val req = JSONObject(rawJson)
                id = req.getString("id")
                val method = req.getString("method")
                val params = req.optJSONObject("params") ?: JSONObject()

                val result: Any = dispatch(method, params)
                sendResult(id, true, result)
            } catch (e: Throwable) {
                uiActions.log("BRIDGE_ERR[$tabKey]", "${e.javaClass.simpleName}: ${e.message}")
                if (id.isNotEmpty()) {
                    sendResult(id, false, e.message ?: "Unknown error")
                }
            }
        }
    }

    private suspend fun dispatch(method: String, params: JSONObject): Any {
        return when (method) {
            "config.get" -> configManager.load().toJson()
            "config.save" -> {
                val cur = configManager.load()
                val extraStr = when {
                    params.has("extra") -> params.getJSONObject("extra").toString(2)
                    params.has("extraJson") -> params.getString("extraJson")
                    else -> cur.extraJson
                }
                val newZoom = params.optInt("fontZoom", cur.fontZoom).coerceIn(50, 200)
                configManager.save(
                    AppConfig(
                        uiPath = params.optString("uiPath", cur.uiPath),
                        pluginsPath = params.optString("pluginsPath", cur.pluginsPath),
                        entryFile = params.optString("entryFile", cur.entryFile),
                        fontZoom = newZoom,
                        extraJson = extraStr,
                        isConfigured = true
                    )
                )
                webView.post { uiActions.applyFontZoom(newZoom) }
                JSONObject().put("ok", true)
            }
            "config.openEditor" -> {
                webView.post { uiActions.openNativePanel("settings") }
                JSONObject().put("ok", true)
            }

            "fs.listDir" -> fsHelper.listDir(params.getString("path"))
            "fs.stat" -> fsHelper.stat(params.getString("path"))
            "fs.exists" -> JSONObject().put("exists", File(params.getString("path")).exists())
            "fs.mkdir" -> {
                val f = File(params.getString("path"))
                JSONObject().put("ok", f.exists() || f.mkdirs())
            }
            "fs.readText" -> JSONObject().put("text", File(params.getString("path")).readText(Charsets.UTF_8))
            "fs.writeText" -> {
                val f = File(params.getString("path"))
                f.parentFile?.let { if (!it.exists()) it.mkdirs() }
                f.writeText(params.getString("text"), Charsets.UTF_8)
                JSONObject().put("ok", true)
            }
            "fs.appendText" -> fsHelper.appendText(params.getString("path"), params.getString("text"))
            "fs.readBase64" -> fsHelper.readBase64(params.getString("path"))
            "fs.writeBase64" -> fsHelper.writeBase64(params.getString("path"), params.getString("base64"))
            "fs.copy" -> fsHelper.copy(
                params.getString("from"),
                params.getString("to"),
                params.optBoolean("overwrite", false)
            )
            "fs.move" -> fsHelper.move(
                params.getString("from"),
                params.getString("to"),
                params.optBoolean("overwrite", false)
            )
            "fs.delete" -> fsHelper.delete(params.getString("path"), params.optBoolean("recursive", false))
            "fs.hash" -> fsHelper.hash(params.getString("path"), params.optString("algo", "SHA-256"))
            "fs.walk" -> fsHelper.walk(params)
            "fs.mediaScan" -> fsHelper.mediaScan(params.getJSONArray("paths"))
            "fs.diskSpace" -> fsHelper.diskSpace(params.optString("path", "/sdcard"))
            "fs.zip" -> fsHelper.zip(params.getJSONArray("sources"), params.getString("destZip"), params.optString("password", ""))
            "fs.unzip" -> fsHelper.unzip(params.getString("zipPath"), params.getString("destDir"))

            "db.open" -> {
                dbManager.open(params.getString("alias"), params.getString("path"))
                JSONObject().put("ok", true)
            }
            "db.close" -> {
                dbManager.close(params.getString("alias"))
                JSONObject().put("ok", true)
            }
            "db.begin" -> dbManager.begin(params.getString("alias"))
            "db.commit" -> dbManager.commit(params.getString("alias"))
            "db.rollback" -> dbManager.rollback(params.getString("alias"))
            "db.inTransaction" -> dbManager.inTransaction(params.getString("alias"))
            "db.query" -> JSONObject().put(
                "rows",
                dbManager.query(params.getString("alias"), params.getString("sql"), params.optJSONArray("params"))
            )
            "db.searchText" -> JSONObject().put(
                "rows",
                dbManager.searchText(
                    alias = params.getString("alias"),
                    sql = params.getString("sql"),
                    params = params.optJSONArray("params"),
                    column = params.getString("column"),
                    query = params.getString("query"),
                    limit = params.optInt("limit", 10).coerceIn(1, 200),
                    offset = params.optInt("offset", 0).coerceAtLeast(0),
                    stripHtml = params.optBoolean("stripHtml", false)
                )
            )
            "db.execute" -> dbManager.execute(
                params.getString("alias"),
                params.getString("sql"),
                params.optJSONArray("params")
            )
            "db.transaction" -> JSONObject().put(
                "results",
                dbManager.transaction(params.getString("alias"), params.getJSONArray("statements"))
            )
            "db.backup" -> dbManager.backup(params.getString("alias"), params.getString("destPath"))
            "db.schema" -> dbManager.schema(params.getString("alias"))
            "db.listOpen" -> JSONObject().put("databases", dbManager.listOpen())

            "contacts.listTypes" -> dbManager.contactsListTypes(params.getString("alias"))
            "contacts.search" -> dbManager.contactsSearch(params.getString("alias"), params)
            "contacts.findDuplicates" -> dbManager.contactsFindDuplicates(
                params.getString("alias"),
                params.getJSONArray("queries")
            )

            "fin.getYears" -> dbManager.finGetYears(params.getString("alias"))
            "fin.getData" -> dbManager.finGetData(
                params.getString("alias"),
                params.getString("year"),
                params.optBoolean("showHidden", false)
            )
            "fin.add" -> dbManager.finAddOperation(params.getString("alias"), params)
            "fin.update" -> dbManager.finUpdateOperation(params.getString("alias"), params)
            "fin.delete" -> dbManager.finDeleteOperation(params.getString("alias"), params.getLong("id"))
            "fin.bump" -> dbManager.finBumpOperation(params.getString("alias"), params.getLong("id"))
            "fin.recalc" -> dbManager.finRecalculateFrom(params.getString("alias"), params.getLong("id"))

            "vault.startCompressService" -> {
                val i = Intent(activity, VaultCompressService::class.java).apply {
                    action = VaultCompressService.ACTION_START
                }
                ContextCompat.startForegroundService(activity, i)
                JSONObject().put("ok", true)
            }
            "vault.cancelCompressService" -> {
                if (params.optBoolean("force", false)) {
                    val vRoot = File(VaultCompressService.VIDEO_JOBS_DIR)
                    if (vRoot.exists() && vRoot.isDirectory) {
                        vRoot.listFiles()?.forEach { jd ->
                            if (jd.isDirectory && !jd.name.startsWith(".")) {
                                val fin = File(jd, "job_finished.json")
                                if (!fin.exists()) {
                                    try {
                                        fin.writeText(
                                            JSONObject().put("canceled", true).put("forced", true).toString(),
                                            Charsets.UTF_8
                                        )
                                    } catch (_: Throwable) {}
                                }
                            }
                        }
                    }
                }
                val i = Intent(activity, VaultCompressService::class.java).apply {
                    action = VaultCompressService.ACTION_CANCEL
                }
                activity.startService(i)
                JSONObject().put("ok", true)
            }
            "vault.getServiceState" -> VaultCompressService.getStateJson()

            "dup.startScan" -> {
                val i = Intent(activity, DupScanService::class.java).apply {
                    action = DupScanService.ACTION_START
                }
                ContextCompat.startForegroundService(activity, i)
                JSONObject().put("ok", true)
            }
            "dup.cancelScan" -> {
                val i = Intent(activity, DupScanService::class.java).apply {
                    action = DupScanService.ACTION_CANCEL
                }
                activity.startService(i)
                JSONObject().put("ok", true)
            }
            "dup.getState" -> DupScanService.getStateJson()

            "backup.saveConfig" -> BackupManager.saveConfig(
                activity,
                params.getJSONObject("config"),
                params.optBoolean("forceReschedule", false)
            )
            "backup.runNow" -> {
                BackupManager.runBackupNow(activity)
                JSONObject().put("ok", true)
            }
            "backup.retryUploads" -> {
                BackupManager.enqueueTelegramUpload(activity)
                JSONObject().put("ok", true)
            }
            "backup.getHistory" -> BackupManager.getHistoryJson(activity)
            "backup.clearHistory" -> {
                BackupManager.clearHistory(activity)
                JSONObject().put("ok", true)
            }

            "media.getExif" -> getExif(params.getString("path"))
            "media.getVideoMeta" -> getVideoMeta(params.getString("path"))
            "media.getAv1Encoders" -> avifHelper.inspectAv1Encoders()
            "media.editImage" -> avifHelper.editImage(
                srcPath = params.getString("srcPath"),
                destPath = params.getString("destPath"),
                cropX = params.getInt("cropX"),
                cropY = params.getInt("cropY"),
                cropW = params.getInt("cropW"),
                cropH = params.getInt("cropH"),
                targetW = params.getInt("targetW"),
                targetH = params.getInt("targetH"),
                quality = params.optInt("quality", 75)
            )
            "media.convertToAvif" -> avifHelper.convertToAvif(
                srcPath = params.getString("srcPath"),
                destPath = params.getString("destPath"),
                quality = params.optInt("quality", 75),
                maxRatio = params.optDouble("maxRatio", 0.90)
            )

            "notify.hasPermission" -> JSONObject().put("granted", notifyHelper.hasPermission())
            "notify.requestPermission" -> notifyHelper.requestPermission(activity)
            "notify.createChannel" -> notifyHelper.createChannel(params)
            "notify.show" -> notifyHelper.show(params)
            "notify.cancel" -> notifyHelper.cancel(params.getInt("id"))
            "notify.cancelAll" -> notifyHelper.cancelAll()
            "notify.getActive" -> JSONObject().put("notifications", notifyHelper.getActive())
            "notify.schedule" -> notifyHelper.schedule(params)
            "notify.cancelScheduled" -> notifyHelper.cancelScheduled(params.getInt("id"))
            "notify.canScheduleExactAlarms" -> JSONObject().put("granted", notifyHelper.canScheduleExactAlarms())
            "notify.requestExactAlarmPermission" -> notifyHelper.requestExactAlarmPermission(activity)
            "notify.canUseFullScreenIntent" -> JSONObject().put("granted", notifyHelper.canUseFullScreenIntent())
            "notify.requestFullScreenIntentPermission" -> notifyHelper.requestFullScreenIntentPermission(activity)
            "notify.stopAlarmRing" -> {
                if (AlarmRingService.isRinging) {
                    activity.startService(Intent(activity, AlarmRingService::class.java).apply {
                        action = AlarmRingService.ACTION_STOP_SILENCE
                    })
                }
                JSONObject().put("ok", true)
            }

            "intent.start" -> intentHelper.startIntent(params)
            "intent.queryApps" -> intentHelper.queryApps(params)
            "http.request" -> httpHelper.request(params)
            "http.download" -> httpHelper.download(params)

            "intent.isInstalled" -> JSONObject().put("installed", intentHelper.isInstalled(params.getString("packageName")))
            "intent.hasPermission" -> JSONObject().put("granted", intentHelper.hasPermission(params.getString("permission")))
            "intent.requestPermission" -> intentHelper.requestPermission(
                params.getString("permission"),
                params.optInt("requestCode", 1003)
            )

            "webview.open" -> {
                val targetId = params.getString("id")
                val url = params.getString("url")
                val hidden = params.optBoolean("hidden", false)
                val darkMode = params.optBoolean("darkMode", false)
                val options = params.optJSONObject("options") ?: params.optJSONObject("webviewOptions") ?: JSONObject()
                val desktopUa = params.optBoolean("desktopUa", options.optBoolean("desktopUa", false))
                webView.post { uiActions.openWebViewTab(targetId, url, hidden, darkMode, desktopUa, options) }
                JSONObject().put("ok", true)
            }
            "webview.eval" -> {
                val targetId = params.getString("id")
                val script = params.getString("script")
                val timeoutMs = params.optLong("timeoutMs", 30_000L).coerceIn(1_000L, 120_000L)
                val rawJson = uiActions.evalInWebView(targetId, script, timeoutMs)
                val parsed: Any = try { org.json.JSONTokener(rawJson).nextValue() ?: JSONObject.NULL } catch (_: Throwable) { rawJson }
                JSONObject().put("ok", true).put("value", parsed)
            }
            "webview.show" -> {
                val targetId = params.getString("id")
                webView.post { uiActions.showWebViewTab(targetId) }
                JSONObject().put("ok", true)
            }
            "webview.close" -> {
                val targetId = params.getString("id")
                webView.post { uiActions.closeWebViewTab(targetId) }
                JSONObject().put("ok", true)
            }
            "webview.reload" -> {
                val targetId = params.optString("id", tabKey)
                webView.post { uiActions.reloadTab(targetId) }
                JSONObject().put("ok", true)
            }
            "webview.setDarkMode" -> {
                val targetId = params.optString("id", tabKey)
                val enabled = params.getBoolean("enabled")
                webView.post { uiActions.setWebViewDarkMode(targetId, enabled) }
                JSONObject().put("ok", true)
            }
            "webview.list" -> uiActions.listWebViewTabs()

            "system.setKeepScreenOn" -> {
                val enabled = params.getBoolean("enabled")
                val tag = params.optString("tag", "default").ifBlank { "default" }
                uiActions.setKeepScreenOn(tag, enabled)
                JSONObject().put("ok", true)
            }
            "system.setFontZoom" -> {
                val zoom = params.getInt("zoom").coerceIn(50, 200)
                val cur = configManager.load()
                configManager.save(cur.copy(fontZoom = zoom, isConfigured = true))
                webView.post { uiActions.applyFontZoom(zoom) }
                JSONObject().put("ok", true)
            }
            "system.setMenuItems" -> {
                val items = params.getJSONArray("items")
                val activeId = params.optString("activeId", "")
                webView.post { uiActions.setMenuItems(items, activeId) }
                JSONObject().put("ok", true)
            }
            "system.setActiveMenuId" -> {
                val activeId = params.optString("activeId", "")
                webView.post { uiActions.setActiveMenuId(activeId) }
                JSONObject().put("ok", true)
            }
            "share.consumePending" -> uiActions.consumePendingShare() ?: JSONObject().put("empty", true)
            "share.setTempDir" -> {
                uiActions.setShareTempDir(params.getString("path"))
                JSONObject().put("ok", true)
            }

            "system.toast" -> {
                val text = params.optString("text", "")
                webView.post { Toast.makeText(activity, text, Toast.LENGTH_SHORT).show() }
                JSONObject().put("ok", true)
            }
            "system.reload" -> {
                webView.post { uiActions.reloadTab(tabKey) }
                JSONObject().put("ok", true)
            }
            "system.reloadAll" -> {
                webView.post { uiActions.reloadAll() }
                JSONObject().put("ok", true)
            }
            "system.showDebug" -> {
                webView.post { uiActions.openNativePanel("logs") }
                JSONObject().put("ok", true)
            }
            "system.getLogs" -> {
                val arr = JSONArray()
                uiActions.getLogsSnapshot().forEach { arr.put(it) }
                JSONObject().put("logs", arr)
            }
            "system.clearLogs" -> {
                uiActions.clearLogs()
                JSONObject().put("ok", true)
            }
            "system.share" -> {
                shareFiles(params.getJSONArray("paths"))
                JSONObject().put("ok", true)
            }
            "system.openExternal" -> {
                openExternal(params.getString("path"))
                JSONObject().put("ok", true)
            }

            else -> throw IllegalArgumentException("Unknown native method: $method")
        }
    }

    private fun getVideoMeta(path: String): JSONObject {
        val file = File(path)
        require(file.exists() && file.isFile) { "File not found: $path" }

        val mmr = MediaMetadataRetriever()
        return try {
            mmr.setDataSource(file.absolutePath)
            val rawDate = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DATE) ?: ""
            val rawLoc = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_LOCATION) ?: ""
            val w = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
            val h = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
            val dur = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            val mime = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE) ?: ""

            val obj = JSONObject()
                .put("width", w)
                .put("height", h)
                .put("durationMs", dur)
                .put("mime", mime)
                .put("size", file.length())
                .put("mtime", file.lastModified())
                .put("dateTime", parseVideoDate(rawDate))

            parseIso6709Location(rawLoc)?.let { (lat, lon) ->
                obj.put("gpsLat", lat).put("gpsLon", lon)
            }
            obj
        } finally {
            try { mmr.release() } catch (_: Throwable) {}
        }
    }

    private fun parseVideoDate(raw: String): String {
        val s = raw.trim()
        if (s.isEmpty()) return ""
        val formats = listOf(
            "yyyyMMdd'T'HHmmss.SSS'Z'" to true,
            "yyyyMMdd'T'HHmmss'Z'" to true,
            "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'" to true,
            "yyyy-MM-dd'T'HH:mm:ss'Z'" to true,
            "yyyyMMdd'T'HHmmss" to false,
            "yyyy-MM-dd'T'HH:mm:ss" to false,
            "yyyy-MM-dd HH:mm:ss" to false,
            "yyyyMMdd HHmmss" to false
        )
        for ((pattern, isUtc) in formats) {
            try {
                val parser = java.text.SimpleDateFormat(pattern, Locale.US).apply {
                    isLenient = false
                    if (isUtc) timeZone = java.util.TimeZone.getTimeZone("UTC")
                }
                val dt = parser.parse(s) ?: continue
                val cal = java.util.Calendar.getInstance().apply { time = dt }
                if (cal.get(java.util.Calendar.YEAR) < 1990) return ""
                val outFmt = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US)
                return outFmt.format(dt)
            } catch (_: Exception) {}
        }
        return ""
    }

    private fun parseIso6709Location(raw: String): Pair<Double, Double>? {
        val m = Regex("""^\s*([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)""").find(raw) ?: return null
        val lat = m.groupValues[1].toDoubleOrNull() ?: return null
        val lon = m.groupValues[2].toDoubleOrNull() ?: return null
        if (lat == 0.0 && lon == 0.0) return null
        if (lat !in -90.0..90.0 || lon !in -180.0..180.0) return null
        return lat to lon
    }

    private fun getExif(path: String): JSONObject {
        val file = File(path)
        require(file.exists() && file.isFile) { "File not found: $path" }

        val exif = ExifInterface(file.absolutePath)
        var w = exif.getAttributeInt(ExifInterface.TAG_IMAGE_WIDTH, 0)
        var h = exif.getAttributeInt(ExifInterface.TAG_IMAGE_LENGTH, 0)
        if (w == 0 || h == 0) {
            val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.absolutePath, opts)
            w = opts.outWidth
            h = opts.outHeight
        }

        return JSONObject().apply {
            put("width", w)
            put("height", h)
            put("size", file.length())
            put("mtime", file.lastModified())
            put("orientation", exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL))
            put("dateTime", exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL) ?: exif.getAttribute(ExifInterface.TAG_DATETIME) ?: "")
            put("make", exif.getAttribute(ExifInterface.TAG_MAKE) ?: "")
            put("model", exif.getAttribute(ExifInterface.TAG_MODEL) ?: "")
            put("fNumber", exif.getAttribute(ExifInterface.TAG_F_NUMBER) ?: "")
            put("exposureTime", exif.getAttribute(ExifInterface.TAG_EXPOSURE_TIME) ?: "")
            put("iso", exif.getAttribute(ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY) ?: "")
            put("focalLength", exif.getAttribute(ExifInterface.TAG_FOCAL_LENGTH) ?: "")
            val latLong = exif.latLong
            if (latLong != null && (latLong[0] != 0.0 || latLong[1] != 0.0)) {
                put("gpsLat", latLong[0])
                put("gpsLon", latLong[1])
            }
        }
    }

    private fun guessMimeType(file: File): String {
        val ext = file.extension.lowercase(Locale.US)
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "*/*"
    }

    private fun shareFiles(paths: JSONArray) {
        val uris = ArrayList<Uri>()
        for (i in 0 until paths.length()) {
            val f = File(paths.getString(i))
            if (f.exists()) {
                uris.add(FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", f))
            }
        }
        if (uris.isEmpty()) return

        val mime = if (uris.size == 1) guessMimeType(File(paths.getString(0))) else "*/*"
        val intent = if (uris.size == 1) {
            Intent(Intent.ACTION_SEND).apply {
                type = mime
                putExtra(Intent.EXTRA_STREAM, uris[0])
            }
        } else {
            Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                type = mime
                putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
            }
        }
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        webView.post {
            activity.startActivity(Intent.createChooser(intent, "Поделиться"))
        }
    }

    private fun openExternal(path: String) {
        val f = File(path)
        if (!f.exists()) return
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", f)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, guessMimeType(f))
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        webView.post {
            try {
                activity.startActivity(intent)
            } catch (_: Exception) {
                Toast.makeText(activity, "Нет приложения для открытия файла", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun sendResult(id: String, ok: Boolean, payload: Any) {
        val serialized = when (payload) {
            is JSONObject -> payload.toString()
            is JSONArray -> payload.toString()
            is String -> JSONObject.quote(payload)
            else -> JSONObject.quote(payload.toString())
        }
        val js = "window.__myEcoResolve && window.__myEcoResolve(${JSONObject.quote(id)}, $ok, $serialized);"
        webView.post { webView.evaluateJavascript(js, null) }
    }
}
