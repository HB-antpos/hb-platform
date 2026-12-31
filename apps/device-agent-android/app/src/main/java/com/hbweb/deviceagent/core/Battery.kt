package com.hbweb.deviceagent.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import kotlin.math.roundToLong

/*
 * 电池监控（第 1 期）里不碰安卓接口的部分：策略解析、采样间隔、读数规整、本地样本缓冲、心跳 battery 一节。
 * 方案见 docs/plans/2026-12-06-device-agent-battery-monitoring.md；字段名、取值与主后台、Web 共用，不能改。
 * 和查找设备无关：对所有受管平板常开，未解锁时也照常采、照常报。
 */

// ---------------------------------------------------------------- 策略

/**
 * 策略里的 `battery` 一节（每份策略都带）。
 * 插着电每 [sampleIntervalMinutes] 分钟采一次，没插电每 max(15, 它) 分钟采一次；0 表示不排采样闹钟，只在同步发心跳前采。
 */
data class BatteryPolicy(val sampleIntervalMinutes: Int = DEFAULT_INTERVAL_MINUTES) {
  companion object {
    const val DEFAULT_INTERVAL_MINUTES = 5
    const val MAX_INTERVAL_MINUTES = 60
    val DEFAULT = BatteryPolicy()
  }
}

internal object BatteryPolicyParser {
  fun parse(root: JSONObject, problems: MutableList<String>): BatteryPolicy {
    // 旧策略没有这一节（或为 null）：按默认 5 分钟，不算问题。
    if (root.isNull("battery")) return BatteryPolicy.DEFAULT
    val item = root.optJSONObject("battery")
    if (item == null) {
      problems += "battery：格式不对，已按默认 5 分钟采样"
      return BatteryPolicy.DEFAULT
    }
    val minutes = wholeNumberIn(item.opt("sampleIntervalMinutes"), 0..BatteryPolicy.MAX_INTERVAL_MINUTES)
    if (minutes == null) {
      problems += "battery：sampleIntervalMinutes 无效，已按默认 5 分钟采样"
      return BatteryPolicy.DEFAULT
    }
    return BatteryPolicy(minutes)
  }

  /** 只认 JSON 数字且是整数值（5、5.0 都算 5）；字符串 "5"、布尔、5.5、缺失都不算。 */
  private fun wholeNumberIn(value: Any?, range: IntRange): Int? {
    if (value !is Number) return null
    val asDouble = value.toDouble()
    if (!asDouble.isFinite() || asDouble != Math.floor(asDouble)) return null
    val whole = asDouble.toLong()
    return if (whole in range.first.toLong()..range.last.toLong()) whole.toInt() else null
  }
}

/** 采样闹钟的间隔。 */
object BatterySchedule {
  /** 没插电时最短间隔：省电，且放电时电量变化慢。 */
  const val UNPLUGGED_MIN_INTERVAL_MINUTES = 15

  /**
   * 下一次采样隔多少分钟；null 表示不排闹钟（策略为 0）。
   * [plugged] 读不到（null）时按没插电算：宁可采得稀一点，也不在电池供电时多叫醒管家。
   */
  fun intervalMinutes(policyMinutes: Int, plugged: Boolean?): Int? = when {
    policyMinutes <= 0 -> null
    plugged == true -> policyMinutes
    else -> maxOf(UNPLUGGED_MIN_INTERVAL_MINUTES, policyMinutes)
  }

  /**
   * 同步结束时「确保闹钟排着」：本机记着的那次闹钟（开机以来的毫秒数）还在将来、
   * 而且不比按现在的间隔该排的更晚，就不动它——否则每 15 分钟一次的同步会把 15 分钟的闹钟一直往后推，永远响不了。
   * 记录过期（闹钟已响过、被系统清掉，或者非唤醒闹钟在等设备醒来）、没有记录、间隔变短了，都重排。
   */
  fun keepPending(dueAtElapsedMs: Long?, nowElapsedMs: Long, intervalMs: Long): Boolean =
    dueAtElapsedMs != null && dueAtElapsedMs > nowElapsedMs && dueAtElapsedMs - nowElapsedMs <= intervalMs
}

