package com.hbweb.deviceagent.kiosk

import android.accessibilityservice.AccessibilityServiceInfo
import android.app.Activity
import android.app.ActivityManager
import android.app.KeyguardManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.Looper
import android.os.SystemClock
import android.os.UserManager
import android.provider.Settings
import android.view.accessibility.AccessibilityManager
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.BuildConfig
import com.hbweb.deviceagent.core.BrowserPolicy
import com.hbweb.deviceagent.core.KioskAction
import com.hbweb.deviceagent.core.KioskBrowserState
import com.hbweb.deviceagent.core.KioskChangeReason
import com.hbweb.deviceagent.core.KioskDecider
import com.hbweb.deviceagent.core.KioskFacts
import com.hbweb.deviceagent.core.KioskPolicy
import com.hbweb.deviceagent.core.KioskRules
import com.hbweb.deviceagent.core.KioskRuntime
import com.hbweb.deviceagent.core.KioskState
import com.hbweb.deviceagent.core.KioskStatus
import com.hbweb.deviceagent.core.ManagedPackages
import com.hbweb.deviceagent.core.PolicyFormatException
import com.hbweb.deviceagent.core.PolicyParser
import com.hbweb.deviceagent.core.SettingsAccess
import com.hbweb.deviceagent.core.UnlockAction
import com.hbweb.deviceagent.lostmode.LostNotice
import com.hbweb.deviceagent.policy.LockScreenReset

/**
 * 把策略里的锁机要求套到本机（第 3 期，方案见 docs/plans/2026-12-05-android-device-agent-kiosk.md）。
 *
 * - 进入：关锁屏 → 写名单（含浏览器受管配置）→ 写保留的系统界面 → 启用桌面页并设为默认主屏 → 拉起桌面页；
 *   系统报已经锁上之后才禁 USB 调试（锁没锁成的时候现场还有 adb）。
 * - 退出：第一步撤掉禁调试（后面哪一步失败了，现场还有 adb）→ 清默认主屏 → 清空名单（系统随即结束被锁的任务）
 *   → 停用桌面页 → 清浏览器受管配置 → 恢复锁屏。
 * 每一步单独容错，失败原因收集起来随心跳上报（与 BaselineApplier 同一个写法）。
 *
 * 同步线程、桌面页、维护模式到期的定时（任务和闹钟各一个）、崩溃后重新锁上的闹钟都会调进来，
 * 所以本类所有对外方法用同一把进程内的锁串行。
 */
internal class KioskController(context: Context) {
  private val context: Context = context.applicationContext
  private val store = AgentStore(this.context)
  private val manager = this.context.getSystemService(DevicePolicyManager::class.java)
  private val activityManager = this.context.getSystemService(ActivityManager::class.java)
  private val keyguard = this.context.getSystemService(KeyguardManager::class.java)
  private val userManager = this.context.getSystemService(UserManager::class.java)
  private val packageManager = this.context.packageManager
  private val admin = AdminReceiver.component(this.context)
  private val home = ComponentName(this.context, KioskHomeActivity::class.java)
  private val lockReset = LockScreenReset(this.context, store)

