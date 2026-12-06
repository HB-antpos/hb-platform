package com.hbweb.deviceagent.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 丢失模式高频定位的本机队列与补传。 */
class LostLocationsTest {
  private val fix = LocationFix(-33.8, 151.2, 12.5, "fused", 1_765_000_000_000)
  private val wifi = WifiSnapshot("x", "aa:bb:cc:dd:ee:ff")
  private val battery = BatterySnapshot(55, charging = false)

  private fun report(fix: LocationFix? = this.fix, stale: Boolean = false, error: LocationError? = null) =
    LocationReport(LocationReason.LOST, fix, stale, error, wifi, battery)

  private fun queue(vararg counts: Pair<Long, Int>): LostLocationQueue {
    var queue = LostLocationQueue()
    for ((caseId, count) in counts) repeat(count) { queue = queue.appended(caseId, report(), 1_000L + queue.nextSeq) }
    return queue
  }

  private class FakeQueue(var queue: LostLocationQueue) : LostQueueStore {
    override fun load() = queue
    override fun update(transform: (LostLocationQueue) -> LostLocationQueue): LostLocationQueue {
      queue = transform(queue)
      return queue
    }
  }

  /** 正常的主后台：全收，案件都还开着（[closed] 里的除外）。 */
  private fun accept(sent: MutableList<JSONObject>, closed: Set<Long> = emptySet()): (String) -> LostSendResult = { body ->
    val request = JSONObject(body)
    sent += request
    val points = request.getJSONArray("points")
    val ack = points.getJSONObject(points.length() - 1).getLong("seq")
    LostSendResult.Answered("""{"success":true,"data":{"ackSeq":$ack,"active":${request.getLong("caseId") !in closed}}}""")
  }

  // ---------------------------------------------------------------- 点

  @Test
  fun `上传的点照约定平铺`() {
    val json = LostPoint.of(101, 42, report(), attemptAtMs = 5).toJson()
    assertEquals(
      setOf(
        "seq", "capturedAtMs", "latitude", "longitude", "accuracyMeters", "provider", "stale", "wifiSsid", "wifiBssid",
        "batteryPercent", "charging", "errorCode",
      ),
      json.keys().asSequence().toSet(),
    )
    assertEquals(101L, json.getLong("seq"))
    assertEquals(1_765_000_000_000, json.getLong("capturedAtMs"))
    assertEquals(-33.8, json.getDouble("latitude"), 0.0)
    assertEquals("fused", json.getString("provider"))
    assertEquals("x", json.getString("wifiSsid"))
    assertEquals(55, json.getInt("batteryPercent"))
    assertFalse(json.getBoolean("charging"))
    assertFalse(json.getBoolean("stale"))
    assertTrue(json.isNull("errorCode"))
  }

  @Test
  fun `没取到坐标也记一条，带原因、Wi-Fi 和电量，时刻是这次尝试的`() {
    val point = LostPoint.of(1, 42, report(fix = null, error = LocationError.LOCATION_OFF), attemptAtMs = 777)
    assertEquals("LOCATION_OFF", point.errorCode)
    assertEquals(777L, point.capturedAtMs)
    assertNull(point.latitude)
    assertNull(point.longitude)
    assertEquals("aa:bb:cc:dd:ee:ff", point.wifiBssid)
    assertFalse(point.stale)
    assertEquals("NO_FIX", LostPoint.of(1, 42, report(fix = null), attemptAtMs = 777).errorCode)
  }

  @Test
  fun `只有系统缓存的旧位置时标 stale，时刻用这次尝试的`() {
    val point = LostPoint.of(1, 42, report(stale = true), attemptAtMs = 777)
    assertTrue(point.stale)
    assertEquals(777L, point.capturedAtMs)
    assertEquals(-33.8, point.latitude!!, 0.0)
    assertNull(point.errorCode)
  }

  // ---------------------------------------------------------------- 队列

  @Test
  fun `seq 从 1 起、跨案件不重置，删空了也不倒退`() {
    val queue = queue(42L to 2, 43L to 1)
    assertEquals(listOf(1L to 42L, 2L to 42L, 3L to 43L), queue.points.map { it.seq to it.caseId })
    val empty = queue.acknowledged(3)
    assertEquals(emptyList<LostPoint>(), empty.points)
    assertEquals(4L, empty.nextSeq)
    assertEquals(4L, LostLocationQueue.restore(empty.pointsJson(), empty.nextSeq).appended(44, report(), 1).points.single().seq)
  }

  @Test
  fun `最多留 2000 条，满了丢最旧的`() {
    val queue = queue(42L to LostLocationQueue.CAPACITY + 3)
    assertEquals(2000, queue.points.size)
    assertEquals(4L, queue.points.first().seq)
    assertEquals(2003L, queue.points.last().seq)
  }

  @Test
  fun `一批最多 100 条、只带同一个案件的`() {
    assertEquals((1L..100L).toList(), queue(42L to 150).batch().map { it.seq })
    val mixed = queue(42L to 3, 43L to 5)
    assertEquals(listOf(1L, 2L, 3L), mixed.batch().map { it.seq })
    assertEquals((4L..8L).toList(), mixed.acknowledged(3).batch().map { it.seq })
    assertEquals(emptyList<LostPoint>(), LostLocationQueue().batch())
  }

  @Test
  fun `正文不超过主后台的 64 KB，Wi-Fi 名称再怪也不会整批被拒`() {
    val nasty = LocationReport(LocationReason.LOST, fix, false, null, WifiSnapshot("\u0001".repeat(64), "aa:bb:cc:dd:ee:ff"), battery)
    var queue = LostLocationQueue()
    repeat(150) { queue = queue.appended(42, nasty, 1) }
    val batch = queue.batch()
    assertTrue(batch.size in 1 until 100)
    assertTrue(LostUploader.body(42, batch).toByteArray(Charsets.UTF_8).size <= 64 * 1024)
  }

