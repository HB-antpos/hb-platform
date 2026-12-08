package com.hbweb.deviceagent.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.math.abs

class FindDeviceTest {
  private val now = 1_800_000_000_000L

  /** 安卓的 org.json 没有公开 keySet()，按 keys() 收集。 */
  private fun JSONObject.keyNames(): Set<String> = keys().asSequence().toSet()

  // ---- 策略 ----

  @Test
  fun `策略里没有 findDevice 按不启用处理，不算问题`() {
    val policy = PolicyParser.parse("""{"policyVersion":5}""")
    assertFalse(policy.findDevice.enabled)
    assertTrue(policy.problems.isEmpty())
    assertFalse(PolicyParser.parse("""{"policyVersion":5,"findDevice":null}""").findDevice.enabled)
  }

  @Test
  fun `findDevice 只认明确的 true`() {
    assertTrue(PolicyParser.parse("""{"policyVersion":5,"findDevice":{"enabled":true}}""").findDevice.enabled)
    assertFalse(PolicyParser.parse("""{"policyVersion":5,"findDevice":{"enabled":false}}""").findDevice.enabled)
    assertFalse(PolicyParser.parse("""{"policyVersion":5,"findDevice":{"enabled":"true"}}""").findDevice.enabled)
    assertFalse(PolicyParser.parse("""{"policyVersion":5,"findDevice":{"enabled":1}}""").findDevice.enabled)
    assertFalse(PolicyParser.parse("""{"policyVersion":5,"findDevice":{}}""").findDevice.enabled)
  }

  @Test
  fun `findDevice 不是对象时不启用并上报`() {
    val policy = PolicyParser.parse("""{"policyVersion":5,"findDevice":true}""")
    assertFalse(policy.findDevice.enabled)
    assertEquals(listOf("findDevice：格式不对，已按不启用处理"), policy.problems)
  }

  @Test
  fun `查找设备开着时通用限制对账不撤 no_config_location，关掉后照常撤`() {
    val applied = setOf("no_factory_reset", FindDeviceRules.LOCATION_RESTRICTION, "no_safe_boot")
    val desired = setOf("no_safe_boot")
    assertEquals(setOf("no_factory_reset"), FindDeviceRules.restrictionsToClear(applied, desired, findDeviceEnabled = true))
    assertEquals(
      setOf("no_factory_reset", FindDeviceRules.LOCATION_RESTRICTION),
      FindDeviceRules.restrictionsToClear(applied, desired, findDeviceEnabled = false),
    )
  }

  // ---- Wi-Fi ----

  @Test
  fun `Wi-Fi 名称去掉安卓加的引号，BSSID 转小写`() {
    assertEquals(WifiSnapshot("HB-Store", "aa:bb:cc:dd:ee:ff"), WifiSnapshot.normalize("\"HB-Store\"", "AA:BB:CC:DD:EE:FF"))
    // 不是 UTF-8 的名称安卓不加引号（显示成十六进制），原样保留。
    assertEquals(WifiSnapshot("4842", null), WifiSnapshot.normalize("4842", null))
    // 名称里本来就有的引号不动，只去首尾那一对。
    assertEquals(WifiSnapshot("a\"b", null), WifiSnapshot.normalize("\"a\"b\"", null))
  }

  @Test
  fun `读不到的占位值当成 null，两项都没有整节为 null`() {
    assertNull(WifiSnapshot.normalize("<unknown ssid>", "02:00:00:00:00:00"))
    assertNull(WifiSnapshot.normalize(null, null))
    assertNull(WifiSnapshot.normalize("\"\"", ""))
    assertEquals(WifiSnapshot(null, "aa:bb:cc:dd:ee:ff"), WifiSnapshot.normalize("<unknown ssid>", "aa:bb:cc:dd:ee:ff"))
    assertEquals(WifiSnapshot("HB-Store", null), WifiSnapshot.normalize("\"HB-Store\"", "02:00:00:00:00:00"))
    // 形状不对的 BSSID 不上报。
    assertEquals(WifiSnapshot("x", null), WifiSnapshot.normalize("x", "aa-bb-cc-dd-ee-ff"))
    assertEquals(WifiSnapshot("x", null), WifiSnapshot.normalize("x", "aa:bb:cc:dd:ee"))
  }

