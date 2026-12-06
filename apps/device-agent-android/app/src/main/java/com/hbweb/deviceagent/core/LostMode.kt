package com.hbweb.deviceagent.core

import org.json.JSONException
import org.json.JSONObject

/*
 * 丢失模式里不碰安卓接口的部分：策略解析与脱敏、本机状态、进入 / 解除的步骤、心跳一节。
 * 高频定位的队列与上传在 core/LostLocations.kt。
 * 方案见 docs/plans/2026-12-06-android-device-agent-lost-mode.md；字段名与主后台共用，不能改。
 */

// ---------------------------------------------------------------- 策略

/** 策略里 `lostMode.active=true` 时的内容。 */
data class LostModePolicy(
  val caseId: Long,
  /** 总部改一次留言或电话就加一。 */
  val rev: Long,
  val message: String,
  val phone: String,
  /** 要设的锁屏 PIN。只在平板确认之前的策略里带；缓存的策略里已经抹掉（见 [redact]），为 null 时不动密码。 */
  val pin: String?,
  /** 「员工未归还」只锁屏和留言、不高频定位，总部用这一项明确说；不是明确的 true 就不定位。 */
  val trackLocation: Boolean,
  val intervals: LostIntervals = LostIntervals(),
  /** 丢失全屏页的大标题，总部在后台设置；为空用默认的（见 [LostNoticeText]）。 */
  val titleEn: String = "",
  val titleZh: String = "",
) {
  /** PIN 不进日志、不进异常信息：data class 默认的 toString 会把它带出来。 */
  override fun toString(): String = "LostModePolicy(caseId=$caseId, rev=$rev, pin=${if (pin == null) "无" else "***"}, trackLocation=$trackLocation)"

  companion object {
    /**
     * 抹掉 `lostMode.pin` 再缓存：缓存的策略是明文，PIN 只在内存里用一次。
     * `lostMode` 不是对象时（读不懂，说不准里面有什么）整节去掉，之后按「缺这一节」处理，同样是维持现状。
     */
    fun redact(policyBody: String): String {
      val root = try {
        JSONObject(policyBody)
      } catch (error: JSONException) {
        // 走到这里的正文都已经解析成功过；万一不是，也不能把原文落盘。
        return "{}"
      }
      if (!root.has("lostMode")) return policyBody
      val item = root.optJSONObject("lostMode")
      if (item == null) root.remove("lostMode") else item.remove("pin")
      return root.toString()
    }
  }
}

/** 高频定位的节奏，随策略下发（主后台改常量就行，不用出包）。 */
data class LostIntervals(
  val normalSeconds: Int = DEFAULT_SECONDS,
  val lowBatterySeconds: Int = DEFAULT_LOW_BATTERY_SECONDS,
  val lowBatteryPercent: Int = DEFAULT_LOW_BATTERY_PERCENT,
) {
  /**
   * 下一次隔多久：电量低于 [lowBatteryPercent] 且没插电时用 [lowBatterySeconds]。
   * 电量或插没插电读不到时按正常节奏——宁可多耗电，不能漏了轨迹。
   */
  fun secondsFor(batteryPercent: Int?, pluggedIn: Boolean?): Int =
    if (batteryPercent != null && batteryPercent < lowBatteryPercent && pluggedIn == false) lowBatterySeconds else normalSeconds

  companion object {
    const val DEFAULT_SECONDS = 120
    const val DEFAULT_LOW_BATTERY_SECONDS = 600
    const val DEFAULT_LOW_BATTERY_PERCENT = 20
    /** 间隔只认 30 秒到 1 小时：更密平板几小时就没电，更疏等于没在找。 */
    val SECONDS_RANGE = 30..3600
    val PERCENT_RANGE = 0..100
  }
}

/** 策略里的 `lostMode` 这一轮要管家做什么。 */
sealed interface LostDirective {
  /** 缺这一节或读不懂：维持现状。一份写坏的策略不能把丢失的平板放开，也不能把好好的平板锁上。 */
  data class Keep(val problem: String) : LostDirective
  /** 明确的 `active=false`：不在丢失中，在案的要解除。 */
  data object Release : LostDirective
  data class Active(val policy: LostModePolicy) : LostDirective
}

