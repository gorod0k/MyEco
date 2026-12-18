package com.myeco.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class NotificationReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getIntExtra(NotificationHelper.EXTRA_ID, (System.currentTimeMillis() % 100000).toInt())
        val channelId = intent.getStringExtra(NotificationHelper.EXTRA_CHANNEL) ?: NotificationHelper.DEFAULT_CHANNEL
        val title = intent.getStringExtra(NotificationHelper.EXTRA_TITLE) ?: "MyEco"
        val text = intent.getStringExtra(NotificationHelper.EXTRA_TEXT) ?: ""
        val bigText = intent.getStringExtra(NotificationHelper.EXTRA_BIG_TEXT)
        val payload = intent.getStringExtra(NotificationHelper.EXTRA_PAYLOAD)

        NotificationHelper.showBasic(
            context = context,
            id = id,
            channelId = channelId,
            title = title,
            text = text,
            bigText = bigText,
            payload = payload
        )
    }
}
