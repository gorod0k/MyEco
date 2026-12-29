package com.myeco.app

import android.content.Context
import android.media.MediaScannerConnection
import android.os.StatFs
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.Locale
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream
import net.lingala.zip4j.ZipFile
import net.lingala.zip4j.model.ZipParameters
import net.lingala.zip4j.model.enums.AesKeyStrength
import net.lingala.zip4j.model.enums.CompressionLevel
import net.lingala.zip4j.model.enums.CompressionMethod
import net.lingala.zip4j.model.enums.EncryptionMethod

class FsHelper(private val context: Context) {

    fun listDir(path: String): JSONObject {
        val dir = File(path)
        require(dir.exists() && dir.isDirectory) { "Directory not found: $path" }
        val arr = JSONArray()
        dir.listFiles()?.forEach { f -> arr.put(fileToJson(f)) }
        return JSONObject().put("path", dir.absolutePath).put("items", arr)
    }

    fun stat(path: String): JSONObject {
        val f = File(path)
        return JSONObject()
            .put("exists", f.exists())
            .put("isDir", f.isDirectory)
            .put("size", if (f.exists() && f.isFile) f.length() else 0L)
            .put("mtime", if (f.exists()) f.lastModified() else 0L)
    }

    fun readBase64(path: String): JSONObject {
        val f = File(path)
        require(f.exists() && f.isFile) { "File not found: $path" }
        val bytes = f.readBytes()
        return JSONObject()
            .put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
            .put("size", bytes.size)
    }

    fun writeBase64(path: String, b64: String): JSONObject {
        val f = File(path)
        f.parentFile?.let { if (!it.exists()) it.mkdirs() }
        val clean = b64.substringAfter("base64,", b64)
        val bytes = Base64.decode(clean, Base64.DEFAULT)
        f.writeBytes(bytes)
        return JSONObject().put("ok", true).put("path", f.absolutePath).put("size", bytes.size)
    }

    fun appendText(path: String, text: String): JSONObject {
        val f = File(path)
        f.parentFile?.let { if (!it.exists()) it.mkdirs() }
        f.appendText(text, Charsets.UTF_8)
        return JSONObject().put("ok", true)
    }

    fun copy(from: String, to: String, overwrite: Boolean): JSONObject {
        val src = File(from)
        val dst = File(to)
        require(src.exists()) { "Source not found: $from" }
        if (src.canonicalFile == dst.canonicalFile) {
            return JSONObject().put("ok", true).put("path", dst.absolutePath)
        }
        if (dst.exists() && !overwrite) throw IllegalStateException("Destination already exists: $to")
        dst.parentFile?.let { if (!it.exists()) it.mkdirs() }
        if (src.isDirectory) {
            src.copyRecursively(dst, overwrite = overwrite)
        } else {
            src.copyTo(dst, overwrite = overwrite)
        }
        return JSONObject().put("ok", true).put("path", dst.absolutePath)
    }

    fun move(from: String, to: String, overwrite: Boolean): JSONObject {
        val src = File(from)
        val dst = File(to)
        require(src.exists()) { "Source not found: $from" }
        if (src.canonicalFile == dst.canonicalFile) {
            return JSONObject().put("ok", true).put("path", dst.absolutePath)
        }
        if (dst.exists()) {
            if (!overwrite) throw IllegalStateException("Destination already exists: $to")
            if (dst.isDirectory) dst.deleteRecursively() else dst.delete()
        }
        dst.parentFile?.let {
            if (!it.exists() && !it.mkdirs() && !it.exists()) {
                throw IllegalStateException("Cannot create destination directory: ${it.absolutePath}")
            }
        }
        if (!src.renameTo(dst)) {
            if (src.isDirectory) {
                src.copyRecursively(dst, overwrite = true)
                src.deleteRecursively()
            } else {
                val srcLen = src.length()
                src.copyTo(dst, overwrite = true)
                if (!dst.exists() || dst.length() != srcLen) {
                    dst.delete()
                    throw IllegalStateException("Move verification failed (size mismatch): $to")
                }
                if (!src.delete()) {
                    throw IllegalStateException("Copied to $to, but failed to remove source: $from")
                }
            }
        }
        return JSONObject().put("ok", true).put("path", dst.absolutePath)
    }

    fun delete(path: String, recursive: Boolean): JSONObject {
        val f = File(path)
        if (!f.exists()) return JSONObject().put("ok", true).put("deleted", false)
        val ok = if (f.isDirectory && recursive) f.deleteRecursively() else f.delete()
        if (!ok) throw IllegalStateException("Failed to delete: $path")
        return JSONObject().put("ok", true).put("deleted", true)
    }

