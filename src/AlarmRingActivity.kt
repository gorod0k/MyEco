package com.myeco.app

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

class AlarmRingActivity : Activity() {

    private lateinit var titleView: TextView
    private lateinit var descView: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        @Suppress("DEPRECATION")
        window.addFlags(
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
        )

        val dp = resources.displayMetrics.density
        val pad = (24 * dp).toInt()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setBackgroundColor(Color.parseColor("#0f1115"))
            setPadding(pad, (56 * dp).toInt(), pad, (40 * dp).toInt())
        }

        val badge = TextView(this).apply {
            text = "⏰ ВАЖНОЕ НАПОМИНАНИЕ"
            textSize = 14f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#fbbf24"))
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, (16 * dp).toInt())
        }

        titleView = TextView(this).apply {
            textSize = 26f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, (16 * dp).toInt())
        }

        descView = TextView(this).apply {
            textSize = 16f
            setTextColor(Color.parseColor("#cbd5e1"))
            gravity = Gravity.CENTER
        }
        val descScroll = ScrollView(this).apply {
            addView(descView)
        }

        val btnBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, (24 * dp).toInt(), 0, 0)
        }

        val openBtn = Button(this).apply {
            text = "Открыть карточку"
            textSize = 16f
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#3b82f6"))
            setPadding(0, (14 * dp).toInt(), 0, (14 * dp).toInt())
            setOnClickListener {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
                    if (km.isKeyguardLocked) {
                        km.requestDismissKeyguard(this@AlarmRingActivity, null)
                    }
                }
                startService(Intent(this@AlarmRingActivity, AlarmRingService::class.java).apply {
                    action = AlarmRingService.ACTION_STOP_OPEN
                })
                finish()
            }
        }

        val silenceBtn = Button(this).apply {
            text = "Выключить звук (оставить в шторке)"
            textSize = 14f
            setTextColor(Color.parseColor("#e6edf3"))
            setBackgroundColor(Color.parseColor("#20242e"))
            setPadding(0, (12 * dp).toInt(), 0, (12 * dp).toInt())
            setOnClickListener {
                startService(Intent(this@AlarmRingActivity, AlarmRingService::class.java).apply {
                    action = AlarmRingService.ACTION_STOP_SILENCE
                })
                finish()
            }
        }

        val lpOpen = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = (12 * dp).toInt()
        }
        val lpSil = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        btnBox.addView(openBtn, lpOpen)
        btnBox.addView(silenceBtn, lpSil)

        root.addView(badge)
        root.addView(titleView)
        root.addView(descScroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        root.addView(btnBox, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        setContentView(root)
        applyIntentData(intent)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent != null) applyIntentData(intent)
    }

    private fun applyIntentData(intent: Intent) {
        val t = intent.getStringExtra(NotificationHelper.EXTRA_TITLE) ?: AlarmRingService.currentTitle
        val d = intent.getStringExtra(NotificationHelper.EXTRA_TEXT)
            ?: AlarmRingService.currentBigText
            ?: AlarmRingService.currentText
        titleView.text = t.ifBlank { "Напоминание" }
        descView.text = d
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // Не даём случайно закрыть экран кнопкой назад, не заглушив звонок
    }
}