  /**
   * 一轮同步里调用：按策略算出应该是什么状态，与现状不同才动。
   * @param unauthorized 连续几轮取策略都被总部拒绝（被吊销），此时不管策略怎么写都解开。
   * @param launchHome 是否在锁上时拉起桌面页；桌面页自己调进来时为 false。
   * @return 这一轮遇到的问题，随心跳上报。
   */
  fun reconcile(
    policy: KioskPolicy,
    policyVersion: Long,
    unauthorized: Boolean,
    launchHome: Boolean = true,
  ): List<String> {
    val problems = synchronized(lock) {
      val problems = mutableListOf<String>()
      val now = System.currentTimeMillis()
      var runtime = store.kioskRuntime
      if (runtime.maintenanceUntilMs in 1..now) {
        // 维护模式到点：名单在下面按策略重新写一遍，临时放行的包随之收回，属于它们的界面会被系统结束。
        runtime = runtime.copy(maintenanceUntilMs = 0, lastChangeAtMs = now, lastChangeReason = KioskChangeReason.MAINTENANCE_EXPIRED)
        cancelMaintenanceTimer()
      }
      // 远程协助一键配置的临时放行到点（店员走开了没点「先不配了」）：下面重写名单时就不再带系统设置。
      if (store.remoteSetupUntilMs in 1..now) store.remoteSetupUntilMs = 0
      if (runtime.suspendedAtMs > 0 && !runtime.suspensionActive(now)) {
        // 应答码解除满 24 小时：清掉解除，下面照策略重新锁（原因记 POLICY）。
        // 每一轮同步都会走到这里，连不上总部时用缓存的策略照样算；完全没网时周期同步不跑，要等联网后的第一轮。
        runtime = runtime.endSuspension()
      }
      val decision = KioskDecider.decide(
        KioskFacts(
          policy = policy,
          policyVersion = policyVersion,
          nowMs = now,
          unauthorized = unauthorized,
          isDeviceOwner = AdminReceiver.isDeviceOwner(context),
          cashierInstalled = isInstalled(ManagedPackages.CASHIER),
          safeBootBlocked = userManager.hasUserRestriction(UserManager.DISALLOW_SAFE_BOOT),
          deviceSecure = keyguard.isDeviceSecure,
          lostMode = store.lostRuntime.active,
        ),
        runtime,
      )
      runtime = when (decision.action) {
        KioskAction.RELEASE -> release(runtime, problems).withState(decision.state, decision.reason, decision.detail, now)
        KioskAction.STAY_OUT -> runtime.withState(decision.state, decision.reason, decision.detail, now)
        KioskAction.LOCK -> enter(policy, runtime, decision.state, launchHome, problems, now)
      }
      // 维护还没到点：把到点的定时再排一遍。闹钟是分几步逼近目标时刻的（见 ConvergingAlarm），每一步都走到这里；
      // 重启之后闹钟没了，也靠开机那一轮同步在这里补上。
      // 远程协助配置的临时放行也靠同一个定时收回：两个都在时按先到点的排（到点那一轮会再按剩下的排）。
      if (runtime.active) {
        val due = listOf(runtime.maintenanceUntilMs, store.remoteSetupUntilMs).filter { it > now }.minOrNull()
        if (due != null) armMaintenanceTimer(due - now)
      }
      store.kioskRuntime = runtime
      problems
    }
    if (launchHome) awaitHome()
    return problems
  }

  /**
   * 拉起桌面页是异步的：等系统真的锁上（通常几百毫秒），把状态落成「已锁」再回去发心跳。
   * 不等的话这一轮心跳会把刚锁上的平板报成「等待回到主屏」，总部要到下一轮才看到真实状态（联想实测）。
   * 不能只等桌面页自己落状态：系统进入锁定也是异步的，桌面页回到前台那一刻系统可能还报「没锁」（联想实测）。
   * 等不到就算了，状态照旧是「等待回到主屏」。在锁外面等：桌面页回到前台时要拿同一把锁。主线程上不等。
   */
  private fun awaitHome() {
    if (Looper.myLooper() == Looper.getMainLooper()) return
    val deadline = SystemClock.elapsedRealtime() + HOME_WAIT_MS
    while (SystemClock.elapsedRealtime() < deadline) {
      if (store.kioskRuntime.state != KioskState.PENDING_HOME) return
      if (activityManager.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_LOCKED) {
        settleLocked()
        return
      }
      try {
        Thread.sleep(HOME_POLL_MS)
      } catch (error: InterruptedException) {
        Thread.currentThread().interrupt()
        return
      }
    }
  }

  /** 系统已经锁上、状态还停在「等待回到主屏」：在这里补做「锁上之后」的事并落状态（与桌面页回到前台时相同）。 */
  private fun settleLocked() {
    synchronized(lock) {
      val runtime = store.kioskRuntime
      if (!runtime.active || runtime.state != KioskState.PENDING_HOME) return
      if (activityManager.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_LOCKED) return
      val policy = cachedPolicy()?.kiosk
      if (policy == null || !policy.enabled) return
      store.kioskRuntime = markLocked(policy, runtime, System.currentTimeMillis())
    }
  }

  /** 用本机缓存的策略再算一轮（桌面页、维护模式到期、应答码之后用；不联网）。 */
  fun reconcileFromCache(launchHome: Boolean = true): List<String> {
    val cached = cachedPolicy()
    return reconcile(
      policy = cached?.kiosk ?: KioskPolicy.OFF,
      policyVersion = cached?.policyVersion ?: -1,
      unauthorized = store.unauthorizedStreak >= UNAUTHORIZED_RELEASE_STREAK,
      launchHome = launchHome,
    )
  }

  /**
   * 桌面页每次回到前台时调用（主线程）：维护到点了就在这里收回（定时都没响时的兜底），
   * 还没到点只把定时补上，不拿锁、不动系统设置。没在维护模式时什么都不做。
   * @return 这一次是否收回了维护（桌面页要重画入口）。
   */
  fun refreshMaintenance(): Boolean {
    val until = store.kioskRuntime.maintenanceUntilMs
    if (until <= 0) return false
    val now = System.currentTimeMillis()
    if (until > now) {
      armMaintenanceTimer(until - now)
      return false
    }
    reconcileFromCache(launchHome = false)
    return true
  }

