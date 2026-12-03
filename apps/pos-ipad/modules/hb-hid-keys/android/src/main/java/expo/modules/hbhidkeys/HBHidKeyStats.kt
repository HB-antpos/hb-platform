package expo.modules.hbhidkeys

import java.util.EnumMap

/** 按键被放行（不拦、照常交给页面）的原因，与 handleKey 里各个放行分支一一对应。 */
internal enum class HidKeyPassReason(val wireName: String) {
  CAPTURE_OFF("capture-off"),
  TEXT_FIELD_FOCUSED("text-field-focused"),
  NON_KEYBOARD_SOURCE("non-keyboard-source"),
  MULTIPLE_WITHOUT_CHARACTERS("multiple-without-characters"),
  CONTROL_COMBINATION("control-combination"),
  NON_BARCODE_KEY("non-barcode-key"),
  INTERCEPT_ERROR("intercept-error"),
}

/** 按键拦下了却没有变成一枪扫码的原因。按「丢掉一段」计次，不按字符计。 */
internal enum class HidScanDropReason(val wireName: String) {
  /** 下一个字符到来时，上一段残码已经过期。 */
  STALE_PARTIAL("stale-partial"),

  /** 结束键到来时，手里的残码已经过期。 */
  STALE_AT_TERMINATOR("stale-at-terminator"),

  OVER_LENGTH("over-length"),

  /** 只有结束键、没有任何字符。 */
  EMPTY_TERMINATOR("empty-terminator"),

  /** 拦截开关切换时手里还有半段。 */
  CAPTURE_RESET("capture-reset"),
}

internal data class HidKeyStatsWindow(
  val startedAtMs: Long,
  val endedAtMs: Long,
  val scans: Int,
  val interceptedKeys: Int,
  val passed: Map<HidKeyPassReason, Int>,
  val dropped: Map<HidScanDropReason, Int>,
  /** 最后一次收到实体按键的时刻，跨窗口保留；从没收到过为 null。 */
  val lastKeyAtMs: Long?,
)

/**
 * 扫码拦截的处理计数：区分「按键根本没进 App」「进来了但被放行」「拦下了但拼不成一枪」。
 *
 * 只记次数、原因和时间，不记任何字符、按键编号或条码内容。
 * 按键在主线程记、JS 线程取走，所以方法都加锁。
 */
internal class HBHidKeyStats(private val clock: () -> Long = System::currentTimeMillis) {
  private var windowStartedAtMs = clock()
  private var scans = 0
  private var interceptedKeys = 0
  private var lastKeyAtMs: Long? = null
  private val passCounts = EnumMap<HidKeyPassReason, Int>(HidKeyPassReason::class.java)
  private val dropCounts = EnumMap<HidScanDropReason, Int>(HidScanDropReason::class.java)

  @Synchronized
  fun recordKeyReceived() {
    lastKeyAtMs = clock()
  }

  @Synchronized
  fun recordIntercepted() {
    interceptedKeys += 1
  }

  @Synchronized
  fun recordScan() {
    scans += 1
  }

  @Synchronized
  fun recordPass(reason: HidKeyPassReason) {
    passCounts[reason] = (passCounts[reason] ?: 0) + 1
  }

  @Synchronized
  fun recordDrop(reason: HidScanDropReason) {
    dropCounts[reason] = (dropCounts[reason] ?: 0) + 1
  }

  /**
   * 取走当前时间窗的计数并清零。没有按键活动时各项为 0——「0 次」本身就是线索，
   * 要不要记由上层按时机决定。
   */
  @Synchronized
  fun drain(): HidKeyStatsWindow {
    val now = clock()
    val window = HidKeyStatsWindow(
      startedAtMs = windowStartedAtMs,
      endedAtMs = now,
      scans = scans,
      interceptedKeys = interceptedKeys,
      passed = LinkedHashMap(passCounts),
      dropped = LinkedHashMap(dropCounts),
      lastKeyAtMs = lastKeyAtMs,
    )
    windowStartedAtMs = now
    scans = 0
    interceptedKeys = 0
    passCounts.clear()
    dropCounts.clear()
    return window
  }
}