// ---------------------------------------------------------------- 读数

/** 能力类字段读不到的原因，写进心跳 `battery.unavailable`。取值与主后台共用。 */
enum class BatteryUnavailable {
  /** 系统版本太低，没有这个字段。 */
  UNSUPPORTED_SDK,
  /** 系统有这个字段，但厂商没填（缺失、0、−1、Integer.MIN_VALUE 之类）。 */
  NOT_REPORTED,
  /** 没有权限。 */
  PERMISSION_DENIED,
  /** 读取时出错。 */
  ERROR,
}

/** 一项能力类读数：读到了是 [Read]，读不到是 [Unavailable] 并带原因。 */
sealed interface BatteryProbe<out T : Any> {
  data class Read<out T : Any>(val value: T) : BatteryProbe<T>
  data class Unavailable(val reason: BatteryUnavailable) : BatteryProbe<Nothing>

  val valueOrNull: T?
    get() = when (this) {
      is Read -> value
      is Unavailable -> null
    }
}

/**
 * 一次读数，对应心跳 `battery.current`。普通字段读不到为 null；
 * 能力类字段（循环次数、充电状态、容量等级、充电计数、电流、机身温度、健康百分比）读不到时另带原因。
 */
data class BatteryReading(
  /** 读数时刻，平板时钟的 epoch 毫秒。 */
  val atMs: Long,
  /** 0–100，= round(EXTRA_LEVEL × 100 ÷ EXTRA_SCALE)。 */
  val level: Int? = null,
  /** EXTRA_STATUS 原值：1 未知、2 充电中、3 放电、4 未在充电、5 已充满。 */
  val status: Int? = null,
  /** EXTRA_PLUGGED 原值（位掩码）：0 没插电、1 交流、2 USB、4 无线、8 底座。 */
  val plugged: Int? = null,
  /** EXTRA_HEALTH 原值：1 未知、2 良好、3 过热、4 损坏、5 过压、6 未知故障、7 过冷。 */
  val health: Int? = null,
  /** EXTRA_TEMPERATURE 原值，0.1 ℃。 */
  val temperatureDeciC: Int? = null,
  /** EXTRA_VOLTAGE 原值，mV。 */
  val voltageMv: Int? = null,
  val technology: String? = null,
  val present: Boolean? = null,
  val cycleCount: BatteryProbe<Int> = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED),
  val chargingState: BatteryProbe<Int> = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED),
  val capacityLevel: BatteryProbe<Int> = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED),
  val chargeCounterUah: BatteryProbe<Int> = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED),
  val currentNowUa: BatteryProbe<Int> = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED),
  /** PowerManager.getCurrentThermalStatus() 原值，0–6。 */
  val thermalStatus: Int? = null,
  /** 机身表面温度，℃，保留 1 位小数。 */
  val skinTemperatureC: BatteryProbe<Double> = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED),
  val stateOfHealthPercent: BatteryProbe<Int> = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED),
) {
  /** 插着电（任何一种电源）；读不到为 null。 */
  val pluggedIn: Boolean? get() = plugged?.let { it != 0 }

  /** 能力类字段：心跳键名 → 读数。顺序无所谓，`unavailable` 只取其中读不到的。 */
  internal fun capabilities(): List<Pair<String, BatteryProbe<Any>>> = listOf(
    BatteryFields.CYCLE_COUNT to cycleCount,
    BatteryFields.CHARGING_STATE to chargingState,
    BatteryFields.CAPACITY_LEVEL to capacityLevel,
    BatteryFields.CHARGE_COUNTER_UAH to chargeCounterUah,
    BatteryFields.CURRENT_NOW_UA to currentNowUa,
    BatteryFields.SKIN_TEMPERATURE_C to skinTemperatureC,
    BatteryFields.STATE_OF_HEALTH_PERCENT to stateOfHealthPercent,
  )

  /** 进缓冲的那一条：只留变化快、规则要用的 10 个字段。 */
  fun toSample(seq: Long): BatterySample = BatterySample(
    seq = seq,
    atMs = atMs,
    level = level,
    status = status,
    plugged = plugged,
    temperatureDeciC = temperatureDeciC,
    voltageMv = voltageMv,
    health = health,
    chargingState = chargingState.valueOrNull,
    thermalStatus = thermalStatus,
  )
}