  @Test
  fun `存取一致；点读坏了只丢点，seq 不倒退`() {
    var queue = queue(42L to 2)
    queue = queue.appended(43, LocationReport(LocationReason.LOST, null, false, LocationError.NO_FIX, null, null), 9)
    assertEquals(queue, LostLocationQueue.restore(queue.pointsJson(), queue.nextSeq))
    assertEquals(LostLocationQueue(emptyList(), 88), LostLocationQueue.restore("坏了", 88))
    assertEquals(LostLocationQueue(), LostLocationQueue.restore(null, 1))
    // 存着的下一个 seq 比已有的点还小（不该发生）：以点为准。
    assertEquals(4L, LostLocationQueue.restore(queue.pointsJson(), 1).nextSeq)
    assertEquals(1, LostLocationQueue.restore("""[[1,2],"x",${queue.points.first().toRow()}]""", 1).points.size)
  }

  // ---------------------------------------------------------------- 上传

  @Test
  fun `分批传完，按主后台确认的 seq 删`() {
    val store = FakeQueue(queue(42L to 230))
    val sent = mutableListOf<JSONObject>()
    assertEquals(emptySet<Long>(), LostUploader.drain(store, accept(sent)))
    assertEquals(listOf(100, 100, 30), sent.map { it.getJSONArray("points").length() })
    assertTrue(sent.all { it.keys().asSequence().toSet() == setOf("caseId", "points") && it.getLong("caseId") == 42L })
    assertEquals(0, store.queue.points.size)
  }

  @Test
  fun `一轮最多 5 批，剩下的下一轮再传`() {
    val store = FakeQueue(queue(42L to 620))
    val sent = mutableListOf<JSONObject>()
    LostUploader.drain(store, accept(sent))
    assertEquals(5, sent.size)
    assertEquals(120, store.queue.points.size)
  }

  @Test
  fun `主后台只确认了一部分：只删确认的，没进展就停`() {
    val store = FakeQueue(queue(42L to 10))
    var calls = 0
    LostUploader.drain(store) {
      calls++
      LostSendResult.Answered("""{"data":{"ackSeq":4,"active":true}}""")
    }
    assertEquals("第二次还是只确认到 4，没有进展，停下", 2, calls)
    assertEquals((5L..10L).toList(), store.queue.points.map { it.seq })
  }

  @Test
  fun `确认的数比这一批还大时，不删没传过的`() {
    val store = FakeQueue(queue(42L to 3, 43L to 2))
    var calls = 0
    LostUploader.drain(store) {
      calls++
      if (calls == 1) LostSendResult.Answered("""{"data":{"ackSeq":999,"active":true}}""") else LostSendResult.Failed(null)
    }
    assertEquals(listOf(4L, 5L), store.queue.points.map { it.seq })
  }

  @Test
  fun `明确拒收的整批丢掉，后面的照传，不会被一个坏点堵住`() {
    for (status in listOf(400, 404, 409, 413)) {
      val store = FakeQueue(queue(42L to 150))
      val sent = mutableListOf<JSONObject>()
      var first = true
      val ok = accept(sent)
      LostUploader.drain(store) { body ->
        if (first) {
          first = false
          LostSendResult.Failed(status)
        } else {
          ok(body)
        }
      }
      assertEquals(50, sent.single().getJSONArray("points").length())
      assertEquals(0, store.queue.points.size)
    }
  }

  @Test
  fun `连不上、凭据、超时、限流、服务端出错都留着，这一轮不再试`() {
    for (status in listOf(null, 401, 408, 429, 500, 503)) {
      val store = FakeQueue(queue(42L to 150))
      var calls = 0
      LostUploader.drain(store) {
        calls++
        LostSendResult.Failed(status)
      }
      assertEquals(1, calls)
      assertEquals(150, store.queue.points.size)
    }
  }

  @Test
  fun `应答读不懂时留着，也不当成案件结了`() {
    for (body in listOf("不是 JSON", "{}", """{"data":{"active":false}}""", """{"data":{"ackSeq":"10","active":true}}""")) {
      val store = FakeQueue(queue(42L to 10))
      assertEquals(emptySet<Long>(), LostUploader.drain(store) { LostSendResult.Answered(body) })
      assertEquals(10, store.queue.points.size)
    }
    assertEquals(LostUploadAnswer(5, active = true), LostUploadAnswer.parse("""{"ackSeq":5}"""))
    assertEquals(LostUploadAnswer(5, active = true), LostUploadAnswer.parse("""{"data":{"ackSeq":5,"active":"false"}}"""))
    assertEquals(LostUploadAnswer(5, active = false), LostUploadAnswer.parse("""{"data":{"ackSeq":5,"active":false}}"""))
  }

  @Test
  fun `换过案件时按案件分批，旧案件说结了不牵连新案件`() {
    val store = FakeQueue(queue(42L to 3, 43L to 2))
    val sent = mutableListOf<JSONObject>()
    val ended = LostUploader.drain(store, accept(sent, closed = setOf(42L)))
    assertEquals(listOf(42L, 43L), sent.map { it.getLong("caseId") })
    assertEquals(setOf(42L), ended)
    assertEquals(0, store.queue.points.size)
  }

  @Test
  fun `丢失模式的定位不复用 2 分钟内的旧结果`() {
    assertFalse(LocationPlanning.mayReuse(lastAttemptAtMs = 1_000, nowMs = 1_001, reason = LocationReason.LOST))
    assertTrue(LocationPlanning.mayReuse(lastAttemptAtMs = 1_000, nowMs = 1_001, reason = LocationReason.PERIODIC))
  }
}
