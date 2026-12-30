package com.hbweb.deviceagent.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BatteryTest {
  private val now = 1_800_000_000_000L

  /** 安卓的 org.json 没有公开 keySet()，按 keys() 收集。 */
  private fun JSONObject.keyNames(): Set<String> = keys().asSequence().toSet()

  private fun policy(json: String) = PolicyParser.parse("""{"policyVersion":5$json}""")

  // ---- 策略 ----

  @Test
  fun `策略里没有 battery 或为 null 按默认 5 分钟，不算问题`() {
    for (extra in listOf("", ""","battery":null""")) {
      val parsed = policy(extra)
      assertEquals(5, parsed.battery.sampleIntervalMinutes)
      assertTrue(parsed.problems.isEmpty())
    }
  }

  @Test
  fun `battery 不是对象时按默认并上报`() {
    for (value in listOf("5", "true", "\"5\"", "[]")) {
      val parsed = policy(""","battery":$value""")
      assertEquals(5, parsed.battery.sampleIntervalMinutes)
      assertEquals(listOf("battery：格式不对，已按默认 5 分钟采样"), parsed.problems)
    }
  }

  @Test
  fun `sampleIntervalMinutes 取 0 到 60 的整数`() {
    assertEquals(0, policy(""","battery":{"sampleIntervalMinutes":0}""").battery.sampleIntervalMinutes)
    assertEquals(60, policy(""","battery":{"sampleIntervalMinutes":60}""").battery.sampleIntervalMinutes)
    assertEquals(10, policy(""","battery":{"sampleIntervalMinutes":10}""").battery.sampleIntervalMinutes)
    assertTrue(policy(""","battery":{"sampleIntervalMinutes":60}""").problems.isEmpty())
  }

  @Test
  fun `sampleIntervalMinutes 越界、不是整数或缺失时按默认并上报`() {
    for (value in listOf("-1", "61", "1000", "5.5", "\"5\"", "true", "null")) {
      val parsed = policy(""","battery":{"sampleIntervalMinutes":$value}""")
      assertEquals(value, 5, parsed.battery.sampleIntervalMinutes)
      assertEquals(value, listOf("battery：sampleIntervalMinutes 无效，已按默认 5 分钟采样"), parsed.problems)
    }
    val missing = policy(""","battery":{}""")
    assertEquals(5, missing.battery.sampleIntervalMinutes)
    assertEquals(listOf("battery：sampleIntervalMinutes 无效，已按默认 5 分钟采样"), missing.problems)
  }

  @Test
  fun `battery 一节不影响其它策略项`() {
    val parsed = policy(""","findDevice":{"enabled":true},"battery":{"sampleIntervalMinutes":15}""")
    assertTrue(parsed.findDevice.enabled)
    assertEquals(15, parsed.battery.sampleIntervalMinutes)
  }

  // ---- 采样间隔 ----

  @Test
  fun `插着电按策略间隔，没插电至少 15 分钟，读不到插电状态按没插电`() {
    assertEquals(5, BatterySchedule.intervalMinutes(5, plugged = true))
    assertEquals(15, BatterySchedule.intervalMinutes(5, plugged = false))
    assertEquals(15, BatterySchedule.intervalMinutes(5, plugged = null))
    assertEquals(30, BatterySchedule.intervalMinutes(30, plugged = false))
    assertEquals(60, BatterySchedule.intervalMinutes(60, plugged = true))
    assertEquals(1, BatterySchedule.intervalMinutes(1, plugged = true))
  }

  @Test
  fun `间隔为 0 不排闹钟`() {
    assertNull(BatterySchedule.intervalMinutes(0, plugged = true))
    assertNull(BatterySchedule.intervalMinutes(0, plugged = false))
  }

  @Test
  fun `同步结束时：闹钟还在将来且不晚于该有的间隔就不动，过期、没有、间隔变短都重排`() {
    val interval = 5 * 60_000L
    assertTrue(BatterySchedule.keepPending(10_000 + 60_000, 10_000, interval))
    assertTrue(BatterySchedule.keepPending(10_000 + interval, 10_000, interval))
    assertFalse(BatterySchedule.keepPending(null, 10_000, interval))
    assertFalse(BatterySchedule.keepPending(10_000, 10_000, interval))
    assertFalse(BatterySchedule.keepPending(5_000, 10_000, interval))
    // 原来按没插电排了 15 分钟，现在插上电只该隔 5 分钟。
    assertFalse(BatterySchedule.keepPending(10_000 + 15 * 60_000L, 10_000, interval))
  }

  // ---- 读数规整 ----

  @Test
  fun `电量按 level 除以 scale 四舍五入，缺项或越界当读不到`() {
    assertEquals(87, BatteryNormalize.level(87, 100))
    assertEquals(50, BatteryNormalize.level(1, 2))
    assertEquals(67, BatteryNormalize.level(2, 3))
    assertEquals(100, BatteryNormalize.level(255, 255))
    assertNull(BatteryNormalize.level(null, 100))
    assertNull(BatteryNormalize.level(50, null))
    assertNull(BatteryNormalize.level(50, 0))
    assertNull(BatteryNormalize.level(-1, 100))
    assertNull(BatteryNormalize.level(101, 100))
  }

  @Test
  fun `循环次数与充电状态：安卓 14 以下报 UNSUPPORTED_SDK，缺失或不大于 0 报 NOT_REPORTED`() {
    val unsupported = BatteryProbe.Unavailable(BatteryUnavailable.UNSUPPORTED_SDK)
    val notReported = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED)
    assertEquals(unsupported, BatteryNormalize.cycleCount(33, 132))
    assertEquals(notReported, BatteryNormalize.cycleCount(34, null))
    assertEquals(notReported, BatteryNormalize.cycleCount(34, 0))
    assertEquals(notReported, BatteryNormalize.cycleCount(36, -1))
    assertEquals(BatteryProbe.Read(132), BatteryNormalize.cycleCount(34, 132))
    assertEquals(unsupported, BatteryNormalize.chargingState(31, 1))
    assertEquals(notReported, BatteryNormalize.chargingState(36, 0))
    assertEquals(BatteryProbe.Read(3), BatteryNormalize.chargingState(36, 3))
  }

  @Test
  fun `容量等级：安卓 16 以下报 UNSUPPORTED_SDK，缺失或 -1 报 NOT_REPORTED，0 未知照报`() {
    assertEquals(BatteryProbe.Unavailable(BatteryUnavailable.UNSUPPORTED_SDK), BatteryNormalize.capacityLevel(35, 3))
    assertEquals(BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED), BatteryNormalize.capacityLevel(36, null))
    assertEquals(BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED), BatteryNormalize.capacityLevel(36, -1))
    assertEquals(BatteryProbe.Read(0), BatteryNormalize.capacityLevel(36, 0))
    assertEquals(BatteryProbe.Read(5), BatteryNormalize.capacityLevel(37, 5))
  }

  @Test
  fun `充电计数 MIN_VALUE 或 0 是没填，电流只有 MIN_VALUE 是没填`() {
    val notReported = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED)
    assertEquals(notReported, BatteryNormalize.chargeCounter(Int.MIN_VALUE))
    assertEquals(notReported, BatteryNormalize.chargeCounter(0))
    assertEquals(BatteryProbe.Read(8_750_000), BatteryNormalize.chargeCounter(8_750_000))
    assertEquals(notReported, BatteryNormalize.currentNow(Int.MIN_VALUE))
    assertEquals(BatteryProbe.Read(0), BatteryNormalize.currentNow(0))
    assertEquals(BatteryProbe.Read(-450_000), BatteryNormalize.currentNow(-450_000))
  }

  @Test
  fun `机身温度：空、NaN、UNDEFINED_TEMPERATURE 当没填，多个传感器取最高，保留 1 位小数`() {
    val notReported = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED)
    assertEquals(notReported, BatteryNormalize.skinTemperature(null))
    assertEquals(notReported, BatteryNormalize.skinTemperature(floatArrayOf()))
    assertEquals(notReported, BatteryNormalize.skinTemperature(floatArrayOf(Float.NaN)))
    assertEquals(notReported, BatteryNormalize.skinTemperature(floatArrayOf(BatteryNormalize.UNDEFINED_TEMPERATURE)))
    assertEquals(notReported, BatteryNormalize.skinTemperature(floatArrayOf(Float.POSITIVE_INFINITY)))
    assertEquals(BatteryProbe.Read(36.5), BatteryNormalize.skinTemperature(floatArrayOf(34.04f, Float.NaN, 36.46f)))
    assertEquals(BatteryProbe.Read(30.0), BatteryNormalize.skinTemperature(floatArrayOf(BatteryNormalize.UNDEFINED_TEMPERATURE, 30.0f)))
  }

  @Test
  fun `健康百分比：1 到 100 照报，MIN_VALUE、不大于 0、超过 100 当没填`() {
    val notReported = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED)
    assertEquals(BatteryProbe.Read(1), BatteryNormalize.stateOfHealth(1))
    assertEquals(BatteryProbe.Read(100), BatteryNormalize.stateOfHealth(100))
    assertEquals(notReported, BatteryNormalize.stateOfHealth(Int.MIN_VALUE))
    assertEquals(notReported, BatteryNormalize.stateOfHealth(0))
    assertEquals(notReported, BatteryNormalize.stateOfHealth(-5))
    assertEquals(notReported, BatteryNormalize.stateOfHealth(101))
  }

  @Test
  fun `健康百分比 24 小时最多试一次，值和原因都能存取，读不懂按没试过`() {
    val denied = StateOfHealthCache(now, BatteryProbe.Unavailable(BatteryUnavailable.PERMISSION_DENIED))
    assertFalse(denied.isDue(now))
    assertFalse(denied.isDue(now + StateOfHealthCache.RETRY_INTERVAL_MS - 1))
    assertTrue(denied.isDue(now + StateOfHealthCache.RETRY_INTERVAL_MS))
    // 时钟往回拨过：马上再试。
    assertTrue(denied.isDue(now - 1))
    assertEquals(denied, StateOfHealthCache.fromJson(denied.toJson()))
    val read = StateOfHealthCache(now, BatteryProbe.Read(93))
    assertEquals(read, StateOfHealthCache.fromJson(read.toJson()))
    assertNull(StateOfHealthCache.fromJson(null))
    assertNull(StateOfHealthCache.fromJson("{"))
    assertNull(StateOfHealthCache.fromJson("""{"attemptedAtMs":0,"value":90}"""))
    assertNull(StateOfHealthCache.fromJson("""{"attemptedAtMs":5,"value":null,"reason":"WHAT"}"""))
  }

  // ---- 缓冲 ----

  private fun reading(atMs: Long = now, level: Int? = 80, plugged: Int? = 1) = BatteryReading(
    atMs = atMs,
    level = level,
    status = 2,
    plugged = plugged,
    health = 2,
    temperatureDeciC = 345,
    voltageMv = 4310,
    chargingState = BatteryProbe.Read(1),
    thermalStatus = 0,
  )

  private fun filled(count: Int): BatteryBuffer {
    var buffer = BatteryBuffer()
    repeat(count) { buffer = buffer.appended(reading(atMs = now + it)) }
    return buffer
  }

  @Test
  fun `seq 从 1 起逐条递增，样本只留 10 个字段`() {
    val buffer = filled(3)
    assertEquals(listOf(1L, 2L, 3L), buffer.samples.map { it.seq })
    assertEquals(4L, buffer.nextSeq)
    assertEquals(
      BatterySample(1, now, 80, 2, 1, 345, 4310, 2, 1, 0),
      buffer.samples.first(),
    )
  }

  @Test
  fun `缓冲最多 576 条，满了丢最旧的并累计丢弃数`() {
    val full = filled(BatteryBuffer.CAPACITY)
    assertEquals(576, full.samples.size)
    assertEquals(0L, full.dropped)
    val over = full.appended(reading()).appended(reading())
    assertEquals(576, over.samples.size)
    assertEquals(2L, over.dropped)
    assertEquals(3L, over.samples.first().seq)
    assertEquals(578L, over.samples.last().seq)
    assertEquals(579L, over.nextSeq)
  }

  @Test
  fun `心跳带最早的最多 96 条`() {
    val buffer = filled(200)
    val batch = buffer.batch()
    assertEquals(96, batch.size)
    assertEquals(1L, batch.first().seq)
    assertEquals(96L, batch.last().seq)
    assertEquals(3, filled(3).batch().size)
    assertTrue(BatteryBuffer().batch().isEmpty())
  }

  @Test
  fun `按本批最大 seq 确认删除，之后新采的不受影响，seq 不回退`() {
    val buffer = filled(100)
    val batch = buffer.batch()
    val report = BatteryReport(reading(), batch, buffer.dropped)
    assertEquals(96L, report.maxSeq)
    // 心跳在路上时闹钟又采了一条。
    val later = buffer.appended(reading())
    val acked = later.acknowledged(report.maxSeq!!)
    assertEquals(listOf(97L, 98L, 99L, 100L, 101L), acked.samples.map { it.seq })
    assertEquals(102L, acked.nextSeq)
    // 全部确认完再采，seq 接着往上走。
    val empty = acked.acknowledged(101)
    assertTrue(empty.samples.isEmpty())
    assertEquals(102L, empty.appended(reading()).samples.single().seq)
    assertNull(BatteryReport(reading(), emptyList(), 0).maxSeq)
  }

  @Test
  fun `缓冲存取一致，seq 与丢弃数跨重启保留`() {
    val buffer = filled(578)
    val restored = BatteryBuffer.restore(buffer.samplesJson(), buffer.nextSeq, buffer.dropped)
    assertEquals(buffer, restored)
    // 全部上报完：样本为空，seq 仍从存着的值接着往上。
    val drained = BatteryBuffer.restore("[]", 579, 2)
    assertEquals(579L, drained.appended(reading()).samples.single().seq)
  }

  @Test
  fun `样本读坏了按空缓冲处理，seq 与丢弃数照旧`() {
    for (bad in listOf("{", "not json", "{}", "")) {
      val restored = BatteryBuffer.restore(bad, 42, 7)
      assertTrue(restored.samples.isEmpty())
      assertEquals(42L, restored.nextSeq)
      assertEquals(7L, restored.dropped)
    }
    val fresh = BatteryBuffer.restore(null, 1, 0)
    assertEquals(BatteryBuffer(), fresh)
  }

  @Test
  fun `读得懂的行留下，坏行跳过，乱序与重复 seq 整理好，seq 不比已有的小`() {
    val json = """[
      [5, $now, 80, 2, 1, 345, 4310, 2, 1, 0],
      [3, $now, null, null, null, null, null, null, null, null],
      [5, $now, 81, 2, 1, 345, 4310, 2, 1, 0],
      [0, $now, 80, 2, 1, 345, 4310, 2, 1, 0],
      ["x", $now, 80, 2, 1, 345, 4310, 2, 1, 0],
      [6, $now, 80],
      "row",
      [7, $now, "80", 2, 1, 345, 4310, 2, 1, 0]
    ]"""
    // 存着的 nextSeq 比已有的小（例如那个键丢了）：取已有最大 seq + 1。
    val restored = BatteryBuffer.restore(json, 1, 0)
    assertEquals(listOf(3L, 5L, 7L), restored.samples.map { it.seq })
    assertEquals(BatterySample(3, now, null, null, null, null, null, null, null, null), restored.samples[0])
    assertEquals(80, restored.samples[1].level)
    // 类型不对的格子当 null。
    assertNull(restored.samples[2].level)
    assertEquals(8L, restored.nextSeq)
  }

  @Test
  fun `存着的样本超过容量时只留最新的 576 条，多出来的记进丢弃数`() {
    val rows = JSONArray()
    for (seq in 1..600L) rows.put(JSONArray(listOf(seq, now, 80, 2, 1, 345, 4310, 2, 1, 0)))
    val restored = BatteryBuffer.restore(rows.toString(), 601, 3)
    assertEquals(576, restored.samples.size)
    assertEquals(25L, restored.samples.first().seq)
    assertEquals(27L, restored.dropped)
  }

  // ---- 心跳 ----

  private fun heartbeat(battery: BatteryReport?) = Heartbeat(
    agentVersionCode = 5,
    agentVersionName = "0.2.0",
    isDeviceOwner = true,
    appliedPolicyVersion = 9,
    androidRelease = "16",
    sdkInt = 36,
    securityPatch = "2026-11-01",
    manufacturer = "LENOVO",
    model = "TB373FU",
    serialNumber = null,
    apps = emptyList(),
    policyProblems = emptyList(),
    sentAtMs = now,
    battery = battery,
  )

  @Test
  fun `心跳 battery 一节的形状照契约：current 17 个键、unavailable 只含读不到的、fields 固定顺序`() {
    val current = BatteryReading(
      atMs = now,
      level = 87, status = 2, plugged = 1, health = 2,
      temperatureDeciC = 345, voltageMv = 4310,
      technology = "Li-ion", present = true,
      cycleCount = BatteryProbe.Read(132),
      chargingState = BatteryProbe.Read(1),
      capacityLevel = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED),
      chargeCounterUah = BatteryProbe.Read(8_750_000),
      currentNowUa = BatteryProbe.Read(1_250_000),
      thermalStatus = 0,
      skinTemperatureC = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED),
      stateOfHealthPercent = BatteryProbe.Unavailable(BatteryUnavailable.PERMISSION_DENIED),
    )
    val samples = listOf(
      BatterySample(1201, now - 300_000, 88, 2, 1, 344, 4312, 2, 1, 0),
      BatterySample(1202, now, 87, 2, 1, null, 4310, 2, null, 0),
    )
    val json = JSONObject(AgentMessages.heartbeat(heartbeat(BatteryReport(current, samples, dropped = 4))))
    val battery = json.getJSONObject("battery")
    assertEquals(setOf("schema", "current", "unavailable", "samples"), battery.keyNames())
    assertEquals(1, battery.getInt("schema"))

    val cur = battery.getJSONObject("current")
    assertEquals(17, BatteryFields.CURRENT_KEYS.size)
    assertEquals(BatteryFields.CURRENT_KEYS.toSet(), cur.keyNames())
    assertEquals(now, cur.getLong("atMs"))
    assertEquals(87, cur.getInt("level"))
    assertEquals(2, cur.getInt("status"))
    assertEquals(1, cur.getInt("plugged"))
    assertEquals(2, cur.getInt("health"))
    assertEquals(345, cur.getInt("temperatureDeciC"))
    assertEquals(4310, cur.getInt("voltageMv"))
    assertEquals("Li-ion", cur.getString("technology"))
    assertTrue(cur.getBoolean("present"))
    assertEquals(132, cur.getInt("cycleCount"))
    assertEquals(1, cur.getInt("chargingState"))
    assertTrue(cur.isNull("capacityLevel"))
    assertEquals(8_750_000, cur.getInt("chargeCounterUah"))
    assertEquals(1_250_000, cur.getInt("currentNowUa"))
    assertEquals(0, cur.getInt("thermalStatus"))
    assertTrue(cur.isNull("skinTemperatureC"))
    assertTrue(cur.isNull("stateOfHealthPercent"))

    val unavailable = battery.getJSONObject("unavailable")
    assertEquals(setOf("capacityLevel", "skinTemperatureC", "stateOfHealthPercent"), unavailable.keyNames())
    assertEquals("NOT_REPORTED", unavailable.getString("capacityLevel"))
    assertEquals("NOT_REPORTED", unavailable.getString("skinTemperatureC"))
    assertEquals("PERMISSION_DENIED", unavailable.getString("stateOfHealthPercent"))

    val sampleJson = battery.getJSONObject("samples")
    assertEquals(setOf("fields", "rows", "dropped"), sampleJson.keyNames())
    val fields = sampleJson.getJSONArray("fields")
    assertEquals(
      listOf("seq", "atMs", "level", "status", "plugged", "temperatureDeciC", "voltageMv", "health", "chargingState", "thermalStatus"),
      (0 until fields.length()).map { fields.getString(it) },
    )
    assertEquals(4L, sampleJson.getLong("dropped"))
    val rows = sampleJson.getJSONArray("rows")
    assertEquals(2, rows.length())
    val first = rows.getJSONArray(0)
    assertEquals(10, first.length())
    assertEquals(listOf(1201L, now - 300_000, 88L, 2L, 1L, 344L, 4312L, 2L, 1L, 0L), (0 until 10).map { first.getLong(it) })
    val second = rows.getJSONArray(1)
    assertEquals(1202L, second.getLong(0))
    // 读不到的格子是 JSON null。
    assertTrue(second.isNull(5))
    assertTrue(second.isNull(8))
    assertEquals(0, second.getInt(9))
  }

  @Test
  fun `全都读到时 unavailable 是空对象，普通字段读不到照样出键（值为 null）`() {
    val all = BatteryReading(
      atMs = now,
      cycleCount = BatteryProbe.Read(1),
      chargingState = BatteryProbe.Read(1),
      capacityLevel = BatteryProbe.Read(3),
      chargeCounterUah = BatteryProbe.Read(1),
      currentNowUa = BatteryProbe.Read(0),
      skinTemperatureC = BatteryProbe.Read(31.2),
      stateOfHealthPercent = BatteryProbe.Read(95),
    )
    val battery = JSONObject(AgentMessages.heartbeat(heartbeat(BatteryReport(all, emptyList(), 0)))).getJSONObject("battery")
    assertEquals(0, battery.getJSONObject("unavailable").length())
    val cur = battery.getJSONObject("current")
    assertEquals(17, cur.length())
    for (key in listOf("level", "status", "plugged", "health", "temperatureDeciC", "voltageMv", "technology", "present", "thermalStatus")) {
      assertTrue(key, cur.has(key) && cur.isNull(key))
    }
    assertEquals(31.2, cur.getDouble("skinTemperatureC"), 0.0)
    assertEquals(0, cur.getInt("currentNowUa"))
    assertEquals(0, battery.getJSONObject("samples").getJSONArray("rows").length())
    assertEquals(0L, battery.getJSONObject("samples").getLong("dropped"))
  }

  @Test
  fun `读不到的能力类字段原因各自照报`() {
    val missing = BatteryReading(
      atMs = now,
      cycleCount = BatteryProbe.Unavailable(BatteryUnavailable.UNSUPPORTED_SDK),
      chargingState = BatteryProbe.Unavailable(BatteryUnavailable.UNSUPPORTED_SDK),
      capacityLevel = BatteryProbe.Unavailable(BatteryUnavailable.UNSUPPORTED_SDK),
      chargeCounterUah = BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED),
      currentNowUa = BatteryProbe.Unavailable(BatteryUnavailable.ERROR),
      skinTemperatureC = BatteryProbe.Unavailable(BatteryUnavailable.PERMISSION_DENIED),
      stateOfHealthPercent = BatteryProbe.Unavailable(BatteryUnavailable.PERMISSION_DENIED),
    )
    val battery = JSONObject(AgentMessages.heartbeat(heartbeat(BatteryReport(missing, emptyList(), 0)))).getJSONObject("battery")
    val unavailable = battery.getJSONObject("unavailable")
    assertEquals(
      mapOf(
        "cycleCount" to "UNSUPPORTED_SDK",
        "chargingState" to "UNSUPPORTED_SDK",
        "capacityLevel" to "UNSUPPORTED_SDK",
        "chargeCounterUah" to "NOT_REPORTED",
        "currentNowUa" to "ERROR",
        "skinTemperatureC" to "PERMISSION_DENIED",
        "stateOfHealthPercent" to "PERMISSION_DENIED",
      ),
      unavailable.keyNames().associateWith { unavailable.getString(it) },
    )
    val cur = battery.getJSONObject("current")
    for (key in unavailable.keyNames()) assertTrue(key, cur.isNull(key))
  }

  @Test
  fun `没有 battery 时心跳里连键都不出现（登记请求同形）`() {
    val json = JSONObject(AgentMessages.heartbeat(heartbeat(null)))
    assertFalse(json.has("battery"))
    assertEquals(5, json.getLong("agentVersionCode"))
    val enroll = JSONObject(AgentMessages.enrollmentRequest(EnrollmentParams("T", "1042", null), heartbeat(null)))
    assertFalse(enroll.getJSONObject("device").has("battery"))
  }
}
