package com.missoes.guto

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.ResolveInfo
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.GridView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.util.Locale
import kotlin.concurrent.thread

/**
 * Tela inicial do tablet.
 *  - BLOQUEADO: mostra as missões (página do servidor) em tela cheia, sem saída.
 *  - LIBERADO: mostra a grade de aplicativos permitidos.
 */
class MainActivity : Activity() {

    companion object {
        @Volatile
        var isForeground = false
    }

    private lateinit var prefs: Prefs
    private lateinit var root: FrameLayout
    private lateinit var web: WebView
    private lateinit var freePanel: LinearLayout
    private lateinit var grid: GridView
    private lateinit var offline: TextView
    private lateinit var clock: TextView
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val ui = Handler(Looper.getMainLooper())

    private var locked = true
    private var showingMissionsWhileFree = false
    private var lastBridgeUpdate = 0L
    private var pageFailed = false

    private val clockTick = object : Runnable {
        override fun run() {
            updateClock()
            ui.postDelayed(this, 1000)
        }
    }

    private val poll = object : Runnable {
        override fun run() {
            checkServer()
            ui.postDelayed(this, 10_000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        if (!prefs.isConfigured) {
            startActivity(Intent(this, SetupActivity::class.java))
            finish()
            return
        }
        Policy.applyOwnerPolicies(this)
        tts = TextToSpeech(this) { status ->
            if (status == TextToSpeech.SUCCESS) {
                tts?.language = Locale("pt", "BR")
                tts?.setSpeechRate(0.8f)
                ttsReady = true
            }
        }
        buildUi()
        LockService.start(this)
        locked = prefs.offlineLocked()
        loadPage()
        render()
    }

    override fun onResume() {
        super.onResume()
        if (!::prefs.isInitialized || !prefs.isConfigured) return
        isForeground = true
        hideSystemBars()
        web.evaluateJavascript("window.refreshState && window.refreshState()", null)
        if (pageFailed) loadPage()
        reloadApps()
        render()
        ui.removeCallbacks(poll)
        ui.post(poll)
        ui.removeCallbacks(clockTick)
        ui.post(clockTick)
    }

    override fun onDestroy() {
        tts?.shutdown()
        super.onDestroy()
    }

    override fun onPause() {
        super.onPause()
        isForeground = false
        ui.removeCallbacks(poll)
        ui.removeCallbacks(clockTick)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        // Botão Home apertado com o tablet liberado: volta para a grade de apps.
        if (!locked) { showingMissionsWhileFree = false; render() }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (!locked && showingMissionsWhileFree) {
            showingMissionsWhileFree = false
            render()
        }
        // Caso contrário, ignora: não existe "voltar" para fora da tela de missões.
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    // ------------------------------------------------------------------ estado

    private fun setLocked(value: Boolean) {
        if (value == locked) return
        locked = value
        if (!value) showingMissionsWhileFree = false
        render()
    }

    private fun render() {
        if (locked) {
            web.visibility = View.VISIBLE
            freePanel.visibility = View.GONE
            Policy.startLock(this)
        } else {
            Policy.stopLock(this)
            web.visibility = if (showingMissionsWhileFree) View.VISIBLE else View.GONE
            freePanel.visibility = if (showingMissionsWhileFree) View.GONE else View.VISIBLE
        }
        offline.visibility = if (pageFailed && web.visibility == View.VISIBLE) View.VISIBLE else View.GONE
        hideSystemBars()
    }

    /** Consulta direta ao servidor (reserva, caso a página esteja sem conexão). */
    private fun checkServer() {
        thread {
            val result = try {
                val s = StateClient.fetch(prefs.serverUrl, prefs.deviceKey)
                prefs.saveState(s.locked, s.day, s.resetHour, s.freeUntilLocal)
                s.locked
            } catch (e: Exception) {
                prefs.offlineLocked()
            }
            ui.post {
                // a página atualiza em tempo real; só usa a consulta se ela estiver calada
                if (System.currentTimeMillis() - lastBridgeUpdate > 25_000) setLocked(result)
                if (pageFailed) loadPage()
            }
        }
    }

    inner class Bridge {
        @JavascriptInterface
        fun onState(json: String) {
            val o = runCatching { JSONObject(json) }.getOrNull() ?: return
            val l = o.optBoolean("locked", true)
            val until = toLocalTime(o.optLong("freeUntil", 0L), o.optString("serverTime"))
            prefs.saveState(l, o.optString("day"), if (o.has("resetHour")) o.optInt("resetHour") else null, until)
            ui.post {
                lastBridgeUpdate = System.currentTimeMillis()
                pageFailed = false
                setLocked(l)
                render()
            }
        }

        /** Usado pelo ditado: o tablet fala a palavra. */
        @JavascriptInterface
        fun speak(text: String) {
            ui.post {
                if (ttsReady) tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "missoes")
                else Toast.makeText(this@MainActivity, "Voz não disponível neste tablet", Toast.LENGTH_SHORT).show()
            }
        }
    }

    /** Mostra o tempo restante na tela de apps e bloqueia quando acabar. */
    private fun updateClock() {
        val until = prefs.freeUntilLocal
        if (locked || until <= 0) { clock.visibility = View.GONE; return }
        val left = until - System.currentTimeMillis()
        if (left <= 0) {
            clock.visibility = View.GONE
            setLocked(true)
            web.evaluateJavascript("window.refreshState && window.refreshState()", null)
            return
        }
        clock.visibility = View.VISIBLE
        clock.text = String.format("⏱ %d:%02d", left / 60000, (left % 60000) / 1000)
    }

    // ------------------------------------------------------------------ UI

    @SuppressLint("SetJavaScriptEnabled")
    private fun buildUi() {
        root = FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#F4F6FB")) }

        web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.setSupportZoom(false)
            isLongClickable = false
            setOnLongClickListener { true }
            addJavascriptInterface(Bridge(), "Android")
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                    // não deixa navegar para fora do servidor
                    return !req.url.toString().startsWith(prefs.serverUrl)
                }

                override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
                    if (req.isForMainFrame) {
                        pageFailed = true
                        view.loadData(" ", "text/html", "utf-8")
                        render()
                    }
                }
            }
        }
        root.addView(web, FrameLayout.LayoutParams(-1, -1))

        offline = TextView(this).apply {
            text = "📡\n\nSem conexão com o servidor.\nTentando de novo…"
            textSize = 24f
            gravity = Gravity.CENTER
            setTextColor(Color.parseColor("#1F2430"))
            setBackgroundColor(Color.parseColor("#F4F6FB"))
            visibility = View.GONE
        }
        root.addView(offline, FrameLayout.LayoutParams(-1, -1))

        freePanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(24), dp(24), dp(8))
        }
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        header.addView(TextView(this).apply {
            text = "🎉 Tablet liberado!"
            textSize = 28f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#1F2430"))
        }, LinearLayout.LayoutParams(0, -2, 1f))
        clock = TextView(this).apply {
            textSize = 22f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#4F46E5"))
            setPadding(dp(12), 0, dp(16), 0)
            visibility = View.GONE
        }
        header.addView(clock)
        header.addView(Button(this).apply {
            text = "⭐ Missões"
            isAllCaps = false
            textSize = 18f
            setOnClickListener { showingMissionsWhileFree = true; render() }
        })
        freePanel.addView(header)

        grid = GridView(this).apply {
            numColumns = GridView.AUTO_FIT
            columnWidth = dp(120)
            stretchMode = GridView.STRETCH_COLUMN_WIDTH
            verticalSpacing = dp(18)
            setPadding(0, dp(24), 0, 0)
            clipToPadding = false
        }
        freePanel.addView(grid, LinearLayout.LayoutParams(-1, 0, 1f))
        root.addView(freePanel, FrameLayout.LayoutParams(-1, -1))

        // Canto secreto dos pais: segurar o canto superior esquerdo.
        val corner = View(this).apply {
            setOnLongClickListener { askPin(); true }
        }
        root.addView(corner, FrameLayout.LayoutParams(dp(72), dp(72), Gravity.TOP or Gravity.START))

        setContentView(root)
        reloadApps()
    }

    private fun loadPage() {
        pageFailed = false
        val url = "${prefs.serverUrl}/kid?key=${Uri.encode(prefs.deviceKey)}"
        web.loadUrl(url)
    }

    private fun reloadApps() {
        val pm = packageManager
        val hidden = prefs.hiddenApps
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val apps = pm.queryIntentActivities(intent, 0)
            .filter { it.activityInfo.packageName != packageName && it.activityInfo.packageName !in hidden }
            .sortedBy { it.loadLabel(pm).toString().lowercase() }
        grid.adapter = AppsAdapter(apps)
        grid.setOnItemClickListener { _, _, pos, _ ->
            val info = apps[pos].activityInfo
            val launch = Intent(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .setClassName(info.packageName, info.name)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
            if (!locked) runCatching { startActivity(launch) }
        }
    }

    inner class AppsAdapter(private val apps: List<ResolveInfo>) : BaseAdapter() {
        override fun getCount() = apps.size
        override fun getItem(position: Int) = apps[position]
        override fun getItemId(position: Int) = position.toLong()
        override fun getView(position: Int, convertView: View?, parent: ViewGroup?): View {
            val app = apps[position]
            val box = LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_HORIZONTAL
                setPadding(dp(6), dp(10), dp(6), dp(10))
                background = GradientDrawable().apply {
                    cornerRadius = dp(18).toFloat()
                    setColor(Color.WHITE)
                }
            }
            box.addView(ImageView(this@MainActivity).apply {
                setImageDrawable(app.loadIcon(packageManager))
            }, LinearLayout.LayoutParams(dp(64), dp(64)))
            box.addView(TextView(this@MainActivity).apply {
                text = app.loadLabel(packageManager)
                textSize = 14f
                gravity = Gravity.CENTER
                maxLines = 2
                setTextColor(Color.parseColor("#1F2430"))
                setPadding(0, dp(6), 0, 0)
            })
            return box
        }
    }

    private fun askPin() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            hint = "PIN dos pais"
        }
        AlertDialog.Builder(this)
            .setTitle("Área dos pais")
            .setView(input)
            .setPositiveButton("Entrar") { _, _ ->
                if (input.text.toString() == prefs.localPin) {
                    Policy.stopLock(this)
                    startActivity(Intent(this, SetupActivity::class.java))
                } else {
                    Toast.makeText(this, "PIN incorreto", Toast.LENGTH_SHORT).show()
                }
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun hideSystemBars() {
        if (!::root.isInitialized) return
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
            window.insetsController?.let {
                if (locked) {
                    it.hide(WindowInsets.Type.systemBars())
                    it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                } else {
                    it.show(WindowInsets.Type.systemBars())
                }
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = if (locked) {
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            } else 0
        }
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
}
