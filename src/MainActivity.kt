package com.myeco.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.Settings
import android.text.InputType
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : Activity(), NativeBridge.UiActions {

    private lateinit var configManager: ConfigManager
    private lateinit var fsHelper: FsHelper
    private lateinit var notifyHelper: NotificationHelper
    private lateinit var intentHelper: IntentHelper
    private val dbManager = DbManager()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    private lateinit var rootLayout: FrameLayout
    private lateinit var webView: WebView
    private lateinit var permissionBanner: LinearLayout

    // Нативная аварийная панель [ Логи | Настройки ]
    private lateinit var nativePanel: LinearLayout
    private lateinit var tabLogsBtn: Button
    private lateinit var tabSettingsBtn: Button
    private lateinit var nativeLogsContainer: LinearLayout
    private lateinit var nativeSettingsContainer: ScrollView
    private lateinit var debugLogView: TextView
    private lateinit var debugScroll: ScrollView
    private lateinit var nativeStatusView: TextView
    private lateinit var uiInput: EditText
    private lateinit var pluginsInput: EditText
    private lateinit var entryInput: EditText
    private lateinit var extraInput: EditText

    private lateinit var fabButton: TextView

    private lateinit var virtualServer: VirtualServer
    private val logLines = ArrayList<String>()
    private var backCallback: OnBackInvokedCallback? = null
    private var pageLoaded = false
    private var loadFailed = false
    private var jsMenuActive = false
    private var startupHandled = false
    private var lastNativeBackMs = 0L
    private var pendingNotifyEvent: Pair<String, JSONObject>? = null
    private var initialized = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val crashFile = File(filesDir, "last_crash.txt")
        val prevHandler = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            try {
                val trace = "Thread: ${thread.name}\n" + Log.getStackTraceString(throwable)
                crashFile.writeText(trace, Charsets.UTF_8)
            } catch (_: Throwable) {}
            prevHandler?.uncaughtException(thread, throwable)
        }

        if (crashFile.exists()) {
            val trace = try { crashFile.readText(Charsets.UTF_8) } catch (_: Throwable) { "Unknown crash" }
            showCrashScreen(trace, crashFile)
            return
        }

        initNormal()
    }

    private fun showCrashScreen(trace: String, crashFile: File) {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#111317"))
            setPadding(32, 96, 32, 48)
        }
        box.addView(TextView(this).apply {
            text = "Обнаружен нативный сбой (Crash Log)"
            setTextColor(Color.parseColor("#ff7b72"))
            textSize = 18f
        })
        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 16, 0, 16)
        }
        btnRow.addView(Button(this).apply {
            text = "Копировать"
            setOnClickListener {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("MyEco Crash", trace))
                Toast.makeText(this@MainActivity, "Стектрейс скопирован", Toast.LENGTH_SHORT).show()
            }
        })
        btnRow.addView(Button(this).apply {
            text = "Сбросить и запустить"
            setOnClickListener {
                crashFile.delete()
                initNormal()
                onResume()
            }
        })
        box.addView(btnRow)
        val scroll = ScrollView(this).apply {
            addView(TextView(this@MainActivity).apply {
                text = trace
                setTextColor(Color.parseColor("#e6edf3"))
                textSize = 11f
                typeface = Typeface.MONOSPACE
                setTextIsSelectable(true)
            })
        }
        box.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(box)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun initNormal() {
        initialized = true
        WebView.setWebContentsDebuggingEnabled(true)

        configManager = ConfigManager(this)
        fsHelper = FsHelper(this)
        notifyHelper = NotificationHelper(this)
        intentHelper = IntentHelper(this)
        virtualServer = VirtualServer(
            configProvider = { configManager.load() },
            logger = { lvl, msg -> log(lvl, msg) }
        )

        buildUi()
        setupInsets()
        rootLayout.post { setupSystemBars() }
        setupWebView()
        setupBackNavigation()
        captureNotificationIntent(intent)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (initialized && intent != null) captureNotificationIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        if (!initialized) return

        if (!hasStoragePermission()) {
            permissionBanner.visibility = View.VISIBLE
            webView.visibility = View.GONE
            fabButton.visibility = View.GONE
            return
        }

        permissionBanner.visibility = View.GONE
        webView.visibility = View.VISIBLE
        fabButton.visibility = View.VISIBLE

        if (!startupHandled) {
            startupHandled = true
            val cfg = configManager.load()
            val errors = validateConfig(cfg)
            if (!cfg.isConfigured) {
                errors.forEach { log("CONFIG_CHECK", it) }
                openNativePanel("settings")
            } else if (errors.isNotEmpty()) {
                errors.forEach { log("CONFIG_ERR", it) }
                openNativePanel("logs")
            } else {
                loadApp()
            }
        } else if (pageLoaded && !loadFailed) {
            emitToJs("app:resume", JSONObject().put("ts", System.currentTimeMillis()))
        }
    }

    override fun onDestroy() {
        if (initialized) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backCallback != null) {
                onBackInvokedDispatcher.unregisterOnBackInvokedCallback(backCallback!!)
            }
            dbManager.closeAllSync()
            scope.cancel()
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun setupSystemBars() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                window.insetsController?.setSystemBarsAppearance(
                    0,
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                )
            }
            @Suppress("DEPRECATION")
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                window.statusBarColor = Color.parseColor("#0f1115")
                window.navigationBarColor = Color.parseColor("#0f1115")
            }
        } catch (t: Throwable) {
            log("WARN", "setupSystemBars: ${t.message}")
        }
    }

    private fun setupInsets() {
        rootLayout.setOnApplyWindowInsetsListener { v, insets ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val bars = insets.getInsets(
                    WindowInsets.Type.systemBars() or
                        WindowInsets.Type.displayCutout() or
                        WindowInsets.Type.ime()
                )
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            } else {
                @Suppress("DEPRECATION")
                v.setPadding(
                    insets.systemWindowInsetLeft,
                    insets.systemWindowInsetTop,
                    insets.systemWindowInsetRight,
                    insets.systemWindowInsetBottom
                )
            }
            insets
        }
    }

    private fun buildUi() {
        rootLayout = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0f1115"))
        }

        webView = WebView(this)
        rootLayout.addView(
            webView,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )

        permissionBanner = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(48, 48, 48, 48)
            setBackgroundColor(Color.parseColor("#0f1115"))
            visibility = View.GONE

            addView(TextView(this@MainActivity).apply {
                text = "MyEco: нужен доступ к файлам"
                setTextColor(Color.WHITE)
                textSize = 20f
                gravity = Gravity.CENTER
            })
            addView(TextView(this@MainActivity).apply {
                text = "Приложению нужен доступ к хранилищу, чтобы читать UI, плагины, фото и SQLite БД с диска."
                setTextColor(Color.parseColor("#AAAAAA"))
                textSize = 14f
                gravity = Gravity.CENTER
                setPadding(0, 24, 0, 36)
            })
            addView(Button(this@MainActivity).apply {
                text = "Выдать доступ"
                setOnClickListener { requestStoragePermission() }
            })
        }
        rootLayout.addView(permissionBanner)

        buildNativePanel()
        rootLayout.addView(
            nativePanel,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )

        fabButton = TextView(this).apply {
            text = "⚙"
            textSize = 15f
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#AA22262F"))
            setPadding(18, 10, 18, 10)
            setOnClickListener { onFabClick() }
            setOnLongClickListener {
                if (nativePanel.visibility == View.VISIBLE) hideNativePanel()
                else openNativePanel("logs")
                true
            }
        }
        val fabParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.TOP or Gravity.END
        ).apply {
            topMargin = 10
            rightMargin = 10
        }
        rootLayout.addView(fabButton, fabParams)

        setContentView(rootLayout)
    }

    private fun buildNativePanel() {
        nativePanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#0f1115"))
            setPadding(14, 12, 14, 14)
            visibility = View.GONE
        }

        // Верхняя панель переключателя [ Логи | Настройки ] (с запасом справа под ⚙)
        val tabBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 0, 96, 12)
        }

        tabLogsBtn = Button(this).apply {
            text = "Логи"
            textSize = 13f
            setOnClickListener { switchNativeTab("logs") }
        }
        tabSettingsBtn = Button(this).apply {
            text = "Настройки"
            textSize = 13f
            setOnClickListener { switchNativeTab("settings") }
        }

        val tabLp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginEnd = 8
        }
        tabBar.addView(tabLogsBtn, tabLp)
        tabBar.addView(tabSettingsBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        nativePanel.addView(tabBar)

        // Контейнер 1: Логи
        nativeLogsContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        val logActions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 0, 0, 8)
        }
        fun smallBtn(label: String, onClick: () -> Unit) = Button(this).apply {
            text = label
            textSize = 11f
            setOnClickListener { onClick() }
        }
        logActions.addView(smallBtn("Обновить UI") { reloadApp() })
        logActions.addView(smallBtn("Копировать") {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("MyEco Logs", getLogsSnapshot().joinToString("\n")))
            Toast.makeText(this, "Лог скопирован", Toast.LENGTH_SHORT).show()
        })
        logActions.addView(smallBtn("Очистить") { clearLogs() })
        nativeLogsContainer.addView(logActions)

        debugLogView = TextView(this).apply {
            setTextColor(Color.parseColor("#E6EDF3"))
            textSize = 11f
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
            setPadding(8, 8, 8, 8)
        }
        debugScroll = ScrollView(this).apply { addView(debugLogView) }
        nativeLogsContainer.addView(debugScroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        nativePanel.addView(
            nativeLogsContainer,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
        )

        // Контейнер 2: Настройки
        val settingsInner = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(4, 4, 4, 24)
        }

        nativeStatusView = TextView(this).apply {
            textSize = 12f
            setPadding(12, 12, 12, 12)
            setBackgroundColor(Color.parseColor("#171a21"))
        }
        settingsInner.addView(nativeStatusView)

        fun addField(label: String, multiline: Boolean = false): EditText {
            settingsInner.addView(TextView(this).apply {
                text = label
                textSize = 12f
                setTextColor(Color.parseColor("#8b949e"))
                setPadding(0, 16, 0, 4)
            })
            return EditText(this).apply {
                setTextColor(Color.WHITE)
                setBackgroundColor(Color.parseColor("#171a21"))
                setPadding(16, 14, 16, 14)
                textSize = 13f
                if (multiline) {
                    inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
                    minLines = 5
                    maxLines = 12
                    typeface = Typeface.MONOSPACE
                } else {
                    inputType = InputType.TYPE_CLASS_TEXT
                    isSingleLine = true
                }
                settingsInner.addView(this)
            }
        }

        uiInput = addField("Путь к папке UI")
        pluginsInput = addField("Путь к папке плагинов")
        entryInput = addField("Стартовый файл UI")
        extraInput = addField("Доп. конфиг (roots, databases, plugins JSON)", multiline = true)

        val saveBtn = Button(this).apply {
            text = "Проверить и сохранить"
            setBackgroundColor(Color.parseColor("#3b82f6"))
            setTextColor(Color.WHITE)
            setOnClickListener { saveNativeSettings() }
        }
        val saveLp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = 24
        }
        settingsInner.addView(saveBtn, saveLp)

        nativeSettingsContainer = ScrollView(this).apply {
            addView(settingsInner)
            visibility = View.GONE
        }
        nativePanel.addView(
            nativeSettingsContainer,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
        )
    }

    private fun populateNativeSettings() {
        val cfg = configManager.load()
        uiInput.setText(cfg.uiPath)
        pluginsInput.setText(cfg.pluginsPath)
        entryInput.setText(cfg.entryFile)
        extraInput.setText(cfg.extraJson)
        updateStatusBanner(validateConfig(cfg))
    }

    private fun updateStatusBanner(errors: List<String>) {
        if (errors.isEmpty()) {
            nativeStatusView.text = "✓ Все пути и index.html найдены"
            nativeStatusView.setTextColor(Color.parseColor("#3fb950"))
        } else {
            nativeStatusView.text = "⚠ Ошибки проверки:\n• " + errors.joinToString("\n• ")
            nativeStatusView.setTextColor(Color.parseColor("#ff7b72"))
        }
    }

    private fun validateConfig(cfg: AppConfig): List<String> {
        val errors = ArrayList<String>()
        val uiDir = File(cfg.uiPath)
        if (cfg.uiPath.isBlank() || !uiDir.exists() || !uiDir.isDirectory) {
            errors.add("Папка UI не найдена: ${cfg.uiPath}")
        } else {
            val entry = File(uiDir, cfg.entryFile.trimStart('/'))
            if (!entry.exists() || !entry.isFile) {
                errors.add("Стартовый файл не найден: ${entry.absolutePath}")
            }
        }
        val pluginsDir = File(cfg.pluginsPath)
        if (cfg.pluginsPath.isBlank() || !pluginsDir.exists() || !pluginsDir.isDirectory) {
            errors.add("Папка плагинов не найдена: ${cfg.pluginsPath}")
        }
        return errors
    }

    private fun saveNativeSettings() {
        val next = AppConfig(
            uiPath = uiInput.text.toString().trim().trimEnd('/'),
            pluginsPath = pluginsInput.text.toString().trim().trimEnd('/'),
            entryFile = entryInput.text.toString().trim().ifBlank { AppConfig.DEFAULT_ENTRY_FILE },
            extraJson = extraInput.text.toString(),
            isConfigured = true
        )
        configManager.save(next)
        val errors = validateConfig(next)
        updateStatusBanner(errors)
        if (errors.isNotEmpty()) {
            errors.forEach { log("CONFIG_ERR", it) }
            switchNativeTab("logs")
            return
        }
        hideNativePanel()
        reloadApp()
    }

    private fun switchNativeTab(tab: String) {
        val isLogs = tab != "settings"
        nativeLogsContainer.visibility = if (isLogs) View.VISIBLE else View.GONE
        nativeSettingsContainer.visibility = if (isLogs) View.GONE else View.VISIBLE

        tabLogsBtn.setBackgroundColor(Color.parseColor(if (isLogs) "#3b82f6" else "#20242e"))
        tabLogsBtn.setTextColor(Color.WHITE)
        tabSettingsBtn.setBackgroundColor(Color.parseColor(if (!isLogs) "#3b82f6" else "#20242e"))
        tabSettingsBtn.setTextColor(Color.WHITE)

        if (!isLogs) populateNativeSettings()
    }

    override fun openNativePanel(tab: String) {
        runOnUiThread {
            nativePanel.visibility = View.VISIBLE
            switchNativeTab(tab)
            updateFabVisual()
            if (tab != "settings") {
                debugScroll.post { debugScroll.fullScroll(View.FOCUS_DOWN) }
            }
        }
    }

    private fun hideNativePanel() {
        runOnUiThread {
            nativePanel.visibility = View.GONE
            updateFabVisual()
        }
    }

    private fun onFabClick() {
        if (nativePanel.visibility == View.VISIBLE) {
            hideNativePanel()
            return
        }
        if (pageLoaded && !loadFailed) {
            emitToJs("system:menu-toggle", JSONObject())
        } else {
            openNativePanel("logs")
        }
    }

    override fun setMenuActive(active: Boolean) {
        jsMenuActive = active
        updateFabVisual()
    }

    private fun updateFabVisual() {
        val active = nativePanel.visibility == View.VISIBLE || jsMenuActive
        fabButton.setBackgroundColor(Color.parseColor(if (active) "#3b82f6" else "#AA22262F"))
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            cacheMode = WebSettings.LOAD_DEFAULT
        }

        val bridge = NativeBridge(
            this, webView, scope, configManager, dbManager, fsHelper, notifyHelper, intentHelper, this
        )
        webView.addJavascriptInterface(bridge, "__MyEcoRaw")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest): WebResourceResponse? {
                return virtualServer.handle(request)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (url?.startsWith(VirtualServer.BASE_URL) == true && !loadFailed) {
                    pageLoaded = true
                    pendingNotifyEvent?.let { (evName, detail) ->
                        pendingNotifyEvent = null
                        emitToJs(evName, detail)
                    }
                }
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                if (request?.isForMainFrame == true) {
                    loadFailed = true
                    pageLoaded = false
                    log("LOAD_ERR", "MainFrame error: ${error?.description} (${request.url})")
                    openNativePanel("logs")
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                val code = errorResponse?.statusCode ?: 0
                val url = request?.url?.toString().orEmpty()
                log("HTTP_$code", url)
                if (request?.isForMainFrame == true && code >= 400) {
                    loadFailed = true
                    pageLoaded = false
                    openNativePanel("logs")
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(cm: ConsoleMessage): Boolean {
                val lvl = cm.messageLevel().name
                log("CONSOLE_$lvl", "${cm.message()} (${cm.sourceId()}:${cm.lineNumber()})")
                if (cm.messageLevel() == ConsoleMessage.MessageLevel.ERROR && !pageLoaded) {
                    loadFailed = true
                    openNativePanel("logs")
                }
                return true
            }
        }
    }

    private fun captureNotificationIntent(intent: Intent) {
        if (!intent.hasExtra(NotificationHelper.EXTRA_ID)) return
        val id = intent.getIntExtra(NotificationHelper.EXTRA_ID, 0)
        val actionId = intent.getStringExtra(NotificationHelper.EXTRA_ACTION_ID)
        val rawPayload = intent.getStringExtra(NotificationHelper.EXTRA_PAYLOAD)
        val detail = JSONObject().put("id", id)
        if (rawPayload != null) {
            try { detail.put("payload", JSONObject(rawPayload)) }
            catch (_: Exception) { detail.put("payload", rawPayload) }
        }
        val evName = if (actionId != null) {
            detail.put("actionId", actionId)
            "notification:action"
        } else {
            "notification:clicked"
        }
        intent.removeExtra(NotificationHelper.EXTRA_ID)

        if (pageLoaded) emitToJs(evName, detail)
        else pendingNotifyEvent = evName to detail
    }

    private fun emitToJs(eventName: String, detail: JSONObject) {
        val js = "window.__myEcoEmit && window.__myEcoEmit(${JSONObject.quote(eventName)}, $detail);"
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun setupBackNavigation() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            backCallback = OnBackInvokedCallback { dispatchBackToJs() }
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                backCallback!!
            )
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (!initialized) {
            super.onBackPressed()
            return
        }
        dispatchBackToJs()
    }

    private fun dispatchBackToJs() {
        if (nativePanel.visibility == View.VISIBLE) {
            if (pageLoaded && !loadFailed) {
                hideNativePanel()
                return
            }
            handleNativeDoubleBack()
            return
        }

        if (!pageLoaded || loadFailed) {
            handleNativeDoubleBack()
            return
        }

        webView.evaluateJavascript(
            """
            (function(){
              const ev = new CustomEvent('system:back', { cancelable: true });
              const notCanceled = window.dispatchEvent(ev);
              return !notCanceled;
            })();
            """.trimIndent()
        ) { handled ->
            if (handled != "true") {
                finish()
            }
        }
    }

    private fun handleNativeDoubleBack() {
        val now = System.currentTimeMillis()
        if (now - lastNativeBackMs < 2000) {
            finish()
        } else {
            lastNativeBackMs = now
            Toast.makeText(this, "Нажмите Назад ещё раз для выхода", Toast.LENGTH_SHORT).show()
        }
    }

    private fun loadApp() {
        val cfg = configManager.load()
        val errors = validateConfig(cfg)
        if (errors.isNotEmpty()) {
            errors.forEach { log("CONFIG_ERR", it) }
            openNativePanel("logs")
            return
        }
        loadFailed = false
        pageLoaded = false
        jsMenuActive = false
        updateFabVisual()
        val entry = cfg.entryFile.trimStart('/')
        val url = "${VirtualServer.BASE_URL}/ui/$entry"
        log("INFO", "Loading: $url")
        webView.loadUrl(url)
    }

    override fun reloadApp() {
        scope.launch {
            dbManager.rollbackAll()
            webView.clearCache(true)
            hideNativePanel()
            loadApp()
        }
    }

    override fun getLogsSnapshot(): List<String> = synchronized(logLines) { logLines.toList() }

    override fun clearLogs() {
        synchronized(logLines) { logLines.clear() }
        runOnUiThread { debugLogView.text = "" }
    }

    override fun log(level: String, message: String) {
        val ts = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
        val line = "[$ts][$level] $message"
        synchronized(logLines) {
            if (logLines.size > 400) logLines.removeAt(0)
            logLines.add(line)
        }
        runOnUiThread {
            debugLogView.text = getLogsSnapshot().joinToString("\n")
        }
        if (pageLoaded && !loadFailed) {
            emitToJs("native:log", JSONObject().put("line", line).put("level", level))
        }
    }

    private fun hasStoragePermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
        }
    }

    private fun requestStoragePermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                startActivity(
                    Intent(
                        Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                        Uri.parse("package:$packageName")
                    )
                )
            } catch (_: Exception) {
                startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
            }
        } else {
            requestPermissions(
                arrayOf(
                    Manifest.permission.READ_EXTERNAL_STORAGE,
                    Manifest.permission.WRITE_EXTERNAL_STORAGE
                ),
                1001
            )
        }
    }
}
