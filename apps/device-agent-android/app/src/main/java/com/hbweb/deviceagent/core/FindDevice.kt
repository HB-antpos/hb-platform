package com.hbweb.deviceagent.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin

/*
 * 查找设备（第 1 期：定位上报、远程响铃、唤醒通道）里不碰安卓接口的部分。
 * 方案见 docs/plans/2026-12-06-android-device-agent-locate-ring.md；字段名与主后台、Web 共用，不能改。
 */

/**
 * 策略里的 `findDevice` 一节（服务端已按门店范围算好，每份策略都带）。
 * 旧策略里没有这一节、或者读不懂时一律按不启用处理：不授定位权限、不常驻唤醒通道。
 * [photo] 是远程拍照子开关（见 core/Photo.kt），它的 enabled 已经和 [enabled] 取过「且」。
 */
data class FindDevicePolicy(val enabled: Boolean, val photo: PhotoPolicy = PhotoPolicy.OFF) {
  /** 远程拍照这一轮是否开着（查找设备开 且 拍照子开关开）。 */
  val photoEnabled: Boolean get() = enabled && photo.enabled

  companion object {
    val OFF = FindDevicePolicy(enabled = false)
  }
}

internal object FindDevicePolicyParser {
  fun parse(root: JSONObject, problems: MutableList<String>): FindDevicePolicy {
    if (root.isNull("findDevice")) return FindDevicePolicy.OFF
    val item = root.optJSONObject("findDevice")
    if (item == null) {
      problems += "findDevice：格式不对，已按不启用处理"
      return FindDevicePolicy.OFF
    }
    // 与 kiosk 一样只认明确的 true：字符串 "true"、数字 1 都不算。
    val enabled = item.opt("enabled") == true
    return FindDevicePolicy(enabled = enabled, photo = PhotoPolicyParser.parse(item, enabled, problems))
  }
}

/** 查找设备相关的固定规则。 */
object FindDeviceRules {
  /** 不让店员在设置里关定位。锁机整包放行了系统设置，所以这条限制必须由管家加。 */
  const val LOCATION_RESTRICTION = "no_config_location"

  /**
   * 通用限制项对账时要撤销哪些：管家加过、策略不再要求的。
   * 查找设备开着时 [LOCATION_RESTRICTION] 不能被这里撤掉——它不在 restrictions 里，但查找设备需要它；
   * 远程拍照开着时 [PhotoRules.CAMERA_TOGGLE_RESTRICTION] 同理。
   */
  fun restrictionsToClear(
    applied: Set<String>,
    desired: Set<String>,
    findDeviceEnabled: Boolean,
    photoEnabled: Boolean = false,
  ): Set<String> {
    var clear = applied - desired
    if (findDeviceEnabled) clear = clear - LOCATION_RESTRICTION
    if (photoEnabled) clear = clear - PhotoRules.CAMERA_TOGGLE_RESTRICTION
    return clear
  }
}

// ---------------------------------------------------------------- 定位

/** 取位置的原因。心跳 `location.reason` 只有前两种；`lost` 是丢失模式的高频定位，走单独的补传接口。 */
object LocationReason {
  const val PERIODIC = "periodic"
  const val LOCATE = "locate"
  const val LOST = "lost"
}

/** 拿不到位置的原因，写进心跳 `location.error` 和 `locate` 指令的 detail。 */
enum class LocationError { PERMISSION_DENIED, LOCATION_OFF, NO_FIX }

