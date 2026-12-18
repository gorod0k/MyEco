package com.myeco.app

import android.content.Context
import org.json.JSONObject

data class AppConfig(
    val uiPath: String = "",
    val pluginsPath: String = "",
    val entryFile: String = "index.html",
    val extraJson: String = DEFAULT_EXTRA_JSON
) {
    fun isConfigured(): Boolean = uiPath.isNotBlank() && pluginsPath.isNotBlank()

    fun toJson(): JSONObject {
        val extra = try {
            JSONObject(extraJson.ifBlank { "{}" })
        } catch (_: Exception) {
            JSONObject()
        }
        return JSONObject().apply {
            put("uiPath", uiPath)
            put("pluginsPath", pluginsPath)
            put("entryFile", entryFile.ifBlank { "index.html" })
            put("extra", extra)
        }
    }

    companion object {
        const val DEFAULT_EXTRA_JSON = """{
  "roots": [
    { "id": "dcim", "title": "Камера", "path": "/sdcard/DCIM/Camera" },
    { "id": "pictures", "title": "Изображения", "path": "/sdcard/Pictures" }
  ],
  "databases": {
    "main": "/sdcard/MyEco/data/main.db"
  },
  "plugins": ["photo-viewer", "tags", "metadata"]
}"""
    }
}

class ConfigManager(context: Context) {
    private val prefs = context.getSharedPreferences("myeco_config", Context.MODE_PRIVATE)

    fun load(): AppConfig = AppConfig(
        uiPath = prefs.getString("uiPath", "")?.trim() ?: "",
        pluginsPath = prefs.getString("pluginsPath", "")?.trim() ?: "",
        entryFile = prefs.getString("entryFile", "index.html")?.trim().orEmpty().ifBlank { "index.html" },
        extraJson = prefs.getString("extraJson", AppConfig.DEFAULT_EXTRA_JSON) ?: AppConfig.DEFAULT_EXTRA_JSON
    )

    fun save(config: AppConfig) {
        prefs.edit()
            .putString("uiPath", config.uiPath.trim().trimEnd('/'))
            .putString("pluginsPath", config.pluginsPath.trim().trimEnd('/'))
            .putString("entryFile", config.entryFile.trim().ifBlank { "index.html" })
            .putString("extraJson", config.extraJson.ifBlank { "{}" })
            .apply()
    }
}
