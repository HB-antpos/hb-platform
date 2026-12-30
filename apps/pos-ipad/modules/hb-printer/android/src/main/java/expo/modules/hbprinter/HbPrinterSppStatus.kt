package expo.modules.hbprinter

import java.io.InputStream

/**
 * 经典蓝牙打印的回读确认。
 *
 * RFCOMM 的 flush 只说明字节交给了系统，ESC/POS 打印机也不会主动回执，原先一律记 unknown
 *（每张小票都是「结果未知」、钱箱每次 Unknown）。写完指令后向打印机要一次实时状态（DLE EOT 1）：
 * RFCOMM 按序投递，收到回应说明前面的字节已经到了打印机。
 * 它与 BLE 读屏障同级：只证明「送达」，不证明纸已打出或钱箱已弹开。
 */
internal object HbPrinterSppStatus {
  /** DLE EOT 1：传送打印机实时状态。不走纸、不开钱箱。 */
  val QUERY = byteArrayOf(0x10, 0x04, 0x01)

  /** 连续这么多次要不到回应，本次连接内就不再查询（该打印机不支持），避免每次白等。 */
  const val MISS_LIMIT = 2

  private const val BASE_WAIT_MS = 1_500L
  private const val MAX_WAIT_MS = 6_000L

  /** 长小票和位图写进系统缓冲后还要传一阵子，按偏慢的串口速率多给时间。 */
  private const val ASSUMED_BYTES_PER_SECOND = 4_000L
  private const val POLL_MS = 20L

  fun waitMs(dataSize: Int): Long =
    (BASE_WAIT_MS + dataSize * 1_000L / ASSUMED_BYTES_PER_SECOND).coerceAtMost(MAX_WAIT_MS)

  /** 实时状态回应的固定位：bit0=0、bit1=1、bit4=1、bit7=0，用来和打印机主动上报的其它字节区分。 */
  fun isStatusReply(value: Int): Boolean = value and 0x93 == 0x12

  /** 丢掉连接上积压的旧字节（上一次迟到的回应、主动上报的状态），免得被当成这次的回应。 */
  fun discardPending(input: InputStream) {
    while (input.available() > 0) {
      if (input.read() < 0) return
    }
  }

  /** 在时限内等到一个状态回应返回 true；只在有字节可读时读，不会阻塞在 read 上。 */
  fun awaitReply(
    input: InputStream,
    timeoutMs: Long,
    clock: () -> Long = { System.nanoTime() / 1_000_000L },
    pause: (Long) -> Unit = Thread::sleep,
  ): Boolean {
    val deadline = clock() + timeoutMs
    while (true) {
      while (input.available() > 0) {
        val value = input.read()
        if (value < 0) return false
        if (isStatusReply(value)) return true
      }
      if (clock() >= deadline) return false
      pause(POLL_MS)
    }
  }
}