/** 一次定位结果。只由 [LocationFix.of] 造出来，保证坐标合法。 */
data class LocationFix(
  val latitude: Double,
  val longitude: Double,
  /** 系统给的精度半径（米）；系统没给为 null。 */
  val accuracyMeters: Double?,
  /** 系统提供者名（fused / network / gps / …），最长 [MAX_PROVIDER_LENGTH] 字符。 */
  val provider: String,
  /** 系统记下的定位时刻（Unix 毫秒）。 */
  val capturedAtMs: Long,
) {
  companion object {
    const val MAX_PROVIDER_LENGTH = 20

    /** 坐标不合法（非有限数、越界）时返回 null，当没拿到；精度不合法时只丢精度。时刻不合法时用 [fallbackAtMs]。 */
    fun of(
      latitude: Double,
      longitude: Double,
      accuracyMeters: Double?,
      provider: String?,
      capturedAtMs: Long,
      fallbackAtMs: Long,
    ): LocationFix? {
      if (!latitude.isFinite() || !longitude.isFinite()) return null
      if (latitude !in -90.0..90.0 || longitude !in -180.0..180.0) return null
      return LocationFix(
        latitude = latitude,
        longitude = longitude,
        accuracyMeters = accuracyMeters?.takeIf { it.isFinite() && it >= 0 },
        provider = provider?.trim().orEmpty().ifEmpty { "unknown" }.take(MAX_PROVIDER_LENGTH),
        capturedAtMs = if (capturedAtMs > 0) capturedAtMs else fallbackAtMs,
      )
    }
  }
}

/** 当前连着的 Wi-Fi。两项都读不到时整节为 null（见 [normalize]）。 */
data class WifiSnapshot(val ssid: String?, val bssid: String?) {
  companion object {
    /** 安卓读不到名称（没有定位权限、定位关着、没连 Wi-Fi）时给的占位值。 */
    private const val UNKNOWN_SSID = "<unknown ssid>"
    /** 安卓读不到 BSSID 时给的占位值。 */
    private const val PLACEHOLDER_BSSID = "02:00:00:00:00:00"
    private val BSSID = Regex("^[0-9a-f]{2}(:[0-9a-f]{2}){5}$")
    /** SSID 最多 32 字节；不是 UTF-8 的会被安卓显示成十六进制，最长 64 个字符。 */
    private const val MAX_SSID_LENGTH = 64

    /**
     * 按约定规整：SSID 去掉安卓加的引号，`<unknown ssid>` 当成 null；BSSID 小写，
     * 形状不是 aa:bb:cc:dd:ee:ff 的、以及占位值 02:00:00:00:00:00 当成 null。两项都没有就整节为 null。
     */
    fun normalize(rawSsid: String?, rawBssid: String?): WifiSnapshot? {
      var ssid = rawSsid?.trim()
      if (ssid != null && ssid.length >= 2 && ssid.startsWith('"') && ssid.endsWith('"')) {
        ssid = ssid.substring(1, ssid.length - 1)
      }
      ssid = ssid?.takeIf { it.isNotEmpty() && it != UNKNOWN_SSID }?.take(MAX_SSID_LENGTH)
      val bssid = rawBssid?.trim()?.lowercase()?.takeIf { BSSID.matches(it) && it != PLACEHOLDER_BSSID }
      if (ssid == null && bssid == null) return null
      return WifiSnapshot(ssid, bssid)
    }
  }
}

data class BatterySnapshot(val percent: Int, val charging: Boolean) {
  companion object {
    /** 电量不在 0–100 之间（系统不支持时给 Int.MIN_VALUE）当成读不到。 */
    fun of(percent: Int, charging: Boolean): BatterySnapshot? =
      if (percent in 0..100) BatterySnapshot(percent, charging) else null
  }
}

/** 心跳里的 `location` 一节。 */
data class LocationReport(
  val reason: String,
  /** 拿不到位置时为 null，坐标、精度、提供者、时刻全为 null。 */
  val fix: LocationFix?,
  /** 这是系统缓存的旧位置（getLastKnownLocation），不是这一轮新取的。 */
  val stale: Boolean,
  val error: LocationError?,
  val wifi: WifiSnapshot?,
  val battery: BatterySnapshot?,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("reason", reason)
    .put("capturedAtMs", fix?.capturedAtMs ?: JSONObject.NULL)
    .put("latitude", fix?.latitude ?: JSONObject.NULL)
    .put("longitude", fix?.longitude ?: JSONObject.NULL)
    .put("accuracyMeters", fix?.accuracyMeters ?: JSONObject.NULL)
    .put("provider", fix?.provider ?: JSONObject.NULL)
    .put("stale", fix != null && stale)
    .put("error", error?.name ?: JSONObject.NULL)
    .put(
      "wifi",
      wifi?.let { JSONObject().put("ssid", it.ssid ?: JSONObject.NULL).put("bssid", it.bssid ?: JSONObject.NULL) }
        ?: JSONObject.NULL,
    )
    .put(
      "battery",
      battery?.let { JSONObject().put("percent", it.percent).put("charging", it.charging) } ?: JSONObject.NULL,
    )
}

