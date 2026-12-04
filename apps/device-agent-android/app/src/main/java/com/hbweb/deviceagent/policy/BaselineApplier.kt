package com.hbweb.deviceagent.policy

import android.app.admin.DevicePolicyManager
import android.app.admin.SystemUpdatePolicy
import android.content.Context
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.core.DevicePolicy
import com.hbweb.deviceagent.core.SystemUpdateRule
import com.hbweb.deviceagent.install.PackageInspector

/**
 * 把策略里的基线设置套到本机：防卸载、运行时权限、系统更新窗口、用户限制。
 * 每一项单独容错——一项设不上不影响其它项，失败原因收集起来随心跳上报。
 */
internal class BaselineApplier(
  context: Context,
  private val store: AgentStore,
  private val inspector: PackageInspector,
) {
  private val manager = context.getSystemService(DevicePolicyManager::class.java)
  private val admin = AdminReceiver.component(context)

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
    return problems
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
}
