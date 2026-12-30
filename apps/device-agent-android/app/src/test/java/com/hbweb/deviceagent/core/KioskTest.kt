package com.hbweb.deviceagent.core

import android.app.admin.DevicePolicyManager
import java.security.SecureRandom
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class KioskPolicyParserTest {
  private fun parse(kiosk: String) = PolicyParser.parse("""{ "policyVersion": 3, "kiosk": $kiosk }""")

  private val full = """{
    "enabled": true, "notBeforeMs": 1700000000000, "settingsAccess": "full",
    "systemUi": ["systemInfo", "home", "powerMenu"], "autoLaunchCashier": false, "blockDebugging": true,
    "browser": { "enabled": true, "packageName": "com.android.chrome", "startUrl": "https://hotbargain.vip/shop", "allowedUrls": [] },
    "extraPackages": ["com.android.systemui"], "maintenancePackages": ["com.android.vending"]
  }"""

  @Test
  fun `完整的锁机策略照原样读出且没有问题`() {
    val policy = parse(full)
    assertTrue(policy.problems.toString(), policy.problems.isEmpty())
    val kiosk = policy.kiosk
    assertTrue(kiosk.enabled)
    assertEquals(1700000000000, kiosk.notBeforeMs)
    assertEquals(SettingsAccess.FULL, kiosk.settingsAccess)
    assertEquals(setOf(SystemUiItem.SYSTEM_INFO, SystemUiItem.HOME, SystemUiItem.POWER_MENU), kiosk.systemUi)
    assertFalse(kiosk.autoLaunchCashier)
    assertTrue(kiosk.blockDebugging)
    assertEquals(BrowserPolicy("com.android.chrome", "https://hotbargain.vip/shop", emptyList()), kiosk.browser)
    assertEquals(listOf("com.android.systemui"), kiosk.extraPackages)
    // 应用商店不能常驻放行，但可以进维护名单（Play 保护机制的弹框可能在它里面）。
    assertEquals(listOf("com.android.vending"), kiosk.maintenancePackages)
  }

  @Test
  fun `没有锁机一节或总开关不是明确的 true 时不锁`() {
    assertFalse(PolicyParser.parse("""{ "policyVersion": 1 }""").kiosk.enabled)
    for (off in listOf("""{ "enabled": false }""", """{ "enabled": "true" }""", """{ "enabled": 1 }""", "null")) {
      val policy = parse(off)
      assertEquals(off, KioskPolicy.OFF, policy.kiosk)
      assertTrue(off, policy.problems.isEmpty())
    }
    val malformed = parse("true")
    assertFalse(malformed.kiosk.enabled)
    assertTrue(malformed.problems.single().startsWith("kiosk："))
  }

  @Test
  fun `读不懂系统设置与禁调试时分别按整包放行与不禁处理并上报`() {
    val policy = parse("""{ "enabled": true, "settingsAccess": "shortcuts", "blockDebugging": "yes" }""")
    assertEquals(SettingsAccess.FULL, policy.kiosk.settingsAccess)
    assertFalse(policy.kiosk.blockDebugging)
    assertEquals(2, policy.problems.size)

    val none = parse("""{ "enabled": true, "settingsAccess": "none", "blockDebugging": false }""")
    assertEquals(SettingsAccess.NONE, none.kiosk.settingsAccess)
    assertFalse(none.kiosk.blockDebugging)
    assertTrue(none.problems.isEmpty())
  }

  @Test
  fun `系统界面里不认识的项忽略_最近任务与通知离开主屏键时也忽略`() {
    val policy = parse(
      """{ "enabled": true, "settingsAccess": "full", "blockDebugging": true,
          "systemUi": ["systemInfo", "overview", "notifications", "lockscreen"] }""",
    )
    assertEquals(setOf(SystemUiItem.SYSTEM_INFO), policy.kiosk.systemUi)
    assertEquals(3, policy.problems.size)

    val withHome = parse(
      """{ "enabled": true, "settingsAccess": "full", "blockDebugging": true, "systemUi": ["home", "overview"] }""",
    )
    assertEquals(setOf(SystemUiItem.HOME, SystemUiItem.OVERVIEW), withHome.kiosk.systemUi)
    assertTrue(withHome.problems.isEmpty())
  }

  @Test
  fun `策略没带系统界面时默认开最近任务_名单内的应用之间能直接切换`() {
    val policy = parse("""{ "enabled": true, "settingsAccess": "full", "blockDebugging": true }""")
    assertEquals(
      setOf(SystemUiItem.SYSTEM_INFO, SystemUiItem.HOME, SystemUiItem.OVERVIEW, SystemUiItem.POWER_MENU),
      policy.kiosk.systemUi,
    )
    assertTrue(policy.problems.isEmpty())
  }

  @Test
  fun `浏览器任何一处读不懂都不放_要限制网站却不是 Chrome 也不放`() {
    fun browser(json: String) = parse(
      """{ "enabled": true, "settingsAccess": "full", "blockDebugging": true, "browser": $json }""",
    )
    val cases = listOf(
      """{ "enabled": true, "packageName": "not a package" }""",
      """{ "enabled": true, "packageName": "com.android.settings" }""",
      """{ "enabled": true, "packageName": "com.android.vending" }""",
      """{ "enabled": true, "packageName": "com.hbweb.posipad" }""",
      """{ "enabled": true, "packageName": "com.android.chrome", "startUrl": "javascript:alert(1)" }""",
      """{ "enabled": true, "packageName": "com.android.chrome", "allowedUrls": "example.com" }""",
      """{ "enabled": true, "packageName": "com.android.chrome", "allowedUrls": [1] }""",
      """{ "enabled": true, "packageName": "com.sec.android.app.sbrowser", "allowedUrls": ["example.com"] }""",
      "[]",
    )
    for (json in cases) {
      val policy = browser(json)
      assertNull(json, policy.kiosk.browser)
      assertEquals(json, 1, policy.problems.size)
    }
    // 关着的浏览器不是问题。
    val off = browser("""{ "enabled": false }""")
    assertNull(off.kiosk.browser)
    assertTrue(off.problems.isEmpty())

    val limited = browser("""{ "enabled": true, "packageName": "com.android.chrome", "startUrl": "", "allowedUrls": [" example.com ", "example.com"] }""")
    assertEquals(BrowserPolicy("com.android.chrome", null, listOf("example.com")), limited.kiosk.browser)
  }

  @Test
  fun `额外放行的包名逐个筛_受管包静默跳过_系统设置与应用商店拒收`() {
    val policy = parse(
      """{ "enabled": true, "settingsAccess": "full", "blockDebugging": true,
          "extraPackages": ["com.android.systemui", "com.hbweb.rustdesk", "com.android.settings", "com.android.vending", "bad", 7, "com.android.systemui"] }""",
    )
    assertEquals(listOf("com.android.systemui"), policy.kiosk.extraPackages)
    assertEquals(4, policy.problems.size)
  }

  @Test
  fun `通用限制项放开到 14 条_禁调试仍然不能由通用限制项开启`() {
    val all = PolicyParser.SUPPORTED_RESTRICTIONS.joinToString(",") { "\"$it\"" }
    val policy = PolicyParser.parse("""{ "policyVersion": 1, "restrictions": [$all, "no_debugging_features", "no_install_apps"] }""")
    assertEquals(14, policy.restrictions.size)
    assertTrue("no_control_apps" in policy.restrictions)
    assertTrue("no_airplane_mode" in policy.restrictions)
    assertFalse("no_debugging_features" in policy.restrictions)
    assertEquals(2, policy.problems.size)
  }
}

