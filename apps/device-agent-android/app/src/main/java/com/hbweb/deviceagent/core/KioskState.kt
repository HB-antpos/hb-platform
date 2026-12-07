package com.hbweb.deviceagent.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** 心跳里报的锁机状态。取值与主后台、Web 共用，不能改名。 */
enum class KioskState {
  /** 策略没要求锁，也没锁。 */
  OFF,
  /** 按策略锁着。 */
  LOCKED,
  /** 策略要求锁，还在登记宽限期内。 */
  GRACE,
  /** 已经准备好，等下一次回到主屏或重启时锁上。 */
  PENDING_HOME,
  /** 维护模式中（锁不退，临时多放行维护名单）。 */
  MAINTENANCE,
  /** 店里凭应答码解除了：最长 24 小时，总部改动策略（版本变了）后的下一次同步提前恢复。 */
  SUSPENDED,
  /** 桌面页连续崩溃，管家自动解除了；策略版本变了才再试。 */
  SELF_RELEASED,
  /** 策略要求锁，前置检查不过。 */
  BLOCKED,
  /** 调系统接口失败。 */
  FAILED,
}

/** 锁机状态最近一次变化的原因。取值与主后台、Web 共用。 */
object KioskChangeReason {
  const val POLICY = "POLICY"
  const val UNLOCK_CODE = "UNLOCK_CODE"
  const val MAINTENANCE_EXPIRED = "MAINTENANCE_EXPIRED"
  const val SELF_RELEASE = "SELF_RELEASE"
  const val UNAUTHORIZED = "UNAUTHORIZED"
}

/**
 * 锁机在本机的运行状态，整份落盘（JSON）。退出时要撤销的东西都记在这里，
 * 保证「只撤销管家自己做过的」，与 [InstallLedger]、限制项的做法一致。
 */
