package com.myeco.app

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import net.lingala.zip4j.ZipFile
import net.lingala.zip4j.model.ZipParameters
import net.lingala.zip4j.model.enums.AesKeyStrength
import net.lingala.zip4j.model.enums.CompressionLevel
import net.lingala.zip4j.model.enums.CompressionMethod
import net.lingala.zip4j.model.enums.EncryptionMethod
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class BackupWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val cfg = BackupManager.loadConfig(applicationContext)
        val dataDir = cfg.optString("dataDir", "/sdcard/MyEco/data").trim().trimEnd('/')
        val backupDir = cfg.optString("backupDir", "/sdcard/MyEco/backups").trim().trimEnd('/')
        val keepCount = cfg.optInt("keepCount", 7).coerceIn(1, 100)
        val includePluginSettings = cfg.optBoolean("includePluginSettings", true)
        val includeCoreConfig = cfg.optBoolean("includeCoreConfig", true)
        val extraFiles = cfg.optJSONArray("extraFiles")
        val extraDirs = cfg.optJSONArray("extraDirs")
        val tgEnabled = cfg.optBoolean("tgEnabled", false)
        val tgToken = cfg.optString("tgBotToken", "").trim()
        val tgChatId = cfg.optString("tgChatId", "").trim()
        val tgPassword = cfg.optString("tgPassword", "")

        val nowMs = System.currentTimeMillis()
        val tsLabel = SimpleDateFormat("yyyy-MM-dd_HH-mm-ss", Locale.US).format(Date(nowMs))
        val stageDir = File(applicationContext.cacheDir, "backup_stage_$tsLabel")
        var localZipFile: File? = null

        try {
            stageDir.mkdirs()

            // 1. Все БД (*.db / *.sqlite) в dataDir с консистентным сбросом WAL
            var dbCount = 0
            if (dataDir.isNotBlank()) {
                val dDir = File(dataDir)
                if (dDir.exists() && dDir.isDirectory) {
                    val dbStage = File(stageDir, "databases").apply { mkdirs() }
                    val dbFiles = dDir.listFiles()?.filter { f ->
                        f.isFile && (f.name.endsWith(".db", ignoreCase = true) || f.name.endsWith(".sqlite", ignoreCase = true))
                    } ?: emptyList()
                    for (dbF in dbFiles) {
                        DbManager.shared.checkpointAndCopyByPath(dbF, File(dbStage, dbF.name))
                        dbCount++
                    }
                }
            }

            // 2. Конфиг ядра
            val coreCfg = ConfigManager(applicationContext).load()
            if (includeCoreConfig) {
                File(stageDir, "core_config.json").writeText(coreCfg.toJson().toString(2), Charsets.UTF_8)
            }

            // 3. Все settings.json плагинов
            if (includePluginSettings && coreCfg.pluginsPath.isNotBlank()) {
                val pRoot = File(coreCfg.pluginsPath)
                if (pRoot.exists() && pRoot.isDirectory) {
                    val pStage = File(stageDir, "plugin_settings")
                    pRoot.listFiles()?.forEach { pDir ->
                        if (pDir.isDirectory) {
                            val stFile = File(pDir, "settings.json")
                            if (stFile.exists() && stFile.isFile) {
                                val dst = File(File(pStage, pDir.name), "settings.json")
                                dst.parentFile?.mkdirs()
                                stFile.copyTo(dst, overwrite = true)
                            }
                        }
                    }
                }
            }

            // 4. Дополнительные файлы (логи и т.д.)
            if (extraFiles != null) {
                val fStage = File(stageDir, "files")
                for (i in 0 until extraFiles.length()) {
                    val p = extraFiles.optString(i, "").trim()
                    if (p.isBlank()) continue
                    val src = File(p)
                    if (src.exists() && src.isFile) {
                        fStage.mkdirs()
                        src.copyTo(File(fStage, src.name), overwrite = true)
                    }
                }
            }

            // 5. Дополнительные папки (например, fin_attach)
            if (extraDirs != null) {
                val dStage = File(stageDir, "folders")
                for (i in 0 until extraDirs.length()) {
                    val p = extraDirs.optString(i, "").trim()
                    if (p.isBlank()) continue
                    val src = File(p)
                    if (src.exists() && src.isDirectory) {
                        val dst = File(dStage, src.name)
                        dst.mkdirs()
                        src.copyRecursively(dst, overwrite = true)
                    }
                }
            }

            // 6. Локальный обычный ZIP без пароля
            val outDir = File(backupDir).apply { mkdirs() }
            val zipName = "myeco_backup_$tsLabel.zip"
            localZipFile = File(outDir, zipName)
            packDirectoryContents(stageDir, localZipFile, password = "")
            val localSize = localZipFile.length()

            // Ротация старых копий
            val allZips = outDir.listFiles()
                ?.filter { it.isFile && it.name.startsWith("myeco_backup_") && it.name.endsWith(".zip") }
                ?.sortedByDescending { it.lastModified() }
                ?: emptyList()
            if (allZips.size > keepCount) {
                for (oldZip in allZips.drop(keepCount)) {
                    try { oldZip.delete() } catch (_: Throwable) {}
                }
            }

            // 7. Запароленный AES-256 ZIP для Telegram (если включён)
            var tgStatus = "disabled"
            var tgSize = 0L
            if (tgEnabled && tgToken.isNotBlank() && tgChatId.isNotBlank()) {
                val outboxDir = BackupManager.getOutboxDir(applicationContext)
                val tgZip = File(outboxDir, zipName)
                packDirectoryContents(stageDir, tgZip, password = tgPassword)
                tgSize = tgZip.length()

                if (tgSize > BackupManager.TG_MAX_BYTES) {
                    tgZip.delete()
                    tgStatus = "error: Размер ${formatSize(tgSize)} > 50 МБ (лимит Telegram)"
                } else {
                    val meta = JSONObject()
                        .put("historyId", tsLabel)
                        .put("botToken", tgToken)
                        .put("chatId", tgChatId)
                        .put("zipPath", tgZip.absolutePath)
                        .put("fileName", zipName)
                        .put("caption", "MyEco Backup $tsLabel (DB: $dbCount, AES-256)")
                    File(outboxDir, "$tsLabel.json").writeText(meta.toString(), Charsets.UTF_8)
                    tgStatus = "pending"
                    BackupManager.enqueueTelegramUpload(applicationContext)
                }
            } else if (tgEnabled) {
                tgStatus = "error: Не указан Bot Token или Chat ID"
            }

            BackupManager.appendHistoryEntry(
                applicationContext,
                JSONObject()
                    .put("id", tsLabel)
                    .put("createdAt", nowMs)
                    .put("fileName", zipName)
                    .put("localPath", localZipFile.absolutePath)
                    .put("localSize", localSize)
                    .put("localOk", true)
                    .put("dbCount", dbCount)
                    .put("tgStatus", tgStatus)
                    .put("tgSize", tgSize)
            )

            val notifyText = when {
                tgStatus == "pending" -> "Локально: ${formatSize(localSize)} · Telegram: отправка / ожидание сети"
                tgStatus.startsWith("error:") -> "Локально: ${formatSize(localSize)} · TG: $tgStatus"
                else -> "Локально сохранено: ${formatSize(localSize)} (БД: $dbCount)"
            }
            BackupManager.showSilentNotify(applicationContext, "Бэкап MyEco", notifyText)
            return Result.success()
        } catch (t: Throwable) {
            BackupManager.appendHistoryEntry(
                applicationContext,
                JSONObject()
                    .put("id", tsLabel)
                    .put("createdAt", nowMs)
                    .put("fileName", "myeco_backup_$tsLabel.zip")
                    .put("localPath", localZipFile?.absolutePath ?: "")
                    .put("localSize", 0L)
                    .put("localOk", false)
                    .put("error", t.message ?: t.javaClass.simpleName)
                    .put("tgStatus", "skipped")
            )
            BackupManager.showSilentNotify(applicationContext, "Ошибка бэкапа MyEco", t.message ?: "Ошибка")
            return Result.failure()
        } finally {
            try { stageDir.deleteRecursively() } catch (_: Throwable) {}
        }
    }

    private fun packDirectoryContents(sourceDir: File, destZip: File, password: String) {
        if (destZip.exists()) destZip.delete()
        val zf = if (password.isNotEmpty()) ZipFile(destZip, password.toCharArray()) else ZipFile(destZip)
        val params = ZipParameters().apply {
            compressionMethod = CompressionMethod.DEFLATE
            compressionLevel = CompressionLevel.NORMAL
            if (password.isNotEmpty()) {
                isEncryptFiles = true
                encryptionMethod = EncryptionMethod.AES
                aesKeyStrength = AesKeyStrength.KEY_STRENGTH_256
            }
        }
        sourceDir.listFiles()?.forEach { child ->
            if (child.isDirectory) {
                zf.addFolder(child, params)
            } else if (child.isFile) {
                zf.addFile(child, params)
            }
        }
    }

    private fun formatSize(bytes: Long): String {
        val kb = 1024.0
        val mb = kb * 1024.0
        return when {
            bytes >= mb -> String.format(Locale.US, "%.1f МБ", bytes / mb)
            bytes >= kb -> "${kotlin.math.round(bytes / kb).toInt()} КБ"
            else -> "$bytes Б"
        }
    }
}
