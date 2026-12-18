package com.myeco.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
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
    private lateinit var debugPanel: LinearLayout
    private lateinit var debugLogView: TextView
    private lateinit var debugScroll: ScrollView
    private lateinit var fabButton: TextView

    private lateinit var virtualServer: VirtualServer
    private val logLines = ArrayList<String>()
    private var configDialogShowing = false
    private var backCallback: OnBackInvokedCallback? = null
    private var pageLoaded = false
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

        initNormal(savedInstanceState)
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
                initNormal(null)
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
    private fun initNormal(savedInstanceState: Bundle?) {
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
            return
        }

        permissionBanner.visibility = View.GONE
        webView.visibility = View.VISIBLE

        val cfg = configManager.load()
        if (!cfg.isConfigured()) {
            if (!configDialogShowing) {
                openConfigEditor(forceRequired = true)
            }
        } else if (webView.url == null) {
            loadApp()
        } else if (pageLoaded) {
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

        debugPanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#EE161920"))
            setPadding(16, 16, 16, 16)
            visibility = View.GONE
        }

        val btnRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        fun makeActionBtn(label: String, onClick: () -> Unit) = Button(this).apply {
            text = label
            textSize = 11f
            setOnClickListener { onClick() }
        }

        btnRow.addView(makeActionBtn("Конфиг") { openConfigEditor(forceRequired = false) })
        btnRow.addView(makeActionBtn("Обновить") { reloadApp() })
        btnRow.addView(makeActionBtn("Копировать") {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("MyEco Logs", logLines.joinToString("\n")))
            Toast.makeText(this, "Лог скопирован", Toast.LENGTH_SHORT).show()
        })
        btnRow.addView(makeActionBtn("Очистить") {
            logLines.clear()
            debugLogView.text = ""
        })
        btnRow.addView(makeActionBtn("Закрыть") { debugPanel.visibility = View.GONE })

        debugPanel.addView(btnRow)

        debugLogView = TextView(this).apply {
            setTextColor(Color.parseColor("#E6EDF3"))
            textSize = 11f
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
            setPadding(8, 16, 8, 16)
        }
        debugScroll = ScrollView(this).apply { addView(debugLogView) }
        debugPanel.addView(debugScroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        rootLayout.addView(
            debugPanel,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )

        fabButton = TextView(this).apply {
            text = "⚙"
            textSize = 15f
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#8822262F"))
            setPadding(18, 10, 18, 10)
            setOnClickListener { showDebugConsole() }
            setOnLongClickListener {
                openConfigEditor(forceRequired = false)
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
                if (url?.startsWith(VirtualServer.BASE_URL) == true) {
                    pageLoaded = true
                    pendingNotifyEvent?.let { (evName, detail) ->
                        pendingNotifyEvent = null
                        emitToJs(evName, detail)
                    }
                }
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                if (request?.isForMainFrame == true) {
                    log("LOAD_ERR", "MainFrame error: ${error?.description} (${request.url})")
                    showFallbackErrorHtml("Ошибка загрузки UI: ${error?.description}")
                    showDebugConsole()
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
                    showFallbackErrorHtml("HTTP $code при загрузке $url")
                    showDebugConsole()
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(cm: ConsoleMessage): Boolean {
                val lvl = cm.messageLevel().name
                log("CONSOLE_$lvl", "${cm.message()} (${cm.sourceId()}:${cm.lineNumber()})")
                if (cm.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    showDebugConsole()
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
        if (debugPanel.visibility == View.VISIBLE) {
            debugPanel.visibility = View.GONE
            return
        }
        dispatchBackToJs()
    }

    private fun dispatchBackToJs() {
        if (debugPanel.visibility == View.VISIBLE) {
            debugPanel.visibility = View.GONE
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
                if (webView.canGoBack()) webView.goBack()
                else finish()
            }
        }
    }

    private fun loadApp() {
        val cfg = configManager.load()
        if (!cfg.isConfigured()) {
            openConfigEditor(forceRequired = true)
            return
        }
        pageLoaded = false
        val entry = cfg.entryFile.trimStart('/')
        val url = "${VirtualServer.BASE_URL}/ui/$entry"
        log("INFO", "Loading: $url")
        webView.loadUrl(url)
    }

    private fun showFallbackErrorHtml(reason: String) {
        val cfg = configManager.load()
        val html = """
            <!doctype html>
            <html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
            <style>
              body{background:#0f1115;color:#e6edf3;font-family:sans-serif;padding:20px;line-height:1.5}
              code{background:#1e222a;padding:2px 6px;border-radius:4px;word-break:break-all}
              button{background:#2f81f7;color:#fff;border:0;padding:10px 16px;border-radius:6px;margin:6px 6px 0 0;font-size:14px}
            </style></head><body>
              <h3>Не удалось загрузить интерфейс</h3>
              <p>$reason</p>
              <p>UI: <code>${cfg.uiPath}/${cfg.entryFile}</code><br>Plugins: <code>${cfg.pluginsPath}</code></p>
              <button onclick="Native.call('config.openEditor')">Настроить конфиг</button>
              <button onclick="Native.call('system.reload')">Повторить</button>
              <button onclick="Native.call('system.showDebug')">Консоль</button>
              <script src="https://app.local/__core/bridge.js"></script>
            </body></html>
        """.trimIndent()
        webView.loadDataWithBaseURL(VirtualServer.BASE_URL, html, "text/html", "utf-8", null)
    }

    override fun openConfigEditor() {
        openConfigEditor(forceRequired = !configManager.load().isConfigured())
    }

    private fun openConfigEditor(forceRequired: Boolean) {
        if (configDialogShowing) return
        configDialogShowing = true

        val current = configManager.load()
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 24, 40, 16)
        }

        fun addField(label: String, initial: String, hintText: String, multiline: Boolean = false): EditText {
            container.addView(TextView(this).apply {
                text = label
                textSize = 13f
                setPadding(0, 16, 0, 4)
            })
            return EditText(this).apply {
                setText(initial)
                hint = hintText
                textSize = 13f
                if (multiline) {
                    inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
                    minLines = 5
                    maxLines = 10
                    typeface = Typeface.MONOSPACE
                } else {
                    inputType = InputType.TYPE_CLASS_TEXT
                    isSingleLine = true
                }
                container.addView(this)
            }
        }

        val uiInput = addField("Путь к папке UI *", current.uiPath, "/sdcard/MyEco/ui")
        val pluginsInput = addField("Путь к папке плагинов *", current.pluginsPath, "/sdcard/MyEco/plugins")
        val entryInput = addField("Стартовый файл", current.entryFile, "index.html")
        val extraInput = addField("Доп. конфиг (roots, databases, plugins JSON)", current.extraJson, "{}", multiline = true)

        val scroll = ScrollView(this).apply { addView(container) }

        val dialog = AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle(if (forceRequired) "Настройка MyEco (первый запуск)" else "Конфиг MyEco")
            .setView(scroll)
            .setCancelable(!forceRequired)
            .setPositiveButton("Сохранить", null)
            .apply {
                if (!forceRequired) {
                    setNegativeButton("Отмена") { d, _ -> d.dismiss() }
                }
            }
            .create()

        dialog.setOnDismissListener { configDialogShowing = false }
        dialog.show()

        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val uiPath = uiInput.text.toString().trim()
            val pluginsPath = pluginsInput.text.toString().trim()
            if (uiPath.isBlank() || pluginsPath.isBlank()) {
                Toast.makeText(this, "Укажите пути к UI и плагинам", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            File(uiPath).mkdirs()
            File(pluginsPath).mkdirs()

            configManager.save(
                AppConfig(
                    uiPath = uiPath,
                    pluginsPath = pluginsPath,
                    entryFile = entryInput.text.toString().trim().ifBlank { "index.html" },
                    extraJson = extraInput.text.toString()
                )
            )
            dialog.dismiss()
            reloadApp()
        }
    }

    override fun reloadApp() {
        scope.launch {
            dbManager.rollbackAll()
            webView.clearCache(true)
            loadApp()
        }
    }

    override fun showDebugConsole() {
        runOnUiThread {
            debugPanel.visibility = View.VISIBLE
            debugScroll.post { debugScroll.fullScroll(View.FOCUS_DOWN) }
        }
    }

    override fun log(level: String, message: String) {
        val ts = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
        val line = "[$ts][$level] $message"
        runOnUiThread {
            if (logLines.size > 300) logLines.removeAt(0)
            logLines.add(line)
            debugLogView.text = logLines.joinToString("\n")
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
