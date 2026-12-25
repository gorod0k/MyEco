package com.myeco.app

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject

class NotificationHelper(private val context: Context) {

    companion object {
        const val DEFAULT_CHANNEL = "myeco_default"
        const val PROGRESS_CHANNEL = "myeco_progress"
        const val EXTRA_ID = "myeco_notify_id"
        const val EXTRA_CHANNEL = "myeco_notify_channel"
        const val EXTRA_TITLE = "myeco_notify_title"
        const val EXTRA_TEXT = "myeco_notify_text"
        const val EXTRA_BIG_TEXT = "myeco_notify_big_text"
        const val EXTRA_PAYLOAD = "myeco_notify_payload"
        const val EXTRA_ACTION_ID = "myeco_notify_action_id"
        const val REQ_POST_NOTIFICATIONS = 1002

        fun ensureChannel(
            context: Context,
            id: String = DEFAULT_CHANNEL,
            name: String = "MyEco",
            importance: Int = NotificationManager.IMPORTANCE_DEFAULT,
            description: String? = null
        ) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(id) == null) {
                val ch = NotificationChannel(id, name, importance).apply {
                    if (!description.isNullOrBlank()) this.description = description
                }
                nm.createNotificationChannel(ch)
            }
        }

        fun showBasic(
            context: Context,
            id: Int,
            channelId: String,
            title: CharSequence,
            text: CharSequence,
            bigText: String? = null,
            payload: String? = null,
            ongoing: Boolean = false,
            autoCancel: Boolean = true,
            progress: Int = -1,
            maxProgress: Int = 100,
            indeterminate: Boolean = false,
            actions: JSONArray? = null,
            onlyAlertOnce: Boolean = false
        ) {
            ensureChannel(context, channelId)
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

            val clickIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(EXTRA_ID, id)
                if (payload != null) putExtra(EXTRA_PAYLOAD, payload)
            }
            val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            val clickPi = PendingIntent.getActivity(context, id * 100, clickIntent, piFlags)

            val builder = NotificationCompat.Builder(context, channelId)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(text)
                .setOngoing(ongoing)
                .setAutoCancel(autoCancel)
                .setOnlyAlertOnce(onlyAlertOnce)
                .setSilent(onlyAlertOnce)
                .setContentIntent(clickPi)

            if (!bigText.isNullOrBlank()) {
                builder.setStyle(NotificationCompat.BigTextStyle().bigText(bigText))
            }
            if (progress >= 0 || indeterminate) {
                builder.setProgress(maxProgress, progress.coerceAtLeast(0), indeterminate)
            }

            if (actions != null) {
                for (i in 0 until actions.length()) {
                    val act = actions.getJSONObject(i)
                    val actId = act.getString("id")
                    val actTitle = act.getString("title")
                    val actIntent = Intent(context, MainActivity::class.java).apply {
                        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                        putExtra(EXTRA_ID, id)
                        putExtra(EXTRA_ACTION_ID, actId)
                        if (payload != null) putExtra(EXTRA_PAYLOAD, payload)
                    }
                    val actPi = PendingIntent.getActivity(context, id * 100 + i + 1, actIntent, piFlags)
                    builder.addAction(0, actTitle, actPi)
                }
            }

            nm.notify(id, builder.build())
        }
    }

    init {
        ensureChannel(context)
    }

    fun hasPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        } else {
            NotificationManagerCompat.from(context).areNotificationsEnabled()
        }
    }

    fun requestPermission(activity: Activity): JSONObject {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !hasPermission()) {
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_POST_NOTIFICATIONS)
            return JSONObject().put("requested", true)
        }
        return JSONObject().put("granted", hasPermission())
    }

    fun createChannel(params: JSONObject): JSONObject {
        val id = params.getString("id")
        val name = params.optString("name", id)
        val desc = params.optString("description", "")
        val imp = when (params.optString("importance", "default").lowercase()) {
            "high" -> NotificationManager.IMPORTANCE_HIGH
            "low" -> NotificationManager.IMPORTANCE_LOW
            "min" -> NotificationManager.IMPORTANCE_MIN
            else -> NotificationManager.IMPORTANCE_DEFAULT
        }
        ensureChannel(context, id, name, imp, desc)
        return JSONObject().put("ok", true)
    }

    fun show(params: JSONObject): JSONObject {
        val id = params.optInt("id", (System.currentTimeMillis() % 100000).toInt())
        val payloadObj = params.opt("payload")
        val payloadStr = payloadObj?.toString()
        showBasic(
            context = context,
            id = id,
            channelId = params.optString("channelId", DEFAULT_CHANNEL),
            title = params.optString("title", "MyEco"),
            text = params.optString("text", ""),
            bigText = params.optString("bigText", ""),
            payload = payloadStr,
            ongoing = params.optBoolean("ongoing", false),
            autoCancel = params.optBoolean("autoCancel", true),
            progress = params.optInt("progress", -1),
            maxProgress = params.optInt("maxProgress", 100),
            indeterminate = params.optBoolean("indeterminate", false),
            actions = params.optJSONArray("actions"),
            onlyAlertOnce = params.optBoolean("onlyAlertOnce", false)
        )
        return JSONObject().put("ok", true).put("id", id)
    }

    fun cancel(id: Int): JSONObject {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(id)
        return JSONObject().put("ok", true)
    }

    fun cancelAll(): JSONObject {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancelAll()
        return JSONObject().put("ok", true)
    }

    fun getActive(): JSONArray {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val arr = JSONArray()
        nm.activeNotifications.forEach { sbn ->
            val extras = sbn.notification.extras
            arr.put(
                JSONObject()
                    .put("id", sbn.id)
                    .put("title", extras.getCharSequence("android.title")?.toString() ?: "")
                    .put("text", extras.getCharSequence("android.text")?.toString() ?: "")
                    .put("postTime", sbn.postTime)
            )
        }
        return arr
    }

    fun schedule(params: JSONObject): JSONObject {
        val id = params.optInt("id", (System.currentTimeMillis() % 100000).toInt())
        val triggerAtMs = params.getLong("triggerAtMs")
        val intent = Intent(context, NotificationReceiver::class.java).apply {
            putExtra(EXTRA_ID, id)
            putExtra(EXTRA_CHANNEL, params.optString("channelId", DEFAULT_CHANNEL))
            putExtra(EXTRA_TITLE, params.optString("title", "MyEco"))
            putExtra(EXTRA_TEXT, params.optString("text", ""))
            if (params.has("bigText")) putExtra(EXTRA_BIG_TEXT, params.optString("bigText"))
            params.opt("payload")?.let { putExtra(EXTRA_PAYLOAD, it.toString()) }
        }
        val pi = PendingIntent.getBroadcast(
            context,
            id,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
        } else {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
        }
        return JSONObject().put("ok", true).put("id", id)
    }

    fun cancelScheduled(id: Int): JSONObject {
        val intent = Intent(context, NotificationReceiver::class.java)
        val pi = PendingIntent.getBroadcast(
            context,
            id,
            intent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )
        if (pi != null) {
            val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            am.cancel(pi)
            pi.cancel()
        }
        return JSONObject().put("ok", true)
    }
}