  /**
   * 桌面页每次回到前台时调用：还没锁上就补一次 startLockTask()（清单里的 if_whitelisted 是主路径，这里兜底），
   * 锁上了就做「锁上之后」的事（禁调试、清锁屏密码）。
   */
  fun onHomeResumed(activity: Activity) {
    synchronized(lock) {
      var runtime = store.kioskRuntime
      if (!runtime.active) return
      if (activityManager.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_NONE &&
        manager.isLockTaskPermitted(context.packageName)
      ) {
        try {
          activity.startLockTask()
        } catch (error: RuntimeException) {
          // 起不来就留在 PENDING_HOME，心跳里能看到。
        }
      }
      if (activityManager.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_LOCKED) {
        val policy = cachedPolicy()?.kiosk
        // 策略已经不要锁（下一轮同步会解开）时不做「锁上之后」的事，免得刚要解开又禁了调试。
        if (policy == null || !policy.enabled) return
        runtime = markLocked(policy, runtime, System.currentTimeMillis())
      }
      store.kioskRuntime = runtime
    }
  }

  /** 锁上之后：禁调试、清锁屏密码，状态落成「已锁」或「维护中」。调用方持锁。 */
  private fun markLocked(policy: KioskPolicy, previous: KioskRuntime, now: Long): KioskRuntime {
    // 这里的问题没有心跳可带；要紧的（清过锁屏密码）记进运行状态，下一次心跳报。
    val runtime = afterLocked(policy, previous, mutableListOf())
    val state = if (runtime.maintenanceActive(now)) KioskState.MAINTENANCE else KioskState.LOCKED
    return runtime.withState(state, KioskChangeReason.POLICY, lockedDetail(), now)
  }

  /** 锁着时 kiosk.detail 写什么：平时没有；丢失模式的 PIN 故意没清时说明一句，总部不会当成漏清。 */
  private fun lockedDetail(): String? = if (store.lostRuntime.holdsPin) KioskDecider.LOST_MODE_PIN_DETAIL else null

  /**
   * 丢失模式进入 / 解除时立即重写锁定任务功能（加上或去掉「出锁屏」），不等后面那次对账：
   * 紧接着就要 lockNow，没有这一位锁屏出不来。没在锁机、或者已经是该有的值就不动。
   * 未解锁时也会被调到，那条路径后面没有对账，全靠这里。
   * @return 这一次真的改了。
   */
  fun refreshLockTaskFeatures(): Boolean = synchronized(lock) {
    val policy = cachedPolicy()?.kiosk
    // 策略已经不要锁的，后面对账时会整个解开，这里不碰。
    if (!store.kioskRuntime.active || policy == null || !policy.enabled) return false
    val wanted = KioskRules.lockTaskFeatures(policy.systemUi, keyguard = store.lostRuntime.active)
    try {
      if (manager.getLockTaskFeatures(admin) == wanted) return false
      manager.setLockTaskFeatures(admin, wanted)
      true
    } catch (error: RuntimeException) {
      // 写不上不单独报：这一轮的对账会再写一次，失败在那里上报；心跳 keyguardInLockTask 也看得到。
      false
    }
  }

  /** 心跳 `lostMode.keyguardInLockTask`：锁定任务功能里此刻有没有「出锁屏」。没在锁机或读不到为 null。 */
  fun keyguardInLockTask(): Boolean? = if (!store.kioskRuntime.active) {
    null
  } else {
    try {
      manager.getLockTaskFeatures(admin) and DevicePolicyManager.LOCK_TASK_FEATURE_KEYGUARD != 0
    } catch (error: SecurityException) {
      null
    }
  }

  /** 店员输入的应答码对上了：进维护模式，或者完全解除。 */
  fun applyUnlock(action: UnlockAction) {
    synchronized(lock) {
      val now = System.currentTimeMillis()
      val runtime = store.kioskRuntime
      store.kioskRuntime = if (action == UnlockAction.SUSPEND) {
        // 记下此刻手上的策略版本：之后同步取到的还是这一版就不结束解除，总部改动策略（版本变了）才提前恢复。
        runtime.copy(
          suspendedAtMs = now,
          suspendedPolicyVersion = cachedPolicy()?.policyVersion ?: -1,
          maintenanceUntilMs = 0,
          lastChangeAtMs = now,
          lastChangeReason = KioskChangeReason.UNLOCK_CODE,
        )
      } else {
        val until = now + action.maintenanceMinutes * 60_000L
        armMaintenanceTimer(until - now)
        runtime.copy(maintenanceUntilMs = until, lastChangeAtMs = now, lastChangeReason = KioskChangeReason.UNLOCK_CODE)
      }
    }
    reconcileFromCache(launchHome = false)
  }

