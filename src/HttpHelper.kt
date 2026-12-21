package com.myeco.app

import android.webkit.MimeTypeMap
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

class HttpHelper {

    fun request(params: JSONObject): JSONObject {
        val urlStr = params.getString("url")
        val hasBody = params.has("jsonBody") || params.has("multipart")
        val method = params.optString("method", if (hasBody) "POST" else "GET").uppercase(Locale.US)
        val timeoutMs = params.optInt("timeoutMs", if (params.has("multipart")) 60_000 else 30_000)

        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 15_000
            readTimeout = timeoutMs
            useCaches = false
            setRequestProperty("User-Agent", "MyEco/1.0")
        }

        try {
            params.optJSONObject("headers")?.let { hdr ->
                val keys = hdr.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    conn.setRequestProperty(k, hdr.getString(k))
                }
            }

            if (params.has("multipart")) {
                val mp = params.getJSONObject("multipart")
                val boundary = "----MyEcoBoundary${System.currentTimeMillis()}"
                conn.doOutput = true
                conn.setChunkedStreamingMode(65536)
                conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")

                BufferedOutputStream(conn.outputStream).use { out ->
                    mp.optJSONObject("fields")?.let { fields ->
                        val keys = fields.keys()
                        while (keys.hasNext()) {
                            val k = keys.next()
                            val v = fields.opt(k)?.toString() ?: ""
                            val part = "--$boundary\r\nContent-Disposition: form-data; name=\"$k\"\r\n\r\n$v\r\n"
                            out.write(part.toByteArray(Charsets.UTF_8))
                        }
                    }

                    mp.optJSONArray("files")?.let { files ->
                        val buf = ByteArray(65536)
                        for (i in 0 until files.length()) {
                            val fObj = files.getJSONObject(i)
                            val field = fObj.getString("field")
                            val path = fObj.getString("path")
                            val file = File(path)
                            require(file.exists() && file.isFile) { "File not found: $path" }

                            val rawName = fObj.optString("fileName", file.name)
                            val safeName = rawName.replace("\"", "_").replace("\r", "").replace("\n", "")
                            val mime = fObj.optString("mimeType", "").ifBlank {
                                val ext = file.extension.lowercase(Locale.US)
                                MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
                            }

                            val head = "--$boundary\r\nContent-Disposition: form-data; name=\"$field\"; filename=\"$safeName\"\r\nContent-Type: $mime\r\n\r\n"
                            out.write(head.toByteArray(Charsets.UTF_8))

                            FileInputStream(file).use { fis ->
                                while (true) {
                                    val n = fis.read(buf)
                                    if (n <= 0) break
                                    out.write(buf, 0, n)
                                }
                            }
                            out.write("\r\n".toByteArray(Charsets.UTF_8))
                        }
                    }

                    out.write("--$boundary--\r\n".toByteArray(Charsets.UTF_8))
                    out.flush()
                }
            } else if (params.has("jsonBody")) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                val bodyBytes = params.get("jsonBody").toString().toByteArray(Charsets.UTF_8)
                conn.setFixedLengthStreamingMode(bodyBytes.size)
                BufferedOutputStream(conn.outputStream).use { out ->
                    out.write(bodyBytes)
                    out.flush()
                }
            }

            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
            val bodyText = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""

            return JSONObject()
                .put("status", code)
                .put("ok", code in 200..299)
                .put("body", bodyText)
        } finally {
            conn.disconnect()
        }
    }

    fun download(params: JSONObject): JSONObject {
        val urlStr = params.getString("url")
        val destPath = params.getString("destPath")
        val destFile = File(destPath)
        destFile.parentFile?.let { if (!it.exists()) it.mkdirs() }

        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15_000
            readTimeout = 60_000
            useCaches = false
            setRequestProperty("User-Agent", "MyEco/1.0")
        }

        try {
            params.optJSONObject("headers")?.let { hdr ->
                val keys = hdr.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    conn.setRequestProperty(k, hdr.getString(k))
                }
            }

            val code = conn.responseCode
            if (code !in 200..299) {
                throw IllegalStateException("Download failed: HTTP $code")
            }

            val buf = ByteArray(65536)
            BufferedInputStream(conn.inputStream).use { input ->
                FileOutputStream(destFile).use { output ->
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                    }
                }
            }

            return JSONObject()
                .put("ok", true)
                .put("status", code)
                .put("path", destFile.absolutePath)
                .put("size", destFile.length())
        } catch (t: Throwable) {
            try { if (destFile.exists()) destFile.delete() } catch (_: Throwable) {}
            throw t
        } finally {
            conn.disconnect()
        }
    }
}