    fun hash(path: String, algo: String): JSONObject {
        val f = File(path)
        require(f.exists() && f.isFile) { "File not found: $path" }
        val md = MessageDigest.getInstance(algo)
        val buf = ByteArray(65536)
        FileInputStream(f).use { fis ->
            while (true) {
                val n = fis.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        val hex = md.digest().joinToString("") { "%02x".format(it) }
        return JSONObject().put("algo", algo).put("hash", hex)
    }

    fun walk(params: JSONObject): JSONObject {
        val rootPath = params.getString("path")
        val root = File(rootPath)
        require(root.exists() && root.isDirectory) { "Directory not found: $rootPath" }

        val maxDepth = params.optInt("maxDepth", 10)
        val maxItems = params.optInt("maxItems", 5000)
        val includeHidden = params.optBoolean("includeHidden", false)
        val includeDirs = params.optBoolean("includeDirs", false)
        val onlyDirs = params.optBoolean("onlyDirs", false)
        val extsArr = params.optJSONArray("exts")
        val extSet = if (extsArr != null && extsArr.length() > 0) {
            (0 until extsArr.length()).map { extsArr.getString(it).lowercase(Locale.US) }.toSet()
        } else null

        val result = JSONArray()
        var truncated = false

        fun visit(dir: File, depth: Int) {
            if (truncated || depth > maxDepth) return
            val children = dir.listFiles() ?: return
            for (f in children) {
                if (result.length() >= maxItems) {
                    truncated = true
                    return
                }
                if (!includeHidden && f.name.startsWith(".")) continue
                if (f.isDirectory) {
                    if (includeDirs || onlyDirs) result.put(fileToJson(f))
                    visit(f, depth + 1)
                } else if (!onlyDirs) {
                    if (extSet == null || extSet.contains(f.extension.lowercase(Locale.US))) {
                        result.put(fileToJson(f))
                    }
                }
            }
        }

        visit(root, 1)
        return JSONObject().put("items", result).put("truncated", truncated)
    }

    fun mediaScan(paths: JSONArray): JSONObject {
        val arr = Array(paths.length()) { i -> paths.getString(i) }
        if (arr.isNotEmpty()) {
            MediaScannerConnection.scanFile(context, arr, null, null)
        }
        return JSONObject().put("ok", true).put("count", arr.size)
    }

    fun diskSpace(path: String): JSONObject {
        val stat = StatFs(path)
        return JSONObject()
            .put("totalBytes", stat.totalBytes)
            .put("availableBytes", stat.availableBytes)
            .put("freeBytes", stat.freeBytes)
    }

    fun zip(sources: JSONArray, destZip: String, password: String = ""): JSONObject {
        val outFile = File(destZip)
        outFile.parentFile?.let { if (!it.exists()) it.mkdirs() }
        if (outFile.exists()) outFile.delete()

        if (password.isNotEmpty()) {
            val zf = ZipFile(outFile, password.toCharArray())
            val params = ZipParameters().apply {
                compressionMethod = CompressionMethod.DEFLATE
                compressionLevel = CompressionLevel.NORMAL
                isEncryptFiles = true
                encryptionMethod = EncryptionMethod.AES
                aesKeyStrength = AesKeyStrength.KEY_STRENGTH_256
            }
            for (i in 0 until sources.length()) {
                val src = File(sources.getString(i))
                if (src.exists()) {
                    if (src.isDirectory) zf.addFolder(src, params)
                    else zf.addFile(src, params)
                }
            }
        } else {
            ZipOutputStream(BufferedOutputStream(FileOutputStream(outFile))).use { zos ->
                for (i in 0 until sources.length()) {
                    val src = File(sources.getString(i))
                    if (src.exists()) {
                        zipNode(src, src.name, zos)
                    }
                }
            }
        }
        return JSONObject().put("ok", true).put("path", outFile.absolutePath).put("size", outFile.length())
    }

    private fun zipNode(node: File, entryName: String, zos: ZipOutputStream) {
        if (node.isDirectory) {
            val children = node.listFiles() ?: return
            if (children.isEmpty()) {
                zos.putNextEntry(ZipEntry("$entryName/"))
                zos.closeEntry()
            } else {
                children.forEach { child -> zipNode(child, "$entryName/${child.name}", zos) }
            }
        } else {
            zos.putNextEntry(ZipEntry(entryName))
            BufferedInputStream(FileInputStream(node)).use { it.copyTo(zos) }
            zos.closeEntry()
        }
    }

    fun unzip(zipPath: String, destDir: String): JSONObject {
        val src = File(zipPath)
        require(src.exists() && src.isFile) { "Zip not found: $zipPath" }
        val destRoot = File(destDir).apply { mkdirs() }.canonicalFile
        var count = 0
        ZipInputStream(BufferedInputStream(FileInputStream(src))).use { zis ->
            while (true) {
                val entry = zis.nextEntry ?: break
                val target = File(destRoot, entry.name).canonicalFile
                if (!target.path.startsWith(destRoot.path)) {
                    throw SecurityException("Blocked Zip Slip: ${entry.name}")
                }
                if (entry.isDirectory) {
                    target.mkdirs()
                } else {
                    target.parentFile?.mkdirs()
                    FileOutputStream(target).use { fos -> zis.copyTo(fos) }
                    count++
                }
                zis.closeEntry()
            }
        }
        return JSONObject().put("ok", true).put("files", count)
    }

    private fun fileToJson(f: File) = JSONObject()
        .put("name", f.name)
        .put("path", f.absolutePath)
        .put("isDir", f.isDirectory)
        .put("size", if (f.isDirectory) 0L else f.length())
        .put("mtime", f.lastModified())
}
