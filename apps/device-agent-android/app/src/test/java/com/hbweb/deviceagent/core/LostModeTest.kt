package com.hbweb.deviceagent.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 丢失模式：策略解析与脱敏、进入 / 改留言 / 解除 / 换案件的步骤、心跳一节。 */
class LostModeTest {
  private val pin = "48302917"

  private fun parse(lostMode: String?): LostDirective =
    PolicyParser.parse("""{"policyVersion":3${if (lostMode == null) "" else ""","lostMode":$lostMode"""}}""").lostMode

  private fun assertKeeps(lostMode: String?) {
    val directive = parse(lostMode)
    assertTrue("$lostMode 应当维持现状，实际 $directive", directive is LostDirective.Keep)
    assertTrue((directive as LostDirective.Keep).problem.startsWith("lostMode："))
  }

  // ---------------------------------------------------------------- 策略

  @Test
  fun `缺这一节或读不懂时维持现状并说明原因，不当成解除也不当成丢失`() {
    assertKeeps(null)
    assertKeeps("null")
    assertKeeps("\"off\"")
    assertKeeps("[]")
    assertKeeps("{}")
    assertKeeps("""{"active":"false"}""")
    assertKeeps("""{"active":0}""")
    assertKeeps("""{"active":null}""")
    assertKeeps("""{"active":true}""")
    assertKeeps("""{"active":true,"caseId":0}""")
    assertKeeps("""{"active":true,"caseId":-1}""")
    assertKeeps("""{"active":true,"caseId":"42"}""")
    assertKeeps("""{"active":true,"caseId":4.5}""")
  }

  @Test
  fun `只有明确的 active=false 才解除`() {
    assertEquals(LostDirective.Release, parse("""{"active":false}"""))
    // 丢失模式读不懂不影响策略的其它部分，也不混进 problems（由核对那一步上报）。
    val policy = PolicyParser.parse("""{"policyVersion":3,"lostMode":"坏了"}""")
    assertEquals(emptyList<String>(), policy.problems)
  }

  @Test
  fun `丢失中的策略逐项解析`() {
    val directive = parse(
      """{"active":true,"caseId":42,"rev":3,"message":" 此平板已报失 ","phone":"+61 2 9000 0000","pin":"$pin",
        "titleEn":" Please call us ","titleZh":"请联系我们","trackLocation":true,"locationIntervalSeconds":90,"lowBatteryIntervalSeconds":900,"lowBatteryPercent":15}""",
    )
    assertEquals(
      LostDirective.Active(
        LostModePolicy(
          caseId = 42,
          rev = 3,
          message = "此平板已报失",
          phone = "+61 2 9000 0000",
          pin = pin,
          trackLocation = true,
          intervals = LostIntervals(90, 900, 15),
          titleEn = "Please call us",
          titleZh = "请联系我们",
        ),
      ),
      directive,
    )
  }