class KioskRulesTest {
  @Test
  fun `名单里受管包在最前_浏览器只在放得出来时加入_维护名单只在维护期间加入`() {
    val policy = KioskPolicy(
      enabled = true,
      browser = BrowserPolicy("com.android.chrome", null, emptyList()),
      extraPackages = listOf("com.android.systemui"),
      maintenancePackages = listOf("com.android.vending"),
    )
    assertEquals(
      listOf(
        "com.hbweb.deviceagent", "com.hbweb.posipad", "com.hbweb.rustdesk",
        "com.google.android.packageinstaller", "com.android.packageinstaller",
        "com.android.chrome", "com.android.settings", "com.android.systemui",
      ),
      KioskRules.lockTaskPackages(policy, browserReady = true, maintenanceActive = false),
    )
    val noBrowser = KioskRules.lockTaskPackages(policy.copy(settingsAccess = SettingsAccess.NONE), false, true)
    assertEquals(
      listOf(
        "com.hbweb.deviceagent", "com.hbweb.posipad", "com.hbweb.rustdesk",
        "com.google.android.packageinstaller", "com.android.packageinstaller",
        "com.android.systemui", "com.android.vending",
      ),
      noBrowser,
    )
  }

  @Test
  fun `系统安装器一律放行_平板上解析到的厂商安装器补在常见名后面_去重并丢掉不像包名的`() {
    // 12-07：锁机挡住了收银 App 自己的「发现新版本」（拉不起系统安装器），安装器必须常驻名单。
    val locked = KioskRules.lockTaskPackages(KioskPolicy(enabled = true), browserReady = false, maintenanceActive = false)
    assertTrue(KioskRules.SYSTEM_INSTALLER_PACKAGES.all { it in locked })

    val withVendor = KioskRules.lockTaskPackages(
      KioskPolicy(enabled = true, settingsAccess = SettingsAccess.NONE),
      browserReady = false,
      maintenanceActive = false,
      resolvedInstallers = listOf("com.google.android.packageinstaller", "com.vendor.installer", "not a package", ""),
    )
    assertEquals(
      listOf(
        "com.hbweb.deviceagent", "com.hbweb.posipad", "com.hbweb.rustdesk",
        "com.google.android.packageinstaller", "com.android.packageinstaller", "com.vendor.installer",
      ),
      withVendor,
    )
  }

