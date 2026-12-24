package com.myeco.app

import android.app.Activity
import android.content.ClipData
import android.content.ClipDescription
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

class IntentHelper(private val activity: Activity) {

    fun hasPermission(permission: String): Boolean {
        return activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
    }

    fun requestPermission(permission: String, requestCode: Int = 1003): JSONObject {
        if (!hasPermission(permission)) {
            activity.requestPermissions(arrayOf(permission), requestCode)
            return JSONObject().put("requested", true).put("granted", false)
        }
        return JSONObject().put("requested", false).put("granted", true)
    }

    fun isInstalled(packageName: String): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                activity.packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                activity.packageManager.getPackageInfo(packageName, 0)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    fun queryApps(params: JSONObject): JSONObject {
        val intent = Intent().apply {
            val action = params.optString("action", "")
            if (action.isNotBlank()) this.action = action
            val type = params.optString("type", "")
            if (type.isNotBlank()) this.type = type
            val pkg = params.optString("packageName", "")
            if (pkg.isNotBlank()) this.`package` = pkg
        }

        val pm = activity.packageManager
        val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong()))
        } else {
            @Suppress("DEPRECATION")
            pm.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
        }

        val arr = JSONArray()
        list.forEach { ri ->
            val ai = ri.activityInfo ?: return@forEach
            arr.put(
                JSONObject()
                    .put("packageName", ai.packageName)
                    .put("className", ai.name)
                    .put("label", ri.loadLabel(pm).toString())
            )
        }
        return JSONObject().put("apps", arr)
    }

    fun startIntent(params: JSONObject): JSONObject {
        val mode = params.optString("mode", "activity").lowercase()
        val uriMode = params.optString("uriMode", "fileProvider")
        val intent = Intent()

        val action = params.optString("action", "")
        if (action.isNotBlank()) intent.action = action

        val rawDataUri = params.optString("dataUri", "")
        val rawDataPath = params.optString("dataFilePath", "")
        val dataUri: Uri? = when {
            rawDataUri.isNotBlank() -> Uri.parse(rawDataUri)
            rawDataPath.isNotBlank() -> resolveUri(rawDataPath, uriMode)
            else -> null
        }

        val mimeType = params.optString("type", "")
        when {
            dataUri != null && mimeType.isNotBlank() -> intent.setDataAndType(dataUri, mimeType)
            dataUri != null -> intent.data = dataUri
            mimeType.isNotBlank() -> intent.type = mimeType
        }

        val pkg = params.optString("packageName", "")
        if (pkg.isNotBlank()) intent.`package` = pkg

        params.optJSONObject("component")?.let { comp ->
            val cPkg = comp.getString("packageName")
            val cCls = comp.getString("className")
            intent.component = ComponentName(cPkg, cCls)
        }

        params.optJSONObject("extras")?.let { extras ->
            val keys = extras.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                when (val v = extras.get(k)) {
                    is Boolean -> intent.putExtra(k, v)
                    is Int -> intent.putExtra(k, v)
                    is Long -> intent.putExtra(k, v)
                    is Double -> intent.putExtra(k, v)
                    is JSONArray -> {
                        val strList = ArrayList<String>()
                        for (i in 0 until v.length()) strList.add(v.getString(i))
                        intent.putStringArrayListExtra(k, strList)
                    }
                    else -> intent.putExtra(k, v.toString())
                }
            }
        }

        params.optJSONObject("stringArrayExtras")?.let { arrExtras ->
            val keys = arrExtras.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = arrExtras.getJSONArray(k)
                val arr = Array(v.length()) { i -> v.getString(i) }
                intent.putExtra(k, arr)
            }
        }

        params.optJSONObject("uriExtras")?.let { uriExtras ->
            val keys = uriExtras.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = uriExtras.get(k)
                if (v is JSONArray) {
                    val uris = ArrayList<Uri>()
                    for (i in 0 until v.length()) {
                        uris.add(resolveUri(v.getString(i), uriMode))
                    }
                    intent.putParcelableArrayListExtra(k, uris)
                } else {
                    intent.putExtra(k, resolveUri(v.toString(), uriMode))
                }
            }
        }

        params.optJSONObject("clipData")?.let { cd ->
            val mimesArr = cd.optJSONArray("mimeTypes")
            val mimes = if (mimesArr != null && mimesArr.length() > 0) {
                Array(mimesArr.length()) { i -> mimesArr.getString(i) }
            } else {
                arrayOf(if (mimeType.isNotBlank()) mimeType else "*/*")
            }

            val uris = ArrayList<Uri>()
            cd.optJSONArray("paths")?.let { pArr ->
                for (i in 0 until pArr.length()) uris.add(resolveUri(pArr.getString(i), uriMode))
            }
            cd.optJSONArray("uris")?.let { uArr ->
                for (i in 0 until uArr.length()) uris.add(Uri.parse(uArr.getString(i)))
            }

            if (uris.isNotEmpty()) {
                val clip = ClipData(ClipDescription("files", mimes), ClipData.Item(uris[0]))
                for (i in 1 until uris.size) {
                    clip.addItem(ClipData.Item(uris[i]))
                }
                intent.clipData = clip
            }
        }

        params.opt("flags")?.let { f ->
            when (f) {
                is Int -> intent.addFlags(f)
                is JSONArray -> {
                    for (i in 0 until f.length()) {
                        val item = f.get(i)
                        if (item is Int) intent.addFlags(item)
                        else intent.addFlags(parseFlag(item.toString()))
                    }
                }
            }
        }

        if (mode == "foregroundservice") {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                activity.startForegroundService(intent)
            } else {
                activity.startService(intent)
            }
            return JSONObject().put("ok", true)
        }

        activity.runOnUiThread {
            when (mode) {
                "chooser" -> {
                    val title = params.optString("chooserTitle", "Открыть с помощью")
                    val chooser = Intent.createChooser(intent, title).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    activity.startActivity(chooser)
                }
                "broadcast" -> activity.sendBroadcast(intent)
                "service" -> activity.startService(intent)
                else -> activity.startActivity(intent)
            }
        }

        return JSONObject().put("ok", true)
    }

    private fun resolveUri(pathOrUri: String, uriMode: String): Uri {
        if (pathOrUri.startsWith("content://") ||
            pathOrUri.startsWith("http://") ||
            pathOrUri.startsWith("https://") ||
            pathOrUri.startsWith("file://")
        ) {
            return Uri.parse(pathOrUri)
        }
        val file = File(pathOrUri)
        if (uriMode == "mediaStore") {
            queryMediaStoreUri(file)?.let { return it }
        }
        return FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
    }

    private fun queryMediaStoreUri(file: File): Uri? {
        val projection = arrayOf(MediaStore.MediaColumns._ID)
        val selection = "${MediaStore.MediaColumns.DATA} = ?"
        val args = arrayOf(file.absolutePath)
        activity.contentResolver.query(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            projection,
            selection,
            args,
            null
        )?.use { cursor ->
            if (cursor.moveToFirst()) {
                val id = cursor.getLong(0)
                return Uri.withAppendedPath(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id.toString())
            }
        }
        return null
    }

    private fun parseFlag(name: String): Int {
        return when (name) {
            "FLAG_GRANT_READ_URI_PERMISSION" -> Intent.FLAG_GRANT_READ_URI_PERMISSION
            "FLAG_GRANT_WRITE_URI_PERMISSION" -> Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            "FLAG_ACTIVITY_NEW_TASK" -> Intent.FLAG_ACTIVITY_NEW_TASK
            "FLAG_ACTIVITY_CLEAR_TASK" -> Intent.FLAG_ACTIVITY_CLEAR_TASK
            "FLAG_ACTIVITY_CLEAR_TOP" -> Intent.FLAG_ACTIVITY_CLEAR_TOP
            "FLAG_ACTIVITY_SINGLE_TOP" -> Intent.FLAG_ACTIVITY_SINGLE_TOP
            "FLAG_ACTIVITY_NO_HISTORY" -> Intent.FLAG_ACTIVITY_NO_HISTORY
            "FLAG_ACTIVITY_MULTIPLE_TASK" -> Intent.FLAG_ACTIVITY_MULTIPLE_TASK
            else -> throw IllegalArgumentException("Unknown intent flag: $name")
        }
    }
}