/** 怎么取位置：只用系统 LocationManager，不引入谷歌 Play 服务库。 */
object LocationPlanning {
  /** 依次尝试的提供者：fused（安卓 12 起系统自带）→ network → gps。GPS 在室内多半拿不到，排最后。 */
  val PROVIDER_ORDER = listOf("fused", "network", "gps")

  /** 一次新定位总共最多等这么久。 */
  const val CAPTURE_BUDGET_MS = 30_000L

  /** 等位置的时候，每隔这么久看一眼要不要提前放弃。 */
  const val CANCEL_CHECK_MS = 500L

  /** 周期上报时，这么久之内取过一次就复用，不再重新取（locate 指令一律重新取）。 */
  const val REUSE_WINDOW_MS = 2 * 60 * 1000L

  /** 这台平板上要试的提供者：按 [PROVIDER_ORDER]，系统没有或没开的跳过。 */
  fun providersToTry(enabledProviders: Collection<String>): List<String> =
    PROVIDER_ORDER.filter { it in enabledProviders }

  /**
   * 这一个提供者最多等多久：剩下的时间平分给还没试的提供者。
   * 前一个很快放弃（比如马上回了 null），后面的就多分一些；30 秒的总预算不会被第一个提供者独占。
   */
  fun sliceMs(remainingMs: Long, providersLeft: Int): Long =
    if (remainingMs <= 0 || providersLeft <= 0) 0 else remainingMs / providersLeft

  /**
   * 等 [done] 放开（位置到手），最多 [timeoutMs]；中途 [cancelled] 变成 true 就不等了，最多晚 [CANCEL_CHECK_MS] 发现。
   * @return 等到了没有。
   */
  fun awaitFix(done: CountDownLatch, timeoutMs: Long, cancelled: () -> Boolean): Boolean {
    val until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
    while (done.count > 0) {
      val left = until - System.nanoTime()
      if (left <= 0 || cancelled()) return false
      done.await(minOf(left, TimeUnit.MILLISECONDS.toNanos(CANCEL_CHECK_MS)), TimeUnit.NANOSECONDS)
    }
    return true
  }

  /**
   * 能不能复用上一次尝试：只限周期上报（`locate`、`lost` 一律重新取），且上一次尝试在 [REUSE_WINDOW_MS] 之内。
   * 上一次没取到时同样不再等 30 秒（只读系统缓存的旧位置）：刚等过一次，马上再等多半还是取不到。
   * 时钟被往回拨（now 比上一次还早）时不复用。
   */
  fun mayReuse(lastAttemptAtMs: Long?, nowMs: Long, reason: String): Boolean {
    if (reason != LocationReason.PERIODIC || lastAttemptAtMs == null || lastAttemptAtMs <= 0) return false
    val age = nowMs - lastAttemptAtMs
    return age in 0..REUSE_WINDOW_MS
  }

  /** 几个提供者缓存的旧位置里取最新的一个。 */
  fun newest(fixes: List<LocationFix>): LocationFix? = fixes.maxByOrNull { it.capturedAtMs }
}

// ---------------------------------------------------------------- 指令

/** 一条查找设备指令这一轮怎么处理。 */
sealed interface FindDeviceCommandPlan {
  /** 不执行，直接记这个结果。 */
  data class Reject(val outcome: CommandOutcome, val detail: String) : FindDeviceCommandPlan
  data object Execute : FindDeviceCommandPlan
}

object FindDeviceCommands {
  /** 立即取一次新位置，随这一轮心跳上报。 */
  const val LOCATE = "locate"
  /** 响铃 60 秒（固定时长）。 */
  const val RING = "ring"
  /** 停止响铃。 */
  const val STOP_RING = "stop_ring"
  val TYPES: Set<String> = setOf(LOCATE, RING, STOP_RING)