  /**
   * 成功取到策略时调用：总部改动过策略（版本与解除时不同）才结束店里凭应答码的「解除」，按新策略恢复。
   * 规则见 [KioskRuntime.endSuspensionIfPolicyChanged]；没改动策略时解除最长维持 24 小时，到点由 [reconcile] 收回。
   */
  fun endSuspensionIfPolicyChanged(policyVersion: Long, syncStartedAtMs: Long) {
    synchronized(lock) {
      val runtime = store.kioskRuntime
      val next = runtime.endSuspensionIfPolicyChanged(policyVersion, syncStartedAtMs)
      if (next != runtime) store.kioskRuntime = next
    }
  }

  /** 桌面页连续崩溃：在显示任何界面之前本机解除锁机，同一策略版本不再锁。 */
  fun selfRelease() {
    synchronized(lock) {
      val now = System.currentTimeMillis()
      val problems = mutableListOf<String>()
      val version = cachedPolicy()?.policyVersion ?: -1
      store.kioskRuntime = release(store.kioskRuntime, problems)
        .copy(selfReleasedPolicyVersion = version)
        .withState(KioskState.SELF_RELEASED, KioskChangeReason.SELF_RELEASE, problems.firstOrNull() ?: "桌面页连续崩溃，已自动解除锁机", now)
    }
  }

  /** 心跳里的 kiosk 一节：全部从系统现读，不用缓存的值，对不上时以系统为准。 */
  fun status(policy: KioskPolicy?): KioskStatus {
    val runtime = store.kioskRuntime
    val packages = try {
      manager.getLockTaskPackages(admin).toList()
    } catch (error: SecurityException) {
      emptyList()
    }
    val browser = policy?.browser
    val browserState = when {
      policy == null || !policy.enabled || browser == null -> KioskBrowserState.OFF
      browser.packageName in packages -> KioskBrowserState.READY
      browser.allowedUrls.isNotEmpty() && isUsable(browser.packageName) -> KioskBrowserState.BLOCKED
      runtime.active -> KioskBrowserState.MISSING
      else -> KioskBrowserState.OFF
    }
    return KioskStatus(
      desired = policy?.enabled == true,
      state = runtime.state,
      lockTaskMode = when (activityManager.lockTaskModeState) {
        ActivityManager.LOCK_TASK_MODE_LOCKED -> "LOCKED"
        ActivityManager.LOCK_TASK_MODE_PINNED -> "PINNED"
        else -> "NONE"
      },
      homeIsAgent = defaultHomePackage() == context.packageName,
      settingsAccess = policy?.takeIf { it.enabled }?.settingsAccess,
      packages = packages,
      browser = browserState,
      screenLockSet = keyguard.isDeviceSecure,
      rustdeskAccessibilityOn = rustdeskAccessibilityOn(),
      debuggingBlocked = runtime.debuggingBlocked,
      maintenanceUntilMs = runtime.maintenanceUntilMs,
      lastChangeAtMs = runtime.lastChangeAtMs,
      lastChangeReason = runtime.lastChangeReason,
      detail = runtime.detail,
    )
  }

  /** 桌面页要显示哪些入口。 */
  fun homeEntries(): HomeEntries {
    val policy = cachedPolicy()?.kiosk ?: KioskPolicy.OFF
    val runtime = store.kioskRuntime
    val now = System.currentTimeMillis()
    val packages = try {
      manager.getLockTaskPackages(admin).toSet()
    } catch (error: SecurityException) {
      emptySet()
    }
    val maintenance = if (runtime.maintenanceActive(now)) {
      policy.maintenancePackages.filter { it in packages && packageManager.getLaunchIntentForPackage(it) != null }
    } else {
      emptyList()
    }
    return HomeEntries(
      cashier = isInstalled(ManagedPackages.CASHIER),
      remoteAssist = isInstalled(ManagedPackages.RUSTDESK),
      browser = policy.browser?.takeIf { it.packageName in packages },
      settings = policy.settingsAccess == SettingsAccess.FULL,
      maintenancePackages = maintenance,
      maintenanceUntilMs = runtime.maintenanceUntilMs.takeIf { runtime.maintenanceActive(now) } ?: 0,
      autoLaunchCashier = policy.autoLaunchCashier,
      state = runtime.state,
    )
  }