  // ---- 电量与位置 ----

  @Test
  fun `电量不在 0 到 100 之间当成读不到`() {
    assertEquals(BatterySnapshot(87, true), BatterySnapshot.of(87, true))
    assertNull(BatterySnapshot.of(Int.MIN_VALUE, false))
    assertNull(BatterySnapshot.of(101, false))
    assertEquals(BatterySnapshot(0, false), BatterySnapshot.of(0, false))
  }

  @Test
  fun `坐标不合法当没拿到，精度不合法只丢精度，提供者名截到 20 字符`() {
    assertNull(LocationFix.of(Double.NaN, 151.0, 10.0, "gps", now, now))
    assertNull(LocationFix.of(-91.0, 151.0, 10.0, "gps", now, now))
    assertNull(LocationFix.of(-32.0, 181.0, 10.0, "gps", now, now))
    val fix = LocationFix.of(-32.9283, 151.7817, Double.POSITIVE_INFINITY, "x".repeat(30), 0, now)!!
    assertNull(fix.accuracyMeters)
    assertEquals(20, fix.provider.length)
    // 系统给的时刻不合法时用现在。
    assertEquals(now, fix.capturedAtMs)
    assertEquals("unknown", LocationFix.of(0.0, 0.0, null, null, now, now)!!.provider)
  }

  @Test
  fun `提供者按 fused、network、gps 的顺序，系统没有或没开的跳过`() {
    assertEquals(listOf("fused", "network", "gps"), LocationPlanning.providersToTry(listOf("gps", "passive", "network", "fused")))
    assertEquals(listOf("network"), LocationPlanning.providersToTry(listOf("network", "passive")))
    assertEquals(emptyList<String>(), LocationPlanning.providersToTry(listOf("passive")))
  }

  @Test
  fun `30 秒的总预算平分给还没试的提供者`() {
    assertEquals(10_000, LocationPlanning.sliceMs(30_000, 3))
    // 第一个很快放弃，后面的多分。
    assertEquals(14_500, LocationPlanning.sliceMs(29_000, 2))
    assertEquals(0, LocationPlanning.sliceMs(0, 2))
    assertEquals(0, LocationPlanning.sliceMs(-5, 1))
    assertEquals(0, LocationPlanning.sliceMs(10_000, 0))
  }

  @Test
  fun `周期上报 2 分钟内取过就复用，locate 一律重新取`() {
    assertTrue(LocationPlanning.mayReuse(now - 60_000, now, LocationReason.PERIODIC))
    assertTrue(LocationPlanning.mayReuse(now - LocationPlanning.REUSE_WINDOW_MS, now, LocationReason.PERIODIC))
    assertFalse(LocationPlanning.mayReuse(now - LocationPlanning.REUSE_WINDOW_MS - 1, now, LocationReason.PERIODIC))
    assertFalse(LocationPlanning.mayReuse(now - 1_000, now, LocationReason.LOCATE))
    assertFalse(LocationPlanning.mayReuse(null, now, LocationReason.PERIODIC))
    // 时钟被往回拨：不复用。
    assertFalse(LocationPlanning.mayReuse(now + 5_000, now, LocationReason.PERIODIC))
  }