  const val DISABLED = "DISABLED"
  /** 平板重启后还没解锁：这时管家的响铃页面和服务都起不来，也不做定位。 */
  const val NOT_UNLOCKED = "NOT_UNLOCKED"
  const val STARTED = "STARTED"
  const val STOPPED = "STOPPED"
  const val NOT_RINGING = "NOT_RINGING"
  const val AUDIO_ERROR = "AUDIO_ERROR"

  /**
   * 查找设备关着时三种指令都回 FAILED / DISABLED。还没解锁时定位和响铃回 FAILED / NOT_UNLOCKED；
   * 停止响铃照常执行（没解锁时不可能在响，结果是 NOT_RINGING）。
   */
  fun plan(type: String, enabled: Boolean, unlocked: Boolean): FindDeviceCommandPlan = when {
    !enabled -> FindDeviceCommandPlan.Reject(CommandOutcome.FAILED, DISABLED)
    !unlocked && type != STOP_RING -> FindDeviceCommandPlan.Reject(CommandOutcome.FAILED, NOT_UNLOCKED)
    else -> FindDeviceCommandPlan.Execute
  }

  /**
   * `locate` 的结果：拿到新位置回 DONE，detail 如「fused 35m」；只拿到系统缓存的旧位置也算 DONE，detail 末尾加「stale」；
   * 拿不到回 FAILED，detail 是原因（NO_FIX / LOCATION_OFF / PERMISSION_DENIED）。
   */
  fun locateOutcome(report: LocationReport): Pair<CommandOutcome, String> {
    val fix = report.fix ?: return CommandOutcome.FAILED to (report.error ?: LocationError.NO_FIX).name
    val accuracy = fix.accuracyMeters?.let { " ${it.roundToInt()}m" }.orEmpty()
    val stale = if (report.stale) " stale" else ""
    return CommandOutcome.DONE to "${fix.provider}$accuracy$stale"
  }

  /** `ring` 的结果：开始响回 DONE / STARTED；[failure] 是失败原因（如 AUDIO_ERROR）。 */
  fun ringOutcome(failure: String?): Pair<CommandOutcome, String> =
    if (failure == null) CommandOutcome.DONE to STARTED else CommandOutcome.FAILED to failure

  /** `stop_ring` 的结果：停了回 STOPPED，本来就没在响回 NOT_RINGING，都是 DONE。 */
  fun stopOutcome(wasRinging: Boolean): Pair<CommandOutcome, String> =
    CommandOutcome.DONE to if (wasRinging) STOPPED else NOT_RINGING
}

// ---------------------------------------------------------------- 响铃

/** 勿扰状态，写进心跳 `sound.dnd`。`NONE` = 完全静音，闹钟也不响。 */
enum class DndState {
  OFF,
  PRIORITY,
  ALARMS,
  NONE,
  UNKNOWN,
  ;

  companion object {
    /**
     * 由 NotificationManager.getCurrentInterruptionFilter() 的值映射。
     * 那几个常量是安卓公开接口的固定值（UNKNOWN=0、ALL=1、PRIORITY=2、NONE=3、ALARMS=4），这里照抄以便本机测试。
     */
    fun fromInterruptionFilter(filter: Int): DndState = when (filter) {
      1 -> OFF
      2 -> PRIORITY
      3 -> NONE
      4 -> ALARMS
      else -> UNKNOWN
    }
  }
}

/** 一次响铃怎么结束的。取值与主后台、Web 共用。 */
enum class RingEndReason {
  /** 响满 60 秒。 */
  TIMEOUT,
  /** 店里在平板上按了停止。 */
  LOCAL_STOP,
  /** 总部下了停止响铃，或者查找设备被关掉。 */
  REMOTE_STOP,
  /** 出错，或者管家进程在响的时候被结束了。 */
  ERROR,
}

/** 最近一次响铃。还在响时 [endedAtMs] 和 [endedBy] 为 null。 */
data class RingRecord(val startedAtMs: Long, val endedAtMs: Long?, val endedBy: RingEndReason?) {
  val open: Boolean get() = endedAtMs == null

  fun toJson(): JSONObject = JSONObject()
    .put("startedAtMs", startedAtMs)
    .put("endedAtMs", endedAtMs ?: JSONObject.NULL)
    .put("endedBy", endedBy?.name ?: JSONObject.NULL)
}

