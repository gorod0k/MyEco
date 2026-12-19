package com.myeco.app

import android.content.Context
import org.json.JSONObject

data class AppConfig(
    val uiPath: String = DEFAULT_UI_PATH,
    val pluginsPath: String = DEFAULT_PLUGINS_PATH,
    val entryFile: String = DEFAULT_ENTRY_FILE,
    val fontZoom: Int = 100,
    val extraJson: String = DEFAULT_EXTRA_JSON,
    val isConfigured: Boolean = false
) {
    fun toJson(): JSONObject {
        val extra = try {
            JSONObject(extraJson.ifBlank { "{}" })
        } catch (_: Exception) {
            JSONObject()
        }
        return JSONObject().apply {
            put("uiPath", uiPath)
            put("pluginsPath", pluginsPath)
            put("entryFile", entryFile.ifBlank { DEFAULT_ENTRY_FILE })
            put("fontZoom", fontZoom.coerceIn(50, 200))
            put("extra", extra)
        }
    }

    companion object {
        const val DEFAULT_UI_PATH = "/sdcard/MyEco/ui"
        const val DEFAULT_PLUGINS_PATH = "/sdcard/MyEco/plugins"
        const val DEFAULT_ENTRY_FILE = "index.html"
        const val DEFAULT_EXTRA_JSON = """{
  "databases": {
    "main": "/sdcard/MyEco/data/main.db"
  },
  "plugins": []
}"""
    }
}

class ConfigManager(context: Context) {
    private val prefs = context.getSharedPreferences("myeco_config", Context.MODE_PRIVATE)

    fun load(): AppConfig {
        val ui = prefs.getString("uiPath", null)?.trim().orEmpty().ifBlank { AppConfig.DEFAULT_UI_PATH }
        val plugins = prefs.getString("pluginsPath", null)?.trim().orEmpty().ifBlank { AppConfig.DEFAULT_PLUGINS_PATH }
        val entry = prefs.getString("entryFile", null)?.trim().orEmpty().ifBlank { AppConfig.DEFAULT_ENTRY_FILE }
        val zoom = prefs.getInt("fontZoom", 100).coerceIn(50, 200)
        val extra = prefs.getString("extraJson", null)?.ifBlank { AppConfig.DEFAULT_EXTRA_JSON } ?: AppConfig.DEFAULT_EXTRA_JSON
        val configured = prefs.getBoolean("configured", false)
        return AppConfig(
            uiPath = ui,
            pluginsPath = plugins,
            entryFile = entry,
            fontZoom = zoom,
            extraJson = extra,
            isConfigured = configured
        )
    }

    fun save(config: AppConfig) {
        prefs.edit()
            .putString("uiPath", config.uiPath.trim().trimEnd('/'))
            .putString("pluginsPath", config.pluginsPath.trim().trimEnd('/'))
            .putString("entryFile", config.entryFile.trim().ifBlank { AppConfig.DEFAULT_ENTRY_FILE })
            .putInt("fontZoom", config.fontZoom.coerceIn(50, 200))
            .putString("extraJson", config.extraJson.ifBlank { "{}" })
            .putBoolean("configured", true)
            .apply()
    }
}