  @Test(timeout = 20_000)
  fun `等位置：来了就返回，到点放弃，中途叫停不用等到点`() {
    val never = CountDownLatch(1)
    fun elapsedMs(block: () -> Unit): Long {
      val startedAt = System.nanoTime()
      block()
      return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
    }

    // 来了就返回：已经到手的，叫停了也算等到。
    assertTrue(LocationPlanning.awaitFix(CountDownLatch(0), 30_000) { true })
    val soon = CountDownLatch(1)
    thread { Thread.sleep(50); soon.countDown() }
    assertTrue(elapsedMs { assertTrue(LocationPlanning.awaitFix(soon, 30_000) { false }) } < 5_000)

    // 到点放弃：不会因为分段等就多等或少等。
    val full = elapsedMs { assertFalse(LocationPlanning.awaitFix(never, 700) { false }) }
    assertTrue("等了 $full 毫秒", full in 700..5_000)
    assertFalse(LocationPlanning.awaitFix(never, 0) { false })

    // 叫停：一开始就叫停的一刻不等；中途叫停的最多晚一小段发现。
    assertTrue(elapsedMs { assertFalse(LocationPlanning.awaitFix(never, 30_000) { true }) } < LocationPlanning.CANCEL_CHECK_MS)
    var checks = 0
    val stopped = elapsedMs { assertFalse(LocationPlanning.awaitFix(never, 30_000) { ++checks > 1 }) }
    assertTrue("叫停后等了 $stopped 毫秒", stopped < 5_000)
  }

  @Test
  fun `缓存的旧位置里取最新的`() {
    val old = LocationFix.of(1.0, 1.0, null, "gps", now - 10_000, now)!!
    val newer = LocationFix.of(2.0, 2.0, null, "network", now - 1_000, now)!!
    assertEquals(newer, LocationPlanning.newest(listOf(old, newer)))
    assertNull(LocationPlanning.newest(emptyList()))
  }

  // ---- 心跳 ----

  private fun heartbeat(location: LocationReport?, sound: SoundStatus?, wake: WakeChannelStatus?) = Heartbeat(
    agentVersionCode = 4,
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
    location = location,
    sound = sound,
    wakeChannel = wake,
  )

  @Test
  fun `查找设备开着时心跳带三节，形状照约定`() {
    val fix = LocationFix.of(-32.9283, 151.7817, 35.0, "fused", now - 1_000, now)!!
    val location = LocationReport(
      reason = LocationReason.PERIODIC,
      fix = fix,
      stale = false,
      error = null,
      wifi = WifiSnapshot("HB-Store", "aa:bb:cc:dd:ee:ff"),
      battery = BatterySnapshot(87, true),
    )
    val sound = SoundStatus(
      DndState.OFF,
      ringing = false,
      lastRing = RingRecord(now - 120_000, now - 60_000, RingEndReason.TIMEOUT),
      media = MediaVolume(volume = 0, maxVolume = 15, muted = true, masterMuted = false, outputs = listOf(MediaOutput.SPEAKER, MediaOutput.HDMI)),
    )
    val json = JSONObject(AgentMessages.heartbeat(heartbeat(location, sound, WakeChannelStatus(WakeChannelState.CONNECTED, now))))

    val loc = json.getJSONObject("location")
    assertEquals(
      setOf("reason", "capturedAtMs", "latitude", "longitude", "accuracyMeters", "provider", "stale", "error", "wifi", "battery"),
      loc.keyNames(),
    )
    assertEquals("periodic", loc.getString("reason"))
    assertEquals(now - 1_000, loc.getLong("capturedAtMs"))
    assertEquals(-32.9283, loc.getDouble("latitude"), 0.0)
    assertEquals(151.7817, loc.getDouble("longitude"), 0.0)
    assertEquals(35.0, loc.getDouble("accuracyMeters"), 0.0)
    assertEquals("fused", loc.getString("provider"))
    assertFalse(loc.getBoolean("stale"))
    assertTrue(loc.isNull("error"))
    assertEquals("HB-Store", loc.getJSONObject("wifi").getString("ssid"))
    assertEquals("aa:bb:cc:dd:ee:ff", loc.getJSONObject("wifi").getString("bssid"))
    assertEquals(87, loc.getJSONObject("battery").getInt("percent"))
    assertTrue(loc.getJSONObject("battery").getBoolean("charging"))

    val soundJson = json.getJSONObject("sound")
    assertEquals(setOf("dnd", "ringing", "lastRing", "media"), soundJson.keyNames())
    assertEquals("OFF", soundJson.getString("dnd"))
    assertFalse(soundJson.getBoolean("ringing"))
    val lastRing = soundJson.getJSONObject("lastRing")
    assertEquals(now - 120_000, lastRing.getLong("startedAtMs"))
    assertEquals(now - 60_000, lastRing.getLong("endedAtMs"))
    assertEquals("TIMEOUT", lastRing.getString("endedBy"))
    val media = soundJson.getJSONObject("media")
    assertEquals(setOf("volume", "maxVolume", "muted", "masterMuted", "outputs"), media.keyNames())
    assertEquals(0, media.getInt("volume"))
    assertEquals(15, media.getInt("maxVolume"))
    assertTrue(media.getBoolean("muted"))
    assertFalse(media.getBoolean("masterMuted"))
    assertEquals("""["SPEAKER","HDMI"]""", media.getJSONArray("outputs").toString())

    val wake = json.getJSONObject("wakeChannel")
    assertEquals(setOf("state", "lastOkAtMs"), wake.keyNames())
    assertEquals("CONNECTED", wake.getString("state"))
    assertEquals(now, wake.getLong("lastOkAtMs"))
  }