internal object LostModePolicyParser {
  fun parse(root: JSONObject): LostDirective {
    if (root.isNull("lostMode")) return LostDirective.Keep("lostMode：策略里没有这一节，维持现状")
    val item = root.optJSONObject("lostMode") ?: return LostDirective.Keep("lostMode：格式不对，维持现状")
    // 两个方向都只认明确的布尔值：字符串 "false"、数字 0 既不算解除，也不算丢失。
    return when (item.opt("active")) {
      false -> LostDirective.Release
      true -> {
        val caseId = wholeNumber(item.opt("caseId"))
        if (caseId == null || caseId <= 0) {
          LostDirective.Keep("lostMode：caseId 不是正整数，维持现状")
        } else {
          LostDirective.Active(active(item, caseId))
        }
      }
      else -> LostDirective.Keep("lostMode：active 不是布尔值，维持现状")
    }
  }

  private fun active(item: JSONObject, caseId: Long) = LostModePolicy(
    caseId = caseId,
    rev = wholeNumber(item.opt("rev"))?.coerceAtLeast(0) ?: 0,
    message = (item.opt("message") as? String)?.trim().orEmpty(),
    phone = (item.opt("phone") as? String)?.trim().orEmpty(),
    // 带了却不是字符串（例如写成数字，开头的 0 会丢）：按无效的 PIN 处理，心跳里报 ILLEGAL_ARGUMENT，不能当没带。
    pin = if (item.isNull("pin")) null else item.opt("pin") as? String ?: "",
    trackLocation = item.opt("trackLocation") == true,
    intervals = LostIntervals(
      normalSeconds = within(item, "locationIntervalSeconds", LostIntervals.SECONDS_RANGE, LostIntervals.DEFAULT_SECONDS),
      lowBatterySeconds = within(item, "lowBatteryIntervalSeconds", LostIntervals.SECONDS_RANGE, LostIntervals.DEFAULT_LOW_BATTERY_SECONDS),
      lowBatteryPercent = within(item, "lowBatteryPercent", LostIntervals.PERCENT_RANGE, LostIntervals.DEFAULT_LOW_BATTERY_PERCENT),
    ),
    titleEn = (item.opt("titleEn") as? String)?.trim().orEmpty(),
    titleZh = (item.opt("titleZh") as? String)?.trim().orEmpty(),
  )

  private fun within(item: JSONObject, key: String, range: IntRange, fallback: Int): Int =
    wholeNumber(item.opt(key))?.takeIf { it in range.first.toLong()..range.last.toLong() }?.toInt() ?: fallback

  /** 只认 JSON 整数；字符串、小数都当读不懂。 */
  private fun wholeNumber(raw: Any?): Long? = when (raw) {
    is Int -> raw.toLong()
    is Long -> raw
    else -> null
  }
}

/** 丢失模式的固定规则。 */
object LostModeRules {
  /** PIN 只认 4–16 位数字（安卓锁屏 PIN 的范围）。空串尤其不能放过：凭令牌设空密码等于把锁屏清掉。 */
  private val PIN = Regex("^[0-9]{4,16}$")

  fun isPin(value: String): Boolean = PIN.matches(value)

  /** 设不上 PIN 的原因里「PIN 本身不对」用的取值，与 LockScreenReset 的其它取值同一套。 */
  const val ERROR_ILLEGAL_ARGUMENT = "ILLEGAL_ARGUMENT"
}

// ---------------------------------------------------------------- 本机状态

/**
 * 丢失模式在本机的状态，整份落盘（设备加密存储，重启后还没解锁也能读）。**里面永远没有 PIN。**
 * 锁机、基线只看这里、不看缓存的策略：断网取不到策略时判断照样可靠。
 */