/** 心跳 battery 一节的键名。 */
object BatteryFields {
  const val SCHEMA = 1

  const val CYCLE_COUNT = "cycleCount"
  const val CHARGING_STATE = "chargingState"
  const val CAPACITY_LEVEL = "capacityLevel"
  const val CHARGE_COUNTER_UAH = "chargeCounterUah"
  const val CURRENT_NOW_UA = "currentNowUa"
  const val SKIN_TEMPERATURE_C = "skinTemperatureC"
  const val STATE_OF_HEALTH_PERCENT = "stateOfHealthPercent"

  /** `current` 的 17 个键，每次心跳全部出现（读不到为 null）。 */
  val CURRENT_KEYS: List<String> = listOf(
    "atMs", "level", "status", "plugged", "health", "temperatureDeciC", "voltageMv", "technology", "present",
    CYCLE_COUNT, CHARGING_STATE, CAPACITY_LEVEL, CHARGE_COUNTER_UAH, CURRENT_NOW_UA,
    "thermalStatus", SKIN_TEMPERATURE_C, STATE_OF_HEALTH_PERCENT,
  )

  /** `samples.fields`：固定这 10 个、这个顺序；本机缓冲也按这个顺序存成数组。 */
  val SAMPLE_FIELDS: List<String> = listOf(
    "seq", "atMs", "level", "status", "plugged", "temperatureDeciC", "voltageMv", "health", "chargingState", "thermalStatus",
  )
}

/**
 * 读数规整：把安卓给的原值变成心跳里的值或「读不到的原因」。纯计算，方便本机测试；
 * 由 battery/BatteryReader 调用，调用方负责把异常（权限、出错）换成对应原因。
 */
object BatteryNormalize {
  /** 安卓 14：EXTRA_CYCLE_COUNT、EXTRA_CHARGING_STATUS 从这一版起有。 */
  const val SDK_CYCLE_COUNT = 34
  /** 安卓 16：EXTRA_CAPACITY_LEVEL 从这一版起有。 */
  const val SDK_CAPACITY_LEVEL = 36
  /** HardwarePropertiesManager.UNDEFINED_TEMPERATURE（−Float.MAX_VALUE），照抄以便本机测试。 */
  const val UNDEFINED_TEMPERATURE = -Float.MAX_VALUE

  /** 电量百分比：缺任何一项、比例不合法、算出来不在 0–100 都当读不到。 */
  fun level(rawLevel: Int?, scale: Int?): Int? {
    if (rawLevel == null || scale == null || rawLevel < 0 || scale <= 0) return null
    val percent = (rawLevel * 100.0 / scale).roundToLong()
    return if (percent in 0..100) percent.toInt() else null
  }

  /** 循环次数（安卓 14+）：缺失或 ≤ 0 是厂商没填。 */
  fun cycleCount(sdkInt: Int, raw: Int?): BatteryProbe<Int> = positiveSince(sdkInt, SDK_CYCLE_COUNT, raw)

  /** 充电状态（安卓 14+）：缺失或 ≤ 0 是厂商没填。 */
  fun chargingState(sdkInt: Int, raw: Int?): BatteryProbe<Int> = positiveSince(sdkInt, SDK_CYCLE_COUNT, raw)

