package com.missoes.guto

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import kotlin.concurrent.thread

/** Configuração feita pelos pais (protegida pelo PIN local, exceto na primeira vez). */
class SetupActivity : Activity() {

    companion object {
        @Volatile
        var isOpen = false
    }

    private lateinit var prefs: Prefs
    private lateinit var col: LinearLayout
    private lateinit var url: EditText
    private lateinit var key: EditText
    private lateinit var pin: EditText
    private lateinit var ownerStatus: TextView
    private val appChecks = mutableMapOf<String, CheckBox>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)

        col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(24), dp(24), dp(48))
        }
        setContentView(ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#F4F6FB"))
            addView(col)
        })

        title("⚙️ Configuração (pais)", 26f)

        section("Servidor")
        url = field("Endereço do servidor (ex.: https://missoes.seudominio.com)", prefs.serverUrl, InputType.TYPE_TEXT_VARIATION_URI)
        key = field("Chave do aparelho (DEVICE_KEY)", prefs.deviceKey, InputType.TYPE_TEXT_VARIATION_PASSWORD)
        pin = field("PIN para sair do bloqueio neste tablet (só números)", prefs.localPin,
            InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD, number = true)
        button("Testar conexão") { test() }

        section("Proteção do bloqueio")
        ownerStatus = text("")
        button("Permitir \"sobrepor a outros apps\"") {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
            }
        }
        button("Definir como tela inicial (launcher)") {
            startActivity(Intent(Settings.ACTION_HOME_SETTINGS))
        }
        button("Remover modo administrador (para desinstalar)") {
            AlertDialog.Builder(this)
                .setMessage("Isso desliga o bloqueio forte e permite desinstalar o app. Continuar?")
                .setPositiveButton("Remover") { _, _ -> Policy.removeOwner(this); refreshOwner() }
                .setNegativeButton("Cancelar", null)
                .show()
        }

        section("Aplicativos que a criança pode usar quando liberado")
        val pm = packageManager
        val apps = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
            .map { it.activityInfo.packageName to it.loadLabel(pm).toString() }
            .filter { it.first != packageName }
            .distinctBy { it.first }
            .sortedBy { it.second.lowercase() }
        val hidden = prefs.hiddenApps
        for ((pkg, label) in apps) {
            val cb = CheckBox(this).apply {
                text = label
                textSize = 17f
                isChecked = pkg !in hidden
            }
            appChecks[pkg] = cb
            col.addView(cb)
        }

        section("")
        button("💾 Salvar e voltar às missões", primary = true) { save() }
        button("Abrir configurações do Android") { startActivity(Intent(Settings.ACTION_SETTINGS)) }

        refreshOwner()
    }

    override fun onResume() {
        super.onResume()
        isOpen = true
        refreshOwner()
    }

    override fun onPause() {
        super.onPause()
        isOpen = false
    }

    private fun refreshOwner() {
        if (!::ownerStatus.isInitialized) return
        val owner = Policy.isDeviceOwner(this)
        val overlay = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(this)
        ownerStatus.text = buildString {
            append(if (owner) "✅ Modo administrador (Device Owner) ATIVO — bloqueio total.\n"
                   else "⚠️ Modo administrador INATIVO — o bloqueio é parcial. Veja o README para ativar via ADB:\n" +
                        "adb shell dpm set-device-owner $packageName/.AdminReceiver\n")
            append(if (overlay) "✅ Pode voltar para a frente sozinho.\n" else "⚠️ Sem permissão de sobreposição.\n")
        }
    }

    private fun test() {
        val u = url.text.toString().trim().trimEnd('/')
        val k = key.text.toString().trim()
        thread {
            val msg = try {
                val s = StateClient.fetch(u, k)
                "Conectado! ${s.done}/${s.total} missões · " + if (s.locked) "bloqueado" else "liberado"
            } catch (e: Exception) {
                "Falhou: ${e.message}"
            }
            runOnUiThread { Toast.makeText(this, msg, Toast.LENGTH_LONG).show() }
        }
    }

    private fun save() {
        val u = url.text.toString().trim().trimEnd('/')
        val k = key.text.toString().trim()
        val p = pin.text.toString().trim()
        if (!u.startsWith("http")) return toast("Informe o endereço começando com http:// ou https://")
        if (k.isEmpty()) return toast("Informe a chave do aparelho")
        if (p.length < 4) return toast("O PIN precisa ter pelo menos 4 números")
        prefs.serverUrl = u
        prefs.deviceKey = k
        prefs.localPin = p
        prefs.hiddenApps = appChecks.filterValues { !it.isChecked }.keys
        Policy.applyOwnerPolicies(this)
        LockService.start(this)
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
        finish()
    }

    // ---------- helpers de layout

    private fun toast(m: String) = Toast.makeText(this, m, Toast.LENGTH_LONG).show()

    private fun title(t: String, size: Float) = col.addView(TextView(this).apply {
        text = t; textSize = size; setTypeface(typeface, Typeface.BOLD); setTextColor(Color.parseColor("#1F2430"))
    })

    private fun section(t: String) = col.addView(TextView(this).apply {
        text = t.uppercase(); textSize = 14f; setTypeface(typeface, Typeface.BOLD)
        setTextColor(Color.parseColor("#6B7280")); setPadding(0, dp(28), 0, dp(8))
        visibility = if (t.isEmpty()) View.INVISIBLE else View.VISIBLE
    })

    private fun text(t: String) = TextView(this).apply {
        text = t; textSize = 15f; setTextColor(Color.parseColor("#1F2430")); setTextIsSelectable(true)
        col.addView(this)
    }

    private fun field(hint: String, value: String, type: Int, number: Boolean = false): EditText {
        col.addView(TextView(this).apply { text = hint; textSize = 14f; setPadding(0, dp(10), 0, dp(2)) })
        return EditText(this).apply {
            setText(value)
            inputType = if (number) type else InputType.TYPE_CLASS_TEXT or type
            isSingleLine = true
            col.addView(this)
        }
    }

    private fun button(t: String, primary: Boolean = false, onClick: () -> Unit) = col.addView(Button(this).apply {
        text = t; isAllCaps = false; textSize = 16f
        if (primary) { setBackgroundColor(Color.parseColor("#4F46E5")); setTextColor(Color.WHITE) }
        setOnClickListener { onClick() }
    }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
}