/**
 * 响铃在本机的落盘状态：最近一次响铃，以及结束时要还原什么（响之前的闹钟音量、整机静音）。
 * 先记原值再改：响到一半进程被结束，下次进程起来时照这里还原，并把那次响铃记成 ERROR。
 */
data class RingRuntime(
  val last: RingRecord? = null,
  /** 响之前的闹钟音量；-1 表示不用还原。 */
  val alarmVolumeToRestore: Int = -1,
  /** 响之前整机是静音的（管家为响铃取消了静音，结束时要重新静音）。 */
  val masterMutedToRestore: Boolean = false,
) {
  val needsRestore: Boolean get() = alarmVolumeToRestore >= 0 || masterMutedToRestore

  fun started(nowMs: Long, originalAlarmVolume: Int, masterMuted: Boolean): RingRuntime =
    RingRuntime(RingRecord(nowMs, null, null), originalAlarmVolume, masterMuted)

  /** 正在响时又收到一次响铃：重新计满 60 秒，原值不动（原值是第一次响之前的）。 */
  fun restarted(nowMs: Long): RingRuntime = copy(last = RingRecord(nowMs, null, null))

  /** 结束：记下时刻与原因，还原信息清掉（调用方已经还原过）。 */
  fun ended(nowMs: Long, reason: RingEndReason): RingRuntime {
    val record = last?.takeIf { it.open }?.copy(endedAtMs = nowMs, endedBy = reason) ?: last
    return RingRuntime(record)
  }

  /**
   * 本机此刻没在响，但落盘的记录还开着：上一次是被进程结束打断的。
   * 结束时刻取「现在」与「开始后 60 秒」中较早的——不可能响得比 60 秒更久。
   */
  fun interrupted(nowMs: Long): RingRuntime {
    val record = last
    if (record == null || !record.open) return RingRuntime(record)
    return ended(minOf(nowMs, record.startedAtMs + RING_DURATION_MS).coerceAtLeast(record.startedAtMs), RingEndReason.ERROR)
  }

  fun toJson(): String = JSONObject()
    .put("last", last?.toJson() ?: JSONObject.NULL)
    .put("alarmVolumeToRestore", alarmVolumeToRestore)
    .put("masterMutedToRestore", masterMutedToRestore)
    .toString()

  companion object {
    /** 响铃固定时长。 */
    const val RING_DURATION_MS = 60_000L

    /** 读不懂按从没响过处理。 */
    fun fromJson(json: String?): RingRuntime {
      if (json == null) return RingRuntime()
      return try {
        val root = JSONObject(json)
        val item = root.optJSONObject("last")
        val record = item?.let {
          val started = it.optLong("startedAtMs", 0)
          if (started <= 0) {
            null
          } else {
            RingRecord(
              startedAtMs = started,
              endedAtMs = if (it.isNull("endedAtMs")) null else it.optLong("endedAtMs"),
              endedBy = RingEndReason.entries.firstOrNull { reason -> reason.name == it.optString("endedBy") },
            )
          }
        }
        RingRuntime(record, root.optInt("alarmVolumeToRestore", -1).coerceAtLeast(-1), root.optBoolean("masterMutedToRestore", false))
      } catch (error: JSONException) {
        RingRuntime()
      }
    }
  }
}

/** 媒体声音从哪里出，写进心跳 `sound.media.outputs`。取值与 Web、员工 App 共用。 */
enum class MediaOutput {
  SPEAKER,
  HDMI,
  BLUETOOTH,
  WIRED,
  USB,
  OTHER,
  ;

  companion object {
    /** 由 AudioDeviceInfo.getType() 的值映射；那些常量是安卓公开接口的固定值，这里照抄以便本机测试。 */
    fun fromDeviceType(type: Int): MediaOutput = when (type) {
      2, 24 -> SPEAKER // BUILTIN_SPEAKER、BUILTIN_SPEAKER_SAFE
      9, 10, 29 -> HDMI // HDMI、HDMI_ARC、HDMI_EARC
      7, 8, 23, 26, 27, 30 -> BLUETOOTH // SCO、A2DP、助听器、BLE 耳机 / 音箱 / 广播
      3, 4, 5, 6 -> WIRED // 有线耳麦、耳机、模拟 / 数字线路
      11, 12, 22 -> USB // USB_DEVICE、USB_ACCESSORY、USB_HEADSET
      else -> OTHER
    }
  }
}

