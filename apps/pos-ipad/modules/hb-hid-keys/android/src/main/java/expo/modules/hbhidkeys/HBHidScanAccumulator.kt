package expo.modules.hbhidkeys

/**
 * 把扫码枪逐个敲进来的字符拼成一枪整码。只在 UI 线程上调用（按键分发线程），不做加锁。
 *
 * - 字符间隔超过 idleResetMs 视为上一段是误触残段，丢掉后重新开始，避免和下一枪拼成乱码；
 *   取值与 JS 侧隐藏输入框的残段丢弃时间（600ms）一致。扫码枪整码通常 < 150ms 敲完。
 * - 超过 maxLength 还没等到结束键，说明不是扫码（例如有人压住了某个键），整段丢弃。
 * - 结束键到来时残段已过期，同样丢弃，不提交。
 *
 * onDrop 只用于诊断计数（只给原因，不给内容），不参与拼码判断。
 */
internal class HBHidScanAccumulator(
  private val idleResetMs: Long = DEFAULT_IDLE_RESET_MS,
  private val maxLength: Int = DEFAULT_MAX_LENGTH,
  private val onDrop: (HidScanDropReason) -> Unit = {},
) {
  private val buffer = StringBuilder()
  private var lastCharAtMs = 0L

  val pendingLength: Int
    get() = buffer.length

  fun append(ch: Char, atMs: Long) {
    if (buffer.isNotEmpty() && atMs - lastCharAtMs > idleResetMs) {
      buffer.setLength(0)
      onDrop(HidScanDropReason.STALE_PARTIAL)
    }
    if (buffer.length >= maxLength) {
      buffer.setLength(0)
      onDrop(HidScanDropReason.OVER_LENGTH)
      return
    }
    buffer.append(ch)
    lastCharAtMs = atMs
  }

  /** 收到结束键：返回拼好的整码并清空；没有内容或残段已过期时返回 null。 */
  fun terminate(atMs: Long): String? {
    val stale = buffer.isNotEmpty() && atMs - lastCharAtMs > idleResetMs
    val value = if (stale) "" else buffer.toString()
    buffer.setLength(0)
    if (stale) {
      onDrop(HidScanDropReason.STALE_AT_TERMINATOR)
    } else if (value.isEmpty()) {
      onDrop(HidScanDropReason.EMPTY_TERMINATOR)
    }
    return value.ifEmpty { null }
  }

  fun reset() {
    if (buffer.isNotEmpty()) onDrop(HidScanDropReason.CAPTURE_RESET)
    buffer.setLength(0)
  }

  companion object {
    const val DEFAULT_IDLE_RESET_MS = 600L
    const val DEFAULT_MAX_LENGTH = 256
  }
}