  data class HomeEntries(
    val cashier: Boolean,
    val remoteAssist: Boolean,
    val browser: BrowserPolicy?,
    val settings: Boolean,
    val maintenancePackages: List<String>,
    val maintenanceUntilMs: Long,
    val autoLaunchCashier: Boolean,
    val state: KioskState,
  )

  // ---------------------------------------------------------------- 远程协助一键配置

  /**
   * 开始一键配置：悬浮窗、无障碍两个开关在系统设置里，锁机时设置不在名单里就打不开，
   * 这里临时把它放进名单，[REMOTE_SETUP_MS] 后（或 [endRemoteSetup]）收回。录屏授权框属于系统界面，不用放行。
   * 没锁机、或策略本来就放行了设置时，写一遍名单也不改变什么。主线程上调用（只改系统名单，很快）。
   */
  fun beginRemoteSetup() {
    store.remoteSetupUntilMs = System.currentTimeMillis() + REMOTE_SETUP_MS
    if (store.kioskRuntime.active) reconcileFromCache(launchHome = false)
  }

  /** 配置做完、店员点了「先不配了」或离开远程协助页：马上收回临时放行的设置。 */
  fun endRemoteSetup() {
    if (store.remoteSetupUntilMs == 0L) return
    store.remoteSetupUntilMs = 0
    if (store.kioskRuntime.active) reconcileFromCache(launchHome = false)
  }

