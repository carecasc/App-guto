package com.missoes.guto

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build

/**
 * Recursos de "Device Owner" (dono do dispositivo). Com eles o bloqueio é de verdade:
 * botões Home/Recentes/notificações somem e a criança não troca o launcher nem desinstala o app.
 * Ativar uma vez via ADB:  adb shell dpm set-device-owner com.missoes.guto/.AdminReceiver
 */
object Policy {
    fun admin(ctx: Context) = ComponentName(ctx, AdminReceiver::class.java)
    private fun dpm(ctx: Context) = ctx.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager

    fun isDeviceOwner(ctx: Context) = dpm(ctx).isDeviceOwnerApp(ctx.packageName)

    fun applyOwnerPolicies(ctx: Context) {
        if (!isDeviceOwner(ctx)) return
        val d = dpm(ctx)
        val a = admin(ctx)
        runCatching { d.setLockTaskPackages(a, arrayOf(ctx.packageName)) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            runCatching { d.setLockTaskFeatures(a, DevicePolicyManager.LOCK_TASK_FEATURE_NONE) }
        }
        // Este app vira a tela inicial fixa (não dá para trocar de launcher).
        runCatching {
            val filter = IntentFilter(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_HOME)
                addCategory(Intent.CATEGORY_DEFAULT)
            }
            d.addPersistentPreferredActivity(a, filter, ComponentName(ctx, MainActivity::class.java))
        }
        runCatching { d.setUninstallBlocked(a, ctx.packageName, true) }
    }

    /** Desfaz tudo para permitir desinstalar o app. */
    fun removeOwner(ctx: Context) {
        if (!isDeviceOwner(ctx)) return
        val d = dpm(ctx)
        val a = admin(ctx)
        runCatching { d.clearPackagePersistentPreferredActivities(a, ctx.packageName) }
        runCatching { d.setUninstallBlocked(a, ctx.packageName, false) }
        runCatching { d.setLockTaskPackages(a, arrayOf()) }
        @Suppress("DEPRECATION")
        runCatching { d.clearDeviceOwnerApp(ctx.packageName) }
    }

    fun inLockTask(act: Activity): Boolean {
        val am = act.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        return am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
    }

    fun startLock(act: Activity) {
        if (!dpm(act).isLockTaskPermitted(act.packageName)) return
        if (!inLockTask(act)) runCatching { act.startLockTask() }
    }

    fun stopLock(act: Activity) {
        if (inLockTask(act)) runCatching { act.stopLockTask() }
    }
}
