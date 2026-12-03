package expo.modules.hbhidkeys

import android.app.Activity
import android.util.Log
import android.view.InputDevice
import android.view.KeyEvent
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

internal const val SCAN_EVENT_NAME = "onScan"

/** logcat 标签。只记安装、开关和每枪的码长，不记录条码内容。 */
private const val LOG_TAG = "HBHidKeys"

/**
 * 安卓平板：USB / 蓝牙键盘模式（HID）扫码枪的按键拦截。
 *
 * 为什么不用隐藏输入框：安卓上只要有输入框聚焦，按键先交给输入法。三星键盘会因此弹出实体键盘工具栏
 * （收银页每扫一枪被挤上去再落回来）、自己吃掉回车，连扫时还会丢字符；输入框一旦失焦，
 * 字符就没地方去，回车 / Tab 还会落到焦点所在的按钮上。
 *
 * 做法：JS 在扫码场景启用时调用 setCaptureEnabled(true)，并且不再渲染隐藏输入框；本模块在
 * Activity 窗口回调层截下实体键盘的字符和回车 / Tab，拼成整码后发 onScan 事件给 JS。
 * 只要有真实输入框（搜索、改价、手动输码）拿着焦点就放行，按原来的方式打字。
 */
class HBHidKeysModule : Module() {
  /** 只记次数与原因的诊断计数，不参与任何拦截判断（见 HBHidKeyStats）。 */
  private val stats = HBHidKeyStats()
  private val accumulator = HBHidScanAccumulator(onDrop = stats::recordDrop)

  @Volatile
  private var captureEnabled = false

