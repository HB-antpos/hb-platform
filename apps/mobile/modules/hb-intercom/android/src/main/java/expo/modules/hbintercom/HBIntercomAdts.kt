package expo.modules.hbintercom

/**
 * 两端约定的声音格式：AAC-LC、16 kHz、单声道，每一帧前面带 7 字节 ADTS 头。
 * 带头的好处是每一段都能单独解码，声音流在任何位置断开也能重新对齐。
 */
internal object HBIntercomAdts {
  const val SAMPLE_RATE = 16_000
  const val CHANNELS = 1
  const val HEADER_SIZE = 7

  /** 一帧 1024 个采样，16 kHz 下是 64 毫秒；攒 4 帧（约 256 毫秒）上传一次。 */
  const val FRAMES_PER_CHUNK = 4

  private const val PROFILE_LC = 2
  private const val FREQUENCY_INDEX_16K = 8

  /** 解码器要的 AudioSpecificConfig：AAC-LC（2）、16 kHz（8）、单声道（1）→ 00010 1000 0001 000。 */
  val AUDIO_SPECIFIC_CONFIG = byteArrayOf(0x14, 0x08)

  fun header(payloadSize: Int): ByteArray {
    val length = payloadSize + HEADER_SIZE
    return byteArrayOf(
      0xFF.toByte(),
      0xF1.toByte(), // MPEG-4、无 CRC
      (((PROFILE_LC - 1) shl 6) or (FREQUENCY_INDEX_16K shl 2) or (CHANNELS shr 2)).toByte(),
      (((CHANNELS and 3) shl 6) or (length shr 11)).toByte(),
      ((length shr 3) and 0xFF).toByte(),
      (((length and 7) shl 5) or 0x1F).toByte(),
      0xFC.toByte(),
    )
  }

  /** 把网络上陆续到的字节切回一帧一帧的 AAC（去掉 ADTS 头）。字节可以在任何位置断开。 */
  class Parser {
    private var pending = ByteArray(0)

    fun push(data: ByteArray, length: Int = data.size): List<ByteArray> {
      pending += data.copyOfRange(0, length)
      val frames = ArrayList<ByteArray>()
      var position = 0
      while (pending.size - position >= HEADER_SIZE) {
        val first = pending[position].toInt() and 0xFF
        val second = pending[position + 1].toInt() and 0xFF
        // 同步字 12 位全 1、layer 两位是 0；对不上就往后挪一个字节重新找。
        if (first != 0xFF || (second and 0xF6) != 0xF0) {
          position++
          continue
        }
        val headerSize = if ((second and 1) == 1) HEADER_SIZE else HEADER_SIZE + 2
        val frameLength = ((pending[position + 3].toInt() and 3) shl 11) or
          ((pending[position + 4].toInt() and 0xFF) shl 3) or
          ((pending[position + 5].toInt() and 0xE0) shr 5)
        if (frameLength <= headerSize) {
          position++
          continue
        }
        if (pending.size - position < frameLength) break
        frames += pending.copyOfRange(position + headerSize, position + frameLength)
        position += frameLength
      }
      pending = pending.copyOfRange(position, pending.size)
      return frames
    }
  }
}
