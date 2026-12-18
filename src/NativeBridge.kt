package com.myeco.app

import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.exifinterface.media.ExifInterface
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

class NativeBridge(
    private val context: Context,
    private val webView: WebView,
    private val scope: CoroutineScope,
    private val configManager: ConfigManager,
    private val dbManager: DbManager,
    private val uiActions: UiActions
) {
    interface UiActions {
        fun openConfigEditor()
        fun reloadApp()
        fun showDebugConsole()
        fun log(level: String, message: String)
    }

    @JavascriptInterface
    fun logError(msg: String) {
        uiActions.log("JS_ERR", msg)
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
                uiActions.log("BRIDGE_ERR", "${e.javaClass.simpleName}: ${e.message}")
                if (id.isNotEmpty()) {
                    sendResult(id, false, e.message ?: "Unknown error")
                }
            }
        }
    }

    private fun dispatch(method: String, params: JSONObject): Any {
        return when (method) {
            "config.get" -> configManager.load().toJson()
            "config.openEditor" -> {
                webView.post { uiActions.openConfigEditor() }
                JSONObject().put("ok", true)
            }

            "fs.listDir" -> listDir(params.getString("path"))
            "fs.stat" -> stat(params.getString("path"))
            "fs.exists" -> JSONObject().put("exists", File(params.getString("path")).exists())
            "fs.mkdir" -> {
                val f = File(params.getString("path"))
                val ok = f.exists() || f.mkdirs()
                JSONObject().put("ok", ok)
            }
            "fs.readText" -> {
                val f = File(params.getString("path"))
                JSONObject().put("text", f.readText(Charsets.UTF_8))
            }
            "fs.writeText" -> {
                val f = File(params.getString("path"))
                f.parentFile?.let { if (!it.exists()) it.mkdirs() }
                f.writeText(params.getString("text"), Charsets.UTF_8)
                JSONObject().put("ok", true)
            }

            "db.open" -> {
                dbManager.open(params.getString("alias"), params.getString("path"))
                JSONObject().put("ok", true)
            }
            "db.close" -> {
                dbManager.close(params.getString("alias"))
                JSONObject().put("ok", true)
            }
            "db.query" -> {
                val rows = dbManager.query(
                    params.getString("alias"),
                    params.getString("sql"),
                    params.optJSONArray("params")
                )
                JSONObject().put("rows", rows)
            }
            "db.execute" -> dbManager.execute(
                params.getString("alias"),
                params.getString("sql"),
                params.optJSONArray("params")
            )
            "db.transaction" -> {
                val results = dbManager.transaction(
                    params.getString("alias"),
                    params.getJSONArray("statements")
                )
                JSONObject().put("results", results)
            }

            "media.getExif" -> getExif(params.getString("path"))

            "system.toast" -> {
                val text = params.optString("text", "")
                webView.post { Toast.makeText(context, text, Toast.LENGTH_SHORT).show() }
                JSONObject().put("ok", true)
            }
            "system.reload" -> {
                webView.post { uiActions.reloadApp() }
                JSONObject().put("ok", true)
            }
            "system.showDebug" -> {
                webView.post { uiActions.showDebugConsole() }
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

    private fun listDir(path: String): JSONObject {
        val dir = File(path)
        require(dir.exists() && dir.isDirectory) { "Directory not found: $path" }
        val arr = JSONArray()
        dir.listFiles()?.forEach { f ->
            arr.put(
                JSONObject()
                    .put("name", f.name)
                    .put("path", f.absolutePath)
                    .put("isDir", f.isDirectory)
                    .put("size", if (f.isDirectory) 0L else f.length())
                    .put("mtime", f.lastModified())
            )
        }
        return JSONObject().put("path", dir.absolutePath).put("items", arr)
    }

    private fun stat(path: String): JSONObject {
        val f = File(path)
        return JSONObject()
            .put("exists", f.exists())
            .put("isDir", f.isDirectory)
            .put("size", if (f.exists() && f.isFile) f.length() else 0L)
            .put("mtime", if (f.exists()) f.lastModified() else 0L)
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
        }
    }

    private fun shareFiles(paths: JSONArray) {
        val uris = ArrayList<Uri>()
        for (i in 0 until paths.length()) {
            val f = File(paths.getString(i))
            if (f.exists()) {
                uris.add(FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", f))
            }
        }
        if (uris.isEmpty()) return

        val intent = if (uris.size == 1) {
            Intent(Intent.ACTION_SEND).apply {
                type = "image/*"
                putExtra(Intent.EXTRA_STREAM, uris[0])
            }
        } else {
            Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                type = "image/*"
                putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
            }
        }
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        webView.post {
            context.startActivity(Intent.createChooser(intent, "Поделиться").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    private fun openExternal(path: String) {
        val f = File(path)
        if (!f.exists()) return
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", f)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "image/*")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        webView.post { context.startActivity(intent) }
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