data class KioskRuntime(
  val state: KioskState = KioskState.OFF,
  /** 管家已经把锁机配置（名单、默认主屏、桌面页组件）写进系统；退出时要逐项撤掉。 */
  val active: Boolean = false,
  /** 管家加了 no_debugging_features。 */
  val debuggingBlocked: Boolean = false,
  /** 加限制之前 USB 调试是开着的；撤限制时替它重新打开。 */
  val adbWasEnabled: Boolean = false,
  /** 管家为锁机关过锁屏；退出时只在屏幕策略不要求关锁屏时恢复。 */
  val keyguardDisabledByKiosk: Boolean = false,
  /** 写过受管配置的浏览器包名；退出或换浏览器时清掉它的配置。 */
  val browserConfiguredPackage: String? = null,
  /** 维护模式到期时刻（Unix 毫秒），0 表示不在维护模式。 */
  val maintenanceUntilMs: Long = 0,
  /** 凭应答码「解除」的时刻，0 表示没有解除。 */
  val suspendedAtMs: Long = 0,
  /** 解除那一刻本机缓存的策略版本；同步取到的版本与它不同才结束解除。-1 表示不知道（下一次成功同步就结束）。 */
  val suspendedPolicyVersion: Long = -1,
  /** 桌面页连续崩溃自救时的策略版本；同一版本不再锁，-1 表示没有自救过。 */
  val selfReleasedPolicyVersion: Long = -1,
  /** 管家最近一次清掉锁屏密码的时刻，0 表示没清过；之后 24 小时内随心跳报一条。 */
  val passwordClearedAtMs: Long = 0,
  val lastChangeAtMs: Long = 0,
  val lastChangeReason: String? = null,
  val detail: String? = null,
) {
  fun maintenanceActive(nowMs: Long): Boolean = maintenanceUntilMs > nowMs

  /**
   * 解除还在有效期内：从解除起最长 [SUSPEND_MAX_MS]。
   * 只看本机时钟，不用总部确认；到点之后的下一轮判定恢复锁机。
   */
  fun suspensionActive(nowMs: Long): Boolean = suspendedAtMs > 0 && nowMs < suspendedAtMs + SUSPEND_MAX_MS

  /** 把解除的两项一起清掉（到点或总部改了策略）。 */
  fun endSuspension(): KioskRuntime = copy(suspendedAtMs = 0, suspendedPolicyVersion = -1)

  /**
   * 一轮同步成功取到策略后调用：总部改动过策略（版本与解除时不同）才结束解除，下面按新策略恢复锁机。
   * 只认在解除之后才开始的那一轮同步，免得正在进行的一轮把刚解除的又锁回去；
   * 状态页「立即同步」取到的还是同一版策略，不会结束解除（12-06 联想实测：旧规则下解除 10 秒就被一轮同步锁回）。
   */
  fun endSuspensionIfPolicyChanged(policyVersion: Long, syncStartedAtMs: Long): KioskRuntime =
    if (suspendedAtMs in 1 until syncStartedAtMs && policyVersion != suspendedPolicyVersion) endSuspension() else this

  /** 状态变了才更新「最近一次变化」；同一状态反复确认不刷新时间，总部才看得出卡了多久。 */
  fun withState(state: KioskState, reason: String?, detail: String?, nowMs: Long): KioskRuntime =
    if (state == this.state) {
      copy(detail = detail)
    } else {
      copy(state = state, lastChangeAtMs = nowMs, lastChangeReason = reason, detail = detail)
    }

  fun toJson(): String = JSONObject()
    .put("state", state.name)
    .put("active", active)
    .put("debuggingBlocked", debuggingBlocked)
    .put("adbWasEnabled", adbWasEnabled)
    .put("keyguardDisabledByKiosk", keyguardDisabledByKiosk)
    .put("browserConfiguredPackage", browserConfiguredPackage ?: JSONObject.NULL)
    .put("maintenanceUntilMs", maintenanceUntilMs)
    .put("suspendedAtMs", suspendedAtMs)
    .put("suspendedPolicyVersion", suspendedPolicyVersion)
    .put("selfReleasedPolicyVersion", selfReleasedPolicyVersion)
    .put("passwordClearedAtMs", passwordClearedAtMs)
    .put("lastChangeAtMs", lastChangeAtMs)
    .put("lastChangeReason", lastChangeReason ?: JSONObject.NULL)
    .put("detail", detail ?: JSONObject.NULL)
    .toString()

  companion object {
    /** 应答码「解除锁机」最长多久（用户 12-06 定：最长 24 小时）。 */
    const val SUSPEND_MAX_MS = 24 * 60 * 60 * 1000L

    /**
     * 读不懂时按「什么都没做过」处理。这会让管家在已锁的平板上忘记要撤销什么，
     * 所以写入一律整份同步落盘，正常情况下不会读到半截。
     */
    fun fromJson(json: String?): KioskRuntime {
      if (json == null) return KioskRuntime()
      val item = try {
        JSONObject(json)
      } catch (error: JSONException) {
        return KioskRuntime()
      }
      fun text(key: String): String? = if (item.isNull(key)) null else item.optString(key).ifEmpty { null }
      return KioskRuntime(
        state = KioskState.entries.firstOrNull { it.name == item.optString("state") } ?: KioskState.OFF,
        active = item.optBoolean("active", false),
        debuggingBlocked = item.optBoolean("debuggingBlocked", false),
        adbWasEnabled = item.optBoolean("adbWasEnabled", false),
        keyguardDisabledByKiosk = item.optBoolean("keyguardDisabledByKiosk", false),
        browserConfiguredPackage = text("browserConfiguredPackage"),
        maintenanceUntilMs = item.optLong("maintenanceUntilMs", 0),
        suspendedAtMs = item.optLong("suspendedAtMs", 0),
        // 旧版本落的状态没有这一项：按「不知道」处理，下一次成功同步结束解除（与旧行为一致）。
        suspendedPolicyVersion = item.optLong("suspendedPolicyVersion", -1),
        selfReleasedPolicyVersion = item.optLong("selfReleasedPolicyVersion", -1),
        passwordClearedAtMs = item.optLong("passwordClearedAtMs", 0),
        lastChangeAtMs = item.optLong("lastChangeAtMs", 0),
        lastChangeReason = text("lastChangeReason"),
        detail = text("detail"),
      )
    }
  }
}

/** 判定这一轮要做什么。 */
enum class KioskAction {
  /** 锁上，或者已经锁着就把配置重新套一遍（名单、界面选项可能变了）。 */
  LOCK,
  /** 已经锁着的要按退出顺序解开；没锁的保持不锁。 */
  RELEASE,
  /** 不锁，但也不是「解开」：还没锁过（宽限期、前置检查不过）。 */
  STAY_OUT,
}

data class KioskDecision(val action: KioskAction, val state: KioskState, val reason: String?, val detail: String?)

