package expo.modules.hbprinter

import java.io.ByteArrayInputStream
import java.io.InputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HbPrinterSppStatusTest {
  private var now = 0L
  private val clock = { now }
  private val pause: (Long) -> Unit = { now += it }

  /** 过了 afterMs 之后才有字节可读。 */
  private fun delayed(afterMs: Long, vararg bytes: Int): InputStream {
    val source = ByteArrayInputStream(bytes.map(Int::toByte).toByteArray())
    return object : InputStream() {
      override fun available(): Int = if (now >= afterMs) source.available() else 0
      override fun read(): Int = source.read()
    }
  }

  @Test
  fun recognisesOnlyRealTimeStatusReplies() {
    // 在线、钱箱针脚高 / 低两种常见回应。
    assertTrue(HbPrinterSppStatus.isStatusReply(0x12))
    assertTrue(HbPrinterSppStatus.isStatusReply(0x16))
    assertFalse(HbPrinterSppStatus.isStatusReply(0x00))
    assertFalse(HbPrinterSppStatus.isStatusReply(0x13))
    assertFalse(HbPrinterSppStatus.isStatusReply(0x92))
    assertFalse(HbPrinterSppStatus.isStatusReply(0xff))
  }

  @Test
  fun waitsForTheReplyAndSkipsUnrelatedBytes() {
    assertTrue(HbPrinterSppStatus.awaitReply(delayed(300, 0x00, 0x12), 1_500, clock, pause))
    assertTrue(now in 300..320)
  }

  @Test
  fun givesUpAfterTheDeadlineWhenThePrinterStaysSilent() {
    assertFalse(HbPrinterSppStatus.awaitReply(delayed(10_000, 0x12), 1_500, clock, pause))
    assertTrue(now >= 1_500)
  }

  @Test
  fun unrelatedBytesAloneAreNotAnAcknowledgement() {
    assertFalse(HbPrinterSppStatus.awaitReply(delayed(0, 0x00, 0xff), 100, clock, pause))
  }

  @Test
  fun discardsStaleBytesBeforeWriting() {
    val input = delayed(0, 0x12, 0x12)
    HbPrinterSppStatus.discardPending(input)
    assertEquals(0, input.available())
  }

  @Test
  fun waitGrowsWithThePayloadAndIsCapped() {
    assertEquals(1_500L, HbPrinterSppStatus.waitMs(0))
    assertEquals(2_500L, HbPrinterSppStatus.waitMs(4_000))
    assertEquals(6_000L, HbPrinterSppStatus.waitMs(1_000_000))
  }

  @Test
  fun theQueryIsTheRealTimeStatusCommand() {
    assertEquals(listOf<Byte>(0x10, 0x04, 0x01), HbPrinterSppStatus.QUERY.toList())
  }
}