  @Test
  fun `远程协助一键配置临时放行的设置排在最后_已在名单里的不重复_不像包名的丢掉`() {
    // 12-09：悬浮窗、无障碍两页在系统设置里；策略不放行设置的门店，配置期间临时加进名单。
    val policy = KioskPolicy(enabled = true, settingsAccess = SettingsAccess.NONE)
    assertFalse("com.android.settings" in KioskRules.lockTaskPackages(policy, browserReady = false, maintenanceActive = false))
    val during = KioskRules.lockTaskPackages(
      policy,
      browserReady = false,
      maintenanceActive = false,
      temporaryPackages = listOf("com.android.settings", "com.android.settings", "com.vendor.accessibility", "bad name"),
    )
    assertEquals(listOf("com.android.settings", "com.vendor.accessibility"), during.takeLast(2))
    assertEquals(1, during.count { it == "com.android.settings" })
    // 策略本来就放行设置：临时放行不改变名单。
    val full = KioskPolicy(enabled = true, settingsAccess = SettingsAccess.FULL)
    assertEquals(
      KioskRules.lockTaskPackages(full, browserReady = false, maintenanceActive = false),
      KioskRules.lockTaskPackages(full, browserReady = false, maintenanceActive = false, temporaryPackages = listOf("com.android.settings")),
    )
  }

  @Test
  fun `安装器由管家固定放行_策略里照旧不接受手动写进常驻名单`() {
    // 拒绝名单不变：与主后台、Web 的校验保持一致；名单里有没有安装器不靠策略。
    assertTrue(KioskRules.SYSTEM_INSTALLER_PACKAGES.all { it in KioskRules.DENIED_PACKAGES })
  }
}

class KioskDeciderTest {
  private val policy = KioskPolicy(enabled = true)
  private val ready = KioskFacts(
    policy = policy,
    policyVersion = 5,
    nowMs = 1_000_000,
    unauthorized = false,
    isDeviceOwner = true,
    cashierInstalled = true,
    safeBootBlocked = true,
    deviceSecure = false,
  )