/** 判定一轮锁机该做什么时需要的事实。全部由调用方从系统读好传进来，判定本身不碰安卓接口。 */
data class KioskFacts(
  val policy: KioskPolicy,
  val policyVersion: Long,
  val nowMs: Long,
  /** 连续几轮取策略都被总部拒绝（凭据失效 / 被吊销）。 */
  val unauthorized: Boolean,
  val isDeviceOwner: Boolean,
  val cashierInstalled: Boolean,
  /** 系统里已经有 no_safe_boot（安全模式下管家不运行，等于后门）。 */
  val safeBootBlocked: Boolean,
  /** 平板此刻有锁屏密码 / PIN。 */
  val deviceSecure: Boolean,
  /** 平板在丢失模式中（看本机状态 [LostRuntime.active]，不看缓存的策略）。 */
  val lostMode: Boolean = false,
)

/**
 * 每一轮算一次「应该是什么状态」。顺序就是优先级：越靠前的越能让平板解开。
 * 解开的路（被吊销、策略关掉、应答码、自救）一律排在「要锁」前面——宁可漏锁，不能锁死。
 */
object KioskDecider {
  /** 丢失期间没进锁机的原因（心跳 kiosk.detail）。这不是故障。 */
  const val LOST_MODE_DETAIL = "丢失模式中"
  /** 锁着、又在丢失模式中时的说明（心跳 kiosk.detail）：平时锁机会清掉锁屏密码，这时故意留着。 */
  const val LOST_MODE_PIN_DETAIL = "丢失模式中，保留锁屏 PIN"

  fun decide(facts: KioskFacts, runtime: KioskRuntime): KioskDecision {
    val policy = facts.policy
    if (facts.unauthorized) {
      return KioskDecision(KioskAction.RELEASE, KioskState.OFF, KioskChangeReason.UNAUTHORIZED, "总部连续拒绝本机凭据，已自动解除锁机")
    }
    if (!policy.enabled) return KioskDecision(KioskAction.RELEASE, KioskState.OFF, KioskChangeReason.POLICY, null)
    // 应答码解除：24 小时内一直解开；到点后往下走，照策略重新锁（已经撤干净了，按「没锁过」过前置检查）。
    if (runtime.suspensionActive(facts.nowMs)) {
      return KioskDecision(KioskAction.RELEASE, KioskState.SUSPENDED, KioskChangeReason.UNLOCK_CODE, null)
    }
    if (runtime.selfReleasedPolicyVersion >= 0 && runtime.selfReleasedPolicyVersion == facts.policyVersion) {
      return KioskDecision(KioskAction.RELEASE, KioskState.SELF_RELEASED, KioskChangeReason.SELF_RELEASE, "桌面页连续崩溃，管家已自动解除锁机；策略版本变化后再试")
    }
    // 已经锁着的不再过前置检查：比如锁着时收银 App 被卸了，停在桌面页、其余入口照样能用，比解开好。
    if (runtime.active) {
      val state = if (runtime.maintenanceActive(facts.nowMs)) KioskState.MAINTENANCE else KioskState.LOCKED
      return KioskDecision(KioskAction.LOCK, state, KioskChangeReason.POLICY, null)
    }
    if (facts.nowMs < policy.notBeforeMs) {
      return KioskDecision(KioskAction.STAY_OUT, KioskState.GRACE, KioskChangeReason.POLICY, null)
    }
    val blocked = when {
      // 丢失期间不新进锁机：锁屏上有丢失模式的 PIN，安卓不建议在锁屏状态下进锁定任务。排在最前，
      // 免得总部看到的是「设了锁屏密码，先清掉再锁」。解除之后的下一轮照策略锁上。
      facts.lostMode -> LOST_MODE_DETAIL
      !facts.isDeviceOwner -> "管家不是设备所有者"
      !facts.cashierInstalled -> "收银 App 还没装上"
      !facts.safeBootBlocked -> "no_safe_boot 没有套用（安全模式下管家不运行）"
      // 官方提醒不要在锁屏状态下进入锁定任务；有密码时也关不掉锁屏。
      facts.deviceSecure -> "平板设了锁屏密码，先清掉再锁"
      else -> null
    }
    if (blocked != null) return KioskDecision(KioskAction.STAY_OUT, KioskState.BLOCKED, KioskChangeReason.POLICY, blocked)
    return KioskDecision(KioskAction.LOCK, KioskState.LOCKED, KioskChangeReason.POLICY, null)
  }
}

