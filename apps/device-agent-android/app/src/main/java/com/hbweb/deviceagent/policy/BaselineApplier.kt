package com.hbweb.deviceagent.policy

import android.app.admin.DevicePolicyManager
import android.app.admin.SystemUpdatePolicy
import android.content.Context
import android.os.BatteryManager
import android.os.Build
import android.provider.Settings
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.core.DevicePolicy
import com.hbweb.deviceagent.core.ScreenPolicy
import com.hbweb.deviceagent.core.SystemUpdateRule
import com.hbweb.deviceagent.install.PackageInspector

/**
 * 把策略里的基线设置套到本机：防卸载、运行时权限、系统更新窗口、用户限制、锁屏与插电常亮。
 * 每一项单独容错——一项设不上不影响其它项，失败原因收集起来随心跳上报。
 */
internal class BaselineApplier(
  context: Context,
  private val store: AgentStore,
  private val inspector: PackageInspector,
) {
  private val manager = context.getSystemService(DevicePolicyManager::class.java)
  private val admin = AdminReceiver.component(context)
  private val resolver = context.contentResolver

  fun apply(policy: DevicePolicy): List<String> {
    val problems = mutableListOf<String>()

    for (app in policy.apps) {
      // 没装上的应用先不设：权限授予对未安装的包无效。
      if (inspector.installed(app.packageName) == null) continue
      attempt(problems, "${app.packageName} 防卸载") {
        manager.setUninstallBlocked(admin, app.packageName, app.blockUninstall)
      }
      for (permission in app.runtimePermissions) {
        attempt(problems, "${app.packageName} 授权 $permission") {
          manager.setPermissionGrantState(
            admin,
            app.packageName,
            permission,
            DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED,
          )
        }
      }
    }

    attempt(problems, "系统更新策略") {
      manager.setSystemUpdatePolicy(
        admin,
        when (val rule = policy.systemUpdate) {
          SystemUpdateRule.Unmanaged -> null
          SystemUpdateRule.Automatic -> SystemUpdatePolicy.createAutomaticInstallPolicy()
          SystemUpdateRule.Postpone -> SystemUpdatePolicy.createPostponeInstallPolicy()
          is SystemUpdateRule.Windowed ->
            SystemUpdatePolicy.createWindowedInstallPolicy(rule.startMinutes, rule.endMinutes)
        },
      )
    }

    applyRestrictions(policy.restrictions, problems)
    applyScreen(policy.screen, problems)
    return problems
  }

  /**
   * 关锁屏、插电常亮。和用户限制一样只撤销管家自己改过的：
   * - 锁屏：设备所有者的 setKeyguardDisabled 只对没设锁屏密码 / PIN 的平板生效，设了的安卓直接拒绝（返回 false），如实上报；
   * - 插电常亮：第一次改之前记下原值，策略关掉时还原成原值。
   * 目的：安卓 16 一上锁屏就结束所有录屏，远程协助会黑屏；不出锁屏、插电不熄屏，录屏就不会被掐。
   */
  private fun applyScreen(screen: ScreenPolicy, problems: MutableList<String>) {
    if (screen.keyguardDisabled) {
      attempt(problems, "关锁屏") {
        check(manager.setKeyguardDisabled(admin, true)) { "平板设了锁屏密码或 PIN，安卓不允许关锁屏" }
        store.keyguardDisabledByAgent = true
      }
    } else if (store.keyguardDisabledByAgent) {
      attempt(problems, "恢复锁屏") {
        manager.setKeyguardDisabled(admin, false)
        store.keyguardDisabledByAgent = false
      }
    }

    val original = store.stayOnOriginal
    if (screen.stayOnWhilePluggedIn) {
      attempt(problems, "插电常亮") {
        // 先记原值再改：改到一半进程被杀，下次同步也不会把「已改过的值」误当成原值。
        if (original == null) {
          store.stayOnOriginal = Settings.Global.getInt(resolver, Settings.Global.STAY_ON_WHILE_PLUGGED_IN, 0)
        }
        manager.setGlobalSetting(admin, Settings.Global.STAY_ON_WHILE_PLUGGED_IN, STAY_ON_ANY_POWER.toString())
      }
    } else if (original != null) {
      attempt(problems, "恢复插电常亮原设置") {
        manager.setGlobalSetting(admin, Settings.Global.STAY_ON_WHILE_PLUGGED_IN, original.toString())
        store.stayOnOriginal = null
      }
    }
  }

  /**
   * 只做差异：策略里去掉的限制要撤销，但只撤销管家自己加过的。
   * 策略里的名字就是安卓的限制键（例如 no_factory_reset），解析时已经用白名单筛过。
   */
  private fun applyRestrictions(desired: Set<String>, problems: MutableList<String>) {
    val applied = store.appliedRestrictions.toMutableSet()
    for (name in applied - desired) {
      if (attempt(problems, "撤销限制 $name") { manager.clearUserRestriction(admin, name) }) applied -= name
    }
    for (name in desired) {
      if (attempt(problems, "加限制 $name") { manager.addUserRestriction(admin, name) }) applied += name
    }
    store.appliedRestrictions = applied
  }

  /** 解除某个包的防卸载，只在「先卸再装」前用。 */
  fun unblockUninstall(packageName: String): Boolean = try {
    manager.setUninstallBlocked(admin, packageName, false)
    true
  } catch (error: RuntimeException) {
    false
  }

  /** 给自己授读硬件序列号需要的权限（设备所有者可以自授）。 */
  fun grantSelfSerialAccess(context: Context) {
    try {
      manager.setPermissionGrantState(
        admin,
        context.packageName,
        android.Manifest.permission.READ_PHONE_STATE,
        DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED,
      )
    } catch (error: RuntimeException) {
      // 授不上只是读不到序列号，心跳里该字段为空。
    }
  }

  private inline fun attempt(problems: MutableList<String>, what: String, block: () -> Unit): Boolean = try {
    block()
    true
  } catch (error: RuntimeException) {
    problems += "$what 失败：${error.message ?: error.javaClass.simpleName}"
    false
  }

  private companion object {
    /** 「插电常亮」的取值是充电方式的位或：交流、USB、无线都算；安卓 13 起再加上底座。 */
    val STAY_ON_ANY_POWER: Int =
      BatteryManager.BATTERY_PLUGGED_AC or
        BatteryManager.BATTERY_PLUGGED_USB or
        BatteryManager.BATTERY_PLUGGED_WIRELESS or
        (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) BatteryManager.BATTERY_PLUGGED_DOCK else 0)
  }
}
