package com.myeco.app

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.IBinder
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat

class AlarmRingService : Service() {

    companion object {
        const val ACTION_STOP_SILENCE = "com.myeco.app.ACTION_ALARM_STOP_SILENCE"
        const val ACTION_STOP_OPEN = "com.myeco.app.ACTION_ALARM_STOP_OPEN"
        const val RING_FG_NOTIFY_ID = 49999

        @Volatile
        var currentNotifyId: Int = 0
            private set

        @Volatile
        var currentTitle: String = ""
            private set

        @Volatile
        var currentText: String = ""
            private set

        @Volatile
        var currentBigText: String? = null
            private set

        @Volatile
        var currentPayload: String? = null
            private set

        @Volatile
        var isRinging: Boolean = false
            private set
    }

    private var mediaPlayer: MediaPlayer? = null
    private var vibrator: Vibrator? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        NotificationHelper.ensureAlarmChannels(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        if (action == ACTION_STOP_SILENCE || action == ACTION_STOP_OPEN) {
            stopAlarmAndPostPinned(openCard = (action == ACTION_STOP_OPEN))
            return START_NOT_STICKY
        }

        val id = intent?.getIntExtra(NotificationHelper.EXTRA_ID, 50000) ?: 50000
        val title = intent?.getStringExtra(NotificationHelper.EXTRA_TITLE) ?: "Важное напоминание"
        val text = intent?.getStringExtra(NotificationHelper.EXTRA_TEXT) ?: ""
        val bigText = intent?.getStringExtra(NotificationHelper.EXTRA_BIG_TEXT)
        val payload = intent?.getStringExtra(NotificationHelper.EXTRA_PAYLOAD)

        currentNotifyId = id
        currentTitle = title
        currentText = text
        currentBigText = bigText
        currentPayload = payload
        isRinging = true

        val fgNote = buildFullScreenNotification(id, title, text, bigText, payload)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(RING_FG_NOTIFY_ID, fgNote, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(RING_FG_NOTIFY_ID, fgNote)
        }

        startRinging()
        launchFullScreenUi(id, title, bigText ?: text)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stopRinging()
        isRinging = false
        super.onDestroy()
    }

    private fun stopAlarmAndPostPinned(openCard: Boolean) {
        val id = currentNotifyId
        val title = currentTitle.ifBlank { "Напоминание" }
        val text = currentText
        val bigText = currentBigText
        val payload = currentPayload

        stopRinging()
        isRinging = false

        if (id > 0) {
            NotificationHelper.showBasic(
                context = this,
                id = id,
                channelId = NotificationHelper.ALARM_NORMAL_CHANNEL,
                title = title,
                text = text,
                bigText = bigText,
                payload = payload,
                ongoing = true,
                autoCancel = false
            )
        }

        if (openCard && id > 0) {
            val openIntent = Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(NotificationHelper.EXTRA_ID, id)
                if (payload != null) putExtra(NotificationHelper.EXTRA_PAYLOAD, payload)
            }
            try { startActivity(openIntent) } catch (_: Throwable) {}
        }

        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun buildFullScreenNotification(
        id: Int,
        title: String,
        text: String,
        bigText: String?,
        payload: String?
    ): Notification {
        val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

        val fsIntent = Intent(this, AlarmRingActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NO_USER_ACTION
            putExtra(NotificationHelper.EXTRA_ID, id)
            putExtra(NotificationHelper.EXTRA_TITLE, title)
            putExtra(NotificationHelper.EXTRA_TEXT, bigText ?: text)
        }
        val fsPi = PendingIntent.getActivity(this, 701, fsIntent, piFlags)

        val openMainIntent = Intent(this, AlarmRingService::class.java).apply {
            action = ACTION_STOP_OPEN
        }
        val openMainPi = PendingIntent.getService(this, 702, openMainIntent, piFlags)

        val builder = NotificationCompat.Builder(this, NotificationHelper.ALARM_URGENT_CHANNEL)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle(title)
            .setContentText(text.ifBlank { "Важное напоминание" })
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setSilent(true)
            .setContentIntent(openMainPi)
            .setFullScreenIntent(fsPi, true)

        if (!bigText.isNullOrBlank()) {
            builder.setStyle(NotificationCompat.BigTextStyle().bigText(bigText))
        }
        return builder.build()
    }

    private fun launchFullScreenUi(id: Int, title: String, desc: String) {
        val i = Intent(this, AlarmRingActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(NotificationHelper.EXTRA_ID, id)
            putExtra(NotificationHelper.EXTRA_TITLE, title)
            putExtra(NotificationHelper.EXTRA_TEXT, desc)
        }
        try {
            startActivity(i)
        } catch (_: Throwable) {}
    }

    private fun startRinging() {
        stopRinging()
        try {
            val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            mediaPlayer = MediaPlayer().apply {
                setDataSource(applicationContext, uri)
                setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                )
                isLooping = true
                prepare()
                start()
            }
        } catch (_: Throwable) {}

        try {
            vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
                vm.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            }
            val effect = VibrationEffect.createWaveform(longArrayOf(0, 700, 400), 0)
            vibrator?.vibrate(effect)
        } catch (_: Throwable) {}
    }

    private fun stopRinging() {
        try {
            mediaPlayer?.let {
                if (it.isPlaying) it.stop()
                it.release()
            }
        } catch (_: Throwable) {}
        mediaPlayer = null

        try {
            vibrator?.cancel()
        } catch (_: Throwable) {}
        vibrator = null
    }
}
