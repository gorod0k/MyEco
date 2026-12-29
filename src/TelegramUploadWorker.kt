package com.myeco.app

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

class TelegramUploadWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val outboxDir = BackupManager.getOutboxDir(applicationContext)
        val jobs = outboxDir.listFiles()
            ?.filter { it.isFile && it.name.endsWith(".json") }
            ?.sortedBy { it.name }
            ?: return Result.success()

        if (jobs.isEmpty()) return Result.success()

        val http = HttpHelper()
        var needRetry = false

        for (metaFile in jobs) {
            val meta = try {
                JSONObject(metaFile.readText(Charsets.UTF_8))
            } catch (_: Throwable) {
                metaFile.delete()
                continue
            }

            val historyId = meta.optString("historyId", "")
            val botToken = meta.optString("botToken", "")
            val chatId = meta.optString("chatId", "")
            val zipPath = meta.optString("zipPath", "")
            val fileName = meta.optString("fileName", "backup.zip")
            val caption = meta.optString("caption", "MyEco Backup")

            val zipFile = File(zipPath)
            if (!zipFile.exists() || !zipFile.isFile) {
                BackupManager.updateHistoryEntry(applicationContext, historyId) {
                    it.put("tgStatus", "error: Архив не найден")
                }
                metaFile.delete()
                continue
            }

            try {
                val req = JSONObject()
                    .put("url", "https://api.telegram.org/bot$botToken/sendDocument")
                    .put("method", "POST")
                    .put("timeoutMs", 180_000)
                    .put(
                        "multipart",
                        JSONObject()
                            .put(
                                "fields",
                                JSONObject()
                                    .put("chat_id", chatId)
                                    .put("caption", caption)
                            )
                            .put(
                                "files",
                                JSONArray().put(
                                    JSONObject()
                                        .put("field", "document")
                                        .put("path", zipFile.absolutePath)
                                        .put("fileName", fileName)
                                        .put("mimeType", "application/zip")
                                )
                            )
                    )

                val res = http.request(req)
                val status = res.optInt("status", 0)
                val okHttp = res.optBoolean("ok", false)
                val body = res.optString("body", "")
                val tgOk = okHttp && try { JSONObject(body).optBoolean("ok", false) } catch (_: Throwable) { false }

                if (tgOk) {
                    zipFile.delete()
                    metaFile.delete()
                    BackupManager.updateHistoryEntry(applicationContext, historyId) {
                        it.put("tgStatus", "sent")
                        it.put("tgSentAt", System.currentTimeMillis())
                    }
                    BackupManager.showSilentNotify(
                        applicationContext,
                        "Бэкап отправлен в Telegram ✓",
                        fileName
                    )
                } else if (status in 400..499 && status != 429) {
                    val desc = try { JSONObject(body).optString("description", "HTTP $status") } catch (_: Throwable) { "HTTP $status" }
                    zipFile.delete()
                    metaFile.delete()
                    BackupManager.updateHistoryEntry(applicationContext, historyId) {
                        it.put("tgStatus", "error: $desc")
                    }
                    BackupManager.showSilentNotify(
                        applicationContext,
                        "Ошибка отправки в Telegram",
                        desc
                    )
                } else {
                    BackupManager.updateHistoryEntry(applicationContext, historyId) {
                        it.put("tgStatus", "pending (повтор после HTTP $status)")
                    }
                    needRetry = true
                }
            } catch (t: Throwable) {
                BackupManager.updateHistoryEntry(applicationContext, historyId) {
                    it.put("tgStatus", "pending (ожидает сеть)")
                }
                needRetry = true
            }
        }

        return if (needRetry) Result.retry() else Result.success()
    }
}
