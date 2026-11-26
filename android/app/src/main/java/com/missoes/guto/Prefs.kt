package com.missoes.guto

import android.content.Context
import android.content.SharedPreferences
import java.util.Calendar

/** Configurações salvas no tablet. */
class Prefs(ctx: Context) {
    private val sp: SharedPreferences = ctx.getSharedPreferences("missoes", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = sp.getString("serverUrl", "") ?: ""
        set(v) = sp.edit().putString("serverUrl", v.trim().trimEnd('/')).apply()

    var deviceKey: String
        get() = sp.getString("deviceKey", "") ?: ""
        set(v) = sp.edit().putString("deviceKey", v.trim()).apply()

    /** PIN local para os pais saírem do bloqueio no próprio tablet. */
    var localPin: String
        get() = sp.getString("localPin", "") ?: ""
        set(v) = sp.edit().putString("localPin", v.trim()).apply()

    var hiddenApps: Set<String>
        get() = sp.getStringSet("hiddenApps", DEFAULT_HIDDEN) ?: DEFAULT_HIDDEN
        set(v) = sp.edit().putStringSet("hiddenApps", HashSet(v)).apply()

    /** Último estado conhecido do servidor (bloqueado por padrão, por segurança). */
    var lastLocked: Boolean
        get() = sp.getBoolean("lastLocked", true)
        set(v) = sp.edit().putBoolean("lastLocked", v).apply()

    var lastDay: String
        get() = sp.getString("lastDay", "") ?: ""
        set(v) = sp.edit().putString("lastDay", v).apply()

    var resetHour: Int
        get() = sp.getInt("resetHour", 4)
        set(v) = sp.edit().putInt("resetHour", v).apply()

    /** Fim do tempo de tela, já no relógio do tablet (0 = sem limite). */
    var freeUntilLocal: Long
        get() = sp.getLong("freeUntilLocal", 0L)
        set(v) = sp.edit().putLong("freeUntilLocal", v).apply()

    val isConfigured: Boolean
        get() = serverUrl.isNotEmpty() && deviceKey.isNotEmpty() && localPin.isNotEmpty()

    fun saveState(locked: Boolean, day: String?, resetHour: Int?, freeUntilLocal: Long = 0L) {
        lastLocked = locked
        this.freeUntilLocal = freeUntilLocal
        if (!day.isNullOrEmpty()) lastDay = day
        if (resetHour != null && resetHour in 0..23) this.resetHour = resetHour
    }

    /**
     * Sem internet: se o tablet estava liberado mas o "dia" já virou,
     * volta a bloquear (evita a criança desligar o Wi-Fi para ficar liberada).
     */
    fun offlineLocked(): Boolean {
        if (lastLocked) return true
        if (freeUntilLocal > 0 && System.currentTimeMillis() >= freeUntilLocal) return true
        return lastDay.isNotEmpty() && lastDay != logicalToday()
    }

    fun logicalToday(): String {
        val c = Calendar.getInstance()
        if (c.get(Calendar.HOUR_OF_DAY) < resetHour) c.add(Calendar.DAY_OF_MONTH, -1)
        return String.format(
            "%04d-%02d-%02d",
            c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH)
        )
    }

    companion object {
        val DEFAULT_HIDDEN = setOf("com.android.settings", "com.android.vending")
    }
}
