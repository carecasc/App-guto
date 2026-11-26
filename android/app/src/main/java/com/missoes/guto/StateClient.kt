package com.missoes.guto

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class ServerState(
    val locked: Boolean, val day: String, val resetHour: Int?, val done: Int, val total: Int,
    /** fim do tempo de tela convertido para o relógio do tablet (0 = sem limite) */
    val freeUntilLocal: Long,
)

/** Converte o horário do servidor para o relógio do tablet (corrige relógio errado). */
fun toLocalTime(freeUntil: Long, serverTimeIso: String?): Long {
    if (freeUntil <= 0) return 0L
    val server = runCatching { java.time.Instant.parse(serverTimeIso).toEpochMilli() }.getOrNull()
        ?: return freeUntil
    return freeUntil - (server - System.currentTimeMillis())
}

/** Consulta o estado no servidor (chamar fora da thread principal). */
object StateClient {
    fun fetch(serverUrl: String, key: String): ServerState {
        val conn = URL("$serverUrl/api/state").openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 8000
            conn.readTimeout = 8000
            conn.setRequestProperty("x-device-key", key)
            val code = conn.responseCode
            if (code == 401) throw SecurityException("Chave do aparelho inválida")
            if (code != 200) throw RuntimeException("HTTP $code")
            val o = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            return ServerState(
                locked = o.getBoolean("locked"),
                day = o.optString("day"),
                resetHour = if (o.has("resetHour")) o.getInt("resetHour") else null,
                done = o.optInt("done"),
                total = o.optInt("total"),
                freeUntilLocal = toLocalTime(o.optLong("freeUntil", 0L), o.optString("serverTime")),
            )
        } finally {
            conn.disconnect()
        }
    }
}