  private fun decide(facts: KioskFacts = ready, runtime: KioskRuntime = KioskRuntime()) = KioskDecider.decide(facts, runtime)

  @Test
  fun `丢失期间不新进锁机，原因写丢失模式中而不是设了锁屏密码`() {
    val lost = ready.copy(lostMode = true, deviceSecure = true)
    assertEquals(
      KioskDecision(KioskAction.STAY_OUT, KioskState.BLOCKED, KioskChangeReason.POLICY, "丢失模式中"),
      decide(lost),
    )
    // PIN 没设上（平板没有密码）也一样不进。
    assertEquals("丢失模式中", decide(lost.copy(deviceSecure = false)).detail)
    // 解除之后的下一轮照策略锁上。
    assertEquals(KioskAction.LOCK, decide(ready).action)
  }

  @Test
  fun `丢失期间已经锁着的照常锁着，解开锁机的几条路也照旧`() {
    val lost = ready.copy(lostMode = true, deviceSecure = true)
    val locked = KioskRuntime(state = KioskState.LOCKED, active = true)
    assertEquals(KioskDecision(KioskAction.LOCK, KioskState.LOCKED, KioskChangeReason.POLICY, null), decide(lost, locked))
    assertEquals(KioskAction.RELEASE, decide(lost.copy(unauthorized = true), locked).action)
    assertEquals(KioskAction.RELEASE, decide(lost.copy(policy = KioskPolicy.OFF), locked).action)
    val suspended = locked.copy(suspendedAtMs = lost.nowMs - 1, suspendedPolicyVersion = 5)
    assertEquals(KioskState.SUSPENDED, decide(lost, suspended).state)
    // 应答码解除满 24 小时、平板还在丢失中：不重新锁机，锁屏 PIN 不受影响。
    val expired = KioskRuntime(suspendedAtMs = 1)
    val later = lost.copy(nowMs = KioskRuntime.SUSPEND_MAX_MS + 10)
    assertEquals(KioskAction.STAY_OUT, decide(later, expired).action)
  }

  @Test
  fun `条件都满足时锁上`() {
    assertEquals(KioskDecision(KioskAction.LOCK, KioskState.LOCKED, KioskChangeReason.POLICY, null), decide())
  }

  @Test
  fun `解开的路排在要锁前面`() {
    val locked = KioskRuntime(state = KioskState.LOCKED, active = true)
    // 被吊销：不管策略怎么写都解开。
    val revoked = decide(ready.copy(unauthorized = true), locked)
    assertEquals(KioskAction.RELEASE, revoked.action)
    assertEquals(KioskChangeReason.UNAUTHORIZED, revoked.reason)
    // 策略关掉。
    assertEquals(KioskAction.RELEASE, decide(ready.copy(policy = KioskPolicy.OFF), locked).action)
    // 应答码解除。
    val suspended = decide(runtime = locked.copy(suspendedAtMs = 1))
    assertEquals(KioskState.SUSPENDED, suspended.state)
    assertEquals(KioskAction.RELEASE, suspended.action)
    // 同一策略版本自救过不再锁；版本变了再试。
    assertEquals(KioskState.SELF_RELEASED, decide(runtime = KioskRuntime(selfReleasedPolicyVersion = 5)).state)
    assertEquals(KioskAction.LOCK, decide(runtime = KioskRuntime(selfReleasedPolicyVersion = 4)).action)
  }

