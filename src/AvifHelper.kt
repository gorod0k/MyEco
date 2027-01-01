package com.myeco.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.util.Log
import android.os.Build
import androidx.exifinterface.media.ExifInterface
import androidx.heifwriter.AvifWriter
import androidx.heifwriter.EncoderPreference
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.Locale
import java.util.concurrent.atomic.AtomicReference

class AvifHelper(private val context: Context) {
    companion object {
        @Volatile
        private var cachedEncoderType: Int? = null

        fun getBestEncoderType(): Int {
            cachedEncoderType?.let { return it }
            val hasHw = try {
                android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
                    info.isEncoder && info.isHardwareAccelerated && info.supportedTypes.any {
                        it.equals("video/av01", ignoreCase = true)
                    }
                }
            } catch (_: Throwable) { false }
            val best = if (hasHw) EncoderPreference.HARDWARE_ENCODER_PREFERRED else EncoderPreference.SOFTWARE_ENCODER_ONLY
            cachedEncoderType = best
            return best
        }

        fun markHardwareFailed() {
            cachedEncoderType = EncoderPreference.SOFTWARE_ENCODER_ONLY
        }
    }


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

            if (bitmap.config != Bitmap.Config.ARGB_8888) {
                val converted = bitmap.copy(Bitmap.Config.ARGB_8888, false)
                    ?: throw IllegalStateException("Bitmap ARGB_8888 conversion failed")
                bitmap.recycle()
                bitmap = converted
            }

            val evenW = bitmap.width and 1.inv()
            val evenH = bitmap.height and 1.inv()
            if (evenW < 64 || evenH < 64) {
                throw SkipAvifException("too_small", "Изображение меньше 64px", false)
            }
            if (evenW != bitmap.width || evenH != bitmap.height) {
                val cropped = Bitmap.createBitmap(bitmap, 0, 0, evenW, evenH)
                bitmap.recycle()
                bitmap = cropped
            }

            val srcHasContent = hasVisibleContent(bitmap)
            val exifBytes = buildExifBytes(srcFile, bitmap.width, bitmap.height)

            destFile.parentFile?.let { if (!it.exists()) it.mkdirs() }
            if (destFile.exists()) {
                throw IllegalStateException("Target already exists: $destPath")
            }

            var encodedOk = false
            var lastErr: Throwable? = null
            val primaryEncoder = getBestEncoderType()
            val encCandidates = if (primaryEncoder == EncoderPreference.HARDWARE_ENCODER_PREFERRED) {
                intArrayOf(EncoderPreference.HARDWARE_ENCODER_PREFERRED, EncoderPreference.SOFTWARE_ENCODER_ONLY)
            } else {
                intArrayOf(EncoderPreference.SOFTWARE_ENCODER_ONLY)
            }

            val gridCandidates = if (bitmap.width <= 1920 && bitmap.height <= 1920) booleanArrayOf(false, true) else booleanArrayOf(true)
            outer@ for (useGrid in gridCandidates) {
                for (encType in encCandidates) {
                    try {
                        encodeWithPreference(destFile.absolutePath, bitmap, quality.coerceIn(1, 100), exifBytes, encType, useGrid)
                        if (destFile.exists() && destFile.length() > 0L) {
                            encodedOk = true
                            break@outer
                        }
                    } catch (t: Throwable) {
                        lastErr = t
                        if (encType == EncoderPreference.HARDWARE_ENCODER_PREFERRED) markHardwareFailed()
                        try { if (destFile.exists()) destFile.delete() } catch (_: Throwable) {}
                    }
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

            if (!verifyEncodedAvif(destFile, srcHasContent)) {
                throw SkipAvifException(
                    "limit",
                    "Проверка AVIF выявила повреждённый или пустой кадр",
                    true
                )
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

    private fun hasVisibleContent(bmp: Bitmap): Boolean {
        val w = bmp.width
        val h = bmp.height
        if (w <= 0 || h <= 0) return false
        for (ix in 1..5) {
            val x = (w * ix / 6).coerceIn(0, w - 1)
            for (iy in 1..5) {
                val y = (h * iy / 6).coerceIn(0, h - 1)
                val p = bmp.getPixel(x, y)
                if (Color.red(p) > 8 || Color.green(p) > 8 || Color.blue(p) > 8) {
                    return true
                }
            }
        }
        return false
    }

    private fun verifyEncodedAvif(avifFile: File, requireNonBlack: Boolean): Boolean {
        var checkBmp: Bitmap? = null
        return try {
            val src = ImageDecoder.createSource(avifFile)
            checkBmp = ImageDecoder.decodeBitmap(src) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val w = info.size.width
                val h = info.size.height
                if (w <= 0 || h <= 0) throw IllegalStateException("Empty AVIF dimensions")
                val ratio = 64f / maxOf(w, h).coerceAtLeast(1)
                decoder.setTargetSize(
                    (w * ratio).toInt().coerceAtLeast(1),
                    (h * ratio).toInt().coerceAtLeast(1)
                )
            }
            if (checkBmp.width <= 0 || checkBmp.height <= 0) return false
            if (!requireNonBlack) return true
            hasVisibleContent(checkBmp)
        } catch (_: Throwable) {
            false
        } finally {
            try { checkBmp?.recycle() } catch (_: Throwable) {}
        }
    }

    private fun encodeWithPreference(
        destPath: String,
        bitmap: Bitmap,
        quality: Int,
        exifBytes: ByteArray?,
        encoderType: Int,
        gridEnabled: Boolean
    ) {
        val pref = EncoderPreference.Builder()
            .setEncoderType(encoderType)
            .setBitrateMode(EncoderPreference.CONSTANT_QUALITY_MODE_PREFERRED)
            .build()
        val asyncErr = AtomicReference<Throwable?>(null)
        val thread = HandlerThread("MyEcoAvifThread", Process.THREAD_PRIORITY_BACKGROUND)
        thread.setUncaughtExceptionHandler { t, e ->
            asyncErr.compareAndSet(null, e)
            Log.w("AvifHelper", "Async encoder error on ${t.name}: ${e.message}")
        }
        thread.start()
        var writer: AvifWriter? = null
        try {
            val handler = Handler(thread.looper)
            writer = AvifWriter.Builder(destPath, bitmap.width, bitmap.height, AvifWriter.INPUT_MODE_BITMAP)
                .setQuality(quality)
                .setGridEnabled(gridEnabled)
                .setEncoderPreference(pref)
                .setHandler(handler)
                .build()
            writer.start()
            writer.addBitmap(bitmap)
            if (exifBytes != null && exifBytes.isNotEmpty()) {
                writer.addExifData(0, exifBytes, 0, exifBytes.size)
            }
            writer.stop(30_000)
            asyncErr.get()?.let { throw it }
        } catch (t: Throwable) {
            throw asyncErr.get() ?: t
        } finally {
            try { writer?.close() } catch (_: Throwable) {}
            thread.quitSafely()
            try { thread.join(2000) } catch (_: Throwable) {}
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

            if (finalBmp!!.config != Bitmap.Config.ARGB_8888) {
                val converted = finalBmp.copy(Bitmap.Config.ARGB_8888, false)
                    ?: throw IllegalStateException("Bitmap ARGB_8888 conversion failed")
                finalBmp.recycle()
                finalBmp = converted
            }

            val srcHasContent = hasVisibleContent(finalBmp!!)
            val exifBytes = buildExifBytes(srcFile, finalBmp.width, finalBmp.height)
            tmpOut = File.createTempFile("myeco_edit_", ".avif", context.cacheDir)
            if (tmpOut.exists()) tmpOut.delete()

            var encodedOk = false
            var lastErr: Throwable? = null
            val gridCandidates = if (finalBmp.width <= 1920 && finalBmp.height <= 1920) {
                booleanArrayOf(false, true)
            } else {
                booleanArrayOf(true)
            }
            val encoderCandidates = if (getBestEncoderType() == EncoderPreference.HARDWARE_ENCODER_PREFERRED) intArrayOf(EncoderPreference.HARDWARE_ENCODER_PREFERRED, EncoderPreference.SOFTWARE_ENCODER_ONLY) else intArrayOf(EncoderPreference.SOFTWARE_ENCODER_ONLY)
            outerEdit@ for (useGrid in gridCandidates) {
                for (encType in encoderCandidates) {
                    try {
                        encodeWithPreference(tmpOut.absolutePath, finalBmp, quality.coerceIn(1, 100), exifBytes, encType, useGrid)
                        if (tmpOut.exists() && tmpOut.length() > 0L) {
                            encodedOk = true
                            break@outerEdit
                        }
                    } catch (t: Throwable) {
                        lastErr = t
                        if (encType == EncoderPreference.HARDWARE_ENCODER_PREFERRED) markHardwareFailed()
                        try { if (tmpOut.exists()) tmpOut.delete() } catch (_: Throwable) {}
                    }
                }
            }
            if (!encodedOk || !verifyEncodedAvif(tmpOut, srcHasContent)) {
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


    fun inspectAv1Encoders(): JSONObject {
        val regularIndexMap = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            .withIndex()
            .filter { it.value.isEncoder }
            .associate { it.value.name to it.index }

        val allEncoders = MediaCodecList(MediaCodecList.ALL_CODECS).codecInfos
            .filter { it.isEncoder }

        val targetMimes = listOf("video/av01", "image/avif")
        val encodersJson = JSONArray()
        val sb = StringBuilder()

        val soc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Build.SOC_MODEL else "unknown"
        sb.appendLine("=== AV1 / AVIF ENCODERS DIAGNOSTIC ===")
        sb.appendLine("Device: ${Build.MANUFACTURER} ${Build.MODEL} | HW=${Build.HARDWARE} | SoC=$soc")
        sb.appendLine("Android: ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT}) | heifwriter=1.2.0")

        var hwAv1Found = false
        var hwInRegular = false
        var hwSupportsCq = false
        var hwSupportsTile512 = false
        var hwProbeSurfaceCq512 = false

        for (info in allEncoders) {
            val matchedMimes = info.supportedTypes.filter { t ->
                val low = t.lowercase(Locale.US)
                targetMimes.any { low == it } || low.contains("av1") || low.contains("av01") || low.contains("avif")
            }
            if (matchedMimes.isEmpty()) continue

            val canonical = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) info.canonicalName else info.name
            val isHw = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) info.isHardwareAccelerated else false
            val isSw = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) info.isSoftwareOnly else false
            val isVendor = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) info.isVendor else false
            val isAlias = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) info.isAlias else false
            val regIdx = regularIndexMap[info.name]
            val inRegular = regIdx != null

            for (mime in matchedMimes) {
                val caps = try {
                    info.getCapabilitiesForType(mime)
                } catch (_: Throwable) {
                    continue
                }

                val encCaps = caps.encoderCapabilities
                val vidCaps = caps.videoCapabilities

                val cqSupported = encCaps?.isBitrateModeSupported(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CQ) == true
                val vbrSupported = encCaps?.isBitrateModeSupported(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR) == true
                val cbrSupported = encCaps?.isBitrateModeSupported(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR) == true
                val cbrFdSupported = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && encCaps != null) {
                    encCaps.isBitrateModeSupported(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR_FD)
                } else false

                val qualityRange = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && encCaps != null) {
                    encCaps.qualityRange?.let { "${it.lower}..${it.upper}" } ?: "n/a"
                } else "n/a"
                val complexityRange = encCaps?.complexityRange?.let { "${it.lower}..${it.upper}" } ?: "n/a"

                val tileAndSizes = listOf(
                    64 to 64,
                    128 to 128,
                    256 to 256,
                    512 to 512,
                    1024 to 1024,
                    1920 to 1080,
                    3840 to 2160,
                    4000 to 3000,
                    4096 to 4096,
                    8192 to 8192
                )
                val sizeSupportList = tileAndSizes.map { (w, h) ->
                    val ok = vidCaps?.isSizeSupported(w, h) == true
                    val fps = if (ok && vidCaps != null) {
                        try {
                            val r = vidCaps.getSupportedFrameRatesFor(w, h)
                            "@${r.upper.toInt()}fps"
                        } catch (_: Throwable) { "" }
                    } else ""
                    "${w}x${h}:${if (ok) "OK$fps" else "NO"}"
                }

                val colorNames = caps.colorFormats.map { cf ->
                    "${colorFormatName(cf)}(0x${Integer.toHexString(cf)})"
                }
                val profileNames = caps.profileLevels.map { pl ->
                    "${av1ProfileName(pl.profile)}/${av1LevelName(pl.level)}"
                }.distinct()

                val featureNames = listOf(
                    "intra-refresh",
                    "qp-bounds",
                    "encoding-statistics",
                    "hdr-editing",
                    "roi",
                    "low-latency",
                    "multiple-frames",
                    "frame-parsing"
                ).mapNotNull { feat ->
                    val sup = try { caps.isFeatureSupported(feat) } catch (_: Throwable) { false }
                    val req = try { caps.isFeatureRequired(feat) } catch (_: Throwable) { false }
                    when {
                        req -> "$feat(REQ)"
                        sup -> feat
                        else -> null
                    }
                }

                val probe512SurfaceCq = probeAv1Format(
                    caps, mime, 512, 512,
                    MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface,
                    MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CQ, 75, false
                )
                val probes = listOf(
                    "512x512 Surface CQ(75)" to probe512SurfaceCq,
                    "512x512 YUVFlex CQ(75)" to probeAv1Format(caps, mime, 512, 512, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CQ, 75, false),
                    "512x512 Surface VBR" to probeAv1Format(caps, mime, 512, 512, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR, null, false),
                    "1024x1024 Surface CQ(75)" to probeAv1Format(caps, mime, 1024, 1024, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CQ, 75, false),
                    "4000x3000 Surface CQ(75)" to probeAv1Format(caps, mime, 4000, 3000, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CQ, 75, false),
                    "4000x3000 Surface VBR" to probeAv1Format(caps, mime, 4000, 3000, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR, null, false),
                    "512x512 Surface CQ 10bit" to probeAv1Format(caps, mime, 512, 512, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CQ, 75, true)
                )

                if (isHw && mime.equals("video/av01", ignoreCase = true)) {
                    hwAv1Found = true
                    if (inRegular) hwInRegular = true
                    if (cqSupported) hwSupportsCq = true
                    if (vidCaps?.isSizeSupported(512, 512) == true) hwSupportsTile512 = true
                    if (probe512SurfaceCq) hwProbeSurfaceCq512 = true
                }

                val maxInst = caps.maxSupportedInstances
                val wRange = vidCaps?.supportedWidths?.let { "${it.lower}..${it.upper}" } ?: "n/a"
                val hRange = vidCaps?.supportedHeights?.let { "${it.lower}..${it.upper}" } ?: "n/a"
                val align = if (vidCaps != null) "${vidCaps.widthAlignment}x${vidCaps.heightAlignment}" else "n/a"
                val brRange = vidCaps?.bitrateRange?.let { "${it.lower}..${it.upper}" } ?: "n/a"
                val fpsRange = vidCaps?.supportedFrameRates?.let { "${it.lower}..${it.upper}" } ?: "n/a"
                val perfPoints = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && vidCaps != null) {
                    vidCaps.supportedPerformancePoints?.joinToString(", ") { it.toString() }.orEmpty().ifBlank { "none" }
                } else "n/a"

                sb.appendLine("")
                sb.appendLine("Codec: ${info.name} (canonical=$canonical)")
                sb.appendLine("  mime=$mime | HW=$isHw | SW=$isSw | vendor=$isVendor | alias=$isAlias | inRegular=$inRegular (idx=${regIdx ?: -1}) | maxInst=$maxInst")
                sb.appendLine("  bitrateModes: CQ=$cqSupported, VBR=$vbrSupported, CBR=$cbrSupported, CBR_FD=$cbrFdSupported")
                sb.appendLine("  qualityRange=$qualityRange | complexityRange=$complexityRange")
                sb.appendLine("  widths=$wRange | heights=$hRange | align=$align | bitrate=$brRange | fps=$fpsRange")
                sb.appendLine("  tiles/sizes: ${sizeSupportList.joinToString(", ")}")
                sb.appendLine("  colorFormats: ${colorNames.joinToString(", ")}")
                sb.appendLine("  profiles/levels: ${profileNames.joinToString(", ").ifBlank { "none" }}")
                sb.appendLine("  features: ${featureNames.joinToString(", ").ifBlank { "none" }}")
                sb.appendLine("  perfPoints: $perfPoints")
                sb.appendLine("  defaultFormat: ${caps.defaultFormat}")
                sb.appendLine("  formatProbes:")
                probes.forEach { (label, ok) ->
                    sb.appendLine("    - $label => ${if (ok) "SUPPORTED" else "NO"}")
                }

                encodersJson.put(
                    JSONObject()
                        .put("name", info.name)
                        .put("canonicalName", canonical)
                        .put("mime", mime)
                        .put("isHardwareAccelerated", isHw)
                        .put("isSoftwareOnly", isSw)
                        .put("isVendor", isVendor)
                        .put("isAlias", isAlias)
                        .put("inRegularCodecs", inRegular)
                        .put("regularIndex", regIdx ?: -1)
                        .put("maxSupportedInstances", maxInst)
                        .put("cqSupported", cqSupported)
                        .put("vbrSupported", vbrSupported)
                        .put("cbrSupported", cbrSupported)
                        .put("cbrFdSupported", cbrFdSupported)
                        .put("qualityRange", qualityRange)
                        .put("complexityRange", complexityRange)
                        .put("widths", wRange)
                        .put("heights", hRange)
                        .put("alignment", align)
                        .put("bitrateRange", brRange)
                        .put("fpsRange", fpsRange)
                        .put("sizes", JSONArray(sizeSupportList))
                        .put("colorFormats", JSONArray(colorNames))
                        .put("profiles", JSONArray(profileNames))
                        .put("features", JSONArray(featureNames))
                )
            }
        }

        sb.appendLine("")
        sb.appendLine("=== SUMMARY FOR AvifWriter ===")
        sb.appendLine("HW AV1 encoder present: $hwAv1Found (inRegular=$hwInRegular)")
        if (!hwAv1Found) {
            sb.appendLine("Note: Аппаратный AV1-энкодер не найден, кодирование идёт на CPU (отсюда нагрев).")
        } else {
            sb.appendLine("HW CQ=$hwSupportsCq | HW 512x512=$hwSupportsTile512 | Probe(512x512+Surface+CQ)=$hwProbeSurfaceCq512")
            if (!hwInRegular || !hwSupportsCq || !hwSupportsTile512 || !hwProbeSurfaceCq512) {
                sb.appendLine("Note: Есть ограничения у HW-энкодера; возможен откат AvifWriter в SOFTWARE_ENCODER_ONLY.")
            }
        }

        return JSONObject()
            .put("encoders", encodersJson)
            .put("report", sb.toString().trimEnd())
    }

    private fun probeAv1Format(
        caps: MediaCodecInfo.CodecCapabilities,
        mime: String,
        w: Int,
        h: Int,
        colorFormat: Int,
        bitrateMode: Int,
        quality: Int?,
        bit10: Boolean
    ): Boolean {
        return try {
            val fmt = MediaFormat.createVideoFormat(mime, w, h)
            fmt.setInteger(MediaFormat.KEY_COLOR_FORMAT, colorFormat)
            fmt.setInteger(MediaFormat.KEY_BITRATE_MODE, bitrateMode)
            if (bitrateMode == MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CQ && quality != null) {
                fmt.setInteger(MediaFormat.KEY_QUALITY, quality)
            } else {
                fmt.setInteger(MediaFormat.KEY_BIT_RATE, 2_000_000)
            }
            fmt.setInteger(MediaFormat.KEY_FRAME_RATE, 1)
            fmt.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 0)
            if (bit10) {
                fmt.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AV1ProfileMain10)
            }
            caps.isFormatSupported(fmt)
        } catch (_: Throwable) {
            false
        }
    }

    private fun colorFormatName(cf: Int): String = when (cf) {
        MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface -> "Surface"
        MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible -> "YUV420Flexible"
        MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar -> "YUV420Planar"
        MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420PackedPlanar -> "YUV420PackedPlanar"
        MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar -> "YUV420SemiPlanar"
        MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420PackedSemiPlanar -> "YUV420PackedSemiPlanar"
        54 -> "YUVP010"
        0x7F00A010 -> "ABGR2101010"
        0x7FA30C04, 0x7FA30C06 -> "QCOM_YUV420SemiPlanar"
        else -> "ColorFmt"
    }

    private fun av1ProfileName(profile: Int): String = when (profile) {
        MediaCodecInfo.CodecProfileLevel.AV1ProfileMain8 -> "Main8"
        MediaCodecInfo.CodecProfileLevel.AV1ProfileMain10 -> "Main10"
        MediaCodecInfo.CodecProfileLevel.AV1ProfileMain10HDR10 -> "Main10HDR10"
        MediaCodecInfo.CodecProfileLevel.AV1ProfileMain10HDR10Plus -> "Main10HDR10+"
        else -> "Profile(0x${Integer.toHexString(profile)})"
    }

    private fun av1LevelName(level: Int): String = when (level) {
        MediaCodecInfo.CodecProfileLevel.AV1Level2 -> "2.0"
        MediaCodecInfo.CodecProfileLevel.AV1Level21 -> "2.1"
        MediaCodecInfo.CodecProfileLevel.AV1Level22 -> "2.2"
        MediaCodecInfo.CodecProfileLevel.AV1Level23 -> "2.3"
        MediaCodecInfo.CodecProfileLevel.AV1Level3 -> "3.0"
        MediaCodecInfo.CodecProfileLevel.AV1Level31 -> "3.1"
        MediaCodecInfo.CodecProfileLevel.AV1Level32 -> "3.2"
        MediaCodecInfo.CodecProfileLevel.AV1Level33 -> "3.3"
        MediaCodecInfo.CodecProfileLevel.AV1Level4 -> "4.0"
        MediaCodecInfo.CodecProfileLevel.AV1Level41 -> "4.1"
        MediaCodecInfo.CodecProfileLevel.AV1Level42 -> "4.2"
        MediaCodecInfo.CodecProfileLevel.AV1Level43 -> "4.3"
        MediaCodecInfo.CodecProfileLevel.AV1Level5 -> "5.0"
        MediaCodecInfo.CodecProfileLevel.AV1Level51 -> "5.1"
        MediaCodecInfo.CodecProfileLevel.AV1Level52 -> "5.2"
        MediaCodecInfo.CodecProfileLevel.AV1Level53 -> "5.3"
        MediaCodecInfo.CodecProfileLevel.AV1Level6 -> "6.0"
        MediaCodecInfo.CodecProfileLevel.AV1Level61 -> "6.1"
        MediaCodecInfo.CodecProfileLevel.AV1Level62 -> "6.2"
        MediaCodecInfo.CodecProfileLevel.AV1Level63 -> "6.3"
        else -> "L(0x${Integer.toHexString(level)})"
    }
}
