package com.myeco.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.os.Build
import androidx.exifinterface.media.ExifInterface
import androidx.heifwriter.AvifWriter
import androidx.heifwriter.EncoderPreference
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.Locale

class AvifHelper(private val context: Context) {

    private class SkipAvifException(
        val reason: String,
        override val message: String,
        val addLimitTag: Boolean
    ) : Exception(message)

    fun convertToAvif(
        srcPath: String,
        destPath: String,
        quality: Int,
        maxRatio: Double
    ): JSONObject {
        val srcFile = File(srcPath)
        val destFile = File(destPath)
        require(srcFile.exists() && srcFile.isFile) { "Source not found: $srcPath" }

        val origSize = srcFile.length()
        if (Build.VERSION.SDK_INT < 34) {
            return JSONObject()
                .put("converted", false)
                .put("reason", "unsupported")
                .put("error", "Для AvifWriter требуется Android 14+")
                .put("origSize", origSize)
        }

        var bitmap: Bitmap? = null
        try {
            val ext = srcFile.extension.lowercase(Locale.US)
            if (ext == "webp" && isAnimatedWebp(srcFile)) {
                throw SkipAvifException("animated", "Анимированный WebP перенесён без сжатия", false)
            }

            val source = ImageDecoder.createSource(srcFile)
            bitmap = ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                val w = info.size.width
                val h = info.size.height
                if (w < 64 || h < 64) {
                    throw SkipAvifException("too_small", "Изображение меньше 64px", false)
                }
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
            }

            val exifBytes = buildExifBytes(srcFile, bitmap.width, bitmap.height)

            destFile.parentFile?.let { if (!it.exists()) it.mkdirs() }
            if (destFile.exists()) {
                throw IllegalStateException("Target already exists: $destPath")
            }

            var encodedOk = false
            var lastErr: Throwable? = null
            val encoderCandidates = intArrayOf(
                EncoderPreference.HARDWARE_ENCODER_PREFERRED,
                EncoderPreference.SOFTWARE_ENCODER_ONLY
            )

            for (encType in encoderCandidates) {
                try {
                    encodeWithPreference(destFile.absolutePath, bitmap, quality.coerceIn(1, 100), exifBytes, encType)
                    if (destFile.exists() && destFile.length() > 0L) {
                        encodedOk = true
                        break
                    }
                } catch (t: Throwable) {
                    lastErr = t
                    try { if (destFile.exists()) destFile.delete() } catch (_: Throwable) {}
                }
            }

            if (!encodedOk) {
                throw SkipAvifException(
                    "limit",
                    lastErr?.message ?: "AvifWriter encoding failed",
                    true
                )
            }

            val avifSize = destFile.length()
            if (origSize > 0 && avifSize > (origSize * maxRatio)) {
                try { destFile.delete() } catch (_: Throwable) {}
                return JSONObject()
                    .put("converted", false)
                    .put("reason", "ratio")
                    .put("origSize", origSize)
                    .put("avifSize", avifSize)
            }

            destFile.setLastModified(srcFile.lastModified())
            return JSONObject()
                .put("converted", true)
                .put("destPath", destFile.absolutePath)
                .put("origSize", origSize)
                .put("avifSize", avifSize)
        } catch (s: SkipAvifException) {
            try { if (destFile.exists()) destFile.delete() } catch (_: Throwable) {}
            val obj = JSONObject()
                .put("converted", false)
                .put("reason", s.reason)
                .put("error", s.message)
                .put("origSize", origSize)
            if (s.addLimitTag) obj.put("tag", "avif_limit")
            return obj
        } catch (oom: OutOfMemoryError) {
            try { if (destFile.exists()) destFile.delete() } catch (_: Throwable) {}
            return JSONObject()
                .put("converted", false)
                .put("reason", "limit")
                .put("tag", "avif_limit")
                .put("error", "Недостаточно памяти для Bitmap (OutOfMemoryError)")
                .put("origSize", origSize)
        } catch (t: Throwable) {
            try { if (destFile.exists()) destFile.delete() } catch (_: Throwable) {}
            return JSONObject()
                .put("converted", false)
                .put("reason", "limit")
                .put("tag", "avif_limit")
                .put("error", t.message ?: t.javaClass.simpleName)
                .put("origSize", origSize)
        } finally {
            try { bitmap?.recycle() } catch (_: Throwable) {}
        }
    }

    private fun encodeWithPreference(
        destPath: String,
        bitmap: Bitmap,
        quality: Int,
        exifBytes: ByteArray?,
        encoderType: Int
    ) {
        val pref = EncoderPreference.Builder()
            .setEncoderType(encoderType)
            .setBitrateMode(EncoderPreference.CONSTANT_QUALITY_MODE_PREFERRED)
            .build()
        val writer = AvifWriter.Builder(destPath, bitmap.width, bitmap.height, AvifWriter.INPUT_MODE_BITMAP)
            .setQuality(quality)
            .setGridEnabled(true)
            .setEncoderPreference(pref)
            .build()
        try {
            writer.start()
            writer.addBitmap(bitmap)
            if (exifBytes != null && exifBytes.isNotEmpty()) {
                writer.addExifData(0, exifBytes, 0, exifBytes.size)
            }
            writer.stop(30_000)
        } finally {
            try { writer.close() } catch (_: Throwable) {}
        }
    }

    private fun isAnimatedWebp(file: File): Boolean {
        val buf = ByteArray(128)
        val n = FileInputStream(file).use { it.read(buf) }
        if (n < 16) return false
        for (i in 12 until n - 3) {
            if (buf[i] == 'A'.code.toByte() &&
                buf[i + 1] == 'N'.code.toByte() &&
                buf[i + 2] == 'I'.code.toByte() &&
                buf[i + 3] == 'M'.code.toByte()
            ) {
                return true
            }
        }
        return false
    }

    private fun buildExifBytes(srcFile: File, width: Int, height: Int): ByteArray? {
        var tmp: File? = null
        return try {
            val srcExif = ExifInterface(srcFile.absolutePath)
            val tagsToCopy = arrayOf(
                ExifInterface.TAG_DATETIME_ORIGINAL,
                ExifInterface.TAG_DATETIME_DIGITIZED,
                ExifInterface.TAG_DATETIME,
                ExifInterface.TAG_OFFSET_TIME_ORIGINAL,
                ExifInterface.TAG_MAKE,
                ExifInterface.TAG_MODEL,
                ExifInterface.TAG_F_NUMBER,
                ExifInterface.TAG_EXPOSURE_TIME,
                ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY,
                ExifInterface.TAG_FOCAL_LENGTH,
                ExifInterface.TAG_GPS_ALTITUDE,
                ExifInterface.TAG_GPS_ALTITUDE_REF
            )
            val latLong = srcExif.latLong
            val hasAny = latLong != null || tagsToCopy.any { !srcExif.getAttribute(it).isNullOrBlank() }
            if (!hasAny) return null

            tmp = File.createTempFile("myeco_exif_", ".jpg", context.cacheDir)
            val tiny = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
            FileOutputStream(tmp).use { fos -> tiny.compress(Bitmap.CompressFormat.JPEG, 50, fos) }
            tiny.recycle()

            val dstExif = ExifInterface(tmp.absolutePath)
            for (tag in tagsToCopy) {
                srcExif.getAttribute(tag)?.let { dstExif.setAttribute(tag, it) }
            }
            if (latLong != null) {
                dstExif.setLatLong(latLong[0], latLong[1])
            }
            dstExif.setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL.toString())
            dstExif.setAttribute(ExifInterface.TAG_IMAGE_WIDTH, width.toString())
            dstExif.setAttribute(ExifInterface.TAG_IMAGE_LENGTH, height.toString())
            dstExif.saveAttributes()

            extractApp1Exif(tmp.readBytes())
        } catch (_: Throwable) {
            null
        } finally {
            try { tmp?.delete() } catch (_: Throwable) {}
        }
    }

    private fun extractApp1Exif(jpeg: ByteArray): ByteArray? {
        if (jpeg.size < 4 || jpeg[0] != 0xFF.toByte() || jpeg[1] != 0xD8.toByte()) return null
        var pos = 2
        while (pos + 4 < jpeg.size) {
            if (jpeg[pos] != 0xFF.toByte()) break
            val marker = jpeg[pos + 1].toInt() and 0xFF
            pos += 2
            if (marker == 0xD9 || marker == 0xDA) break
            if (marker == 0x00 || (marker in 0xD0..0xD7)) continue
            if (pos + 2 > jpeg.size) break
            val segLen = ((jpeg[pos].toInt() and 0xFF) shl 8) or (jpeg[pos + 1].toInt() and 0xFF)
            if (segLen < 2 || pos + segLen > jpeg.size) break
            if (marker == 0xE1 && segLen >= 8) {
                val pStart = pos + 2
                if (jpeg[pStart] == 'E'.code.toByte() &&
                    jpeg[pStart + 1] == 'x'.code.toByte() &&
                    jpeg[pStart + 2] == 'i'.code.toByte() &&
                    jpeg[pStart + 3] == 'f'.code.toByte() &&
                    jpeg[pStart + 4] == 0.toByte() &&
                    jpeg[pStart + 5] == 0.toByte()
                ) {
                    return jpeg.copyOfRange(pStart, pos + segLen)
                }
            }
            pos += segLen
        }
        return null
    }

    fun editImage(
        srcPath: String,
        destPath: String,
        cropX: Int,
        cropY: Int,
        cropW: Int,
        cropH: Int,
        targetW: Int,
        targetH: Int,
        quality: Int
    ): JSONObject {
        require(Build.VERSION.SDK_INT >= 34) { "Для AvifWriter требуется Android 14+" }
        val srcFile = File(srcPath)
        val destFile = File(destPath)
        require(srcFile.exists() && srcFile.isFile) { "Source not found: $srcPath" }

        var srcBmp: Bitmap? = null
        var croppedBmp: Bitmap? = null
        var finalBmp: Bitmap? = null
        var tmpOut: File? = null

        try {
            val source = ImageDecoder.createSource(srcFile)
            srcBmp = ImageDecoder.decodeBitmap(source) { decoder, _, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
            }

            val sw = srcBmp.width
            val sh = srcBmp.height
            val cx = cropX.coerceIn(0, sw - 1)
            val cy = cropY.coerceIn(0, sh - 1)
            val cw = cropW.coerceIn(1, sw - cx)
            val ch = cropH.coerceIn(1, sh - cy)

            croppedBmp = if (cx == 0 && cy == 0 && cw == sw && ch == sh) {
                srcBmp
            } else {
                Bitmap.createBitmap(srcBmp, cx, cy, cw, ch)
            }
            if (croppedBmp !== srcBmp) {
                srcBmp.recycle()
                srcBmp = null
            }

            val rawTw = targetW.coerceAtLeast(2)
            val rawTh = targetH.coerceAtLeast(2)
            val tw = if (rawTw % 2 != 0) rawTw - 1 else rawTw
            val th = if (rawTh % 2 != 0) rawTh - 1 else rawTh
            finalBmp = if (tw == cw && th == ch) {
                croppedBmp
            } else {
                Bitmap.createScaledBitmap(croppedBmp!!, tw, th, true)
            }
            if (finalBmp !== croppedBmp) {
                croppedBmp?.recycle()
                croppedBmp = null
            }

            val exifBytes = buildExifBytes(srcFile, finalBmp!!.width, finalBmp.height)
            tmpOut = File.createTempFile("myeco_edit_", ".avif", context.cacheDir)
            if (tmpOut.exists()) tmpOut.delete()

            var encodedOk = false
            var lastErr: Throwable? = null
            val encoderCandidates = intArrayOf(
                EncoderPreference.HARDWARE_ENCODER_PREFERRED,
                EncoderPreference.SOFTWARE_ENCODER_ONLY
            )
            for (encType in encoderCandidates) {
                try {
                    encodeWithPreference(tmpOut.absolutePath, finalBmp, quality.coerceIn(1, 100), exifBytes, encType)
                    if (tmpOut.exists() && tmpOut.length() > 0L) {
                        encodedOk = true
                        break
                    }
                } catch (t: Throwable) {
                    lastErr = t
                    try { if (tmpOut.exists()) tmpOut.delete() } catch (_: Throwable) {}
                }
            }
            if (!encodedOk) {
                throw IllegalStateException(lastErr?.message ?: "AvifWriter edit failed")
            }

            destFile.parentFile?.let { if (!it.exists()) it.mkdirs() }
            val sameFile = srcFile.canonicalFile == destFile.canonicalFile
            tmpOut.copyTo(destFile, overwrite = true)
            if (destFile.length() != tmpOut.length()) {
                throw IllegalStateException("Copy verification failed")
            }
            destFile.setLastModified(System.currentTimeMillis())

            if (!sameFile && srcFile.exists()) {
                srcFile.delete()
            }

            return JSONObject()
                .put("ok", true)
                .put("destPath", destFile.absolutePath)
                .put("width", finalBmp.width)
                .put("height", finalBmp.height)
                .put("size", destFile.length())
                .put("mtime", destFile.lastModified())
        } finally {
            try { srcBmp?.recycle() } catch (_: Throwable) {}
            try { croppedBmp?.recycle() } catch (_: Throwable) {}
            try { finalBmp?.recycle() } catch (_: Throwable) {}
            try { tmpOut?.delete() } catch (_: Throwable) {}
        }
    }

}