data class LostRuntime(
  /** 在案的案件号；null = 不在丢失中。 */
  val caseId: Long? = null,
  /** 已经处理过的策略 `rev`。处理完才记，和 [caseId] 一起组成唤醒通道的 [lostRev]。 */
  val rev: Long = 0,
  val message: String = "",
  val phone: String = "",
  val titleEn: String = "",
  val titleZh: String = "",
  /**
   * 这个案件会不会定位，决定给拿着平板的人看哪套文字（要不要告知「可能正在定位和拍照」）。
   * 和 [trackLocation] 分开：定位服务先停了，告知也不能跟着没了。
   */
  val mayTrack: Boolean = false,
  /**
   * 平板上这个 PIN 是管家为哪个案件设的；null = 管家没设过。
   * 记案件号而不是布尔值：总部直接从 A 案换到 B 案、B 的 PIN 又没设上时，平板上还是 A 的 PIN，
   * 既不能让锁机把它清掉，也不能报成「B 的 PIN 已设上」。
   */
  val pinCaseId: Long? = null,
  /** 正在设 PIN。先落盘再调系统接口：主线程上的锁机桌面页可能在「已设上、还没记下」那一瞬间把 PIN 清掉。 */
  val pinPending: Boolean = false,
  val pinSetAtMs: Long = 0,
  /** 最近一次设 PIN（或解除时清 PIN）失败的原因；没失败为 null。 */
  val pinError: String? = null,
  val lockInfoSet: Boolean = false,
  /** 为本案调过 lockNow 的时刻；0 = 还没锁过。 */
  val lockedAtMs: Long = 0,
  val trackLocation: Boolean = false,
  val intervals: LostIntervals = LostIntervals(),
  /** 总部已经说了解除，但 PIN 还没清掉：留着 [caseId] 和 PIN 记录，每轮再试。 */
  val releasing: Boolean = false,
  /** 最近解除的案件；心跳据此让主后台结案。进入新案件时清掉。 */
  val releasedCaseId: Long? = null,
  /** 解除时 PIN 清掉了没有：true 已清（或从没设过），false 清失败还在重试，null 没解除过。 */
  val pinCleared: Boolean? = null,
) {
  val active: Boolean get() = caseId != null
  val pinSetByAgent: Boolean get() = pinCaseId != null

  /** 平板上的锁屏 PIN 归丢失模式管：锁机不能清它，也别去关锁屏。 */
  val holdsPin: Boolean get() = active && (pinSetByAgent || pinPending)

  /** 本案的 PIN 已经设上。 */
  val pinApplied: Boolean get() = active && pinCaseId == caseId

  /** 现在该不该高频定位。 */
  val tracking: Boolean get() = active && trackLocation && !releasing

  /** 唤醒通道带给主后台的「本机已处理到哪个案件、哪一版」；主后台发现不一致就让平板立刻同步。 */
  val lostRev: String get() = if (caseId == null) "0.0" else "$caseId.$rev"

  /**
   * 锁屏密码刚被总部的 `reset_lock_password` 清掉（总部点「已找回」时会顺带下一条）。PIN 已经不在了，
   * 记录跟着改，后面解除时就不会再去清一次、或者误报清失败。之前那次锁屏也作废：同一个案件里又要设 PIN 时得重新锁。
   */
  fun passwordCleared(): LostRuntime =
    if (!active) this else copy(pinCaseId = null, pinPending = false, pinSetAtMs = 0, pinError = null, lockedAtMs = 0)

  fun toJson(): String = JSONObject()
    .put("caseId", caseId ?: JSONObject.NULL)
    .put("rev", rev)
    .put("message", message)
    .put("phone", phone)
    .put("titleEn", titleEn)
    .put("titleZh", titleZh)
    .put("mayTrack", mayTrack)
    .put("pinCaseId", pinCaseId ?: JSONObject.NULL)
    .put("pinPending", pinPending)
    .put("pinSetAtMs", pinSetAtMs)
    .put("pinError", pinError ?: JSONObject.NULL)
    .put("lockInfoSet", lockInfoSet)
    .put("lockedAtMs", lockedAtMs)
    .put("trackLocation", trackLocation)
    .put("intervalSeconds", intervals.normalSeconds)
    .put("lowBatteryIntervalSeconds", intervals.lowBatterySeconds)
    .put("lowBatteryPercent", intervals.lowBatteryPercent)
    .put("releasing", releasing)
    .put("releasedCaseId", releasedCaseId ?: JSONObject.NULL)
    .put("pinCleared", pinCleared ?: JSONObject.NULL)
    .toString()

  companion object {
    /** 读不懂按「不在丢失中」处理；还在案的话，下一轮同步照策略重新走一遍（每一步都可以重复做）。 */
    fun fromJson(json: String?): LostRuntime {
      if (json == null) return LostRuntime()
      val item = try {
        JSONObject(json)
      } catch (error: JSONException) {
        return LostRuntime()
      }
      fun id(key: String): Long? = if (item.isNull(key)) null else item.optLong(key, 0).takeIf { it > 0 }
      return LostRuntime(
        caseId = id("caseId"),
        rev = item.optLong("rev", 0),
        message = item.optString("message"),
        phone = item.optString("phone"),
        titleEn = item.optString("titleEn"),
        titleZh = item.optString("titleZh"),
        mayTrack = item.optBoolean("mayTrack", false),
        pinCaseId = id("pinCaseId"),
        pinPending = item.optBoolean("pinPending", false),
        pinSetAtMs = item.optLong("pinSetAtMs", 0),
        pinError = if (item.isNull("pinError")) null else item.optString("pinError").ifEmpty { null },
        lockInfoSet = item.optBoolean("lockInfoSet", false),
        lockedAtMs = item.optLong("lockedAtMs", 0),
        trackLocation = item.optBoolean("trackLocation", false),
        intervals = LostIntervals(
          normalSeconds = item.optInt("intervalSeconds", LostIntervals.DEFAULT_SECONDS),
          lowBatterySeconds = item.optInt("lowBatteryIntervalSeconds", LostIntervals.DEFAULT_LOW_BATTERY_SECONDS),
          lowBatteryPercent = item.optInt("lowBatteryPercent", LostIntervals.DEFAULT_LOW_BATTERY_PERCENT),
        ),
        releasing = item.optBoolean("releasing", false),
        releasedCaseId = id("releasedCaseId"),
        pinCleared = if (item.isNull("pinCleared")) null else item.optBoolean("pinCleared", false),
      )
    }
  }
}

