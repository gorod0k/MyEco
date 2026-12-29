package com.myeco.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

class NotificationReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getIntExtra(NotificationHelper.EXTRA_ID, (System.currentTimeMillis() % 100000).toInt())
        NotificationHelper.removeScheduledFromPrefs(context, id)

        val isAlarm = intent.getBooleanExtra(NotificationHelper.EXTRA_IS_ALARM, false)
        val channelId = intent.getStringExtra(NotificationHelper.EXTRA_CHANNEL) ?: NotificationHelper.ALARM_NORMAL_CHANNEL
        val title = intent.getStringExtra(NotificationHelper.EXTRA_TITLE) ?: "MyEco"
        val text = intent.getStringExtra(NotificationHelper.EXTRA_TEXT) ?: ""
        val bigText = intent.getStringExtra(NotificationHelper.EXTRA_BIG_TEXT)
        val payload = intent.getStringExtra(NotificationHelper.EXTRA_PAYLOAD)
        val ongoing = intent.getBooleanExtra(NotificationHelper.EXTRA_ONGOING, false)
        val autoCancel = intent.getBooleanExtra(NotificationHelper.EXTRA_AUTO_CANCEL, !ongoing)

        if (isAlarm) {
            val svc = Intent(context, AlarmRingService::class.java).apply {
                putExtra(NotificationHelper.EXTRA_ID, id)
                putExtra(NotificationHelper.EXTRA_TITLE, title)
                putExtra(NotificationHelper.EXTRA_TEXT, text)
                if (bigText != null) putExtra(NotificationHelper.EXTRA_BIG_TEXT, bigText)
                if (payload != null) putExtra(NotificationHelper.EXTRA_PAYLOAD, payload)
            }
            ContextCompat.startForegroundService(context, svc)
        } else {
            NotificationHelper.showBasic(
                context = context,
                id = id,
                channelId = channelId,
                title = title,
                text = text,
                bigText = bigText,
                payload = payload,
                ongoing = ongoing,
                autoCancel = autoCancel
            )
        }
    }
}