/**
 * 媒体音量现状，写进心跳 `sound.media`：收银提示音走的就是媒体音量，店里说「没声音」时先看这里。
 * 安卓按输出设备分别记音量，[volume] 是当前出声那一路（[outputs]）的档位：接着外接屏时不是平板喇叭的档位。
 */
data class MediaVolume(
  val volume: Int,
  val maxVolume: Int,
  /** 媒体这一路被静音。 */
  val muted: Boolean,
  /** 整机静音（设备所有者才读得到）；读不到为 null。 */
  val masterMuted: Boolean?,
  /** 当前从哪里出声；安卓 12 没有这个接口，为 null。 */
  val outputs: List<MediaOutput>?,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("volume", volume)
    .put("maxVolume", maxVolume)
    .put("muted", muted)
    .put("masterMuted", masterMuted ?: JSONObject.NULL)
    .put("outputs", outputs?.let { list -> JSONArray(list.map { it.name }) } ?: JSONObject.NULL)
}

/** 心跳里的 `sound` 一节。[media] 读不到时为 null。 */
data class SoundStatus(
  val dnd: DndState,
  val ringing: Boolean,
  val lastRing: RingRecord?,
  val media: MediaVolume? = null,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("dnd", dnd.name)
    .put("ringing", ringing)
    .put("lastRing", lastRing?.toJson() ?: JSONObject.NULL)
    .put("media", media?.toJson() ?: JSONObject.NULL)
}

/**
 * 响铃用的蜂鸣：现场合成，不用音频文件（也就没有版权问题）。一个循环 1 秒：三声短促的高音，然后停顿。
 * 2.4 kHz 左右是人耳最敏感、平板小喇叭也放得响的频段。每声首尾各 5 毫秒淡入淡出，免得「咔哒」声。
 */
object BeepPattern {
  const val SAMPLE_RATE = 22_050
  const val TONE_HZ = 2_400.0
  /** 振幅留一点余量，避免喇叭削波失真。 */
  const val AMPLITUDE = 0.9
  private const val FADE_MS = 5

  /** 一个循环里的各段：（是否发声，毫秒）。合计 1000 毫秒。 */
  val SEGMENTS: List<Pair<Boolean, Int>> = listOf(
    true to 150, false to 80,
    true to 150, false to 80,
    true to 150, false to 390,
  )

  /** 16 位单声道 PCM，一个循环。 */
  fun pcm16(sampleRate: Int = SAMPLE_RATE): ShortArray {
    val totalMs = SEGMENTS.sumOf { it.second }
    val samples = ShortArray(totalMs * sampleRate / 1000)
    var offset = 0
    for ((sounding, ms) in SEGMENTS) {
      val length = ms * sampleRate / 1000
      if (sounding) {
        val fade = FADE_MS * sampleRate / 1000
        for (i in 0 until length) {
          val envelope = minOf(1.0, i.toDouble() / fade, (length - 1 - i).toDouble() / fade).coerceAtLeast(0.0)
          val value = sin(2 * PI * TONE_HZ * i / sampleRate) * AMPLITUDE * envelope * Short.MAX_VALUE
          samples[offset + i] = value.roundToInt().toShort()
        }
      }
      offset += length
    }
    return samples
  }
}

// ---------------------------------------------------------------- 唤醒通道

/** 心跳 `wakeChannel.state`。 */
enum class WakeChannelState {
  /** 正在挂着等指令。 */
  CONNECTED,
  /** 出错在退避。 */
  BACKOFF,
  OFF,
}

data class WakeChannelStatus(val state: WakeChannelState, val lastOkAtMs: Long?) {
  fun toJson(): JSONObject = JSONObject()
    .put("state", state.name)
    .put("lastOkAtMs", lastOkAtMs ?: JSONObject.NULL)
}