// ---------------------------------------------------------------- 进入与解除

/** 落盘的状态。同步线程与定位服务的线程都会改，所以只提供「读—改—写」一步完成的 [update]。 */
interface LostRuntimeStore {
  fun load(): LostRuntime
  fun update(transform: (LostRuntime) -> LostRuntime): LostRuntime
}

/** 丢失模式要对平板做的动作。实现都在安卓层，这里只管顺序；测试用假的平板。 */
interface LostDevice {
  /** 平板此刻有锁屏密码 / PIN。 */
  fun isDeviceSecure(): Boolean
  /** @return 失败原因；成功为 null。 */
  fun setPin(pin: String): String?
  /** @return 失败原因；成功为 null。 */
  fun clearPin(): String?
  /** 设锁屏留言，null 为清掉。@return 成功。 */
  fun setLockScreenInfo(text: String?): Boolean
  /** 锁机开着时，按此刻落盘的状态重写锁定任务功能（丢失期间加「出锁屏」，解除后去掉）。 */
  fun refreshLockTask()
  /** 按此刻落盘的状态启动或停掉高频定位。 */
  fun syncTracking()
  /** 立即锁屏。@return 成功。 */
  fun lockNow(): Boolean
}

/**
 * 一轮核对的结果。
 * @param changed 本机状态变了（进入、改留言、解除）：这一轮要尽快把心跳发出去。
 * @param released 这一轮刚解除。
 */
data class LostReconcileResult(val runtime: LostRuntime, val changed: Boolean, val released: Boolean, val problems: List<String>)

/**
 * 每轮同步核对一次丢失模式，幂等：做过的不重做，没做成的再试。解锁前后都跑；新取的策略和缓存的策略走同一套
 * （缓存里没有 PIN，自然不会重设密码）。
 */