  @Test
  fun `还没锁过的要过宽限期与前置检查_已经锁着的不再查`() {
    assertEquals(KioskState.GRACE, decide(ready.copy(policy = policy.copy(notBeforeMs = 2_000_000))).state)
    for (facts in listOf(
      ready.copy(isDeviceOwner = false),
      ready.copy(cashierInstalled = false),
      ready.copy(safeBootBlocked = false),
      ready.copy(deviceSecure = true),
    )) {
      val decision = decide(facts)
      assertEquals(KioskAction.STAY_OUT, decision.action)
      assertEquals(KioskState.BLOCKED, decision.state)
      assertTrue(decision.detail!!.isNotEmpty())
    }
    // 锁着的时候收银 App 被卸了、有人设了密码：继续锁着（停在桌面页，密码由管家清）。
    val locked = KioskRuntime(state = KioskState.LOCKED, active = true)
    assertEquals(KioskAction.LOCK, decide(ready.copy(cashierInstalled = false, deviceSecure = true), locked).action)
    // 维护模式中。
    assertEquals(KioskState.MAINTENANCE, decide(runtime = locked.copy(maintenanceUntilMs = 2_000_000)).state)
    assertEquals(KioskState.LOCKED, decide(runtime = locked.copy(maintenanceUntilMs = 500_000)).state)
  }

  @Test
  fun `应答码解除最长24小时_到点后照策略重新锁`() {
    // 解除之后管家已经撤干净（active = false）。
    val released = KioskRuntime(state = KioskState.SUSPENDED, suspendedPolicyVersion = 5)
    val later = ready.copy(nowMs = 1_000_000 + KioskRuntime.SUSPEND_MAX_MS)
    val stillOn = decide(later, released.copy(suspendedAtMs = 1_000_001))
    assertEquals(KioskAction.RELEASE, stillOn.action)
    assertEquals(KioskState.SUSPENDED, stillOn.state)
    // 满 24 小时：不再算解除，按「没锁过」过前置检查后锁上。
    val expired = decide(later, released.copy(suspendedAtMs = 1_000_000))
    assertEquals(KioskDecision(KioskAction.LOCK, KioskState.LOCKED, KioskChangeReason.POLICY, null), expired)
  }
}

class KioskRuntimeTest {
  @Test
  fun `运行状态整份存取_读不懂按什么都没做过`() {
    val runtime = KioskRuntime(
      state = KioskState.MAINTENANCE,
      active = true,
      debuggingBlocked = true,
      adbWasEnabled = true,
      keyguardDisabledByKiosk = true,
      browserConfiguredPackage = "com.android.chrome",
      maintenanceUntilMs = 9,
      suspendedAtMs = 3,
      suspendedPolicyVersion = 6,
      selfReleasedPolicyVersion = 4,
      passwordClearedAtMs = 7,
      lastChangeAtMs = 8,
      lastChangeReason = KioskChangeReason.UNLOCK_CODE,
      detail = "x",
    )
    assertEquals(runtime, KioskRuntime.fromJson(runtime.toJson()))
    assertEquals(KioskRuntime(), KioskRuntime.fromJson("oops"))
    assertEquals(KioskRuntime(), KioskRuntime.fromJson(null))
    // 旧版本落的状态没有 suspendedPolicyVersion：按「不知道」读成 -1。
    val legacy = JSONObject(runtime.toJson()).apply { remove("suspendedPolicyVersion") }.toString()
    assertEquals(runtime.copy(suspendedPolicyVersion = -1), KioskRuntime.fromJson(legacy))
  }

  @Test
  fun `总部改动策略才结束解除_同一版策略的同步不结束`() {
    val suspended = KioskRuntime(state = KioskState.SUSPENDED, suspendedAtMs = 1_000, suspendedPolicyVersion = 11)
    // 状态页「立即同步」或周期同步取到的还是第 11 版：维持解除。
    assertEquals(suspended, suspended.endSuspensionIfPolicyChanged(policyVersion = 11, syncStartedAtMs = 2_000))
    // 总部改动并保存了策略（第 12 版）：解除结束，两项一起清掉。
    val ended = suspended.endSuspensionIfPolicyChanged(policyVersion = 12, syncStartedAtMs = 2_000)
    assertEquals(0, ended.suspendedAtMs)
    assertEquals(-1, ended.suspendedPolicyVersion)
    // 解除之前就开始的那一轮同步不算，哪怕版本变了。
    assertEquals(suspended, suspended.endSuspensionIfPolicyChanged(policyVersion = 12, syncStartedAtMs = 900))
    // 解除时不知道策略版本（-1）：下一次成功同步就结束，与旧行为一致。
    val unknown = suspended.copy(suspendedPolicyVersion = -1)
    assertEquals(0, unknown.endSuspensionIfPolicyChanged(policyVersion = 11, syncStartedAtMs = 2_000).suspendedAtMs)
    // 没解除时什么都不动。
    assertEquals(KioskRuntime(), KioskRuntime().endSuspensionIfPolicyChanged(policyVersion = 12, syncStartedAtMs = 2_000))
  }