/** 等待接口 `GET /api/device-agent/commands/wait` 的应答。 */
data class WaitResult(
  val hasCommands: Boolean,
  val enabled: Boolean,
  /** 丢失模式有变化（标记、改留言、已找回），没有新指令也要立刻同步一轮。旧版主后台没有这一项，按 false。 */
  val syncNow: Boolean = false,
) {
  companion object {
    /**
     * 读不懂返回 null（按出错退避）。只认明确的 `hasCommands=true` / `syncNow=true` 才去同步；
     * `enabled` 只认明确的 false 才停——缺这一项时继续等，由下一份策略决定开关。
     */
    fun parse(body: String): WaitResult? {
      val root = try {
        JSONObject(body)
      } catch (error: JSONException) {
        return null
      }
      val data = root.optJSONObject("data") ?: root
      if (!data.has("hasCommands") && !data.has("enabled")) return null
      return WaitResult(
        hasCommands = data.opt("hasCommands") == true,
        enabled = data.opt("enabled") != false,
        syncNow = data.opt("syncNow") == true,
      )
    }
  }
}

/** 收到应答之后做什么。 */
enum class WakeReply { SYNC, STOP, WAIT }

/** 一次等待（以及它触发的那一轮同步）的结局。 */
sealed interface WakeEvent {
  /** 连不上、超时、非 2xx（401 除外）、应答读不懂。 */
  data object Failed : WakeEvent
  /** 凭据无效或已吊销。 */
  data object Unauthorized : WakeEvent
  /** 服务端说这台不在查找设备范围内：停掉唤醒通道，等下一份策略打开再开。 */
  data object Disabled : WakeEvent
  /** 没有新指令（服务端挂满 25 秒返回）。[elapsedMs] 是这次请求实际挂了多久。 */
  data class Empty(val elapsedMs: Long) : WakeEvent
  /**
   * 有新指令（或丢失模式有变化），已经跑了一轮同步（或者撞上另一轮正在跑）。
   * @param busy 另一轮同步正在跑，这一轮没跑。
   * @param progressed 这一轮有进展（见 [WakeLoopPlanner.progressed]）。
   * @param atMs 这一轮开始的时刻（单调时钟），用于两轮之间的最小间隔。
   */
  data class Synced(val busy: Boolean, val progressed: Boolean, val atMs: Long) : WakeEvent
}

/** 唤醒循环的计数器。 */
data class WakeLoop(
  /** 连续出错次数（含 401）。 */
  val errorStreak: Int = 0,
  /** 连续 401 次数；任何别的结局都清零。 */
  val unauthorizedStreak: Int = 0,
  /** 连续几轮唤醒同步没有进展。 */
  val noProgressStreak: Int = 0,
  /** 上一轮唤醒触发的同步的开始时刻（单调时钟）；0 表示还没有过。 */
  val lastWakeSyncAtMs: Long = 0,
)

/** 下一步：新的计数器、要报的状态、再发下一次等待之前歇多久、要不要停。 */
data class WakeStep(val loop: WakeLoop, val state: WakeChannelState, val delayMs: Long, val stop: Boolean = false)

/** 唤醒通道的节奏（约定第 3 节）。纯计算，方便测试。 */
object WakeLoopPlanner {
  /** 等待请求的读超时：服务端最多挂 25 秒，留余量。 */
  const val READ_TIMEOUT_MS = 40_000
  const val ERROR_BASE_MS = 5_000L
  const val ERROR_CAP_MS = 60_000L
  /** 连续 401 时退避封顶 5 分钟（凭据被吊销的平板不必一分钟问一次）。 */
  const val UNAUTHORIZED_CAP_MS = 5 * 60_000L
  /** 另一轮同步正在跑：等 2 秒再发等待请求。 */
  const val BUSY_RETRY_MS = 2_000L
  /** 两次唤醒触发的同步之间至少隔这么久。 */
  const val MIN_SYNC_INTERVAL_MS = 5_000L
  const val NO_PROGRESS_BASE_MS = 10_000L
  const val NO_PROGRESS_CAP_MS = 5 * 60_000L
  /**
   * 「没有新指令」却几乎立刻就回来了（服务端或中间的代理不按约定挂起）：歇一下再问，免得空转。
   * 约定里服务端会挂满 25 秒，正常情况下碰不到这条。
   */
  const val QUICK_EMPTY_MS = 1_000L
  const val QUICK_EMPTY_PAUSE_MS = 2_000L

