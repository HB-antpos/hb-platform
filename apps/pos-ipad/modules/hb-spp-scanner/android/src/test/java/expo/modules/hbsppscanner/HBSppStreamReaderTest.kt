package expo.modules.hbsppscanner

import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import org.junit.Assert.assertEquals
import org.junit.Test

class HBSppStreamReaderTest {
  @Test
  fun deliversEveryByteUnsignedUntilTheStreamEnds() {
    val received = mutableListOf<Int>()

    HBSppStreamReader.readUntilClosed(ByteArrayInputStream(byteArrayOf(0x39, 0x35, -1, 0x0d))) {
      received += it
    }

    assertEquals(listOf(0x39, 0x35, 0xff, 0x0d), received)
  }

  @Test
  fun aDroppedLinkEndsTheLoopWithoutThrowing() {
    val input = object : InputStream() {
      private var reads = 0
      override fun read(): Int = throw IOException("unused")
      override fun read(buffer: ByteArray): Int {
        reads += 1
        if (reads > 1) throw IOException("link lost")
        buffer[0] = 0x31
        return 1
      }
    }
    val batches = mutableListOf<List<Int>>()

    HBSppStreamReader.readUntilClosed(input) { batches += it }

    assertEquals(listOf(listOf(0x31)), batches)
  }
}