  @Test
  fun `解除有效期按解除时刻算满24小时`() {
    val suspended = KioskRuntime(suspendedAtMs = 1_000)
    assertTrue(suspended.suspensionActive(1_000 + KioskRuntime.SUSPEND_MAX_MS - 1))
    assertFalse(suspended.suspensionActive(1_000 + KioskRuntime.SUSPEND_MAX_MS))
    assertFalse(KioskRuntime().suspensionActive(1_000))
  }

  @Test
  fun `状态不变时不刷新最近一次变化的时间`() {
    val first = KioskRuntime().withState(KioskState.PENDING_HOME, KioskChangeReason.POLICY, null, 100)
    assertEquals(100, first.lastChangeAtMs)
    val again = first.withState(KioskState.PENDING_HOME, KioskChangeReason.POLICY, "d", 200)
    assertEquals(100, again.lastChangeAtMs)
    assertEquals("d", again.detail)
  }

  @Test
  fun `崩溃自救_5 分钟内 3 次才解除`() {
    var history = emptyList<Long>()
    history = CrashLoopGuard.record(history, 1_000)
    history = CrashLoopGuard.record(history, 61_000)
    assertFalse(CrashLoopGuard.shouldRelease(history, 61_000))
    history = CrashLoopGuard.record(history, 121_000)
    assertTrue(CrashLoopGuard.shouldRelease(history, 121_000))
    // 隔得太久的不算。
    assertFalse(CrashLoopGuard.shouldRelease(history, 61_000 + CrashLoopGuard.WINDOW_MS + 1))
    assertEquals(history, CrashLoopGuard.fromJson(CrashLoopGuard.toJson(history)))
    assertEquals(emptyList<Long>(), CrashLoopGuard.fromJson("oops"))
  }

  @Test
  fun `崩溃自救_安静退出有上限_解除也失败时交还系统`() {
    var history = emptyList<Long>()
    // 解除门槛 3 次之后再容 2 次（给解除留重试的余地），第 6 次交给系统的崩溃处理。
    for (index in 1..5) {
      history = CrashLoopGuard.record(history, index * 1_000L)
      assertTrue("第 $index 次还能安静退出", CrashLoopGuard.allowQuietExit(history, index * 1_000L))
    }
    history = CrashLoopGuard.record(history, 6_000)
    assertFalse(CrashLoopGuard.allowQuietExit(history, 6_000))
    // 隔够 5 分钟，旧的不算，又能安静退出。
    val later = 6_000 + CrashLoopGuard.WINDOW_MS + 1
    assertTrue(CrashLoopGuard.allowQuietExit(CrashLoopGuard.record(history, later), later))
  }

