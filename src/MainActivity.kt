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
import android.graphics.drawable.GradientDrawable
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.Settings
import android.text.InputType
import android.util.Log
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.ValueCallback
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
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import kotlin.coroutines.resume
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.delay
import androidx.webkit.WebViewCompat
import androidx.webkit.ScriptHandler
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.hypot

class MainActivity : Activity(), NativeBridge.UiActions {

    data class MenuItemSpec(
        val id: String,
        val title: String,
        val icon: String,
        val kind: String,
        val tabId: String = "",
        val url: String = "",
        val darkMode: Boolean = false,
        val desktopUa: Boolean = false,
        val optionsJson: String = "{}",
        val separatorBefore: Boolean = false
    )

    private lateinit var configManager: ConfigManager
    private lateinit var fsHelper: FsHelper
    private lateinit var notifyHelper: NotificationHelper
    private lateinit var intentHelper: IntentHelper
    private lateinit var shareHelper: ShareHelper
    private lateinit var avifHelper: AvifHelper
    private lateinit var httpHelper: HttpHelper
    private val dbManager = DbManager.shared
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    private lateinit var rootLayout: FrameLayout
    private lateinit var webViewContainer: FrameLayout
    private lateinit var permissionBanner: LinearLayout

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
    private lateinit var fontZoomInput: EditText
    private lateinit var extraInput: EditText

    private lateinit var menuOverlay: FrameLayout
    private lateinit var menuCard: LinearLayout
    private lateinit var fabButton: TextView

    private val webViews = LinkedHashMap<String, WebView>()
    private val webViewLoaded = HashMap<String, Boolean>()
    private val webViewDarkMode = HashMap<String, Boolean>()
    private val webViewDesktopUa = HashMap<String, Boolean>()
    private val webViewOptionsMap = HashMap<String, JSONObject>()
    private val webViewDocScripts = HashMap<String, MutableList<ScriptHandler>>()
    private val webViewInjectedSig = HashMap<String, String>()
    private var activeTabKey = "core"
    private var coreLoadFailed = false
    private var corePluginsReady = false

    private var menuItems: List<MenuItemSpec> = emptyList()
    private var activeCoreMenuId = ""

    private lateinit var virtualServer: VirtualServer
    private val logLines = ArrayList<String>()
    private var backCallback: OnBackInvokedCallback? = null
    private var startupHandled = false
    private var lastNativeBackMs = 0L
    private var pendingNotifyEvent: Pair<String, JSONObject>? = null
    private var pendingSharePayload: JSONObject? = null
    private var deferredShareIntent: Intent? = null
    private var initialized = false
    private val keepScreenTags = HashSet<String>()
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private val REQ_FILE_CHOOSER = 1004

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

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

    private fun initNormal() {
        initialized = true
        WebView.setWebContentsDebuggingEnabled(true)

        configManager = ConfigManager(this)
        fsHelper = FsHelper(this)
        notifyHelper = NotificationHelper(this)
        intentHelper = IntentHelper(this)
        shareHelper = ShareHelper(this)
        avifHelper = AvifHelper(this)
        httpHelper = HttpHelper()
        virtualServer = VirtualServer(
            configProvider = { configManager.load() },
            logger = { lvl, msg -> log(lvl, msg) }
        )

        buildUi()
        setupInsets()
        rootLayout.post { setupSystemBars() }
        VaultCompressService.listener = { evName, detail ->
            runOnUiThread {
                if (evName == "vault:state") {
                    setKeepScreenOn("vault_service", detail.optBoolean("running", false))
                }
                if (webViewLoaded["core"] == true && !coreLoadFailed) {
                    emitToJs("core", evName, detail)
                }
            }
        }
        DupScanService.listener = { evName, detail ->
            runOnUiThread {
                if (evName == "dup:state") {
                    setKeepScreenOn("dup_service", detail.optBoolean("running", false))
                }
                if (webViewLoaded["core"] == true && !coreLoadFailed) {
                    emitToJs("core", evName, detail)
                }
            }
        }
        BackupManager.listener = { evName, detail ->
            runOnUiThread {
                if (webViewLoaded["core"] == true && !coreLoadFailed) {
                    emitToJs("core", evName, detail)
                }
            }
        }
        getOrCreateWebView("core")
        setupBackNavigation()
        captureNotificationIntent(intent)
        captureShareIntent(intent)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (initialized && intent != null) {
            captureNotificationIntent(intent)
            captureShareIntent(intent)
        }
    }

