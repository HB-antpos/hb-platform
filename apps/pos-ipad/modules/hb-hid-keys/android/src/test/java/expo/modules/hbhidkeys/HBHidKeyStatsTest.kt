package expo.modules.hbhidkeys

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HBHidKeyStatsTest {
  private var now = 1_000L
  private val stats = HBHidKeyStats(clock = { now })

  @Test
  fun idleWindowReportsZeroCounts() {
    now = 3_000L
    val window = stats.drain()

    assertEquals(1_000L, window.startedAtMs)
    assertEquals(3_000L, window.endedAtMs)
    assertEquals(0, window.scans)
    assertEquals(0, window.interceptedKeys)
    assertTrue(window.passed.isEmpty() && window.dropped.isEmpty())
    assertNull(window.lastKeyAtMs)
  }

  @Test
  fun countsAccumulateByReasonAndResetAfterDrain() {
    stats.recordPass(HidKeyPassReason.TEXT_FIELD_FOCUSED)
    stats.recordPass(HidKeyPassReason.TEXT_FIELD_FOCUSED)
    stats.recordPass(HidKeyPassReason.CAPTURE_OFF)
    stats.recordDrop(HidScanDropReason.OVER_LENGTH)
    stats.recordIntercepted()
    stats.recordScan()
    now = 2_000L
    stats.recordKeyReceived()
    now = 5_000L

    val window = stats.drain()
    assertEquals(1_000L, window.startedAtMs)
    assertEquals(5_000L, window.endedAtMs)
    assertEquals(1, window.scans)
    assertEquals(1, window.interceptedKeys)
    assertEquals(
      mapOf(HidKeyPassReason.CAPTURE_OFF to 1, HidKeyPassReason.TEXT_FIELD_FOCUSED to 2),
      window.passed,
    )
    assertEquals(mapOf(HidScanDropReason.OVER_LENGTH to 1), window.dropped)
    assertEquals(2_000L, window.lastKeyAtMs)
    assertEquals(0, stats.drain().scans)
  }

  @Test
  fun lastKeyTimeSurvivesTheWindowBoundary() {
    stats.recordKeyReceived()
    stats.recordScan()
    stats.drain()

    stats.recordPass(HidKeyPassReason.CAPTURE_OFF)
    assertEquals(1_000L, stats.drain().lastKeyAtMs)
  }

  /** 加了丢弃回调后，拼码结果必须与不带回调时逐步一致。 */
  @Test
  fun dropReportingDoesNotChangeWhatTheAccumulatorReturns() {
    fun run(accumulator: HBHidScanAccumulator): List<String?> {
      val results = mutableListOf<String?>()
      "9528503822011".forEachIndexed { index, ch -> accumulator.append(ch, 1_000L + index * 5) }
      results += accumulator.terminate(1_070L)
      results += accumulator.terminate(1_080L)
      accumulator.append('x', 2_000L)
      "12".forEachIndexed { index, ch -> accumulator.append(ch, 3_000L + index) }
      results += accumulator.terminate(3_010L)
      accumulator.append('y', 4_000L)
      results += accumulator.terminate(4_700L)
      "123456789012345".forEachIndexed { index, ch -> accumulator.append(ch, 5_000L + index) }
      results += accumulator.terminate(5_020L)
      accumulator.append('z', 6_000L)
      accumulator.reset()
      results += accumulator.terminate(6_010L)
      return results
    }

    val reasons = mutableListOf<HidScanDropReason>()
    val observed = run(HBHidScanAccumulator(maxLength = 14, onDrop = { reasons += it }))

    assertEquals(run(HBHidScanAccumulator(maxLength = 14)), observed)
    assertEquals(listOf("9528503822011", null, "12", null, null, null), observed)
    assertEquals(
      listOf(
        HidScanDropReason.EMPTY_TERMINATOR,
        HidScanDropReason.STALE_PARTIAL,
        HidScanDropReason.STALE_AT_TERMINATOR,
        // 超长整段丢弃后缓冲已空，随后的结束键记一次空结束键。
        HidScanDropReason.OVER_LENGTH,
        HidScanDropReason.EMPTY_TERMINATOR,
        HidScanDropReason.CAPTURE_RESET,
        HidScanDropReason.EMPTY_TERMINATOR,
      ),
      reasons,
    )
  }
}