  /** 容量等级（安卓 16+）：缺失或 −1（BATTERY_CAPACITY_LEVEL_UNSUPPORTED）是厂商没填；0「未知」照报。 */
  fun capacityLevel(sdkInt: Int, raw: Int?): BatteryProbe<Int> = when {
    sdkInt < SDK_CAPACITY_LEVEL -> BatteryProbe.Unavailable(BatteryUnavailable.UNSUPPORTED_SDK)
    raw == null || raw == -1 -> BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED)
    else -> BatteryProbe.Read(raw)
  }

  /** 充电计数（µAh）：系统不支持时给 Integer.MIN_VALUE；0 也当没填（不可能是真实电量）。 */
  fun chargeCounter(raw: Int): BatteryProbe<Int> =
    if (raw == Int.MIN_VALUE || raw == 0) BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED) else BatteryProbe.Read(raw)

  /** 瞬时电流（µA，正数为充入）：只有 Integer.MIN_VALUE 是不支持；0 是真实值（没有电流）。 */
  fun currentNow(raw: Int): BatteryProbe<Int> =
    if (raw == Int.MIN_VALUE) BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED) else BatteryProbe.Read(raw)

  /**
   * 机身表面温度：空数组、NaN、无穷、UNDEFINED_TEMPERATURE 都不算；有几个传感器时取最高的（盯的是发热），保留 1 位小数。
   * 超出 −40～150 ℃ 的当成没填（传感器给的是占位值）。
   */
  fun skinTemperature(values: FloatArray?): BatteryProbe<Double> {
    val valid = values?.filter { it.isFinite() && it != UNDEFINED_TEMPERATURE && it in -40f..150f }.orEmpty()
    val hottest = valid.maxOrNull() ?: return BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED)
    return BatteryProbe.Read(roundOneDecimal(hottest.toDouble()))
  }

  /** 健康百分比（用数值 10 试读）：Integer.MIN_VALUE、≤ 0、> 100 都当没填，1–100 照报。 */
  fun stateOfHealth(raw: Int): BatteryProbe<Int> =
    if (raw in 1..100) BatteryProbe.Read(raw) else BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED)

  fun roundOneDecimal(value: Double): Double = (value * 10).roundToLong() / 10.0

  private fun positiveSince(sdkInt: Int, since: Int, raw: Int?): BatteryProbe<Int> = when {
    sdkInt < since -> BatteryProbe.Unavailable(BatteryUnavailable.UNSUPPORTED_SDK)
    raw == null || raw <= 0 -> BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED)
    else -> BatteryProbe.Read(raw)
  }
}

/**
 * 健康百分比的试读结果，存在本机：每 24 小时最多试一次（第三方 App 现在多半拿不到，没必要每次都碰系统接口）。
 * 读到的值与读不到的原因都缓存。
 */
data class StateOfHealthCache(val attemptedAtMs: Long, val result: BatteryProbe<Int>) {
  /** 到了该再试的时候：超过 24 小时，或者时钟被往回拨过（现在比上次还早）。 */
  fun isDue(nowMs: Long): Boolean = nowMs - attemptedAtMs !in 0 until RETRY_INTERVAL_MS

  fun toJson(): String = JSONObject()
    .put("attemptedAtMs", attemptedAtMs)
    .put("value", result.valueOrNull ?: JSONObject.NULL)
    .put("reason", (result as? BatteryProbe.Unavailable)?.reason?.name ?: JSONObject.NULL)
    .toString()

  companion object {
    const val RETRY_INTERVAL_MS = 24 * 60 * 60 * 1000L

    /** 读不懂返回 null（当作从没试过，马上再试一次）。 */
    fun fromJson(json: String?): StateOfHealthCache? {
      if (json == null) return null
      return try {
        val root = JSONObject(json)
        val attemptedAt = root.optLong("attemptedAtMs", 0)
        if (attemptedAt <= 0) return null
        val value = if (root.isNull("value")) null else (root.opt("value") as? Number)?.toInt()
        val reason = BatteryUnavailable.entries.firstOrNull { it.name == root.optString("reason") }
        val result = when {
          value != null -> BatteryNormalize.stateOfHealth(value)
          reason != null -> BatteryProbe.Unavailable(reason)
          else -> return null
        }
        StateOfHealthCache(attemptedAt, result)
      } catch (error: JSONException) {
        null
      }
    }
  }
}