class LostModeReconciler(
  private val store: LostRuntimeStore,
  private val device: LostDevice,
  private val nowMs: () -> Long,
) {
  /** @param fresh 策略是这一轮刚取到的（不是缓存）。 */
  fun reconcile(directive: LostDirective, fresh: Boolean): LostReconcileResult {
    val before = store.load()
    val problems = mutableListOf<String>()
    when (directive) {
      is LostDirective.Keep -> {
        problems += directive.problem
        // 维持现状：没做完的接着做（留言没设上、还没锁过、PIN 还没清掉），不进也不出。
        if (before.releasing) release(problems) else if (before.active) enforce(pin = null, problems)
      }
      LostDirective.Release -> if (before.active) release(problems) else clearLeftoverInfo(before)
      is LostDirective.Active -> {
        adopt(directive.policy, fresh)
        enforce(directive.policy.pin, problems)
        // 走完一遍才记 rev：中途进程没了，下次带着旧的 lostRev 去等，主后台会马上再叫一次同步。
        // 留言没设上也记（lockInfoSet=false，之后每轮重试），不然 lostRev 一直对不上，唤醒通道会不停地叫醒平板。
        store.update { if (it.caseId == directive.policy.caseId) it.copy(rev = directive.policy.rev) else it }
      }
    }
    val after = store.load()
    return LostReconcileResult(after, changed = after != before, released = before.active && !after.active, problems = problems)
  }

  /** 先把案件落盘，再做动作：后面哪一步失败、进程被杀，锁机都不会去清 PIN。 */
  private fun adopt(policy: LostModePolicy, fresh: Boolean) {
    store.update { current ->
      if (current.caseId != policy.caseId) {
        // 新案件（包括总部直接从 A 案换到 B 案）：PIN 归属照旧留着（平板上可能还是 A 的 PIN），其余从头来。
        LostRuntime(
          caseId = policy.caseId,
          message = policy.message,
          phone = policy.phone,
          titleEn = policy.titleEn,
          titleZh = policy.titleZh,
          mayTrack = policy.trackLocation,
          pinCaseId = current.pinCaseId,
          pinPending = current.pinPending,
          pinSetAtMs = current.pinSetAtMs,
          trackLocation = policy.trackLocation,
          intervals = policy.intervals,
        )
      } else {
        current.copy(
          message = policy.message,
          phone = policy.phone,
          titleEn = policy.titleEn,
          titleZh = policy.titleZh,
          mayTrack = policy.trackLocation,
          // 总部改了留言或电话（或者改了会不会定位）：重设一次，不重锁、不重设 PIN。
          lockInfoSet = current.lockInfoSet && current.message == policy.message && current.phone == policy.phone &&
            current.mayTrack == policy.trackLocation && current.rev == policy.rev,
          // 要不要定位只听新取的策略：上传接口已经说案件结了、服务停了的，不能被缓存的旧策略又叫起来。
          trackLocation = if (fresh) policy.trackLocation else current.trackLocation,
          intervals = policy.intervals,
          releasing = false,
          pinCleared = null,
        )
      }
    }
  }

  /** 在案时该有的样子：PIN → 留言 → 锁机里允许出锁屏 → 定位 → 锁屏。 */
  private fun enforce(pin: String?, problems: MutableList<String>) {
    var runtime = store.load()
    val caseId = runtime.caseId ?: return
    if (pin != null && !runtime.pinApplied) {
      val failure = if (LostModeRules.isPin(pin)) {
        store.update { it.copy(pinPending = true) }
        device.setPin(pin)
      } else {
        LostModeRules.ERROR_ILLEGAL_ARGUMENT
      }
      runtime = store.update {
        if (failure == null) {
          it.copy(pinCaseId = caseId, pinPending = false, pinSetAtMs = nowMs(), pinError = null)
        } else {
          it.copy(pinPending = false, pinError = failure)
        }
      }
      if (failure != null) problems += "丢失模式：锁屏 PIN 没设上（$failure）"
    }
    if (!runtime.lockInfoSet) {
      val done = device.setLockScreenInfo(LostNoticeText.lockScreen(runtime.message, runtime.phone, runtime.mayTrack))
      runtime = store.update { it.copy(lockInfoSet = done) }
      if (!done) problems += "丢失模式：锁屏留言没设上"
    }
    device.refreshLockTask()
    device.syncTracking()
    // 只有平板真有密码才锁、才记：没有密码时 lockNow 只是熄屏。每个案件只锁一次，
    // 门店凭 PIN 解锁之后不再反复锁（屏幕超时会自然锁上）。
    if (runtime.lockedAtMs == 0L && device.isDeviceSecure()) {
      if (device.lockNow()) store.update { it.copy(lockedAtMs = nowMs()) } else problems += "丢失模式：锁屏失败"
    }
  }

  /**
   * 解除。先停定位、清留言，再清 PIN；PIN 清不掉就留着案件号与 PIN 记录（锁机不会去碰它、锁屏照样出得来），下一轮再试。
   */
  private fun release(problems: MutableList<String>) {
    var runtime = store.update { it.copy(trackLocation = false, releasing = true) }
    device.syncTracking()
    if (runtime.lockInfoSet) {
      val cleared = device.setLockScreenInfo(null)
      runtime = store.update { it.copy(lockInfoSet = !cleared) }
      if (!cleared) problems += "丢失模式：锁屏留言没清掉"
    }
    // 管家没设过 PIN，或者平板上已经没有密码（总部的清密码指令先到、或有人自己去掉了），都不用清。
    // 平板本来就有的、不是管家设的密码不动。
    if (runtime.holdsPin && device.isDeviceSecure()) {
      val failure = device.clearPin()
      if (failure != null) {
        store.update { it.copy(pinError = failure, pinCleared = false) }
        problems += "丢失模式：解除时锁屏 PIN 没清掉（$failure），下一轮再试"
        return
      }
    }
    // 留言没清掉的话把这件事留下，之后每轮再试（见 clearLeftoverInfo），不拖着结案。
    store.update { LostRuntime(lockInfoSet = it.lockInfoSet, releasedCaseId = it.caseId, pinCleared = true) }
    device.refreshLockTask()
  }

  /** 已经不在丢失中、但上次的锁屏留言没清掉：再清一次。 */
  private fun clearLeftoverInfo(runtime: LostRuntime) {
    if (runtime.lockInfoSet && device.setLockScreenInfo(null)) store.update { it.copy(lockInfoSet = false) }
  }
}

