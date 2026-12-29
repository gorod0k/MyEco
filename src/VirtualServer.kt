package com.myeco.app

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.os.Build
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.util.Locale

class VirtualServer(
    private val configProvider: () -> AppConfig,
    private val logger: (level: String, message: String) -> Unit
) {
    companion object {
        const val HOST = "app.local"
        const val BASE_URL = "https://$HOST"

        private val BRIDGE_JS = """
            (function () {
              if (window.Native) return;
              const pending = new Map();
              let seq = 0;

              window.__myEcoResolve = function (id, ok, payload) {
                const entry = pending.get(id);
                if (!entry) return;
                pending.delete(id);
                if (ok) entry.resolve(payload);
                else entry.reject(new Error(payload || 'Native call failed'));
              };

              window.__myEcoPendingEvents = window.__myEcoPendingEvents || [];
              window.__myEcoEmit = function (eventName, detail) {
                if (eventName === 'notification:clicked' || eventName === 'notification:action') {
                  window.__myEcoPendingEvents.push({ eventName: eventName, detail: detail });
                  if (window.__myEcoPendingEvents.length > 20) window.__myEcoPendingEvents.shift();
                }
                window.dispatchEvent(new CustomEvent(eventName, { detail: detail }));
              };

              window.Native = {
                call: function (method, params) {
                  return new Promise(function (resolve, reject) {
                    const id = String(++seq);
                    pending.set(id, { resolve: resolve, reject: reject });
                    try {
                      window.__MyEcoRaw.postMessage(JSON.stringify({
                        id: id,
                        method: method,
                        params: params || {}
                      }));
                    } catch (e) {
                      pending.delete(id);
                      reject(e);
                    }
                  });
                },
                mediaUrl: function (path, maxSize, version) {
                  let url = 'https://app.local/media?path=' + encodeURIComponent(path);
                  if (maxSize) url += '&max=' + encodeURIComponent(maxSize);
                  if (version) url += '&v=' + encodeURIComponent(version);
                  return url;
                }
              };

              window.addEventListener('error', function (ev) {
                const msg = (ev.message || 'Script error') + ' @ ' + (ev.filename || '') + ':' + (ev.lineno || 0);
                try { window.__MyEcoRaw.logError(msg); } catch (_) {}
              });

              window.addEventListener('unhandledrejection', function (ev) {
                const reason = ev.reason && ev.reason.stack ? ev.reason.stack : String(ev.reason);
                try { window.__MyEcoRaw.logError('UnhandledRejection: ' + reason); } catch (_) {}
              });
            })();
        """.trimIndent()
    }

    fun handle(request: WebResourceRequest): WebResourceResponse? {
        return try {
            handleUnsafe(request)
        } catch (e: Throwable) {
            logger("SERVER_ERR", "${e.javaClass.simpleName}: ${e.message}")
            textResponse(500, "Internal Error", "text/plain", e.message ?: "Server error", noCache = true)
        }
    }

    private fun handleUnsafe(request: WebResourceRequest): WebResourceResponse? {
        val url = request.url
        if (url.scheme != "https" || url.host != HOST) return null

        val path = url.path ?: "/"

        if (path == "/__core/bridge.js") {
            return textResponse(200, "OK", "application/javascript", BRIDGE_JS, noCache = true)
        }

        if (path == "/media") {
            val filePath = url.getQueryParameter("path").orEmpty()
            if (filePath.isBlank()) {
                return textResponse(400, "Bad Request", "text/plain", "Missing path parameter", noCache = true)
            }
            val file = File(filePath)
            if (!file.exists() || !file.isFile) {
                logger("WARN", "Media not found: $filePath")
                return textResponse(404, "Not Found", "text/plain", "Not found: $filePath", noCache = true)
            }
            val maxSize = url.getQueryParameter("max")?.toIntOrNull() ?: 0
            val forceDecode = url.getQueryParameter("decode") == "1"
            return streamFile(file, noCache = false, maxSize = maxSize, forceDecode = forceDecode)
        }

        val cfg = configProvider()
        val (baseDir, relPath) = when {
            path == "/ui" || path.startsWith("/ui/") -> {
                val rel = path.removePrefix("/ui").trimStart('/').ifBlank { cfg.entryFile }
                cfg.uiPath to rel
            }
            path == "/plugins" || path.startsWith("/plugins/") -> {
                val rel = path.removePrefix("/plugins").trimStart('/')
                cfg.pluginsPath to rel
            }
            else -> {
                return textResponse(404, "Not Found", "text/plain", "Unknown route: $path", noCache = true)
            }
        }

        if (baseDir.isBlank()) {
            logger("ERROR", "Path not configured for $path")
            return textResponse(500, "Config Missing", "text/plain", "Path not configured", noCache = true)
        }

        val root = File(baseDir).canonicalFile
        val target = File(root, relPath).canonicalFile
        if (!target.path.startsWith(root.path)) {
            logger("ERROR", "Blocked path traversal: $relPath")
            return textResponse(403, "Forbidden", "text/plain", "Access denied", noCache = true)
        }
        if (!target.exists() || !target.isFile) {
            logger("ERROR", "404 File not found: ${target.absolutePath}")
            return textResponse(404, "Not Found", "text/plain", "File not found: ${target.absolutePath}", noCache = true)
        }

        return streamFile(target, noCache = true, maxSize = 0, forceDecode = false)
    }

    private fun streamFile(file: File, noCache: Boolean, maxSize: Int, forceDecode: Boolean): WebResourceResponse {
        val ext = file.name.substringAfterLast('.', "").lowercase(Locale.US)
        val needNativeDecode = (ext == "heic" || ext == "heif" || ext == "avif")
        if (needNativeDecode && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                val effectiveMax = if (maxSize > 0) maxSize else 4096
                val source = ImageDecoder.createSource(file)
                val bmp = ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                    val w = info.size.width
                    val h = info.size.height
                    if (w > effectiveMax || h > effectiveMax) {
                        val ratio = effectiveMax.toFloat() / maxOf(w, h)
                        decoder.setTargetSize(
                            (w * ratio).toInt().coerceAtLeast(1),
                            (h * ratio).toInt().coerceAtLeast(1)
                        )
                    }
                }
                val hasAlpha = bmp.hasAlpha()
                val baos = ByteArrayOutputStream()
                if (hasAlpha) {
                    bmp.compress(Bitmap.CompressFormat.PNG, 100, baos)
                } else {
                    bmp.compress(Bitmap.CompressFormat.JPEG, 90, baos)
                }
                bmp.recycle()
                val bytes = baos.toByteArray()
                val outMime = if (hasAlpha) "image/png" else "image/jpeg"
                val headers = mutableMapOf(
                    "Access-Control-Allow-Origin" to "*",
                    "Cache-Control" to "private, max-age=3600",
                    "ETag" to "\"${file.length()}-${file.lastModified()}-$effectiveMax\""
                )
                return WebResourceResponse(outMime, null, 200, "OK", headers, ByteArrayInputStream(bytes))
            } catch (t: Throwable) {
                logger("WARN", "HEIC decode failed for ${file.name}: ${t.message}")
            }
        }

        val mime = guessMime(file.name)
        val isText = mime.startsWith("text/") ||
            mime == "application/javascript" ||
            mime == "application/json" ||
            mime == "image/svg+xml"

        val headers = mutableMapOf(
            "Access-Control-Allow-Origin" to "*",
            "Cache-Control" to if (noCache) "no-store, must-revalidate" else "private, max-age=3600"
        )
        if (!noCache) {
            headers["ETag"] = "\"${file.length()}-${file.lastModified()}\""
        }

        return WebResourceResponse(
            mime,
            if (isText) "utf-8" else null,
            200,
            "OK",
            headers,
            FileInputStream(file)
        )
    }

    private fun textResponse(
        code: Int,
        reason: String,
        mime: String,
        body: String,
        noCache: Boolean
    ): WebResourceResponse {
        val headers = mapOf(
            "Access-Control-Allow-Origin" to "*",
            "Cache-Control" to if (noCache) "no-store" else "private, max-age=3600"
        )
        return WebResourceResponse(
            mime,
            "utf-8",
            code,
            reason,
            headers,
            ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
        )
    }

    private fun guessMime(name: String): String {
        return when (name.substringAfterLast('.', "").lowercase(Locale.US)) {
            "html", "htm" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "avif" -> "image/avif"
            "bmp" -> "image/bmp"
            "heic", "heif" -> "image/heic"
            "wasm" -> "application/wasm"
            "txt", "md", "log" -> "text/plain"
            else -> "application/octet-stream"
        }
    }
}