    override fun onResume() {
        super.onResume()
        if (!initialized) return

        if (!hasStoragePermission()) {
            permissionBanner.visibility = View.VISIBLE
            webViewContainer.visibility = View.GONE
            fabButton.visibility = View.GONE
            return
        }

        permissionBanner.visibility = View.GONE
        webViewContainer.visibility = View.VISIBLE
        deferredShareIntent?.let { def -> deferredShareIntent = null; captureShareIntent(def) }
        fabButton.visibility = View.VISIBLE
        setKeepScreenOn("vault_service", VaultCompressService.isRunning)
        setKeepScreenOn("dup_service", DupScanService.isRunning)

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
                loadCoreApp()
            }
        } else {
            val ev = JSONObject().put("ts", System.currentTimeMillis())
            if (webViewLoaded["core"] == true && !coreLoadFailed) {
                emitToJs("core", "app:resume", ev)
            }
            if (activeTabKey != "core" && webViewLoaded[activeTabKey] == true) {
                emitToJs(activeTabKey, "app:resume", ev)
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_FILE_CHOOSER) {
            val cb = fileChooserCallback
            fileChooserCallback = null
            if (cb != null) {
                val uris = WebChromeClient.FileChooserParams.parseResult(resultCode, data)
                cb.onReceiveValue(uris)
            }
        }
    }

    override fun onDestroy() {
        fileChooserCallback?.onReceiveValue(null)
        fileChooserCallback = null
        if (initialized) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backCallback != null) {
                onBackInvokedDispatcher.unregisterOnBackInvokedCallback(backCallback!!)
            }
            VaultCompressService.listener = null
            DupScanService.listener = null
            BackupManager.listener = null
            if (!VaultCompressService.isRunning && !DupScanService.isRunning) {
                dbManager.closeAllSync()
            }
            scope.cancel()
            webViews.values.forEach {
                try { it.destroy() } catch (_: Exception) {}
            }
            webViews.clear()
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

        webViewContainer = FrameLayout(this)
        rootLayout.addView(
            webViewContainer,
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

        menuOverlay = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#44000000"))
            visibility = View.GONE
            setOnClickListener { hideMenu() }
        }
        menuCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(8), dp(8), dp(8), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#171a21"))
                setStroke(dp(1), Color.parseColor("#2a303d"))
                cornerRadius = dp(12).toFloat()
            }
            isClickable = true
        }
        val cardLp = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.TOP or Gravity.START
        )
        menuOverlay.addView(menuCard, cardLp)
        rootLayout.addView(
            menuOverlay,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )

        fabButton = TextView(this).apply {
            text = "⚙"
            textSize = 16f
            setTextColor(Color.WHITE)
            setPadding(dp(12), dp(6), dp(12), dp(6))
        }
        val fabParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.TOP or Gravity.START
        )
        rootLayout.addView(fabButton, fabParams)
        setupDraggableFab()
        updateFabVisual()

        setContentView(rootLayout)
    }

    private fun buildNativePanel() {
        nativePanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#0f1115"))
            setPadding(dp(10), dp(10), dp(10), dp(10))
            visibility = View.GONE
        }

        val tabBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 0, dp(52), dp(8))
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
            marginEnd = dp(6)
        }
        tabBar.addView(tabLogsBtn, tabLp)
        tabBar.addView(tabSettingsBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        nativePanel.addView(tabBar)

        nativeLogsContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        val logActions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 0, 0, dp(6))
        }
        fun smallBtn(label: String, onClick: () -> Unit) = Button(this).apply {
            text = label
            textSize = 11f
            setOnClickListener { onClick() }
        }
        logActions.addView(smallBtn("Reload UI") { reloadAll() })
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
            setPadding(dp(4), dp(4), dp(4), dp(4))
        }
        debugScroll = ScrollView(this).apply { addView(debugLogView) }
        nativeLogsContainer.addView(debugScroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        nativePanel.addView(nativeLogsContainer, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        val settingsInner = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(4), dp(4), dp(4), dp(24))
        }

        nativeStatusView = TextView(this).apply {
            textSize = 12f
            setPadding(dp(10), dp(10), dp(10), dp(10))
            setBackgroundColor(Color.parseColor("#171a21"))
        }
        settingsInner.addView(nativeStatusView)

        fun addField(label: String, multiline: Boolean = false, numberOnly: Boolean = false): EditText {
            settingsInner.addView(TextView(this).apply {
                text = label
                textSize = 12f
                setTextColor(Color.parseColor("#8b949e"))
                setPadding(0, dp(12), 0, dp(4))
            })
            return EditText(this).apply {
                setTextColor(Color.WHITE)
                setBackgroundColor(Color.parseColor("#171a21"))
                setPadding(dp(10), dp(10), dp(10), dp(10))
                textSize = 13f
                when {
                    multiline -> {
                        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
                        minLines = 4
                        maxLines = 10
                        typeface = Typeface.MONOSPACE
                    }
                    numberOnly -> {
                        inputType = InputType.TYPE_CLASS_NUMBER
                        isSingleLine = true
                    }
                    else -> {
                        inputType = InputType.TYPE_CLASS_TEXT
                        isSingleLine = true
                    }
                }
                settingsInner.addView(this)
            }
        }

        uiInput = addField("Путь к папке UI")
        pluginsInput = addField("Путь к папке плагинов")
        entryInput = addField("Стартовый файл UI")
        fontZoomInput = addField("Масштаб шрифтов (%)", numberOnly = true)
        extraInput = addField("Доп. конфиг (databases, plugins JSON)", multiline = true)

        val saveBtn = Button(this).apply {
            text = "Проверить и сохранить"
            setBackgroundColor(Color.parseColor("#3b82f6"))
            setTextColor(Color.WHITE)
            setOnClickListener { saveNativeSettings() }
        }
        val saveLp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(16)
        }
        settingsInner.addView(saveBtn, saveLp)

        nativeSettingsContainer = ScrollView(this).apply {
            addView(settingsInner)
            visibility = View.GONE
        }
        nativePanel.addView(nativeSettingsContainer, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun getOrCreateWebView(tabKey: String, enableBridge: Boolean = true): WebView {
        webViews[tabKey]?.let { return it }

        val wv = WebView(this)
        wv.setBackgroundColor(Color.parseColor("#0f1115"))
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            cacheMode = WebSettings.LOAD_DEFAULT
            textZoom = configManager.load().fontZoom

            if (webViewDesktopUa[tabKey] == true) {
                userAgentString = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
            }
        }
        applyDarkModeInternal(wv, webViewDarkMode[tabKey] == true)

        val bridge = NativeBridge(
            this, wv, tabKey, scope, configManager, dbManager, fsHelper, notifyHelper, intentHelper, avifHelper, httpHelper, this
        )
        if (enableBridge) wv.addJavascriptInterface(bridge, "__MyEcoRaw")

        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest): WebResourceResponse? {
                return virtualServer.handle(request)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (view != null) applyPageFinishedInjections(tabKey, view, url)

                
                if (url?.startsWith(VirtualServer.BASE_URL) == true) {
                    webViewLoaded[tabKey] = true
                    if (tabKey == "core" && !coreLoadFailed) {
                        pendingNotifyEvent?.let { (evName, detail) ->
                            pendingNotifyEvent = null
                            emitToJs("core", evName, detail)
                        }
                    }
                }
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                if (request?.isForMainFrame == true) {
                    log("LOAD_ERR[$tabKey]", "MainFrame error: ${error?.description} (${request.url})")
                    if (tabKey == "core") {
                        coreLoadFailed = true
                        webViewLoaded["core"] = false
                        openNativePanel("logs")
                    }
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                val code = errorResponse?.statusCode ?: 0
                val url = request?.url?.toString().orEmpty()
                log("HTTP_${code}[$tabKey]", url)
                if (request?.isForMainFrame == true && code >= 400 && tabKey == "core") {
                    coreLoadFailed = true
                    webViewLoaded["core"] = false
                    openNativePanel("logs")
                }
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = filePathCallback
                return try {
                    val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                    }
                    startActivityForResult(intent, REQ_FILE_CHOOSER)
                    true
                } catch (t: Throwable) {
                    fileChooserCallback = null
                    log("WARN", "onShowFileChooser: ${t.message}")
                    false
                }
            }

            override fun onConsoleMessage(cm: ConsoleMessage): Boolean {
                val lvl = cm.messageLevel().name
                log("CONSOLE_${lvl}[$tabKey]", "${cm.message()} (${cm.sourceId()}:${cm.lineNumber()})")
                if (cm.messageLevel() == ConsoleMessage.MessageLevel.ERROR && tabKey == "core" && webViewLoaded["core"] != true) {
                    coreLoadFailed = true
                    openNativePanel("logs")
                }
                return true
            }
        }

        wv.visibility = if (tabKey == activeTabKey) View.VISIBLE else View.GONE
        webViews[tabKey] = wv
        webViewContainer.addView(
            wv,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )
        return wv
    }

    private fun applyDarkModeInternal(wv: WebView, enabled: Boolean) {
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
                WebSettingsCompat.setAlgorithmicDarkeningAllowed(wv.settings, enabled)
            }
            @Suppress("DEPRECATION")
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU &&
                WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK)
            ) {
                WebSettingsCompat.setForceDark(
                    wv.settings,
                    if (enabled) WebSettingsCompat.FORCE_DARK_ON else WebSettingsCompat.FORCE_DARK_OFF
                )
            }
        } catch (t: Throwable) {
            log("WARN", "applyDarkMode: ${t.message}")
        }
    }

    override fun setWebViewDarkMode(id: String, enabled: Boolean) {
        webViewDarkMode[id] = enabled
        webViews[id]?.let { applyDarkModeInternal(it, enabled) }
    }

    override fun applyFontZoom(zoom: Int) {
        val safeZoom = zoom.coerceIn(50, 200)
        webViews.values.forEach { wv ->
            wv.settings.textZoom = safeZoom
        }
    }

    override fun setKeepScreenOn(tag: String, enabled: Boolean) {
        runOnUiThread {
            if (enabled) keepScreenTags.add(tag) else keepScreenTags.remove(tag)
            if (keepScreenTags.isNotEmpty()) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }

    override fun openWebViewTab(id: String, url: String, hidden: Boolean, darkMode: Boolean, desktopUa: Boolean, options: JSONObject?) {
        val opts = options ?: JSONObject()
        val effDesktop = desktopUa || opts.optBoolean("desktopUa", false)
        val wideVp = opts.optBoolean("wideViewport", false)
        val isTrusted = id == "core" || url.startsWith(VirtualServer.BASE_URL)
        val enableBridge = isTrusted || opts.optBoolean("enableNativeBridge", false)
        webViewDarkMode[id] = darkMode
        webViewDesktopUa[id] = effDesktop
        webViewOptionsMap[id] = opts
        val existed = webViews.containsKey(id)
        val wv = getOrCreateWebView(id, enableBridge)
        applyDarkModeInternal(wv, darkMode)
        wv.settings.useWideViewPort = wideVp
        wv.settings.loadWithOverviewMode = wideVp
        if (effDesktop) {
            wv.settings.userAgentString = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        } else {
            wv.settings.userAgentString = null
        }
        syncDocumentStartScripts(id, wv, url, opts)
        if (!hidden) showWebViewTab(id)
        if (!existed || wv.url == null) {
            webViewLoaded[id] = false
            log("INFO", "Opening tab [$id] (hidden=$hidden, dark=$darkMode, desktopUa=$effDesktop, bridge=$enableBridge): $url")
            wv.loadUrl(url)
        }
    }

    private fun resolveOriginsForTab(url: String, opts: JSONObject): Set<String> {
        val out = HashSet<String>()
        opts.optJSONArray("injectOrigins")?.let { arr -> for (i in 0 until arr.length()) { val v = arr.optString(i, "").trim().trimEnd('/'); if (v.isNotEmpty()) out.add(v) } }
        if (out.isEmpty()) { try { val u = Uri.parse(url); if (!u.scheme.isNullOrBlank() && !u.authority.isNullOrBlank()) out.add("${u.scheme}://${u.authority}") } catch (_: Throwable) {} }
        return out
    }

    private fun readInjectJsEntries(opts: JSONObject): List<Pair<String, String>> {
        val res = ArrayList<Pair<String, String>>()
        val arr = opts.optJSONArray("injectJsPaths") ?: return res
        for (i in 0 until arr.length()) {
            val fp = arr.optString(i, "").trim()
            if (fp.isBlank()) continue
            val f = File(fp)
            if (f.exists() && f.isFile) { try { res.add(("${f.absolutePath}:${f.lastModified()}:${f.length()}") to f.readText(Charsets.UTF_8)) } catch (t: Throwable) { log("WARN", "injectJs read fail $fp: ${t.message}") } }
        }
        return res
    }

    private fun syncDocumentStartScripts(id: String, wv: WebView, url: String, opts: JSONObject) {
        if (opts.optString("injectAt", "documentStart") == "pageFinished") { webViewDocScripts.remove(id)?.forEach { try { it.remove() } catch (_: Throwable) {} }; webViewInjectedSig.remove(id); return }
        val entries = readInjectJsEntries(opts)
        val sig = entries.joinToString("|") { it.first }
        if (sig == webViewInjectedSig[id]) return
        webViewDocScripts.remove(id)?.forEach { try { it.remove() } catch (_: Throwable) {} }
        webViewInjectedSig[id] = sig
        if (entries.isEmpty()) return
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            val origins = resolveOriginsForTab(url, opts)
            if (origins.isNotEmpty()) {
                val handlers = ArrayList<ScriptHandler>()
                for ((_, code) in entries) { try { handlers.add(WebViewCompat.addDocumentStartJavaScript(wv, code, origins)) } catch (t: Throwable) { log("WARN", "addDocumentStartJavaScript: ${t.message}") } }
                webViewDocScripts[id] = handlers
            }
        }
    }

    private fun applyPageFinishedInjections(id: String, wv: WebView, url: String?) {
        if (url.isNullOrBlank()) return
        val opts = webViewOptionsMap[id] ?: return
        val origins = resolveOriginsForTab(url, opts)
        val matched = origins.any { url.startsWith(it) }
        if (!matched) return
        val css = opts.optString("injectCss", "")
        if (css.isNotBlank()) {
            val qCss = JSONObject.quote(css)
            wv.evaluateJavascript("(function(){var k='__myeco_injected_css';var el=document.getElementById(k);if(!el){el=document.createElement('style');el.id=k;(document.head||document.documentElement).appendChild(el);}el.textContent=$qCss;})();", null)
        }
        if (opts.optString("injectAt", "documentStart") == "pageFinished" || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            for ((_, code) in readInjectJsEntries(opts)) { wv.evaluateJavascript(code, null) }
        }
    }

    private suspend fun evalJsOnce(wv: WebView, js: String): String = suspendCancellableCoroutine { cont ->
        wv.post { wv.evaluateJavascript(js) { res -> if (cont.isActive) cont.resume(res ?: "null") } }
    }

    override suspend fun evalInWebView(id: String, script: String, timeoutMs: Long): String {
        val wv = webViews[id] ?: throw IllegalStateException("WebView tab '$id' is not open")
        val tok = "e_${System.nanoTime()}"
        val tokQ = JSONObject.quote(tok)
        val startJs = "(function(){window.__myEcoEvals=window.__myEcoEvals||Object.create(null);window.__myEcoEvals[$tokQ]={done:false};Promise.resolve().then(function(){return (async function(){$script})();}).then(function(v){var s;try{s=JSON.stringify(v===undefined?null:v);}catch(e){s=JSON.stringify(String(v));}window.__myEcoEvals[$tokQ]={done:true,ok:true,v:s};},function(err){var m=err&&err.message?err.message:String(err);window.__myEcoEvals[$tokQ]={done:true,ok:false,e:m};});})();"
        evalJsOnce(wv, startJs)
        val pollJs = "(function(){var d=window.__myEcoEvals&&window.__myEcoEvals[$tokQ];if(!d||!d.done)return '';delete window.__myEcoEvals[$tokQ];return JSON.stringify(d);})();"
        return withTimeout(timeoutMs) {
            while (true) {
                delay(60)
                val raw = evalJsOnce(wv, pollJs)
                if (raw.isBlank() || raw == "null" || raw == "\"\"") continue
                val decoded = JSONTokener(raw).nextValue()?.toString().orEmpty()
                if (decoded.isBlank()) continue
                val obj = JSONObject(decoded)
                if (obj.optBoolean("ok", false)) return@withTimeout obj.optString("v", "null")
                throw IllegalStateException(obj.optString("e", "WebView eval error"))
            }
            @Suppress("UNREACHABLE_CODE")
            "null"
        }
    }


    override fun showWebViewTab(id: String) {
        if (!webViews.containsKey(id)) return
        activeTabKey = id
        webViews.forEach { (k, wv) ->
            wv.visibility = if (k == id) View.VISIBLE else View.GONE
        }
        if (menuOverlay.visibility == View.VISIBLE) renderMenuItems()
    }

    override fun closeWebViewTab(id: String) {
        if (id == "core") return
        val wv = webViews.remove(id) ?: return
        webViewLoaded.remove(id)
        webViewDarkMode.remove(id)
        webViewContainer.removeView(wv)
        try { wv.destroy() } catch (_: Exception) {}
        if (activeTabKey == id) showWebViewTab("core")
    }

    override fun listWebViewTabs(): JSONObject {
        val arr = JSONArray()
        webViews.keys.forEach { arr.put(it) }
        return JSONObject().put("active", activeTabKey).put("tabs", arr)
    }

    override fun setMenuItems(items: JSONArray, activeId: String) {
        val list = ArrayList<MenuItemSpec>()
        for (i in 0 until items.length()) {
            val o = items.getJSONObject(i)
            list.add(
                MenuItemSpec(
                    id = o.getString("id"),
                    title = o.getString("title"),
                    icon = o.optString("icon", ""),
                    kind = o.optString("kind", "screen"),
                    tabId = o.optString("tabId", o.getString("id")),
                    url = o.optString("url", ""),
                    darkMode = o.optBoolean("darkMode", false),
                        desktopUa = o.optBoolean("desktopUa", false),
                        optionsJson = (o.optJSONObject("options") ?: o.optJSONObject("webviewOptions") ?: JSONObject()).toString(),
                    separatorBefore = o.optBoolean("separatorBefore", false)
                )
            )
        }
        menuItems = list
        if (activeId.isNotBlank()) activeCoreMenuId = activeId
        if (menuOverlay.visibility == View.VISIBLE) renderMenuItems()
        corePluginsReady = true
        pendingSharePayload?.let { payload ->
            pendingSharePayload = null
            showWebViewTab("core")
            emitToJs("core", "system:share-received", payload)
        }
    }

    override fun setActiveMenuId(activeId: String) {
        activeCoreMenuId = activeId
        if (menuOverlay.visibility == View.VISIBLE) renderMenuItems()
    }

    private fun currentHighlightedMenuId(): String {
        return if (activeTabKey == "core") activeCoreMenuId else activeTabKey
    }

    private fun renderMenuItems() {
        menuCard.removeAllViews()
        val activeId = currentHighlightedMenuId()

        menuItems.forEach { item ->
            if (item.separatorBefore) {
                menuCard.addView(View(this).apply {
                    setBackgroundColor(Color.parseColor("#2a303d"))
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply {
                    topMargin = dp(4)
                    bottomMargin = dp(4)
                })
            }

            val isActive = item.id == activeId
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(12), dp(10), dp(14), dp(10))
                if (isActive) {
                    background = GradientDrawable().apply {
                        setColor(Color.parseColor("#2E3B82F6"))
                        cornerRadius = dp(8).toFloat()
                    }
                }
                setOnClickListener { onMenuItemSelected(item) }
            }
            if (item.icon.isNotBlank()) {
                row.addView(TextView(this).apply {
                    text = item.icon
                    textSize = 20f
                    setPadding(0, 0, dp(10), 0)
                })
            }
            row.addView(TextView(this).apply {
                text = item.title
                textSize = 16f
                setTextColor(Color.parseColor(if (isActive) "#93c5fd" else "#e6edf3"))
                if (isActive) setTypeface(null, Typeface.BOLD)
            })
            menuCard.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(2)
            })
        }
    }

    private fun onMenuItemSelected(item: MenuItemSpec) {
        hideMenu()
        when (item.kind) {
            "webview" -> openWebViewTab(item.tabId, item.url, hidden = false, darkMode = item.darkMode, desktopUa = item.desktopUa, options = try { JSONObject(item.optionsJson) } catch (_: Exception) { JSONObject() })
            "reload" -> reloadTab(activeTabKey)
            "action" -> {
                showWebViewTab("core")
                emitToJs("core", "system:menu-action", JSONObject().put("id", item.id))
            }
            else -> {
                showWebViewTab("core")
                activeCoreMenuId = item.id
                emitToJs("core", "system:activate-screen", JSONObject().put("id", item.id))
            }
        }
    }

    private fun getUiPrefs() = getSharedPreferences("myeco_ui", Context.MODE_PRIVATE)

    private fun clampFabPosition(tx: Float, ty: Float): Pair<Float, Float> {
        val availW = (rootLayout.width - rootLayout.paddingLeft - rootLayout.paddingRight).coerceAtLeast(fabButton.width)
        val availH = (rootLayout.height - rootLayout.paddingTop - rootLayout.paddingBottom).coerceAtLeast(fabButton.height)
        val pad = dp(4).toFloat()
        val maxX = (availW - fabButton.width - pad).coerceAtLeast(pad)
        val maxY = (availH - fabButton.height - pad).coerceAtLeast(pad)
        return tx.coerceIn(pad, maxX) to ty.coerceIn(pad, maxY)
    }

    private fun applySavedFabPosition() {
        val prefs = getUiPrefs()
        val availW = rootLayout.width - rootLayout.paddingLeft - rootLayout.paddingRight
        if (availW <= 0 || fabButton.width <= 0) return
        val hasSaved = prefs.contains("fab_tx") && prefs.contains("fab_ty")
        val targetX = if (hasSaved) prefs.getFloat("fab_tx", 0f) else (availW - fabButton.width - dp(10)).toFloat()
        val targetY = if (hasSaved) prefs.getFloat("fab_ty", 0f) else dp(8).toFloat()
        val (cx, cy) = clampFabPosition(targetX, targetY)
        fabButton.translationX = cx
        fabButton.translationY = cy
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun setupDraggableFab() {
        var fabDragging = false
        var downRawX = 0f
        var downRawY = 0f
        var startTx = 0f
        var startTy = 0f
        var longTriggered = false
        val touchSlop = ViewConfiguration.get(this).scaledTouchSlop

        val longPressRunnable = Runnable {
            if (!fabDragging) {
                longTriggered = true
                fabButton.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                hideMenu()
                if (nativePanel.visibility == View.VISIBLE) hideNativePanel()
                else openNativePanel("logs")
            }
        }

        fabButton.setOnTouchListener { _, ev ->
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = ev.rawX
                    downRawY = ev.rawY
                    startTx = fabButton.translationX
                    startTy = fabButton.translationY
                    fabDragging = false
                    longTriggered = false
                    fabButton.postDelayed(longPressRunnable, 480)
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = ev.rawX - downRawX
                    val dy = ev.rawY - downRawY
                    if (!fabDragging && !longTriggered && hypot(dx, dy) > touchSlop) {
                        fabDragging = true
                        fabButton.removeCallbacks(longPressRunnable)
                        if (menuOverlay.visibility == View.VISIBLE) hideMenu()
                    }
                    if (fabDragging) {
                        val (cx, cy) = clampFabPosition(startTx + dx, startTy + dy)
                        fabButton.translationX = cx
                        fabButton.translationY = cy
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    fabButton.removeCallbacks(longPressRunnable)
                    if (fabDragging) {
                        fabDragging = false
                        getUiPrefs().edit()
                            .putFloat("fab_tx", fabButton.translationX)
                            .putFloat("fab_ty", fabButton.translationY)
                            .apply()
                    } else if (!longTriggered) {
                        onFabClick()
                    }
                    true
                }
                MotionEvent.ACTION_CANCEL -> {
                    fabButton.removeCallbacks(longPressRunnable)
                    fabDragging = false
                    true
                }
                else -> false
            }
        }

        rootLayout.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
            if (!fabDragging) {
                applySavedFabPosition()
                if (menuOverlay.visibility == View.VISIBLE) positionMenuNearFab()
            }
        }
    }

    private fun positionMenuNearFab() {
        val availW = (rootLayout.width - rootLayout.paddingLeft - rootLayout.paddingRight).coerceAtLeast(1)
        val availH = (rootLayout.height - rootLayout.paddingTop - rootLayout.paddingBottom).coerceAtLeast(1)
        val specW = View.MeasureSpec.makeMeasureSpec(availW, View.MeasureSpec.AT_MOST)
        val specH = View.MeasureSpec.makeMeasureSpec(availH, View.MeasureSpec.AT_MOST)
        menuCard.measure(specW, specH)

        val cardW = menuCard.measuredWidth
        val cardH = menuCard.measuredHeight
        val pad = dp(8).toFloat()

        val fabLeft = fabButton.translationX
        val fabRight = fabLeft + fabButton.width
        val fabTop = fabButton.translationY
        val fabBottom = fabTop + fabButton.height

        val rawX = if (fabLeft + fabButton.width / 2f > availW / 2f) {
            fabRight - cardW
        } else {
            fabLeft
        }
        val maxMenuX = (availW - cardW - pad).coerceAtLeast(pad)
        val menuX = rawX.coerceIn(pad, maxMenuX)

        val gap = dp(6).toFloat()
        val rawY = when {
            fabBottom + gap + cardH <= availH - pad -> fabBottom + gap
            fabTop - gap - cardH >= pad -> fabTop - gap - cardH
            else -> availH - cardH - pad
        }
        val maxMenuY = (availH - cardH - pad).coerceAtLeast(pad)
        val menuY = rawY.coerceIn(pad, maxMenuY)

        menuCard.translationX = menuX
        menuCard.translationY = menuY
    }

    private fun showMenu() {
        renderMenuItems()
        menuOverlay.visibility = View.VISIBLE
        positionMenuNearFab()
        updateFabVisual()
    }

    private fun hideMenu() {
        menuOverlay.visibility = View.GONE
        updateFabVisual()
    }

    private fun populateNativeSettings() {
        val cfg = configManager.load()
        uiInput.setText(cfg.uiPath)
        pluginsInput.setText(cfg.pluginsPath)
        entryInput.setText(cfg.entryFile)
        fontZoomInput.setText(cfg.fontZoom.toString())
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
        val zoom = (fontZoomInput.text.toString().trim().toIntOrNull() ?: 100).coerceIn(50, 200)
        val next = AppConfig(
            uiPath = uiInput.text.toString().trim().trimEnd('/'),
            pluginsPath = pluginsInput.text.toString().trim().trimEnd('/'),
            entryFile = entryInput.text.toString().trim().ifBlank { AppConfig.DEFAULT_ENTRY_FILE },
            fontZoom = zoom,
            extraJson = extraInput.text.toString(),
            isConfigured = true
        )
        configManager.save(next)
        applyFontZoom(zoom)
        val errors = validateConfig(next)
        updateStatusBanner(errors)
        if (errors.isNotEmpty()) {
            errors.forEach { log("CONFIG_ERR", it) }
            switchNativeTab("logs")
            return
        }
        hideNativePanel()
        reloadAll()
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
            hideMenu()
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
        if (menuOverlay.visibility == View.VISIBLE) {
            hideMenu()
            return
        }
        if (webViewLoaded["core"] == true && !coreLoadFailed && menuItems.isNotEmpty()) {
            showMenu()
        } else {
            openNativePanel("logs")
        }
    }

    private fun updateFabVisual() {
        val active = nativePanel.visibility == View.VISIBLE || menuOverlay.visibility == View.VISIBLE
        fabButton.background = GradientDrawable().apply {
            setColor(Color.parseColor(if (active) "#3b82f6" else "#CC22262F"))
            cornerRadius = dp(8).toFloat()
        }
    }


    private fun captureShareIntent(incoming: Intent?) {
        if (incoming == null || !shareHelper.isShareIntent(incoming)) return
        log("SHARE", "Incoming share intent: action=${incoming.action}, type=${incoming.type}, hasPerm=${hasStoragePermission()}")
        if (!hasStoragePermission()) {
            deferredShareIntent = Intent(incoming)
            incoming.action = null
            return
        }

        val copyIntent = Intent(incoming)
        incoming.action = null
        val prevTab = if (corePluginsReady && webViewLoaded["core"] == true && !coreLoadFailed) activeTabKey else "core"

        scope.launch(Dispatchers.IO) {
            try {
                val payload = shareHelper.resolveIntent(copyIntent) { lvl, msg -> log(lvl, msg) }
                if (payload == null) {
                    log("SHARE_WARN", "resolveIntent returned null (no items and no text)")
                    return@launch
                }
                payload.put("prevTab", prevTab)
                runOnUiThread {
                    if (corePluginsReady && webViewLoaded["core"] == true && !coreLoadFailed) {
                        showWebViewTab("core")
                        emitToJs("core", "system:share-received", payload)
                    } else {
                        pendingSharePayload = payload
                    }
                }
            } catch (t: Throwable) {
                log("SHARE_ERR", "${t.javaClass.simpleName}: ${t.message}")
            }
        }
    }

    override fun consumePendingShare(): JSONObject? {
        val p = pendingSharePayload
        pendingSharePayload = null
        return p
    }

    override fun setShareTempDir(path: String) {
        shareHelper.setTempDir(path)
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

        if (webViewLoaded["core"] == true && !coreLoadFailed) emitToJs("core", evName, detail)
        else pendingNotifyEvent = evName to detail
    }

    private fun emitToJs(tabKey: String, eventName: String, detail: JSONObject) {
        val wv = webViews[tabKey] ?: return
        val js = "window.__myEcoEmit && window.__myEcoEmit(${JSONObject.quote(eventName)}, $detail);"
        wv.post { wv.evaluateJavascript(js, null) }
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
        if (menuOverlay.visibility == View.VISIBLE) {
            hideMenu()
            return
        }
        if (nativePanel.visibility == View.VISIBLE) {
            if (webViewLoaded["core"] == true && !coreLoadFailed) {
                hideNativePanel()
                return
            }
            handleNativeDoubleBack()
            return
        }

        val currentWv = webViews[activeTabKey]
        val isLoaded = webViewLoaded[activeTabKey] == true
        if (currentWv == null || !isLoaded || (activeTabKey == "core" && coreLoadFailed)) {
            handleNativeDoubleBack()
            return
        }

        currentWv.evaluateJavascript(
            """
            (function(){
              const ev = new CustomEvent('system:back', { cancelable: true });
              const notCanceled = window.dispatchEvent(ev);
              return !notCanceled;
            })();
            """.trimIndent()
        ) { handled ->
            if (handled != "true") {
                handleNativeDoubleBack()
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

    private fun loadCoreApp() {
        val cfg = configManager.load()
        val errors = validateConfig(cfg)
        if (errors.isNotEmpty()) {
            errors.forEach { log("CONFIG_ERR", it) }
            openNativePanel("logs")
            return
        }
        coreLoadFailed = false
        corePluginsReady = false
        webViewLoaded["core"] = false
        showWebViewTab("core")
        val entry = cfg.entryFile.trimStart('/')
        val url = "${VirtualServer.BASE_URL}/ui/$entry"
        log("INFO", "Loading core: $url")
        getOrCreateWebView("core").loadUrl(url)
    }

    override fun reloadTab(tabKey: String) {
        val wv = webViews[tabKey] ?: return
        wv.clearCache(true)
        if (tabKey == "core") {
            hideNativePanel()
            loadCoreApp()
        } else {
            webViewLoaded[tabKey] = false
            wv.reload()
        }
    }

    override fun reloadAll() {
        runOnUiThread {
            keepScreenTags.clear()
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        scope.launch {
            dbManager.rollbackAll()
            webViews.keys.filter { it != "core" }.toList().forEach { closeWebViewTab(it) }
            webViews["core"]?.clearCache(true)
            hideNativePanel()
            loadCoreApp()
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
        if (webViewLoaded["core"] == true && !coreLoadFailed) {
            emitToJs("core", "native:log", JSONObject().put("line", line).put("level", level))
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