  @Test
  fun `拿不到位置时坐标全为 null，Wi-Fi 和电量照带；正在响时结束时刻为 null`() {
    val location = LocationReport(LocationReason.LOCATE, null, stale = true, error = LocationError.NO_FIX, wifi = null, battery = BatterySnapshot(5, false))
    val sound = SoundStatus(DndState.NONE, ringing = true, lastRing = RingRecord(now, null, null))
    val json = JSONObject(AgentMessages.heartbeat(heartbeat(location, sound, WakeChannelStatus(WakeChannelState.OFF, null))))
    val loc = json.getJSONObject("location")
    assertEquals("locate", loc.getString("reason"))
    for (key in listOf("capturedAtMs", "latitude", "longitude", "accuracyMeters", "provider", "wifi")) assertTrue(key, loc.isNull(key))
    // 没有坐标时 stale 一定是 false。
    assertFalse(loc.getBoolean("stale"))
    assertEquals("NO_FIX", loc.getString("error"))
    assertEquals(5, loc.getJSONObject("battery").getInt("percent"))
    val ring = json.getJSONObject("sound").getJSONObject("lastRing")
    assertTrue(ring.isNull("endedAtMs"))
    assertTrue(ring.isNull("endedBy"))
    assertTrue(json.getJSONObject("sound").getBoolean("ringing"))
    assertTrue(json.getJSONObject("wakeChannel").isNull("lastOkAtMs"))
    assertEquals("OFF", json.getJSONObject("wakeChannel").getString("state"))
    assertTrue(JSONObject(AgentMessages.heartbeat(heartbeat(location, SoundStatus(DndState.ALARMS, false, null), null)))
      .getJSONObject("sound").isNull("lastRing"))
  }

  @Test
  fun `媒体音量读不到时为 null；安卓 12 不知道从哪里出声、不是设备所有者读不到整机静音，也是 null`() {
    assertTrue(SoundStatus(DndState.OFF, false, null).toJson().isNull("media"))
    val media = MediaVolume(volume = 7, maxVolume = 15, muted = false, masterMuted = null, outputs = null).toJson()
    assertEquals(7, media.getInt("volume"))
    assertTrue(media.isNull("masterMuted"))
    assertTrue(media.isNull("outputs"))
  }

  @Test
  fun `出声位置由系统的设备类型映射，不认识的归其他`() {
    val expected = mapOf(
      2 to MediaOutput.SPEAKER,
      24 to MediaOutput.SPEAKER,
      9 to MediaOutput.HDMI,
      10 to MediaOutput.HDMI,
      29 to MediaOutput.HDMI,
      8 to MediaOutput.BLUETOOTH,
      27 to MediaOutput.BLUETOOTH,
      4 to MediaOutput.WIRED,
      22 to MediaOutput.USB,
      13 to MediaOutput.OTHER,
      99 to MediaOutput.OTHER,
    )
    for ((type, output) in expected) assertEquals("type=$type", output, MediaOutput.fromDeviceType(type))
  }