  override fun definition() = ModuleDefinition {
    Name("HBHidKeys")

    Events(SCAN_EVENT_NAME)

    Function("setCaptureEnabled") { enabled: Boolean ->
      captureEnabled = enabled
      val activity = appContext.currentActivity
      Log.i(LOG_TAG, "setCaptureEnabled enabled=$enabled activity=${activity?.javaClass?.simpleName}")
      activity?.runOnUiThread {
        // 拼码器只在 UI 线程上读写；切换开关时顺带清掉残段。
        accumulator.reset()
        if (enabled) installOn(activity)
      }
    }

    Function("isCaptureEnabled") {
      captureEnabled
    }

    // 取走自上次以来的按键处理计数。
    Function("drainKeyStats") {
      keyStatsPayload(stats.drain())
    }

    // 主窗口当时有没有焦点、焦点在哪类控件上（只给类名）。焦点在弹窗 / 悬浮窗时按键根本到不了
    // 这里、计数会是 0，靠这两项和扫码枪断链区分开。读视图状态要在主线程。
    AsyncFunction("getWindowFocus") {
      val activity = appContext.currentActivity
      mapOf(
        "windowFocused" to activity?.hasWindowFocus(),
        "focusedView" to activity?.currentFocus?.javaClass?.simpleName,
      )
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersForeground {
      appContext.currentActivity?.let { activity -> activity.runOnUiThread { installOn(activity) } }
    }

    OnDestroy {
      captureEnabled = false
      appContext.currentActivity?.let { activity -> activity.runOnUiThread { uninstallFrom(activity) } }
    }
  }

  /** 在 Activity 窗口回调外包一层；已经是本实例装的就跳过，旧实例（JS 重载前）装的先拆掉。 */
  private fun installOn(activity: Activity) {
    val window = activity.window ?: return
    val current = window.callback ?: return
    if (current is HBHidKeyWindowCallback) {
      if (current.owner === this) return
      window.callback = current.delegate
    }
    val base = window.callback ?: return
    window.callback = HBHidKeyWindowCallback(base, this) { event ->
      try {
        handleKey(activity, event)
      } catch (error: Throwable) {
        stats.recordPass(HidKeyPassReason.INTERCEPT_ERROR)
        // 仍交给 HBHidKeyWindowCallback 兜底放行，行为不变。
        throw error
      }
    }
    Log.i(LOG_TAG, "installed on ${activity.javaClass.simpleName} wrapping ${base.javaClass.name}")
  }

  private fun uninstallFrom(activity: Activity) {
    val window = activity.window ?: return
    val current = window.callback
    if (current is HBHidKeyWindowCallback && current.owner === this) {
      window.callback = current.delegate
    }
  }

  /** 返回 true 表示这个按键被扫码拦截吃掉，不再交给页面。只在 UI 线程上被调用。 */
  private fun handleKey(activity: Activity, event: KeyEvent): Boolean {
    // 计数只看「按下一次」：抬起和长按重复不重复记。
    val pressed = event.action == KeyEvent.ACTION_MULTIPLE ||
      (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0)
    // 实体设备的按键编号大于 0（虚拟键盘与注入按键为 -1）；只记时刻，用来判断按键有没有进 App。
    if (pressed && event.deviceId > 0) stats.recordKeyReceived()
    if (!captureEnabled) return pass(HidKeyPassReason.CAPTURE_OFF, pressed)
    // 真实输入框拿着焦点时完全放行：收银员在搜索框里打字、扫码枪扫进搜索框都照旧。
    if (activity.currentFocus?.onCheckIsTextEditor() == true) {
      return pass(HidKeyPassReason.TEXT_FIELD_FOCUSED, pressed)
    }
    // 只管键盘类输入（扫码枪、实体键盘）；手柄、遥控器等其它来源不碰。
    // 来源为 0（SOURCE_UNKNOWN）的也算：注入的按键（如 adb input keyevent 的回车）没有来源标记，
    // 实测 2026-11-30 Tab S10 FE 上 input text 的字符是 0x101、input keyevent 的回车是 0x0。
    val source = event.source
    val keyboardSource = source == InputDevice.SOURCE_UNKNOWN ||
      source and InputDevice.SOURCE_KEYBOARD == InputDevice.SOURCE_KEYBOARD
    if (!keyboardSource) return pass(HidKeyPassReason.NON_KEYBOARD_SOURCE, pressed)

    // 少数设备一次送来一串字符（ACTION_MULTIPLE + KEYCODE_UNKNOWN）。
    if (event.action == KeyEvent.ACTION_MULTIPLE && event.keyCode == KeyEvent.KEYCODE_UNKNOWN) {
      val characters = event.characters
        ?: return pass(HidKeyPassReason.MULTIPLE_WITHOUT_CHARACTERS, pressed)
      stats.recordIntercepted()
      characters.forEach { ch ->
        if (HBHidKeyPolicy.isBarcodeCharacter(ch.code)) accumulator.append(ch, event.eventTime)
      }
      return true
    }

    val unicodeChar = event.getUnicodeChar(event.metaState)
    val hasControlModifiers =
      event.isCtrlPressed || event.isAltPressed || event.isMetaPressed || event.isFunctionPressed
    return when (HBHidKeyPolicy.classify(event.keyCode, unicodeChar, hasControlModifiers)) {
      HidKeyKind.CHARACTER -> {
        // 按下时记字符；抬起与长按重复一并吃掉，避免同一个键记两次或漏给页面一半。
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
          stats.recordIntercepted()
          accumulator.append(unicodeChar.toChar(), event.eventTime)
        }
        true
      }
      HidKeyKind.TERMINATOR -> {
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
          stats.recordIntercepted()
          accumulator.terminate(event.eventTime)?.let { value -> emitScan(value, event) }
        }
        // 没有拼到内容的单独回车 / Tab 也吃掉：它们只会把焦点带走或点到按钮。
        true
      }
      HidKeyKind.MODIFIER -> true
      HidKeyKind.PASS -> pass(
        if (hasControlModifiers) {
          HidKeyPassReason.CONTROL_COMBINATION
        } else {
          HidKeyPassReason.NON_BARCODE_KEY
        },
        pressed,
      )
    }
  }

  /** 记一次放行原因。返回值恒为 false：不拦，按键照常交给页面。 */
  private fun pass(reason: HidKeyPassReason, pressed: Boolean): Boolean {
    if (pressed) stats.recordPass(reason)
    return false
  }

  private fun keyStatsPayload(window: HidKeyStatsWindow): Map<String, Any?> = mapOf(
    "windowStartedAtMs" to window.startedAtMs.toDouble(),
    "windowEndedAtMs" to window.endedAtMs.toDouble(),
    "scans" to window.scans,
    "interceptedKeys" to window.interceptedKeys,
    "passed" to window.passed.entries.associate { (reason, count) -> reason.wireName to count },
    "dropped" to window.dropped.entries.associate { (reason, count) -> reason.wireName to count },
    "lastKeyAtMs" to window.lastKeyAtMs?.toDouble(),
  )

  private fun emitScan(value: String, event: KeyEvent) {
    stats.recordScan()
    Log.i(LOG_TAG, "scan length=${value.length} deviceId=${event.deviceId}")
    sendEvent(
      SCAN_EVENT_NAME,
      mapOf(
        "value" to value,
        "deviceId" to event.deviceId,
        "deviceName" to event.device?.name,
      ),
    )
  }
}