// ---------------------------------------------------------------- 样本缓冲

/** 缓冲里的一条样本，对应心跳 `samples.rows` 的一行。 */
data class BatterySample(
  /** 管家本地自增，从 1 起，跨重启、跨升级只增不减。主后台按（设备、seq）去重。 */
  val seq: Long,
  val atMs: Long,
  val level: Int?,
  val status: Int?,
  val plugged: Int?,
  val temperatureDeciC: Int?,
  val voltageMv: Int?,
  val health: Int?,
  val chargingState: Int?,
  val thermalStatus: Int?,
) {
  /** 按 [BatteryFields.SAMPLE_FIELDS] 的顺序，读不到的格子是 JSON null。 */
  fun toRow(): JSONArray = JSONArray()
    .put(seq)
    .put(atMs)
    .put(level ?: JSONObject.NULL)
    .put(status ?: JSONObject.NULL)
    .put(plugged ?: JSONObject.NULL)
    .put(temperatureDeciC ?: JSONObject.NULL)
    .put(voltageMv ?: JSONObject.NULL)
    .put(health ?: JSONObject.NULL)
    .put(chargingState ?: JSONObject.NULL)
    .put(thermalStatus ?: JSONObject.NULL)

  companion object {
    /** 一行读不懂（长度不对、seq / atMs 不是正整数）返回 null，由调用方跳过。 */
    fun fromRow(row: JSONArray?): BatterySample? {
      if (row == null || row.length() != BatteryFields.SAMPLE_FIELDS.size) return null
      val seq = (row.opt(0) as? Number)?.toLong() ?: return null
      val atMs = (row.opt(1) as? Number)?.toLong() ?: return null
      if (seq <= 0 || atMs <= 0) return null
      fun cell(index: Int): Int? = if (row.isNull(index)) null else (row.opt(index) as? Number)?.toInt()
      return BatterySample(seq, atMs, cell(2), cell(3), cell(4), cell(5), cell(6), cell(7), cell(8), cell(9))
    }
  }
}

/**
 * 本机样本缓冲（环形）：最多 [CAPACITY] 条（插着电约 48 小时），满了丢最旧的并累计 [dropped]。
 * 心跳每次带最早的最多 [BATCH_SIZE] 条，主后台回 2xx 后按本批最大 seq 确认删除；失败的留着下一次再带。
 *
 * 存储时分三份（见 battery/BatteryStore）：样本数组、[nextSeq]、[dropped] 各一个键。
 * 样本数组读坏了只丢样本，序号和丢弃计数不受影响——序号一旦倒退，主后台会把新样本当成重复的丢掉。
 */
data class BatteryBuffer(
  /** 按 seq 从小到大。 */
  val samples: List<BatterySample> = emptyList(),
  /** 下一条样本用的 seq。 */
  val nextSeq: Long = 1,
  /** 缓冲满了被丢掉的累计条数（不清零）。 */
  val dropped: Long = 0,
) {
  /** 记一条新样本：分配 seq，满了先丢最旧的。 */
  fun appended(reading: BatteryReading): BatteryBuffer {
    val sample = reading.toSample(nextSeq)
    val overflow = (samples.size + 1 - CAPACITY).coerceAtLeast(0)
    return BatteryBuffer(samples.drop(overflow) + sample, nextSeq + 1, dropped + overflow)
  }

  /** 这次心跳要带的：最早的最多 [max] 条。 */
  fun batch(max: Int = BATCH_SIZE): List<BatterySample> = samples.take(max)

  /** 心跳成功：删掉 seq ≤ [upToSeq] 的样本（这期间新采的 seq 更大，不受影响）。 */
  fun acknowledged(upToSeq: Long): BatteryBuffer = copy(samples = samples.filter { it.seq > upToSeq })

  fun samplesJson(): String = JSONArray().also { array -> samples.forEach { array.put(it.toRow()) } }.toString()

  companion object {
    const val CAPACITY = 576
    const val BATCH_SIZE = 96

    /**
     * 从本机存储恢复。样本数组读不懂按空处理（不崩）；读得懂的行按 seq 排序去重，超出容量的按丢弃计。
     * 下一条 seq 取「存着的值」与「已有最大 seq + 1」中较大的，保证只增不减。
     */
    fun restore(samplesJson: String?, storedNextSeq: Long, storedDropped: Long): BatteryBuffer {
      val parsed = parseSamples(samplesJson)
      val overflow = (parsed.size - CAPACITY).coerceAtLeast(0)
      val kept = parsed.drop(overflow)
      val nextSeq = maxOf(storedNextSeq, (kept.lastOrNull()?.seq ?: 0L) + 1, 1L)
      return BatteryBuffer(kept, nextSeq, storedDropped.coerceAtLeast(0) + overflow)
    }

    private fun parseSamples(json: String?): List<BatterySample> {
      if (json.isNullOrEmpty()) return emptyList()
      val array = try {
        JSONArray(json)
      } catch (error: JSONException) {
        return emptyList()
      }
      return (0 until array.length())
        .mapNotNull { BatterySample.fromRow(array.optJSONArray(it)) }
        .sortedBy { it.seq }
        .distinctBy { it.seq }
    }
  }
}

