package com.missoes.guto

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder

/**
 * Fica rodando em segundo plano. Quando o servidor diz "bloqueado"
 * (ex.: virou o dia, ou os pais bloquearam pelo celular) e a criança
 * está em outro app, traz a tela de missões de volta para a frente.
 */
class LockService : Service() {
    private lateinit var thread: HandlerThread
    private lateinit var handler: Handler

    private val tick = object : Runnable {
        override fun run() {
            check()
            handler.postDelayed(this, INTERVAL_MS)
        }
    }

    override fun onCreate() {
        super.onCreate()
        startAsForeground()
        thread = HandlerThread("lock-check").apply { start() }
        handler = Handler(thread.looper)
        handler.post(tick)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        thread.quitSafely()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun check() {
        val prefs = Prefs(this)
        if (!prefs.isConfigured) return
        val locked = try {
            val s = StateClient.fetch(prefs.serverUrl, prefs.deviceKey)
            prefs.saveState(s.locked, s.day, s.resetHour, s.freeUntilLocal)
            s.locked
        } catch (e: Exception) {
            prefs.offlineLocked()
        }
        if (locked && !MainActivity.isForeground && !SetupActivity.isOpen) {
            val i = Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
            runCatching { startActivity(i) }
        }
    }

    private fun startAsForeground() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, "Missões", NotificationManager.IMPORTANCE_MIN)
            )
        }
        val pi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE
        )
        val n: Notification = Notification.Builder(this, CHANNEL)
            .setContentTitle("Missões ativas")
            .setContentText("O tablet libera quando as missões forem cumpridas")
            .setSmallIcon(android.R.drawable.btn_star_big_on)
            .setContentIntent(pi)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(1, n)
        }
    }

    companion object {
        private const val CHANNEL = "missoes"
        private const val INTERVAL_MS = 15_000L

        fun start(ctx: Context) {
            val i = Intent(ctx, LockService::class.java)
            runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i)
                else ctx.startService(i)
            }
        }
    }
}
