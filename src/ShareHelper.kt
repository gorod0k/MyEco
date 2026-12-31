package com.myeco.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.Locale

class ShareHelper(private val context: Context) {

    companion object {
        private const val PREFS = "myeco_share"
        private const val KEY_TEMP_DIR = "tempDir"
        const val DEFAULT_TEMP_DIR = "/sdcard/MyEco/tmp/share_inbox"
    }

    fun getTempDir(): String {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return prefs.getString(KEY_TEMP_DIR, DEFAULT_TEMP_DIR)?.trim()?.trimEnd('/')
            .orEmpty().ifBlank { DEFAULT_TEMP_DIR }
    }

    fun setTempDir(path: String) {
        val clean = path.trim().trimEnd('/').ifBlank { DEFAULT_TEMP_DIR }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_TEMP_DIR, clean)
            .apply()
    }

    fun isShareIntent(intent: Intent?): Boolean {
        val act = intent?.action ?: return false
        return act == Intent.ACTION_SEND || act == Intent.ACTION_SEND_MULTIPLE
    }

    fun resolveIntent(intent: Intent, logger: ((String, String) -> Unit)? = null): JSONObject? {
        val action = intent.action ?: return null
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return null

        val uris = LinkedHashSet<Uri>()
        if (action == Intent.ACTION_SEND) {
            getParcelableUri(intent, Intent.EXTRA_STREAM)?.let { uris.add(it) }
        } else {
            getParcelableUriList(intent, Intent.EXTRA_STREAM).forEach { uris.add(it) }
            if (uris.isEmpty()) {
                getParcelableUri(intent, Intent.EXTRA_STREAM)?.let { uris.add(it) }
            }
        }
        intent.clipData?.let { cd ->
            for (i in 0 until cd.itemCount) {
                cd.getItemAt(i).uri?.let { uris.add(it) }
            }
        }
        logger?.invoke("SHARE", "resolveIntent: action=$action, type=${intent.type}, uris=${uris.size}")

        val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)
            ?: intent.clipData?.takeIf { uris.isEmpty() && it.itemCount > 0 }?.getItemAt(0)?.text?.toString()
            ?: ""

        if (uris.isEmpty() && sharedText.isBlank()) return null

        val itemsArr = JSONArray()
        for (uri in uris) {
            try {
                val item = resolveSingleUri(uri)
                logger?.invoke("SHARE", "Resolved [${item.optString("sourceType")}]: ${item.optString("path")}")
                itemsArr.put(item)
            } catch (t: Throwable) {
                logger?.invoke("SHARE_URI_ERR", "URI=$uri -> ${t.javaClass.simpleName}: ${t.message}")
            }
        }

        if (itemsArr.length() == 0 && sharedText.isBlank()) return null

        return JSONObject()
            .put("items", itemsArr)
            .put("text", sharedText)
    }

    private fun resolveSingleUri(uri: Uri): JSONObject {
        val cr = context.contentResolver
        val mime = cr.getType(uri) ?: ""
        var displayName = ""
        var reportedSize = -1L

        if (uri.scheme == "content") {
            try {
                cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                    if (c.moveToFirst()) {
                        val nIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (nIdx >= 0 && !c.isNull(nIdx)) displayName = c.getString(nIdx).orEmpty()
                        val sIdx = c.getColumnIndex(OpenableColumns.SIZE)
                        if (sIdx >= 0 && !c.isNull(sIdx)) reportedSize = c.getLong(sIdx)
                    }
                }
            } catch (_: Throwable) {}
        } else if (uri.scheme == "file") {
            val f = uri.path?.let { File(it) }
            if (f != null) {
                displayName = f.name
                reportedSize = f.length()
            }
        }

        if (displayName.isBlank()) {
            val seg = uri.lastPathSegment?.substringAfterLast('/')?.trim().orEmpty()
            displayName = if (seg.isNotBlank() && !seg.contains(':')) seg else "shared_${System.currentTimeMillis()}"
        }
        if (!displayName.contains('.') && mime.isNotBlank()) {
            val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
            if (!ext.isNullOrBlank()) displayName = "$displayName.$ext"
        }

        // 1. file://
        if (uri.scheme == "file" && !uri.path.isNullOrBlank()) {
            val f = File(uri.path!!)
            if (f.exists() && f.isFile && f.canWrite()) {
                return itemJson(f.absolutePath, true, "file", f.name, f.length(), mime)
            }
        }

        // 2. MediaStore URI (content://media/...)
        if (uri.scheme == "content" && uri.authority == "media") {
            resolveFromMediaStore(uri, displayName, reportedSize)?.let { f ->
                return itemJson(f.absolutePath, true, "mediastore", f.name, f.length(), mime)
            }
        }

        // 3. DocumentsProvider (com.android.externalstorage.documents)
        if (uri.scheme == "content" && uri.authority == "com.android.externalstorage.documents") {
            resolveFromExternalDocuments(uri, displayName, reportedSize)?.let { f ->
                return itemJson(f.absolutePath, true, "documents", f.name, f.length(), mime)
            }
        }

        // 4. Эвристика FileProvider + строгая проверка имени, размера и первых 4 КБ
        if (uri.scheme == "content") {
            resolveByFileProviderHeuristic(uri, displayName, reportedSize)?.let { f ->
                return itemJson(f.absolutePath, true, "fileprovider", f.name, f.length(), mime)
            }
        }

        // 5. Фоллбэк: копируем поток во временный буфер
        val copied = copyUriToTemp(uri, displayName)
        return itemJson(copied.absolutePath, false, "copy", copied.name, copied.length(), mime)
    }

    private fun resolveFromMediaStore(uri: Uri, displayName: String, reportedSize: Long): File? {
        val cols = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            arrayOf(MediaStore.MediaColumns.DATA, MediaStore.MediaColumns.RELATIVE_PATH, MediaStore.MediaColumns.DISPLAY_NAME)
        } else {
            arrayOf(MediaStore.MediaColumns.DATA)
        }
        try {
            context.contentResolver.query(uri, cols, null, null, null)?.use { c ->
                if (!c.moveToFirst()) return null
                val dataIdx = c.getColumnIndex(MediaStore.MediaColumns.DATA)
                if (dataIdx >= 0 && !c.isNull(dataIdx)) {
                    val f = File(c.getString(dataIdx))
                    if (verifyOriginalCandidate(uri, f, displayName, reportedSize)) return f
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val relIdx = c.getColumnIndex(MediaStore.MediaColumns.RELATIVE_PATH)
                    val nameIdx = c.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME)
                    val rel = if (relIdx >= 0) c.getString(relIdx).orEmpty().trim('/') else ""
                    val dName = if (nameIdx >= 0) c.getString(nameIdx).orEmpty() else displayName
                    if (dName.isNotBlank()) {
                        val candidate = if (rel.isNotBlank()) File("/sdcard/$rel/$dName") else File("/sdcard/$dName")
                        if (verifyOriginalCandidate(uri, candidate, displayName, reportedSize)) return candidate
                    }
                }
            }
        } catch (_: Throwable) {}
        return null
    }

    private fun resolveFromExternalDocuments(uri: Uri, displayName: String, reportedSize: Long): File? {
        return try {
            val docId = DocumentsContract.getDocumentId(uri)
            val split = docId.split(":", limit = 2)
            if (split.size != 2) return null
            val vol = split[0].lowercase(Locale.US)
            val rel = split[1].trimStart('/')
            val candidate = when (vol) {
                "primary" -> File("/sdcard/$rel")
                "home" -> File("/sdcard/Documents/$rel")
                else -> return null
            }
            if (verifyOriginalCandidate(uri, candidate, displayName, reportedSize)) candidate else null
        } catch (_: Throwable) {
            null
        }
    }

    private fun resolveByFileProviderHeuristic(uri: Uri, displayName: String, reportedSize: Long): File? {
        val rawPath = Uri.decode(uri.path ?: return null)
        val candidates = LinkedHashSet<String>()

        val emuIdx = rawPath.indexOf("/storage/emulated/0/")
        if (emuIdx >= 0) {
            candidates.add(rawPath.substring(emuIdx))
        }
        val sdIdx = rawPath.indexOf("/sdcard/")
        if (sdIdx >= 0) {
            candidates.add(rawPath.substring(sdIdx))
        }

        val segs = rawPath.trimStart('/').split('/').filter { it.isNotBlank() }
        if (segs.size >= 2) {
            candidates.add("/sdcard/" + segs.drop(1).joinToString("/"))
        }
        if (segs.size >= 3) {
            candidates.add("/sdcard/" + segs.drop(2).joinToString("/"))
        }

        for (p in candidates) {
            val f = File(p)
            if (verifyOriginalCandidate(uri, f, displayName, reportedSize)) {
                return f
            }
        }
        return null
    }

    private fun verifyOriginalCandidate(uri: Uri, file: File, displayName: String, reportedSize: Long): Boolean {
        if (!file.exists() || !file.isFile || !file.canWrite()) return false
        if (displayName.isNotBlank() && file.name != displayName) return false
        if (reportedSize > 0 && file.length() != reportedSize) return false
        return headsMatch4Kb(uri, file)
    }

    private fun headsMatch4Kb(uri: Uri, file: File): Boolean {
        return try {
            val bufA = ByteArray(4096)
            val bufB = ByteArray(4096)
            val lenA = context.contentResolver.openInputStream(uri)?.use { it.read(bufA) } ?: -1
            if (lenA <= 0) return false
            val lenB = FileInputStream(file).use { it.read(bufB) }
            if (lenA != lenB) return false
            for (i in 0 until lenA) {
                if (bufA[i] != bufB[i]) return false
            }
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun copyUriToTemp(uri: Uri, displayName: String): File {
        val dir = File(getTempDir())
        if (!dir.exists()) dir.mkdirs()

        val safeName = displayName.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "shared_file" }
        val dot = safeName.lastIndexOf('.')
        val stem = if (dot > 0) safeName.slice(0 until dot) else safeName
        val ext = if (dot > 0) safeName.slice((dot + 1) until safeName.length) else ""

        var idx = 0
        var dest: File
        while (true) {
            val candidateName = if (idx == 0) safeName else if (ext.isNotEmpty()) "${stem}_$idx.$ext" else "${stem}_$idx"
            dest = File(dir, candidateName)
            if (!dest.exists()) break
            idx++
        }

        val input = context.contentResolver.openInputStream(uri)
            ?: throw IllegalStateException("Cannot open input stream for $uri")

        BufferedInputStream(input).use { bis ->
            FileOutputStream(dest).use { fos ->
                val buf = ByteArray(65536)
                while (true) {
                    val n = bis.read(buf)
                    if (n <= 0) break
                    fos.write(buf, 0, n)
                }
            }
        }
        return dest
    }

    private fun itemJson(path: String, isOriginal: Boolean, sourceType: String, name: String, size: Long, mime: String): JSONObject {
        return JSONObject()
            .put("path", path)
            .put("isOriginal", isOriginal)
            .put("sourceType", sourceType)
            .put("name", name)
            .put("size", size)
            .put("mime", mime)
    }

    @Suppress("DEPRECATION")
    private fun getParcelableUri(intent: Intent, key: String): Uri? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(key, Uri::class.java)
        } else {
            intent.getParcelableExtra(key)
        }
    }

    @Suppress("DEPRECATION")
    private fun getParcelableUriList(intent: Intent, key: String): ArrayList<Uri> {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableArrayListExtra(key, Uri::class.java) ?: ArrayList()
        } else {
            intent.getParcelableArrayListExtra<Uri>(key) ?: ArrayList()
        }
    }
}