// ---------------------------------------------------------------- 心跳

/** 心跳里的 `battery` 一节：当前读数 + 最早的一批未上报样本。 */
data class BatteryReport(val current: BatteryReading, val samples: List<BatterySample>, val dropped: Long) {
  /** 本批最大的 seq；心跳成功后按它确认删除。没带样本为 null。 */
  val maxSeq: Long? get() = samples.maxOfOrNull { it.seq }

  fun toJson(): JSONObject {
    val unavailable = JSONObject()
    for ((key, probe) in current.capabilities()) {
      if (probe is BatteryProbe.Unavailable) unavailable.put(key, probe.reason.name)
    }
    val rows = JSONArray().also { array -> samples.forEach { array.put(it.toRow()) } }
    return JSONObject()
      .put("schema", BatteryFields.SCHEMA)
      .put("current", currentJson())
      .put("unavailable", unavailable)
      .put(
        "samples",
        JSONObject()
          .put("fields", JSONArray(BatteryFields.SAMPLE_FIELDS))
          .put("rows", rows)
          .put("dropped", dropped),
      )
  }

  /** 17 个键全部出现，读不到为 JSON null。 */
  private fun currentJson(): JSONObject = JSONObject()
    .put("atMs", current.atMs)
    .put("level", current.level ?: JSONObject.NULL)
    .put("status", current.status ?: JSONObject.NULL)
    .put("plugged", current.plugged ?: JSONObject.NULL)
    .put("health", current.health ?: JSONObject.NULL)
    .put("temperatureDeciC", current.temperatureDeciC ?: JSONObject.NULL)
    .put("voltageMv", current.voltageMv ?: JSONObject.NULL)
    .put("technology", current.technology ?: JSONObject.NULL)
    .put("present", current.present ?: JSONObject.NULL)
    .put(BatteryFields.CYCLE_COUNT, current.cycleCount.valueOrNull ?: JSONObject.NULL)
    .put(BatteryFields.CHARGING_STATE, current.chargingState.valueOrNull ?: JSONObject.NULL)
    .put(BatteryFields.CAPACITY_LEVEL, current.capacityLevel.valueOrNull ?: JSONObject.NULL)
    .put(BatteryFields.CHARGE_COUNTER_UAH, current.chargeCounterUah.valueOrNull ?: JSONObject.NULL)
    .put(BatteryFields.CURRENT_NOW_UA, current.currentNowUa.valueOrNull ?: JSONObject.NULL)
    .put("thermalStatus", current.thermalStatus ?: JSONObject.NULL)
    .put(BatteryFields.SKIN_TEMPERATURE_C, current.skinTemperatureC.valueOrNull ?: JSONObject.NULL)
    .put(BatteryFields.STATE_OF_HEALTH_PERCENT, current.stateOfHealthPercent.valueOrNull ?: JSONObject.NULL)
}