  @Test
  fun `心跳里带上锁机一节`() {
    val status = KioskStatus(
      desired = true,
      state = KioskState.LOCKED,
      lockTaskMode = "LOCKED",
      homeIsAgent = true,
      settingsAccess = SettingsAccess.FULL,
      packages = listOf("com.hbweb.deviceagent"),
      browser = KioskBrowserState.READY,
      screenLockSet = false,
      rustdeskAccessibilityOn = null,
      debuggingBlocked = true,
      maintenanceUntilMs = 0,
      lastChangeAtMs = 5,
      lastChangeReason = KioskChangeReason.POLICY,
      detail = null,
    )
    val heartbeat = Heartbeat(
      agentVersionCode = 1, agentVersionName = "0.1.0", isDeviceOwner = true, appliedPolicyVersion = 3,
      androidRelease = "16", sdkInt = 36, securityPatch = "2026-11-01", manufacturer = "LENOVO", model = "TB373FU",
      serialNumber = null, apps = emptyList(), policyProblems = emptyList(), sentAtMs = 9, kiosk = status,
    )
    val json = JSONObject(AgentMessages.heartbeat(heartbeat)).getJSONObject("kiosk")
    assertEquals("LOCKED", json.getString("state"))
    assertEquals("full", json.getString("settingsAccess"))
    assertEquals("READY", json.getString("browser"))
    assertTrue(json.isNull("rustdeskAccessibilityOn"))
    assertTrue(json.getBoolean("debuggingBlocked"))
    assertEquals("POLICY", json.getJSONObject("lastChange").getString("reason"))
    assertEquals(5, json.getJSONObject("lastChange").getLong("atMs"))
    assertTrue(json.isNull("detail"))

    // 旧心跳不带锁机：明确写 null。
    assertTrue(JSONObject(AgentMessages.heartbeat(heartbeat.copy(kiosk = null))).isNull("kiosk"))
  }
}

class UnlockCodeTest {
  /** 与主后台单元测试共用的测试向量：凭据原文 test-device-key-0001，口令 ABCD2345。 */
  @Test
  fun `应答码与主后台逐字节一致`() {
    val key = "test-device-key-0001"
    assertEquals("37580618", UnlockCode.code(key, "ABCD2345", UnlockAction.SUSPEND))
    assertEquals("42028638", UnlockCode.code(key, "ABCD2345", UnlockAction.MAINTENANCE_15))
    assertEquals("15130881", UnlockCode.code(key, "ABCD2345", UnlockAction.MAINTENANCE_60))
    assertEquals("29410164", UnlockCode.code(key, "ABCD2345", UnlockAction.MAINTENANCE_240))
  }

  @Test
  fun `输入的应答码对上哪个动作就是哪个_对不上或位数不对为 null`() {
    val key = "test-device-key-0001"
    assertEquals(UnlockAction.MAINTENANCE_60, UnlockCode.match(key, "ABCD2345", "1513 0881"))
    assertEquals(UnlockAction.SUSPEND, UnlockCode.match(key, "ABCD2345", "37580618"))
    assertNull(UnlockCode.match(key, "ABCD2345", "37580619"))
    assertNull(UnlockCode.match(key, "ABCD2345", "3758061"))
    // 换一台平板（凭据不同）、换一个口令，同一个应答码都不认。
    assertNull(UnlockCode.match("another-device-key", "ABCD2345", "37580618"))
    assertNull(UnlockCode.match(key, "ABCD2346", "37580618"))
  }

  @Test
  fun `口令 8 位且只用开通码的字母表`() {
    val random = SecureRandom()
    repeat(50) {
      val challenge = UnlockCode.newChallenge(random)
      assertEquals(8, challenge.length)
      assertTrue(challenge, challenge.all { it in UnlockCode.ALPHABET })
    }
  }

  @Test
  fun `口令 10 分钟有效_用一次就换_连错 5 次冷却 10 分钟`() {
    var issued = 0
    fun next() = "CHAL${++issued}"
    val first = UnlockChallenge().current(1_000) { next() }
    assertEquals("CHAL1", first.challenge)
    assertEquals(first, first.current(1_000 + UnlockChallenge.VALID_MS - 1) { next() })
    assertEquals("CHAL2", first.current(1_000 + UnlockChallenge.VALID_MS) { next() }.challenge)

    assertNull(first.consumed().challenge)

    var state = first
    repeat(4) { state = state.failed(2_000) }
    assertEquals(4, state.failures)
    assertFalse(state.coolingDown(2_000))
    state = state.failed(2_000)
    assertTrue(state.coolingDown(2_000))
    assertNull(state.challenge)
    // 冷却期内不发新口令。
    assertNull(state.current(3_000) { next() }.challenge)
    assertTrue(state.current(2_000 + UnlockChallenge.COOLDOWN_MS) { next() }.challenge != null)
    assertEquals(state, UnlockChallenge.fromJson(state.toJson()))
  }
}