  /**
   * 收到应答之后做什么。`syncNow` 排在 `enabled=false` 前面：平板的丢失模式要解除时查找设备可能同时关了，
   * 这时先同步一轮把 PIN 清掉；之后唤醒通道该不该停，由那一轮取到的策略决定。
   */
  fun reply(result: WaitResult): WakeReply = when {
    result.syncNow -> WakeReply.SYNC
    !result.enabled -> WakeReply.STOP
    result.hasCommands -> WakeReply.SYNC
    else -> WakeReply.WAIT
  }

  /**
   * 这一轮同步有没有进展：指令编号前进了，或者本机的 `lostRev` 变了。都没有就要退避——
   * 主后台那边的条件没消失，马上再问会立刻又被叫醒，空转。
   */
  fun progressed(commandIdBefore: Long, commandIdAfter: Long, lostRevBefore: String, lostRevAfter: String): Boolean =
    commandIdAfter > commandIdBefore || lostRevAfter != lostRevBefore

  fun next(loop: WakeLoop, event: WakeEvent): WakeStep = when (event) {
    WakeEvent.Failed -> {
      val streak = loop.errorStreak + 1
      WakeStep(loop.copy(errorStreak = streak, unauthorizedStreak = 0), WakeChannelState.BACKOFF, doubling(ERROR_BASE_MS, streak, ERROR_CAP_MS))
    }
    WakeEvent.Unauthorized -> {
      val streak = loop.errorStreak + 1
      WakeStep(
        loop.copy(errorStreak = streak, unauthorizedStreak = loop.unauthorizedStreak + 1),
        WakeChannelState.BACKOFF,
        doubling(ERROR_BASE_MS, streak, UNAUTHORIZED_CAP_MS),
      )
    }
    WakeEvent.Disabled -> WakeStep(WakeLoop(), WakeChannelState.OFF, 0, stop = true)
    is WakeEvent.Empty -> WakeStep(
      // 没有待处理的指令：之前「同步了也没前进」的情况已经过去，计数一起清零。
      loop.copy(errorStreak = 0, unauthorizedStreak = 0, noProgressStreak = 0),
      WakeChannelState.CONNECTED,
      if (event.elapsedMs < QUICK_EMPTY_MS) QUICK_EMPTY_PAUSE_MS else 0,
    )
    is WakeEvent.Synced -> {
      val cleared = loop.copy(errorStreak = 0, unauthorizedStreak = 0)
      when {
        event.busy -> WakeStep(cleared, WakeChannelState.CONNECTED, BUSY_RETRY_MS)
        event.progressed -> WakeStep(cleared.copy(noProgressStreak = 0, lastWakeSyncAtMs = event.atMs), WakeChannelState.CONNECTED, 0)
        else -> {
          // 有指令（或丢失模式有变化）、同步也跑了，却没进展（例如取策略失败、解除时 PIN 清不掉）：
          // 不退避的话服务端会立刻再叫一次，空转。
          val streak = loop.noProgressStreak + 1
          WakeStep(
            cleared.copy(noProgressStreak = streak, lastWakeSyncAtMs = event.atMs),
            WakeChannelState.BACKOFF,
            doubling(NO_PROGRESS_BASE_MS, streak, NO_PROGRESS_CAP_MS),
          )
        }
      }
    }
  }

  /** 收到「有指令」之后、跑同步之前还要等多久，保证两次唤醒同步至少隔 [MIN_SYNC_INTERVAL_MS]。 */
  fun syncDelayMs(loop: WakeLoop, nowMs: Long): Long {
    if (loop.lastWakeSyncAtMs <= 0) return 0
    return (loop.lastWakeSyncAtMs + MIN_SYNC_INTERVAL_MS - nowMs).coerceIn(0, MIN_SYNC_INTERVAL_MS)
  }

  /** base、2·base、4·base……第 [streak] 次（从 1 起）的值，封顶 [cap]。 */
  fun doubling(base: Long, streak: Int, cap: Long): Long {
    if (streak <= 0) return 0
    // 位移最多到 20：再大早已超过封顶，也防止溢出。
    val shift = minOf(streak - 1, 20)
    return minOf(base shl shift, cap)
  }
}
