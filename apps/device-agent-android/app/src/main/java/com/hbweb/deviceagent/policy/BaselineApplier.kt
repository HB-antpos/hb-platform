package com.hbweb.deviceagent.policy

import android.app.admin.DevicePolicyManager
import android.app.admin.SystemUpdatePolicy
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.BatteryManager
import android.os.Build
import android.os.UserManager
import android.provider.Settings
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.core.DevicePolicy
import com.hbweb.deviceagent.core.FindDeviceRules
import com.hbweb.deviceagent.core.PhotoRules
import com.hbweb.deviceagent.core.ScreenPolicy
import com.hbweb.deviceagent.core.SystemUpdateRule
import com.hbweb.deviceagent.install.PackageInspector

/**
 * 把策略里的基线设置套到本机：防卸载、运行时权限、系统更新窗口、用户限制、锁屏与插电常亮，
 * 以及查找设备要的定位权限、系统定位开关与 no_config_location，远程拍照要的 CAMERA 与 disallow_camera_toggle。
 * 每一项单独容错——一项设不上不影响其它项，失败原因收集起来随心跳上报。
 */
internal class BaselineApplier(
  private val context: Context,
  private val store: AgentStore,
  private val inspector: PackageInspector,
) {
  private val manager = context.getSystemService(DevicePolicyManager::class.java)
  private val locationManager = context.getSystemService(LocationManager::class.java)
  private val userManager = context.getSystemService(UserManager::class.java)
  private val admin = AdminReceiver.component(context)
  private val resolver = context.contentResolver
  private val packageName = context.packageName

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

    applyRestrictions(policy.restrictions, policy.findDevice.enabled, policy.findDevice.photoEnabled, problems)
    applyScreen(policy.screen, problems)
    applyFindDevice(policy.findDevice.enabled, policy.restrictions, problems)
    applyPhoto(policy.findDevice.photoEnabled, policy.restrictions, problems)
    return problems
  }

  /**
   * 远程拍照的基线（查找设备的子开关）。开：给自己授 CAMERA（策略固定，店员改不了），加 DISALLOW_CAMERA_TOGGLE
   * 不让店员在快捷设置里关「相机访问」（关了只会拍到黑画面）。关：自己的 CAMERA 固定为拒绝（正开着的留给 [releaseCamera] 收），
   * 只撤销管家自己加的那条限制。
   * 本机没传的照片在关掉时由 PhotoCapture.reconcile 删，不在这里。
   * 只动管家自己这个包：收银 App 策略 runtimePermissions 里的 CAMERA 是给收银包授的，在上面 apps 那一段，与这里无关。
   */
  private fun applyPhoto(enabled: Boolean, desiredRestrictions: Set<String>, problems: MutableList<String>) {
    val restriction = PhotoRules.CAMERA_TOGGLE_RESTRICTION
    if (enabled) {
      // 授不上（多半是开通时选了不允许管理员代授传感器权限）进 policyProblems；心跳 camera.permission 同时报 NOT_ADMIN_GRANTABLE。
      setSelfPermission(android.Manifest.permission.CAMERA, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED, "授权", problems)
      if (!userManager.hasUserRestriction(restriction)) {
        attempt(problems, "远程拍照 加限制 $restriction") {
          // 先记再加：加上了没记下的话，关掉拍照时会漏撤。
          store.cameraToggleRestrictedByAgent = true
          manager.addUserRestriction(admin, restriction)
        }
      }
      return
    }

    // 正开着的（刚扫过开通码、总部刚关掉拍照）不在这里收：系统一收回就结束管家进程，这一轮同步会断在半路，心跳也发不出去。
    if (!cameraGranted(context)) denyCamera(problems)
    // 策略的通用限制里明确要这一条时不撤（目前白名单里没有它，防的是以后加进去）。
    if (store.cameraToggleRestrictedByAgent && restriction !in desiredRestrictions) {
      if (attempt(problems, "远程拍照 撤销限制 $restriction") { manager.clearUserRestriction(admin, restriction) }) {
        store.cameraToggleRestrictedByAgent = false
      }
    }
  }

  private fun denyCamera(problems: MutableList<String>) =
    setSelfPermission(android.Manifest.permission.CAMERA, DevicePolicyManager.PERMISSION_GRANT_STATE_DENIED, "收回", problems)

  /**
   * 远程拍照关着而 CAMERA 还开着时收回它。收回正开着的权限，系统会立刻结束管家进程，
   * 所以由定时任务在一轮同步全部做完之后调，而且调用方要确认这时没有管家页面开着。
   */
  fun releaseCamera(policy: DevicePolicy) {
    if (!policy.findDevice.photoEnabled && cameraGranted(context)) denyCamera(mutableListOf())
  }

  /**
   * 查找设备的基线。开：给自己授定位三项（策略固定、店员改不了）和通知权限，系统定位关着就打开，
   * 加 no_config_location 不让店员关定位。关：只撤销管家自己改过的（定位开关、no_config_location），
   * 自己的定位权限维持原样、不收回（原因见下面）。关掉后不取位置由 PolicySync（不取）和
   * FindDeviceCommands（立即定位回 DISABLED）保证。唤醒通道与响铃的启停在 PolicySync 里，不在这里。
   */
  private fun applyFindDevice(enabled: Boolean, desiredRestrictions: Set<String>, problems: MutableList<String>) {
    if (enabled) {
      // 顺序有讲究：后台定位要在前台定位授了之后才授得上。通知权限安卓 13 才有，更旧的系统通知不用授权。
      val notifications = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        listOf(android.Manifest.permission.POST_NOTIFICATIONS)
      } else {
        emptyList()
      }
      for (permission in LOCATION_PERMISSIONS + notifications) {
        setSelfPermission(permission, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED, "授权", problems)
      }
      if (!locationManager.isLocationEnabled) {
        attempt(problems, "查找设备 打开系统定位") {
          // 先记再改：改了没记上的话，关掉查找设备时会漏了把定位关回去。
          store.locationEnabledByAgent = true
          manager.setLocationEnabled(admin, true)
        }
      }
      if (!userManager.hasUserRestriction(FindDeviceRules.LOCATION_RESTRICTION)) {
        attempt(problems, "查找设备 加限制 ${FindDeviceRules.LOCATION_RESTRICTION}") {
          store.locationRestrictedByAgent = true
          manager.addUserRestriction(admin, FindDeviceRules.LOCATION_RESTRICTION)
        }
      }
      return
    }

    // 关掉时定位三项和通知权限都不收回。收回正开着的定位权限，系统会立刻结束管家进程，而这里排在发心跳之前；
    // 精确定位那一项每轮都来不及收回进程就没了，于是每一轮同步都断在同一处，平板从此再也发不出心跳、和总部失联
    // （12-07 斑马 TC26 安卓 10 真机、安卓 16 模拟器都实测过，重新打开查找设备才恢复）。
    // 代价是关掉之后系统里仍显示管家有定位权限（策略固定），但管家不会再取位置。

    // 策略的通用限制里明确要这一条时不撤（目前白名单里没有它，防的是以后加进去）。
    if (store.locationRestrictedByAgent && FindDeviceRules.LOCATION_RESTRICTION !in desiredRestrictions) {
      if (attempt(problems, "查找设备 撤销限制 ${FindDeviceRules.LOCATION_RESTRICTION}") {
          manager.clearUserRestriction(admin, FindDeviceRules.LOCATION_RESTRICTION)
        }
      ) {
        store.locationRestrictedByAgent = false
      }
    }
    if (store.locationEnabledByAgent) {
      if (attempt(problems, "查找设备 关回系统定位") { manager.setLocationEnabled(admin, false) }) {
        store.locationEnabledByAgent = false
      }
    }
  }

  /** 设备所有者给自己设运行时权限状态；已经是目标状态就不动，免得每轮都调系统接口。 */
  private fun setSelfPermission(permission: String, state: Int, verb: String, problems: MutableList<String>) {
    attempt(problems, "查找设备 $verb $permission") {
      if (manager.getPermissionGrantState(admin, packageName, permission) != state) {
        // 返回 false 多半是开通时选了「不允许管理员授传感器权限」，如实上报。
        check(manager.setPermissionGrantState(admin, packageName, permission, state)) { "系统拒绝" }
      }
    }
  }

  /**
   * 关锁屏、插电常亮。和用户限制一样只撤销管家自己改过的：
   * - 锁屏：设备所有者的 setKeyguardDisabled 只对没设锁屏密码 / PIN 的平板生效，设了的安卓直接拒绝（返回 false），如实上报；
   * - 插电常亮：第一次改之前记下原值，策略关掉时还原成原值。
   * 目的：安卓 16 一上锁屏就结束所有录屏，远程协助会黑屏；不出锁屏、插电不熄屏，录屏就不会被掐。
   * 丢失期间不关锁屏：那时就是要出锁屏，有 PIN 时系统也必然拒绝，每轮都会报一条假问题。
   * keyguardDisabledByAgent 不动，解除后的下一轮自然重新关掉。
   */
  private fun applyScreen(screen: ScreenPolicy, problems: MutableList<String>) {
    if (screen.keyguardDisabled) {
      if (!store.lostRuntime.active) {
        attempt(problems, "关锁屏") {
          check(manager.setKeyguardDisabled(admin, true)) { "平板设了锁屏密码或 PIN，安卓不允许关锁屏" }
          store.keyguardDisabledByAgent = true
        }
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
   * 查找设备开着时它要的 no_config_location、远程拍照开着时它要的 disallow_camera_toggle 不在这里撤
   * （见 FindDeviceRules.restrictionsToClear）。
   */
  private fun applyRestrictions(
    desired: Set<String>,
    findDeviceEnabled: Boolean,
    photoEnabled: Boolean,
    problems: MutableList<String>,
  ) {
    val applied = store.appliedRestrictions.toMutableSet()
    for (name in FindDeviceRules.restrictionsToClear(applied, desired, findDeviceEnabled, photoEnabled)) {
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

  companion object {
    private fun cameraGranted(context: Context): Boolean =
      context.checkSelfPermission(android.Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    /** 登记页要扫开通码：设备所有者给自己开 CAMERA，不弹系统授权框。开不了返回 false，由页面去问人。 */
    fun grantCameraForScan(context: Context): Boolean {
      if (cameraGranted(context)) return true
      return try {
        context.getSystemService(DevicePolicyManager::class.java).setPermissionGrantState(
          AdminReceiver.component(context),
          context.packageName,
          android.Manifest.permission.CAMERA,
          DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED,
        ) && cameraGranted(context)
      } catch (error: RuntimeException) {
        false
      }
    }

    /** 查找设备要的定位三项。后台定位必须排在前台定位之后。 */
    private val LOCATION_PERMISSIONS = listOf(
      android.Manifest.permission.ACCESS_FINE_LOCATION,
      android.Manifest.permission.ACCESS_COARSE_LOCATION,
      android.Manifest.permission.ACCESS_BACKGROUND_LOCATION,
    )

    /** 「插电常亮」的取值是充电方式的位或：交流、USB、无线都算；安卓 13 起再加上底座。 */
    private val STAY_ON_ANY_POWER: Int =
      BatteryManager.BATTERY_PLUGGED_AC or
        BatteryManager.BATTERY_PLUGGED_USB or
        BatteryManager.BATTERY_PLUGGED_WIRELESS or
        (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) BatteryManager.BATTERY_PLUGGED_DOCK else 0)
  }
}