class ConvergingAlarmTest {
  /** 按「每一步都拖到系统允许的最晚时刻」走完，返回（实际到点时比目标晚多少，走了几步）。 */
  private fun worstCase(totalMs: Long): Pair<Long, Int> {
    var elapsed = 0L
    var steps = 0
    while (true) {
      val delay = ConvergingAlarm.nextDelayMs(totalMs - elapsed)
      if (delay == 0L) return (elapsed - totalMs) to steps
      elapsed += ConvergingAlarm.latestFireMs(delay)
      steps++
      assertTrue("走了太多步：$steps", steps < 40)
    }
  }

  @Test
  fun `已经到点或过点时不再排闹钟`() {
    assertEquals(0, ConvergingAlarm.nextDelayMs(0))
    assertEquals(0, ConvergingAlarm.nextDelayMs(-5_000))
  }

  @Test
  fun `剩余不到 10 秒时直接定在目标时刻`() {
    assertEquals(9_999, ConvergingAlarm.nextDelayMs(9_999))
    assertEquals(1, ConvergingAlarm.nextDelayMs(1))
  }

  @Test
  fun `闹钟哪怕被系统拖到最晚也不会越过目标时刻`() {
    for (remaining in listOf(10_000L, 17_499L, 17_500L, 60_000L, 15 * 60_000L, 60 * 60_000L, 240 * 60_000L)) {
      val delay = ConvergingAlarm.nextDelayMs(remaining)
      assertTrue("剩 $remaining 毫秒时排了 $delay", delay in 1..remaining)
      assertTrue("剩 $remaining 毫秒时最晚 ${ConvergingAlarm.latestFireMs(delay)}", ConvergingAlarm.latestFireMs(delay) <= remaining)
    }
  }

  @Test
  fun `三档维护时长最坏情况下也准点收敛且步数很少`() {
    for (minutes in listOf(15L, 60L, 240L)) {
      val (lateMs, steps) = worstCase(minutes * 60_000)
      assertEquals("$minutes 分钟：晚了 $lateMs 毫秒", 0L, lateMs)
      assertTrue("$minutes 分钟走了 $steps 步", steps <= 12)
    }
  }
}

class LockTaskFeaturesTest {
  @Test
  fun `照抄的功能位与安卓公开接口一致`() {
    assertEquals(DevicePolicyManager.LOCK_TASK_FEATURE_SYSTEM_INFO, KioskRules.FEATURE_SYSTEM_INFO)
    assertEquals(DevicePolicyManager.LOCK_TASK_FEATURE_NOTIFICATIONS, KioskRules.FEATURE_NOTIFICATIONS)
    assertEquals(DevicePolicyManager.LOCK_TASK_FEATURE_HOME, KioskRules.FEATURE_HOME)
    assertEquals(DevicePolicyManager.LOCK_TASK_FEATURE_OVERVIEW, KioskRules.FEATURE_OVERVIEW)
    assertEquals(DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS, KioskRules.FEATURE_GLOBAL_ACTIONS)
    assertEquals(DevicePolicyManager.LOCK_TASK_FEATURE_KEYGUARD, KioskRules.FEATURE_KEYGUARD)
  }

  @Test
  fun `平时不出锁屏，丢失期间在原有的界面选项上加出锁屏`() {
    // 1 系统信息 + 4 主屏键 + 8 最近任务 + 16 关机菜单。
    assertEquals(29, KioskRules.lockTaskFeatures(SystemUiItem.DEFAULT, keyguard = false))
    assertEquals(29 + 32, KioskRules.lockTaskFeatures(SystemUiItem.DEFAULT, keyguard = true))
    assertEquals(31, KioskRules.lockTaskFeatures(SystemUiItem.entries.toSet(), keyguard = false))
    assertEquals(0, KioskRules.lockTaskFeatures(emptySet(), keyguard = false))
    assertEquals(32, KioskRules.lockTaskFeatures(emptySet(), keyguard = true))
  }
}
