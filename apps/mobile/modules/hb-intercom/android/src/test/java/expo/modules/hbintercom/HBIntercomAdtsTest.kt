package expo.modules.hbintercom

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class HBIntercomAdtsTest {
  private fun frame(payload: ByteArray) = HBIntercomAdts.header(payload.size) + payload

  @Test
  fun headerDescribesAacLc16kMono() {
    val header = HBIntercomAdts.header(200)
    // FF F1：同步字 + MPEG-4 + 无 CRC；60：AAC-LC、16 kHz；40：单声道
    assertArrayEquals(
      byteArrayOf(0xFF.toByte(), 0xF1.toByte(), 0x60, 0x40, 0x19, 0xFF.toByte(), 0xFC.toByte()),
      header,
    )
  }

  @Test
  fun parserSplitsFramesAcrossArbitraryNetworkBoundaries() {
    val first = ByteArray(37) { it.toByte() }
    val second = ByteArray(300) { (it * 7).toByte() }
    val stream = frame(first) + frame(second)
    // 一个字节一个字节地喂，结果必须和一次喂完一样
    val parser = HBIntercomAdts.Parser()
    val frames = stream.flatMap { parser.push(byteArrayOf(it)) }
    assertEquals(2, frames.size)
    assertArrayEquals(first, frames[0])
    assertArrayEquals(second, frames[1])
  }

  @Test
  fun parserResyncsAfterGarbageAndHonoursLength() {
    val payload = ByteArray(20) { 0x11 }
    val parser = HBIntercomAdts.Parser()
    val noisy = byteArrayOf(0x00, 0x7F, 0xFF.toByte(), 0x00) + frame(payload) + frame(payload)
    // 只交出前面一部分：length 之后的字节不能被读进去
    val cut = noisy.size - 5
    assertEquals(1, parser.push(noisy + ByteArray(8), cut).size)
    assertEquals(1, parser.push(noisy.copyOfRange(cut, noisy.size)).size)
  }

  @Test
  fun largestChunkStaysUnderServerLimit() {
    // 24 kbps 下一帧约 190 字节，留 4 倍余量也远小于服务端一段 32 KB 的上限
    assertEquals(true, HBIntercomAdts.FRAMES_PER_CHUNK * (768 + HBIntercomAdts.HEADER_SIZE) < 32 * 1024)
  }
}