  /**
   * 一键配置要打开的两页所在的包：通常就是系统设置；个别厂商把无障碍页放在别的包里，按平板上实际解析到的加。
   * 只取系统应用，免得有人装个同名意图的应用混进名单。
   */
  private fun remoteSetupPackages(): List<String> {
    val result = linkedSetOf(KioskRules.SETTINGS_PACKAGE)
    for (action in listOf(Settings.ACTION_ACCESSIBILITY_SETTINGS, Settings.ACTION_MANAGE_OVERLAY_PERMISSION)) {
      val info = try {
        packageManager.resolveActivity(Intent(action), PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo
      } catch (error: RuntimeException) {
        null
      }
      val system = info?.applicationInfo?.let { it.flags and ApplicationInfo.FLAG_SYSTEM != 0 } == true
      if (info != null && system) result += info.packageName
    }
    return result.toList()
  }

  // ---------------------------------------------------------------- 进入

  private fun enter(
    policy: KioskPolicy,
    previous: KioskRuntime,
    target: KioskState,
    launchHome: Boolean,
    problems: MutableList<String>,
    now: Long,
  ): KioskRuntime {
    var runtime = previous
    val lostMode = store.lostRuntime.active

    // 第 2 步：去掉滑动解锁那一屏。有锁屏密码时安卓拒绝——没锁过的不锁；已经锁着的平板上有人设了密码，下面会清掉。
    // 丢失期间跳过：这时就是要出锁屏，有 PIN 时系统也必然拒绝。走到这里的一定是已经锁着的（没锁着的在 KioskDecider 里拦下了），
    // 解除后的下一轮重新关掉。
    if (!lostMode) {
      if (attempt(problems, "关锁屏") { check(manager.setKeyguardDisabled(admin, true)) { "平板设了锁屏密码" } }) {
        if (!store.keyguardDisabledByAgent) runtime = runtime.copy(keyguardDisabledByKiosk = true)
      } else if (!runtime.active) {
        return runtime.withState(KioskState.FAILED, KioskChangeReason.POLICY, problems.lastOrNull(), now)
      }
    }

    // 第 3 步：名单（含浏览器）。从这一步起系统状态被改动了，active 先落下，后面失败也能按退出顺序撤干净。
    val browserReady = prepareBrowser(policy, runtime, problems).also { runtime = it.second }.first
    val packages = KioskRules.lockTaskPackages(
      policy,
      browserReady,
      runtime.maintenanceActive(now),
      resolvedInstallers = systemInstallerPackages(),
      temporaryPackages = if (store.remoteSetupUntilMs > now) remoteSetupPackages() else emptyList(),
    )
    runtime = runtime.copy(active = true)
    store.kioskRuntime = runtime
    if (!attempt(problems, "写锁定任务名单") { manager.setLockTaskPackages(admin, packages.toTypedArray()) }) {
      return runtime.withState(KioskState.FAILED, KioskChangeReason.POLICY, problems.lastOrNull(), now)
    }

    // 第 4 步：保留哪些系统界面；丢失期间另加「出锁屏」。
    if (!attempt(problems, "写锁定任务界面选项") {
        manager.setLockTaskFeatures(admin, KioskRules.lockTaskFeatures(policy.systemUi, keyguard = lostMode))
      }
    ) {
      return runtime.withState(KioskState.FAILED, KioskChangeReason.POLICY, problems.lastOrNull(), now)
    }

    // 第 5 步：启用桌面页并设成默认主屏。
    val homeSet = attempt(problems, "设默认主屏") {
      packageManager.setComponentEnabledSetting(
        home,
        PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
        PackageManager.DONT_KILL_APP,
      )
      manager.addPersistentPreferredActivity(admin, homeFilter(), home)
    }
    if (!homeSet) return runtime.withState(KioskState.FAILED, KioskChangeReason.POLICY, problems.lastOrNull(), now)

    // 店员在设置里也不能对收银 App 和远程协助强行停止、清数据；无障碍只允许公司版 RustDesk。
    attempt(problems, "禁止用户停用收银与远程协助") {
      manager.setUserControlDisabledPackages(admin, listOf(ManagedPackages.CASHIER, ManagedPackages.RUSTDESK))
    }
    attempt(problems, "限制无障碍服务") {
      check(manager.setPermittedAccessibilityServices(admin, listOf(ManagedPackages.RUSTDESK))) { "系统拒绝（有名单外的无障碍服务开着）" }
    }

    // 第 6 步：拉起桌面页。后台拉不起来不算失败，等下一次回到主屏或重启时锁上。
    // 丢失全屏页正盖着锁屏时不拉：锁着屏桌面页反正锁不上，只会把全屏页挤到后面。凭 PIN 解锁时由 LostNotice 再核对一轮。
    if (launchHome && activityManager.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_LOCKED && !LostNotice.covering(context)) {
      try {
        context.startActivity(Intent(context, KioskHomeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      } catch (error: RuntimeException) {
        problems += "拉起桌面页失败：${error.message ?: error.javaClass.simpleName}"
      }
    }

    if (activityManager.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_LOCKED) {
      return runtime.withState(KioskState.PENDING_HOME, KioskChangeReason.POLICY, null, now)
    }
    runtime = afterLocked(policy, runtime, problems)
    return runtime.withState(target, KioskChangeReason.POLICY, lockedDetail(), now)
  }

  /**
   * 锁上之后才做的事：禁 USB 调试（第 8 步，调试包不执行），以及清掉有人设的锁屏密码。
   * 策略里关掉 blockDebugging 时，在这里撤掉。
   */
  private fun afterLocked(policy: KioskPolicy, previous: KioskRuntime, problems: MutableList<String>): KioskRuntime {
    var runtime = previous
    val wantBlock = policy.blockDebugging && BuildConfig.ENFORCE_DEBUG_BLOCK
    if (wantBlock && !runtime.debuggingBlocked) {
      // 先记下 USB 调试此刻开没开：撤掉限制时系统不会自己打开，管家只还原锁机前就开着的。
      val adbOn = Settings.Global.getInt(context.contentResolver, Settings.Global.ADB_ENABLED, 0) == 1
      if (attempt(problems, "禁用 USB 调试") { manager.addUserRestriction(admin, UserManager.DISALLOW_DEBUGGING_FEATURES) }) {
        runtime = runtime.copy(debuggingBlocked = true, adbWasEnabled = adbOn)
      }
    } else if (!wantBlock && runtime.debuggingBlocked) {
      runtime = unblockDebugging(runtime, problems)
    }
    if (policy.blockDebugging && !BuildConfig.ENFORCE_DEBUG_BLOCK) problems += "调试包不禁 USB 调试（正式包才执行 blockDebugging）"

    // 锁屏密码没有限制键可挡，整包放行系统设置之后随时可能有人设：事后用重置令牌清掉。
    // 例外：丢失模式设的 PIN 不清。看本机的 lostRuntime（不看缓存的策略，断网也可靠）。
    // 两个条件的顺序不能换：管家先落盘「要设 PIN」再去设，所以先看到有密码、再读状态，读到的一定是设之后的。
    if (keyguard.isDeviceSecure && !store.lostRuntime.holdsPin) {
      val failure = lockReset.clearPassword()
      if (failure == null) {
        runtime = runtime.copy(passwordClearedAtMs = System.currentTimeMillis())
      } else {
        problems += "有人设了锁屏密码，清除失败：$failure"
      }
    }
    return runtime
  }

  /**
   * 浏览器：装着且可用才放；要限制网站时受管配置必须写成功才放（只有 Chrome 自己执行，没写上就等于没限制）。
   * 浏览器没装或被停用不拦锁机，只是不放它、桌面页不显示入口。
   */
  private fun prepareBrowser(
    policy: KioskPolicy,
    previous: KioskRuntime,
    problems: MutableList<String>,
  ): Pair<Boolean, KioskRuntime> {
    var runtime = previous
    val browser = policy.browser
    // 换了浏览器或不再放浏览器：先清掉旧包上管家写过的配置。
    val configured = runtime.browserConfiguredPackage
    if (configured != null && configured != browser?.packageName) {
      if (attempt(problems, "清除 $configured 的受管配置") { manager.setApplicationRestrictions(admin, configured, Bundle()) }) {
        runtime = runtime.copy(browserConfiguredPackage = null)
      }
    }
    if (browser == null) return false to runtime

    if (!isUsable(browser.packageName)) {
      // 开通流程可能把系统自带的浏览器停用了，先试着恢复。
      try {
        manager.enableSystemApp(admin, browser.packageName)
      } catch (error: RuntimeException) {
        // 不是系统应用或根本没装，下面如实上报。
      }
      if (!isUsable(browser.packageName)) {
        problems += "浏览器 ${browser.packageName} 没装或被停用，没有放行"
        return false to runtime
      }
    }

    val config = Bundle().apply {
      // 不让登录谷歌账号（与 no_modify_accounts 双保险）；平板全店共用，不存密码。
      putInt("BrowserSignin", 0)
      putBoolean("PasswordManagerEnabled", false)
      if (browser.allowedUrls.isNotEmpty()) {
        // 列表类的值按 Chrome 声明的类型传 JSON 数组字符串。放行名单优先级高于拦截名单。
        putString("URLBlocklist", "[\"*\"]")
        putString("URLAllowlist", org.json.JSONArray(browser.allowedUrls).toString())
      }
    }
    val written = attempt(problems, "写浏览器受管配置") { manager.setApplicationRestrictions(admin, browser.packageName, config) }
    if (written) runtime = runtime.copy(browserConfiguredPackage = browser.packageName)
    if (!written && browser.allowedUrls.isNotEmpty()) {
      problems += "网站名单没写成功，没有放行浏览器"
      return false to runtime
    }
    return true to runtime
  }

  // ---------------------------------------------------------------- 退出

  /** 按退出顺序撤掉管家做过的一切。没锁过的什么都不做。 */
  private fun release(previous: KioskRuntime, problems: MutableList<String>): KioskRuntime {
    var runtime = previous
    // 第一步撤禁调试：后面哪一步失败了，现场还有 adb 可用。
    if (runtime.debuggingBlocked) runtime = unblockDebugging(runtime, problems)
    if (!runtime.active) return runtime

    attempt(problems, "清除默认主屏") { manager.clearPackagePersistentPreferredActivities(admin, context.packageName) }
    // 清空名单：系统随即结束被锁的任务，锁定任务模式退出，回到系统原来的桌面。
    val cleared = attempt(problems, "清空锁定任务名单") { manager.setLockTaskPackages(admin, emptyArray()) }
    attempt(problems, "停用桌面页") {
      packageManager.setComponentEnabledSetting(
        home,
        PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
        PackageManager.DONT_KILL_APP,
      )
    }
    runtime.browserConfiguredPackage?.let { configured ->
      if (attempt(problems, "清除 $configured 的受管配置") { manager.setApplicationRestrictions(admin, configured, Bundle()) }) {
        runtime = runtime.copy(browserConfiguredPackage = null)
      }
    }
    attempt(problems, "恢复用户对收银与远程协助的控制") { manager.setUserControlDisabledPackages(admin, emptyList()) }
    attempt(problems, "取消无障碍服务限制") { manager.setPermittedAccessibilityServices(admin, null) }
    // 锁屏只在「为锁机关的、且屏幕策略不要求关」时恢复，不动别人设的。
    if (runtime.keyguardDisabledByKiosk && !store.keyguardDisabledByAgent) {
      if (attempt(problems, "恢复锁屏") { manager.setKeyguardDisabled(admin, false) }) {
        runtime = runtime.copy(keyguardDisabledByKiosk = false)
      }
    } else {
      runtime = runtime.copy(keyguardDisabledByKiosk = false)
    }
    cancelMaintenanceTimer()
    // 名单清不掉就还算锁着，下一轮再试；其余几步失败只上报。
    return if (cleared) runtime.copy(active = false, maintenanceUntilMs = 0) else runtime
  }

  private fun unblockDebugging(previous: KioskRuntime, problems: MutableList<String>): KioskRuntime {
    if (!attempt(problems, "撤销禁用 USB 调试") { manager.clearUserRestriction(admin, UserManager.DISALLOW_DEBUGGING_FEATURES) }) {
      return previous
    }
    // 只还原 USB 调试；无线调试不替人开（远程打开无线调试等于一条远程控制通道）。
    if (previous.adbWasEnabled) {
      attempt(problems, "重新打开 USB 调试") { manager.setGlobalSetting(admin, Settings.Global.ADB_ENABLED, "1") }
    }
    return previous.copy(debuggingBlocked = false, adbWasEnabled = false)
  }

  // ---------------------------------------------------------------- 小工具

  /** 维护到点的定时：任务（跨重启保留）和闹钟（不受温控限制）各排一个，谁先到谁收回。 */
  private fun armMaintenanceTimer(remainingMs: Long) {
    KioskTimerJobService.schedule(context, remainingMs)
    KioskAlarmReceiver.scheduleMaintenance(context, remainingMs)
  }

  private fun cancelMaintenanceTimer() {
    KioskTimerJobService.cancel(context)
    KioskAlarmReceiver.cancelMaintenance(context)
  }

  private fun cachedPolicy() = store.policyJson?.let { json ->
    try {
      PolicyParser.parse(json)
    } catch (error: PolicyFormatException) {
      null
    }
  }

  private fun homeFilter() = IntentFilter(Intent.ACTION_MAIN).apply {
    addCategory(Intent.CATEGORY_HOME)
    addCategory(Intent.CATEGORY_DEFAULT)
  }

  private fun defaultHomePackage(): String? = try {
    packageManager.resolveActivity(
      Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME),
      PackageManager.MATCH_DEFAULT_ONLY,
    )?.activityInfo?.packageName
  } catch (error: RuntimeException) {
    null
  }

  /**
   * 平板上实际处理「安装 APK」的系统应用（个别厂商的包名不是两个常见名），一起放进锁定任务名单，
   * 让 App 自己的更新确认框弹得出来（见 KioskRules.SYSTEM_INSTALLER_PACKAGES）。
   * 只认系统应用：防止有人装个同样声明了打开安装包的普通 App 混进名单。查不到就只用常见名。
   * 清单里有对应的 queries 声明，否则安卓 11 起查不到。
   */
  private fun systemInstallerPackages(): List<String> = try {
    val probe = Intent(Intent.ACTION_VIEW).setDataAndType(
      Uri.parse("content://com.hbweb.deviceagent.probe/update.apk"),
      APK_MIME_TYPE,
    )
    packageManager.queryIntentActivities(probe, PackageManager.MATCH_SYSTEM_ONLY)
      .mapNotNull { it.activityInfo?.packageName }
      .distinct()
  } catch (error: RuntimeException) {
    emptyList()
  }

  private fun isInstalled(packageName: String): Boolean = try {
    packageManager.getPackageInfo(packageName, 0)
    true
  } catch (error: PackageManager.NameNotFoundException) {
    false
  }

  private fun isUsable(packageName: String): Boolean = try {
    packageManager.getApplicationInfo(packageName, 0).enabled
  } catch (error: PackageManager.NameNotFoundException) {
    false
  }

  private fun rustdeskAccessibilityOn(): Boolean? {
    if (!isInstalled(ManagedPackages.RUSTDESK)) return null
    val accessibility = context.getSystemService(AccessibilityManager::class.java)
    return accessibility.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
      .any { it.resolveInfo?.serviceInfo?.packageName == ManagedPackages.RUSTDESK }
  }

  private inline fun attempt(problems: MutableList<String>, what: String, block: () -> Unit): Boolean = try {
    block()
    true
  } catch (error: RuntimeException) {
    problems += "$what 失败：${error.message ?: error.javaClass.simpleName}"
    false
  }

  companion object {
    private val lock = Any()

    /** 连续这么多轮取策略都被拒绝（约 1 小时）才自动解除锁机。 */
    const val UNAUTHORIZED_RELEASE_STREAK = 4

    /** 拉起桌面页后最多等它落状态这么久（联想上通常几百毫秒）。 */
    private const val HOME_WAIT_MS = 3_000L
    private const val HOME_POLL_MS = 100L

    /** 一键配置临时放行系统设置最长这么久；正常做完或离开页面时立即收回。 */
    const val REMOTE_SETUP_MS = 10 * 60_000L

    /** 安装包的类型；与清单 queries 里的声明一致。 */
    private const val APK_MIME_TYPE = "application/vnd.android.package-archive"
  }
}