  @Test
  fun `查找设备关着时心跳里三节都不带（连键都没有）`() {
    val json = JSONObject(AgentMessages.heartbeat(heartbeat(null, null, null)))
    assertFalse(json.has("location"))
    assertFalse(json.has("sound"))
    assertFalse(json.has("wakeChannel"))
    // 旧字段不受影响。
    assertEquals(4, json.getLong("agentVersionCode"))
  }

  // ---- 指令 ----

  @Test
  fun `查找设备关着时三种指令都回 FAILED DISABLED`() {
    for (type in FindDeviceCommands.TYPES) {
      assertEquals(
        FindDeviceCommandPlan.Reject(CommandOutcome.FAILED, "DISABLED"),
        FindDeviceCommands.plan(type, enabled = false, unlocked = true),
      )
    }
  }

  @Test
  fun `未解锁时定位和响铃不执行，停止响铃照常`() {
    assertEquals(
      FindDeviceCommandPlan.Reject(CommandOutcome.FAILED, "NOT_UNLOCKED"),
      FindDeviceCommands.plan(FindDeviceCommands.LOCATE, enabled = true, unlocked = false),
    )
    assertEquals(
      FindDeviceCommandPlan.Reject(CommandOutcome.FAILED, "NOT_UNLOCKED"),
      FindDeviceCommands.plan(FindDeviceCommands.RING, enabled = true, unlocked = false),
    )
    assertEquals(FindDeviceCommandPlan.Execute, FindDeviceCommands.plan(FindDeviceCommands.STOP_RING, enabled = true, unlocked = false))
    for (type in FindDeviceCommands.TYPES) {
      assertEquals(FindDeviceCommandPlan.Execute, FindDeviceCommands.plan(type, enabled = true, unlocked = true))
    }
  }

  @Test
  fun `定位指令的结果照约定`() {
    fun report(fix: LocationFix?, stale: Boolean = false, error: LocationError? = null) =
      LocationReport(LocationReason.LOCATE, fix, stale, error, null, null)
    val fix = LocationFix.of(-32.9, 151.7, 34.6, "fused", now, now)!!
    assertEquals(CommandOutcome.DONE to "fused 35m", FindDeviceCommands.locateOutcome(report(fix)))
    assertEquals(CommandOutcome.DONE to "fused 35m stale", FindDeviceCommands.locateOutcome(report(fix, stale = true)))
    assertEquals(CommandOutcome.DONE to "gps", FindDeviceCommands.locateOutcome(report(LocationFix.of(1.0, 1.0, null, "gps", now, now))))
    assertEquals(CommandOutcome.FAILED to "NO_FIX", FindDeviceCommands.locateOutcome(report(null, error = LocationError.NO_FIX)))
    assertEquals(CommandOutcome.FAILED to "LOCATION_OFF", FindDeviceCommands.locateOutcome(report(null, error = LocationError.LOCATION_OFF)))
    assertEquals(
      CommandOutcome.FAILED to "PERMISSION_DENIED",
      FindDeviceCommands.locateOutcome(report(null, error = LocationError.PERMISSION_DENIED)),
    )
    // 没坐标又没写原因（不该出现）：按 NO_FIX。
    assertEquals(CommandOutcome.FAILED to "NO_FIX", FindDeviceCommands.locateOutcome(report(null)))
  }

  @Test
  fun `响铃与停止响铃的结果照约定`() {
    assertEquals(CommandOutcome.DONE to "STARTED", FindDeviceCommands.ringOutcome(null))
    assertEquals(CommandOutcome.FAILED to "AUDIO_ERROR", FindDeviceCommands.ringOutcome(FindDeviceCommands.AUDIO_ERROR))
    assertEquals(CommandOutcome.DONE to "STOPPED", FindDeviceCommands.stopOutcome(wasRinging = true))
    assertEquals(CommandOutcome.DONE to "NOT_RINGING", FindDeviceCommands.stopOutcome(wasRinging = false))
  }

  // ---- 响铃 ----