/**
 * 桌面页崩溃自救：最近 5 分钟崩了 3 次就在显示任何界面之前解除锁机。
 * 桌面页是默认主屏，它起不来系统会反复重启它，平板就废了。
 */
object CrashLoopGuard {
  const val WINDOW_MS = 5 * 60 * 1000L
  const val THRESHOLD = 3
  private const val KEEP = 10
  /** 到了解除门槛之后再容几次安静退出（给解除留重试的余地）。 */
  private const val QUIET_EXIT_EXTRA = 2

  fun record(history: List<Long>, nowMs: Long): List<Long> = (recent(history, nowMs) + nowMs).takeLast(KEEP)

  fun shouldRelease(history: List<Long>, nowMs: Long): Boolean = recent(history, nowMs).size >= THRESHOLD

  /**
   * 这一次崩溃（已经记进 [history]）还能不能安静退出。
   * 正常情况下第 3 次之后进程再起来就解除锁机了，安静退出不会超过 3 次；
   * 解除本身也失败、一直在崩时，超过上限就交还系统的崩溃处理——系统发现进程连着崩会停止拉起它，不会无限循环。
   */
  fun allowQuietExit(history: List<Long>, nowMs: Long): Boolean = recent(history, nowMs).size <= THRESHOLD + QUIET_EXIT_EXTRA

  private fun recent(history: List<Long>, nowMs: Long): List<Long> = history.filter { it in (nowMs - WINDOW_MS)..nowMs }

  fun toJson(history: List<Long>): String = JSONArray(history).toString()

  fun fromJson(json: String?): List<Long> {
    if (json == null) return emptyList()
    return try {
      val array = JSONArray(json)
      (0 until array.length()).mapNotNull { index -> array.optLong(index, -1).takeIf { it > 0 } }
    } catch (error: JSONException) {
      emptyList()
    }
  }
}

/** 心跳里的 `kiosk` 一节。 */
data class KioskStatus(
  /** 策略此刻要不要锁。 */
  val desired: Boolean,
  val state: KioskState,
  /** 系统自己报的锁定任务状态：NONE / LOCKED / PINNED。与 state 对不上时以它为准排查。 */
  val lockTaskMode: String,
  /** 系统默认主屏此刻是不是管家的桌面页。 */
  val homeIsAgent: Boolean,
  val settingsAccess: SettingsAccess?,
  /** 此刻真正写进系统的锁定任务名单。 */
  val packages: List<String>,
  /** OFF / READY / MISSING / BLOCKED。 */
  val browser: String,
  val screenLockSet: Boolean,
  /** 公司版 RustDesk 的无障碍服务此刻是否开着；没装时为 null。 */
  val rustdeskAccessibilityOn: Boolean?,
  val debuggingBlocked: Boolean,
  val maintenanceUntilMs: Long,
  val lastChangeAtMs: Long,
  val lastChangeReason: String?,
  val detail: String?,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("desired", desired)
    .put("state", state.name)
    .put("lockTaskMode", lockTaskMode)
    .put("homeIsAgent", homeIsAgent)
    .put("settingsAccess", settingsAccess?.wire ?: JSONObject.NULL)
    .put("packages", JSONArray(packages))
    .put("browser", browser)
    .put("screenLockSet", screenLockSet)
    .put("rustdeskAccessibilityOn", rustdeskAccessibilityOn ?: JSONObject.NULL)
    .put("debuggingBlocked", debuggingBlocked)
    .put("maintenanceUntilMs", maintenanceUntilMs)
    .put(
      "lastChange",
      JSONObject().put("atMs", lastChangeAtMs).put("reason", lastChangeReason ?: JSONObject.NULL),
    )
    .put("detail", detail ?: JSONObject.NULL)
}

/** 浏览器在名单里的情况，取值写进心跳。 */
object KioskBrowserState {
  /** 策略没要浏览器。 */
  const val OFF = "OFF"
  /** 在名单里，受管配置已写入。 */
  const val READY = "READY"
  /** 没装或被停用，桌面页不显示入口。 */
  const val MISSING = "MISSING"
  /** 要限制网站但限制没写成功，所以没放。 */
  const val BLOCKED = "BLOCKED"
}