  @Test
  fun `trackLocation 不是明确的 true 就不定位，间隔和百分比越界用默认值`() {
    fun active(extra: String) = (parse("""{"active":true,"caseId":42,"rev":1$extra}""") as LostDirective.Active).policy

    assertFalse(active("").trackLocation)
    assertFalse(active(""","trackLocation":"true"""").trackLocation)
    assertFalse(active(""","trackLocation":1""").trackLocation)
    assertEquals(LostIntervals(120, 600, 20), active("").intervals)
    assertEquals(
      LostIntervals(120, 600, 20),
      active(""","locationIntervalSeconds":29,"lowBatteryIntervalSeconds":3601,"lowBatteryPercent":101""").intervals,
    )
    assertEquals(
      LostIntervals(120, 600, 20),
      active(""","locationIntervalSeconds":"90","lowBatteryIntervalSeconds":60.5,"lowBatteryPercent":null""").intervals,
    )
    assertEquals(LostIntervals(30, 3600, 0), active(""","locationIntervalSeconds":30,"lowBatteryIntervalSeconds":3600,"lowBatteryPercent":0""").intervals)
  }

  @Test
  fun `pin 没带是 null，带了却不是字符串按无效处理`() {
    fun pinOf(extra: String) = (parse("""{"active":true,"caseId":42$extra}""") as LostDirective.Active).policy.pin
    assertNull(pinOf(""))
    assertNull(pinOf(""","pin":null"""))
    assertEquals("", pinOf(""","pin":48302917"""))
    assertFalse(LostModeRules.isPin(""))
    assertFalse(LostModeRules.isPin("123"))
    assertFalse(LostModeRules.isPin("1234567a"))
    assertFalse(LostModeRules.isPin("12345678\n"))
    assertFalse(LostModeRules.isPin("12345678901234567"))
    assertTrue(LostModeRules.isPin(pin))
  }

  @Test
  fun `缓存前抹掉 pin，其余原样；读不懂的整节去掉`() {
    val body = """{"policyVersion":3,"restrictions":["no_safe_boot"],"lostMode":{"active":true,"caseId":42,"rev":3,"message":"m","phone":"p","pin":"$pin","trackLocation":true}}"""
    val redacted = LostModePolicy.redact(body)
    assertFalse(redacted.contains(pin))
    val policy = PolicyParser.parse(redacted)
    assertEquals(setOf("no_safe_boot"), policy.restrictions)
    val lost = (policy.lostMode as LostDirective.Active).policy
    assertEquals(42L, lost.caseId)
    assertNull(lost.pin)

    val broken = LostModePolicy.redact("""{"policyVersion":3,"lostMode":["$pin"]}""")
    assertFalse(broken.contains(pin))
    assertTrue(PolicyParser.parse(broken).lostMode is LostDirective.Keep)

    val plain = """{"policyVersion":3}"""
    assertEquals(plain, LostModePolicy.redact(plain))
    assertFalse(LostModePolicy.redact("不是 JSON $pin").contains(pin))
  }

  @Test
  fun `策略对象打印出来没有 pin`() {
    val directive = parse("""{"active":true,"caseId":42,"pin":"$pin"}""")
    assertFalse(directive.toString().contains(pin))
    assertFalse(PolicyParser.parse("""{"policyVersion":3,"lostMode":{"active":true,"caseId":42,"pin":"$pin"}}""").toString().contains(pin))
  }

  // ---------------------------------------------------------------- 间隔

  @Test
  fun `电量低于门槛且没插电才降频，读不到按正常节奏`() {
    val intervals = LostIntervals(120, 600, 20)
    assertEquals(600, intervals.secondsFor(19, pluggedIn = false))
    assertEquals(120, intervals.secondsFor(20, pluggedIn = false))
    assertEquals(120, intervals.secondsFor(5, pluggedIn = true))
    assertEquals(120, intervals.secondsFor(null, pluggedIn = false))
    assertEquals(120, intervals.secondsFor(5, pluggedIn = null))
  }

  // ---------------------------------------------------------------- 本机状态

  @Test
  fun `本机状态存取一致，读不懂按不在丢失中`() {
    val runtime = LostRuntime(
      caseId = 42, rev = 3, message = "m", phone = "p", titleEn = "e", titleZh = "z", mayTrack = true, pinCaseId = 41, pinPending = true, pinSetAtMs = 5, pinError = "NO_TOKEN",
      lockInfoSet = true, lockedAtMs = 6, trackLocation = true, intervals = LostIntervals(90, 900, 15), releasing = true,
      releasedCaseId = 40, pinCleared = false,
    )
    assertEquals(runtime, LostRuntime.fromJson(runtime.toJson()))
    assertEquals(LostRuntime(), LostRuntime.fromJson(LostRuntime().toJson()))
    assertEquals(LostRuntime(), LostRuntime.fromJson(null))
    assertEquals(LostRuntime(), LostRuntime.fromJson("坏了"))
  }

  @Test
  fun `留不留 PIN 看管家设没设过，正在设的也算，换了案件也算`() {
    assertFalse(LostRuntime().holdsPin)
    assertFalse(LostRuntime(caseId = 42).holdsPin)
    assertTrue(LostRuntime(caseId = 42, pinPending = true).holdsPin)
    assertTrue(LostRuntime(caseId = 42, pinCaseId = 42).holdsPin)
    val other = LostRuntime(caseId = 43, pinCaseId = 42)
    assertTrue(other.holdsPin)
    assertFalse("B 案的 PIN 没设上，不能报成设上了", other.pinApplied)
    // 已经不在丢失中：锁机照常清别人设的密码。
    assertFalse(LostRuntime(pinCaseId = 42).holdsPin)
  }

  @Test
  fun `唤醒通道的 lostRev`() {
    assertEquals("0.0", LostRuntime().lostRev)
    assertEquals("0.0", LostRuntime(releasedCaseId = 42, pinCleared = true).lostRev)
    assertEquals("42.3", LostRuntime(caseId = 42, rev = 3).lostRev)
  }

  // ---------------------------------------------------------------- 进入与解除

  private class FakeStore(var runtime: LostRuntime = LostRuntime()) : LostRuntimeStore {
    val saved = mutableListOf<LostRuntime>()
    override fun load() = runtime
    override fun update(transform: (LostRuntime) -> LostRuntime): LostRuntime {
      runtime = transform(runtime)
      saved += runtime
      return runtime
    }
  }

  /** 假平板：记下动作的先后，密码状态按动作变化。 */
  private class FakeDevice(private val store: FakeStore) : LostDevice {
    val actions = mutableListOf<String>()
    var password: String? = null
    var setPinFailure: String? = null
    var clearPinFailure: String? = null
    var infoWorks = true
    var info: String? = null
    /** 设 PIN 的那一刻落盘的状态：锁机桌面页此时来看，必须已经知道别清。 */
    var runtimeWhileSettingPin: LostRuntime? = null

    override fun isDeviceSecure() = password != null
    override fun setPin(pin: String): String? {
      actions += "setPin"
      runtimeWhileSettingPin = store.runtime
      if (setPinFailure == null) password = pin
      return setPinFailure
    }
    override fun clearPin(): String? {
      actions += "clearPin"
      if (clearPinFailure == null) password = null
      return clearPinFailure
    }
    override fun setLockScreenInfo(text: String?): Boolean {
      actions += if (text == null) "clearInfo" else "setInfo"
      if (infoWorks) info = text
      return infoWorks
    }
    override fun refreshLockTask() {
      actions += if (store.runtime.active) "keyguardOn" else "keyguardOff"
    }
    override fun syncTracking() {
      actions += if (store.runtime.tracking) "trackOn" else "trackOff"
    }
    override fun lockNow(): Boolean {
      actions += "lockNow"
      return true
    }
  }

  private val store = FakeStore()
  private val device = FakeDevice(store)
  private var now = 1_000L
  private val reconciler = LostModeReconciler(store, device) { now }

  private fun policy(caseId: Long = 42, rev: Long = 1, pin: String? = this.pin, message: String = "报失", track: Boolean = true) =
    LostDirective.Active(LostModePolicy(caseId, rev, message, "0290000000", pin, track))

  private fun run(directive: LostDirective, fresh: Boolean = true): LostReconcileResult {
    device.actions.clear()
    return reconciler.reconcile(directive, fresh)
  }

  @Test
  fun `进入：先落盘案件号，再按 PIN、留言、锁机出锁屏、定位、锁屏的顺序做`() {
    val result = run(policy())
    assertEquals(listOf("setPin", "setInfo", "keyguardOn", "trackOn", "lockNow"), device.actions)
    assertEquals(42L, store.saved.first().caseId)
    assertTrue("设 PIN 之前就要记下，否则锁机可能把刚设的清掉", device.runtimeWhileSettingPin!!.holdsPin)
    assertTrue(result.changed)
    assertFalse(result.released)
    assertEquals(emptyList<String>(), result.problems)
    val runtime = store.runtime
    assertTrue(runtime.pinApplied && runtime.pinSetByAgent && runtime.holdsPin && runtime.lockInfoSet && runtime.tracking)
    assertFalse(runtime.pinPending)
    assertEquals(1_000L, runtime.lockedAtMs)
    assertEquals(1_000L, runtime.pinSetAtMs)
    assertEquals("42.1", runtime.lostRev)
    assertTrue(store.saved.none { it.toJson().contains(pin) })
  }

  @Test
  fun `每轮重复核对什么都不重做，总部还没收到确认、又带了 PIN 也一样`() {
    run(policy())
    now = 2_000
    val again = run(policy())
    assertEquals(listOf("keyguardOn", "trackOn"), device.actions)
    assertFalse(again.changed)
    // 断网用缓存的策略（没有 PIN）也一样。
    assertFalse(run(policy(pin = null), fresh = false).changed)
    assertEquals(listOf("keyguardOn", "trackOn"), device.actions)
  }

  @Test
  fun `改留言只重设留言，不重设 PIN、不重锁`() {
    run(policy())
    val result = run(policy(rev = 2, message = "新留言", pin = null))
    assertEquals(listOf("setInfo", "keyguardOn", "trackOn"), device.actions)
    assertTrue(device.info!!.startsWith("新留言\n"))
    assertTrue(result.changed)
    assertEquals("42.2", store.runtime.lostRev)
    assertEquals(1_000L, store.runtime.lockedAtMs)
  }

  @Test
  fun `告知随案件走：定位服务停了也还写着可能正在定位，换成不定位的案件才不写`() {
    run(policy())
    assertTrue(store.runtime.mayTrack)
    assertTrue(device.info!!.contains(LostNoticeText.LOCK_SCREEN_TRACKED_ZH))
    // 上传接口说案件结了、服务先停了：屏幕上的告知不能跟着没了。
    store.update { it.copy(trackLocation = false) }
    run(policy(pin = null), fresh = false)
    assertTrue(store.runtime.mayTrack)
    assertFalse("setInfo" in device.actions)
    // 总部把同一个案件改成「员工未归还」：锁屏文字跟着换。
    run(policy(rev = 2, pin = null, track = false))
    assertFalse(store.runtime.mayTrack)
    assertTrue(device.info!!.endsWith(LostNoticeText.LOCK_SCREEN_LOCKED_ZH))
  }

  @Test
  fun `留言没设上也算处理过这一版，之后每轮重试`() {
    device.infoWorks = false
    val first = run(policy())
    assertEquals("42.1", store.runtime.lostRev)
    assertFalse(store.runtime.lockInfoSet)
    assertEquals(1, first.problems.size)
    device.infoWorks = true
    run(policy(pin = null), fresh = false)
    assertTrue("setInfo" in device.actions)
    assertTrue(store.runtime.lockInfoSet)
  }

  @Test
  fun `PIN 没设上：报原因、不锁屏（没有密码时 lockNow 只熄屏），其余照做，下一轮再试`() {
    device.setPinFailure = "TOKEN_NOT_ACTIVE"
    val result = run(policy())
    assertEquals(listOf("setPin", "setInfo", "keyguardOn", "trackOn"), device.actions)
    assertEquals("TOKEN_NOT_ACTIVE", store.runtime.pinError)
    assertFalse(store.runtime.pinApplied || store.runtime.holdsPin)
    assertEquals(0L, store.runtime.lockedAtMs)
    assertEquals(1, result.problems.size)
    // 一直失败时状态不再变化：不能每轮都跳过装应用。
    assertFalse(run(policy()).changed)

    device.setPinFailure = null
    now = 5_000
    run(policy())
    assertEquals(listOf("setPin", "keyguardOn", "trackOn", "lockNow"), device.actions)
    assertTrue(store.runtime.pinApplied)
    assertNull(store.runtime.pinError)
    assertEquals(5_000L, store.runtime.lockedAtMs)
  }

  @Test
  fun `PIN 设不上但平板本来就有密码：照样锁一次`() {
    device.password = "店里自己设的"
    device.setPinFailure = "NO_TOKEN"
    run(policy())
    assertTrue("lockNow" in device.actions)
    assertFalse(store.runtime.holdsPin)
  }

  @Test
  fun `不合法的 PIN 绝不交给系统，空串等于清密码`() {
    for (bad in listOf("", "12", "abcd1234")) {
      run(policy(pin = bad))
      assertFalse("setPin" in device.actions)
      assertEquals("ILLEGAL_ARGUMENT", store.runtime.pinError)
    }
  }

  @Test
  fun `读不懂的策略不进不出，没做完的接着做`() {
    val idle = run(LostDirective.Keep("lostMode：缺"))
    assertEquals(emptyList<String>(), device.actions)
    assertFalse(idle.changed)
    assertEquals(listOf("lostMode：缺"), idle.problems)

    device.infoWorks = false
    run(policy())
    device.infoWorks = true
    val kept = run(LostDirective.Keep("lostMode：缺"))
    assertEquals(listOf("setInfo", "keyguardOn", "trackOn"), device.actions)
    assertEquals(42L, kept.runtime.caseId)
    assertTrue(kept.runtime.tracking && kept.runtime.pinApplied)
    assertEquals("42.1", kept.runtime.lostRev)
  }

  @Test
  fun `解除：停定位、清留言、清 PIN、去掉出锁屏，记下解除的案件`() {
    run(policy())
    val result = run(LostDirective.Release)
    assertEquals(listOf("trackOff", "clearInfo", "clearPin", "keyguardOff"), device.actions)
    assertTrue(result.released && result.changed)
    assertNull(device.password)
    assertNull(device.info)
    assertEquals(LostRuntime(releasedCaseId = 42, pinCleared = true), store.runtime)
    assertEquals("0.0", store.runtime.lostRev)
    // 之后每轮都是 active=false，什么都不做。
    assertFalse(run(LostDirective.Release).changed)
    assertEquals(emptyList<String>(), device.actions)
  }

  @Test
  fun `解除时 PIN 清不掉：定位停了、留言清了，PIN 记录与出锁屏留着，下一轮再试`() {
    run(policy())
    device.clearPinFailure = "TOKEN_NOT_ACTIVE"
    val failed = run(LostDirective.Release)
    assertEquals(listOf("trackOff", "clearInfo", "clearPin"), device.actions)
    assertFalse(failed.released)
    assertEquals(1, failed.problems.size)
    val stuck = store.runtime
    assertTrue("锁机不能去清这个 PIN", stuck.active && stuck.holdsPin)
    assertFalse(stuck.tracking)
    assertEquals(false, stuck.pinCleared)
    assertEquals("42.1", stuck.lostRev)
    val json = LostModeStatus(stuck, userUnlocked = true).toJson()
    assertEquals("ACTIVE", json.getString("state"))
    assertFalse(json.getBoolean("pinCleared"))
    assertEquals("TOKEN_NOT_ACTIVE", json.getString("pinError"))

    // 中间来一份读不懂的策略，也接着解除，不会把平板又锁回去。
    run(LostDirective.Keep("lostMode：缺"))
    assertEquals(listOf("trackOff", "clearPin"), device.actions)

    device.clearPinFailure = null
    val done = run(LostDirective.Release)
    assertEquals(listOf("trackOff", "clearPin", "keyguardOff"), device.actions)
    assertTrue(done.released)
    assertEquals(LostRuntime(releasedCaseId = 42, pinCleared = true), store.runtime)
  }

  @Test
  fun `从没设上过 PIN 的案件解除时不去清别人的密码，按已清报`() {
    device.password = "店里自己设的"
    device.setPinFailure = "NO_TOKEN"
    run(policy())
    run(LostDirective.Release)
    assertFalse("clearPin" in device.actions)
    assertEquals("店里自己设的", device.password)
    assertEquals(true, store.runtime.pinCleared)
    assertEquals(42L, store.runtime.releasedCaseId)
  }

  @Test
  fun `清密码指令先到：记录跟着改，解除时不再清一次也不误报`() {
    run(policy())
    // 已找回：总部下的 reset_lock_password 先执行成功。
    device.password = null
    store.update { it.passwordCleared() }
    assertFalse(store.runtime.holdsPin || store.runtime.pinApplied)
    device.clearPinFailure = "ILLEGAL_STATE"
    val result = run(LostDirective.Release)
    assertEquals(listOf("trackOff", "clearInfo", "keyguardOff"), device.actions)
    assertTrue(result.released)
    assertEquals(emptyList<String>(), result.problems)
    assertEquals(true, store.runtime.pinCleared)
    // 不在丢失中时，普通的「重置锁屏密码」不影响丢失状态。
    assertEquals(store.runtime, store.runtime.passwordCleared())
  }

  @Test
  fun `平板上的密码已经没了（有人自己去掉），解除时不用清`() {
    run(policy())
    device.password = null
    device.clearPinFailure = "ILLEGAL_STATE"
    assertTrue(run(LostDirective.Release).released)
    assertFalse("clearPin" in device.actions)
  }

  @Test
  fun `总部直接从 A 案换到 B 案：重设 PIN、重设留言、重锁`() {
    run(policy(caseId = 42, rev = 5))
    now = 9_000
    val result = run(policy(caseId = 43, rev = 1, pin = "90817263", message = "第二次"))
    assertEquals(listOf("setPin", "setInfo", "keyguardOn", "trackOn", "lockNow"), device.actions)
    assertTrue("换 PIN 的过程中 A 的 PIN 也不能被锁机清掉", device.runtimeWhileSettingPin!!.holdsPin)
    assertEquals("90817263", device.password)
    assertEquals("43.1", store.runtime.lostRev)
    assertEquals(9_000L, store.runtime.lockedAtMs)
    assertTrue(store.runtime.pinApplied)
    assertFalse(result.released)
  }

  @Test
  fun `换到 B 案而 B 的 PIN 没设上：平板上还是 A 的 PIN，照样留着、照样锁，解除时清掉`() {
    run(policy(caseId = 42))
    device.setPinFailure = "REJECTED_BY_SYSTEM"
    run(policy(caseId = 43))
    assertTrue(store.runtime.holdsPin)
    assertFalse(store.runtime.pinApplied)
    assertTrue("lockNow" in device.actions)
    run(LostDirective.Release)
    assertTrue("clearPin" in device.actions)
    assertEquals(43L, store.runtime.releasedCaseId)
    assertNull(device.password)
  }

  @Test
  fun `员工未归还只锁屏留言，不定位`() {
    run(policy(track = false))
    assertEquals(listOf("setPin", "setInfo", "keyguardOn", "trackOff", "lockNow"), device.actions)
  }

  @Test
  fun `主后台说案件结了停掉的定位，缓存的旧策略叫不起来，新取的策略才行`() {
    run(policy())
    store.update { it.copy(trackLocation = false) }
    run(policy(pin = null), fresh = false)
    assertFalse(store.runtime.tracking)
    assertTrue("锁屏不动", store.runtime.holdsPin)
    run(policy(pin = null), fresh = true)
    assertTrue(store.runtime.tracking)
  }

  @Test
  fun `做到一半进程没了：下一次带着旧的 lostRev 去等，重来一遍能接上`() {
    val dying = LostModeReconciler(store, object : LostDevice by device {
      override fun setLockScreenInfo(text: String?): Boolean = throw IllegalStateException("进程被结束")
    }) { now }
    try {
      dying.reconcile(policy(), fresh = true)
    } catch (expected: IllegalStateException) {
      // 模拟进程在设完 PIN 之后被结束。
    }
    assertEquals("42.0", store.runtime.lostRev)
    assertTrue(store.runtime.holdsPin)
    run(policy())
    assertEquals(listOf("setInfo", "keyguardOn", "trackOn", "lockNow"), device.actions)
    assertEquals("42.1", store.runtime.lostRev)
  }

  @Test
  fun `解除时留言没清掉不拖着结案，之后每轮再清`() {
    run(policy())
    device.infoWorks = false
    assertTrue(run(LostDirective.Release).released)
    assertTrue(store.runtime.lockInfoSet)
    device.infoWorks = true
    run(LostDirective.Release)
    assertEquals(listOf("clearInfo"), device.actions)
    assertEquals(LostRuntime(releasedCaseId = 42, pinCleared = true), store.runtime)
  }

  // ---------------------------------------------------------------- 心跳

  private val heartbeat = Heartbeat(
    agentVersionCode = 5, agentVersionName = "0.5", isDeviceOwner = true, appliedPolicyVersion = 3, androidRelease = "16",
    sdkInt = 36, securityPatch = "2026-11-01", manufacturer = "m", model = "m", serialNumber = null, apps = emptyList(),
    policyProblems = emptyList(), sentAtMs = 1,
  )

  @Test
  fun `不在丢失中也带 lostMode，只有四项`() {
    val none = JSONObject(AgentMessages.heartbeat(heartbeat.copy(lostMode = LostModeStatus(LostRuntime(), userUnlocked = true)))).getJSONObject("lostMode")
    assertEquals(setOf("state", "userUnlocked", "releasedCaseId", "pinCleared"), none.keys().asSequence().toSet())
    assertEquals("NONE", none.getString("state"))
    assertTrue(none.getBoolean("userUnlocked"))
    assertTrue(none.isNull("releasedCaseId") && none.isNull("pinCleared"))

    val released = LostModeStatus(LostRuntime(releasedCaseId = 42, pinCleared = true), userUnlocked = false).toJson()
    assertEquals(42L, released.getLong("releasedCaseId"))
    assertTrue(released.getBoolean("pinCleared"))
    assertFalse(released.getBoolean("userUnlocked"))
  }

  @Test
  fun `丢失中的心跳形状照约定，没有 PIN`() {
    run(policy(rev = 3))
    val body = AgentMessages.heartbeat(
      heartbeat.copy(
        lostMode = LostModeStatus(
          runtime = store.runtime,
          userUnlocked = true,
          keyguardInLockTask = true,
          service = LostServiceState.RUNNING,
          intervalSeconds = 120,
          queued = 37,
          oldestQueuedAtMs = 900,
          lastFixAtMs = 950,
        ),
      ),
    )
    assertFalse(body.contains(pin))
    val json = JSONObject(body).getJSONObject("lostMode")
    assertEquals(
      setOf(
        "state", "caseId", "rev", "userUnlocked", "pinApplied", "pinError", "lockInfoApplied", "keyguardInLockTask", "lockedAtMs",
        "service", "intervalSeconds", "queued", "oldestQueuedAtMs", "lastFixAtMs", "releasedCaseId", "pinCleared",
      ),
      json.keys().asSequence().toSet(),
    )
    assertEquals("ACTIVE", json.getString("state"))
    assertEquals(42L, json.getLong("caseId"))
    assertEquals(3L, json.getLong("rev"))
    assertTrue(json.getBoolean("pinApplied") && json.getBoolean("lockInfoApplied") && json.getBoolean("keyguardInLockTask"))
    assertEquals(1_000L, json.getLong("lockedAtMs"))
    assertEquals("RUNNING", json.getString("service"))
    assertEquals(120, json.getInt("intervalSeconds"))
    assertEquals(37, json.getInt("queued"))
    assertTrue(json.isNull("pinError") && json.isNull("releasedCaseId") && json.isNull("pinCleared"))
  }

  @Test
  fun `还没锁过、没在锁机、不定位时相应的项是 null`() {
    val json = LostModeStatus(LostRuntime(caseId = 42), userUnlocked = false).toJson()
    for (key in listOf("lockedAtMs", "keyguardInLockTask", "intervalSeconds", "oldestQueuedAtMs", "lastFixAtMs")) {
      assertTrue("$key 应当是 null", json.has(key) && json.isNull(key))
    }
    assertEquals("DISABLED", json.getString("service"))
  }

  @Test
  fun `定位服务状态取最靠前的原因`() {
    fun state(
      tracking: Boolean = true, unlocked: Boolean = true, permission: Boolean = true, locationOn: Boolean = true,
      running: Boolean = false, failed: Boolean = false,
    ) = LostServiceState.of(tracking, unlocked, permission, locationOn, running, failed)

    assertEquals(LostServiceState.DISABLED, state(tracking = false, running = true))
    assertEquals(LostServiceState.NOT_STARTED, state(unlocked = false, permission = false))
    assertEquals(LostServiceState.NO_PERMISSION, state(permission = false, locationOn = false))
    assertEquals(LostServiceState.LOCATION_OFF, state(locationOn = false, running = true))
    assertEquals(LostServiceState.RUNNING, state(running = true, failed = true))
    assertEquals(LostServiceState.FGS_NOT_ALLOWED, state(failed = true))
    assertEquals(LostServiceState.NOT_STARTED, state())
  }
}