  @Test
  fun `勿扰状态按 NotificationManager 的常量映射`() {
    assertEquals(DndState.UNKNOWN, DndState.fromInterruptionFilter(0))
    assertEquals(DndState.OFF, DndState.fromInterruptionFilter(1))
    assertEquals(DndState.PRIORITY, DndState.fromInterruptionFilter(2))
    assertEquals(DndState.NONE, DndState.fromInterruptionFilter(3))
    assertEquals(DndState.ALARMS, DndState.fromInterruptionFilter(4))
    assertEquals(DndState.UNKNOWN, DndState.fromInterruptionFilter(99))
  }

  @Test
  fun `响铃记录：开始记原值，结束清掉还原信息，存取一致`() {
    val started = RingRuntime().started(now, originalAlarmVolume = 3, masterMuted = true)
    assertTrue(started.last!!.open)
    assertTrue(started.needsRestore)
    assertEquals(started, RingRuntime.fromJson(started.toJson()))

    // 正在响时又响一次：重新计时，原值不动。
    val restarted = started.restarted(now + 10_000)
    assertEquals(now + 10_000, restarted.last!!.startedAtMs)
    assertEquals(3, restarted.alarmVolumeToRestore)
    assertTrue(restarted.masterMutedToRestore)

    val ended = restarted.ended(now + 20_000, RingEndReason.LOCAL_STOP)
    assertEquals(RingRecord(now + 10_000, now + 20_000, RingEndReason.LOCAL_STOP), ended.last)
    assertFalse(ended.needsRestore)
    assertEquals(ended, RingRuntime.fromJson(ended.toJson()))
    // 已经结束的不会被再次改写。
    assertEquals(ended.last, ended.ended(now + 99_000, RingEndReason.TIMEOUT).last)
  }

  @Test
  fun `进程在响的时候被结束：下次记成 ERROR，结束时刻不晚于开始后 60 秒`() {
    val open = RingRuntime().started(now, 5, false)
    val recovered = open.interrupted(now + 10 * 60_000)
    assertEquals(RingRecord(now, now + RingRuntime.RING_DURATION_MS, RingEndReason.ERROR), recovered.last)
    assertFalse(recovered.needsRestore)
    // 很快就被结束：结束时刻取现在。
    assertEquals(now + 5_000, open.interrupted(now + 5_000).last!!.endedAtMs)
    // 时钟被往回拨也不早于开始时刻。
    assertEquals(now, open.interrupted(now - 50_000).last!!.endedAtMs)
    // 已经结束的只清掉还原信息。
    val closed = RingRuntime(RingRecord(now, now + 1, RingEndReason.TIMEOUT), alarmVolumeToRestore = 2)
    assertEquals(RingRuntime(closed.last), closed.interrupted(now + 100))
  }

  @Test
  fun `响铃记录读不懂按从没响过`() {
    assertEquals(RingRuntime(), RingRuntime.fromJson(null))
    assertEquals(RingRuntime(), RingRuntime.fromJson("{坏的"))
    assertNull(RingRuntime.fromJson("""{"last":{"startedAtMs":0}}""").last)
  }

  @Test
  fun `蜂鸣一个循环 1 秒：三声、首尾淡入淡出、停顿处无声`() {
    val rate = BeepPattern.SAMPLE_RATE
    val pcm = BeepPattern.pcm16()
    assertEquals(rate, pcm.size)
    assertEquals(1000, BeepPattern.SEGMENTS.sumOf { it.second })
    assertEquals(3, BeepPattern.SEGMENTS.count { it.first })
    val peak = pcm.maxOf { abs(it.toInt()) }
    assertTrue(peak <= (BeepPattern.AMPLITUDE * Short.MAX_VALUE).toInt() + 1)
    assertTrue(peak > 0.8 * Short.MAX_VALUE)
    // 每声开头是 0（淡入），第一个停顿段全是 0。
    assertEquals(0, pcm[0].toInt())
    val firstGapStart = 150 * rate / 1000
    val firstGapEnd = firstGapStart + 80 * rate / 1000
    assertTrue((firstGapStart until firstGapEnd).all { pcm[it].toInt() == 0 })
    // 最后一段停顿到循环末尾都是 0，循环接缝不会「咔哒」。
    assertTrue((pcm.size - 390 * rate / 1000 until pcm.size).all { pcm[it].toInt() == 0 })
  }
}