// ---------------------------------------------------------------- 心跳

/** 心跳 `lostMode.service`：高频定位服务现在怎么样。 */
enum class LostServiceState {
  RUNNING,
  NOT_STARTED,
  NO_PERMISSION,
  LOCATION_OFF,
  FGS_NOT_ALLOWED,
  /** 这个案件不定位（员工未归还，或案件已经结了），本来就不该起。 */
  DISABLED,
  ;

  companion object {
    /** 没在跑时给出最靠前的原因。没解锁时服务起不来（不支持解锁前运行），报 NOT_STARTED。 */
    fun of(
      tracking: Boolean,
      userUnlocked: Boolean,
      hasPermission: Boolean,
      locationEnabled: Boolean,
      running: Boolean,
      startFailed: Boolean,
    ): LostServiceState = when {
      !tracking -> DISABLED
      !userUnlocked -> NOT_STARTED
      !hasPermission -> NO_PERMISSION
      !locationEnabled -> LOCATION_OFF
      running -> RUNNING
      startFailed -> FGS_NOT_ALLOWED
      else -> NOT_STARTED
    }
  }
}

/** 心跳顶层的 `lostMode` 一节。支持丢失模式的管家每次都带，主后台据此判断这台能不能标记丢失。里面永远没有 PIN。 */
data class LostModeStatus(
  val runtime: LostRuntime,
  val userUnlocked: Boolean,
  /** 锁定任务功能里此刻有没有「出锁屏」，从系统现读；没在锁机（不适用）为 null。 */
  val keyguardInLockTask: Boolean? = null,
  val service: LostServiceState = LostServiceState.DISABLED,
  /** 高频定位此刻的间隔（秒）；这个案件不定位时为 null。 */
  val intervalSeconds: Int? = null,
  val queued: Int = 0,
  val oldestQueuedAtMs: Long? = null,
  /** 本案最近一次取到新位置的时刻。 */
  val lastFixAtMs: Long? = null,
) {
  fun toJson(): JSONObject {
    val json = JSONObject()
      .put("state", if (runtime.active) "ACTIVE" else "NONE")
      .put("userUnlocked", userUnlocked)
      .put("releasedCaseId", runtime.releasedCaseId ?: JSONObject.NULL)
      .put("pinCleared", runtime.pinCleared ?: JSONObject.NULL)
    if (!runtime.active) return json
    return json
      .put("caseId", runtime.caseId)
      .put("rev", runtime.rev)
      .put("pinApplied", runtime.pinApplied)
      .put("pinError", runtime.pinError ?: JSONObject.NULL)
      .put("lockInfoApplied", runtime.lockInfoSet)
      .put("keyguardInLockTask", keyguardInLockTask ?: JSONObject.NULL)
      .put("lockedAtMs", runtime.lockedAtMs.takeIf { it > 0 } ?: JSONObject.NULL)
      .put("service", service.name)
      .put("intervalSeconds", intervalSeconds ?: JSONObject.NULL)
      .put("queued", queued)
      .put("oldestQueuedAtMs", oldestQueuedAtMs ?: JSONObject.NULL)
      .put("lastFixAtMs", lastFixAtMs ?: JSONObject.NULL)
  }
}
