package com.hbweb.deviceagent.finddevice

import android.annotation.SuppressLint
import android.app.Activity
import android.content.res.ColorStateList
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.core.RingEndReason
import com.hbweb.deviceagent.kiosk.KioskHomeMath
import com.hbweb.deviceagent.ui.AgentUi
import kotlin.math.max

/**
 * 响铃时的全屏页：亮屏、锁屏上也看得到，中英文同屏（店员可能只看得懂其中一种），整条底边是「找到了，停止响铃」。
 * 黑黄每秒交替一次，隔着货架也看得见；每秒一次远低于会诱发光敏反应的每秒三次。
 *
 * 单独一个任务（清单里 taskAffinity 单独、不进最近任务）：按停之后结束整个任务，下面原来的收银 App
 * （或锁机桌面页）直接回到前台，不会把管家的状态页带出来。锁机时管家包本来就在锁定任务名单里，可以弹出来。
 * 只用系统自带控件，不联网。
 */
class RingActivity : Activity() {
  private lateinit var ui: AgentUi
  private val handler = Handler(Looper.getMainLooper())
  private val tick = object : Runnable {
    override fun run() {
      render()
      scheduleTick()
    }
  }
  /** 当前是不是「黑底黄字」这一拍。 */
  private var dark = false

  private lateinit var root: View
  private lateinit var stopBar: View
  private lateinit var seconds: TextView
  private lateinit var bell: ImageView
  private val pageTexts = ArrayList<TextView>()
  private val barTexts = ArrayList<TextView>()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    RingController.attach(this)
    ui = AgentUi(this)
    ui.edgeToEdge(darkStatusIcons = true, darkNavigationIcons = false)
    buildUi()
    render()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { stopRinging() }
    }
  }

  override fun onResume() {
    super.onResume()
    // 响铃已经结束（到点、总部停了）之后才被带到前台：直接关掉。
    if (!RingController.ringing) {
      finishAndRemoveTask()
      return
    }
    scheduleTick()
  }

  override fun onPause() {
    handler.removeCallbacks(tick)
    super.onPause()
  }

  override fun onDestroy() {
    RingController.detach(this)
    super.onDestroy()
  }

  // 有人按返回说明人就在平板跟前，等于「找到了」。两条返回路径都接（见 KioskHomeActivity 的同名说明）。
  @SuppressLint("GestureBackNavigation")
  @Deprecated("没走预测返回的系统用；走预测返回的由 onCreate 里注册的回调处理")
  override fun onBackPressed() {
    stopRinging()
  }

  private fun stopRinging() {
    RingController.stopAsync(this, RingEndReason.LOCAL_STOP)
    finishAndRemoveTask()
  }

  /** 对齐到秒数变化的那一刻再刷新：固定隔 1 秒会慢慢漂移，偶尔跳过一秒，黑黄就连着两拍同色。 */
  private fun scheduleTick() {
    handler.removeCallbacks(tick)
    val left = RingController.endsAtUptimeMs - SystemClock.uptimeMillis()
    val untilNextSecond = if (left > 0 && left % 1_000L != 0L) left % 1_000L else 1_000L
    handler.postDelayed(tick, untilNextSecond)
  }

  /** 剩几秒只看控制器的到点时刻，黑黄由秒数的单双决定：转屏重建、又收到一次响铃重新计时，都不会错拍。 */
  private fun render() {
    val left = KioskHomeMath.secondsLeft(SystemClock.uptimeMillis(), RingController.endsAtUptimeMs)
    seconds.text = getString(R.string.ring_seconds, left)
    dark = left % 2 != 0
    val page = if (dark) BLACK else YELLOW
    val ink = if (dark) YELLOW else BLACK
    root.setBackgroundColor(page)
    bell.imageTintList = ColorStateList.valueOf(ink)
    pageTexts.forEach { it.setTextColor(ink) }
    // 停止条永远与上面反着来，边界看得清；黑条上用白字。
    stopBar.setBackgroundColor(ink)
    barTexts.forEach { it.setTextColor(if (dark) BLACK else Color.WHITE) }
    ui.setSystemBarIcons(darkStatusIcons = !dark, darkNavigationIcons = dark)
  }

  private fun buildUi() {
    val column = ui.column()
    val middle = ui.column().apply { gravity = Gravity.CENTER_VERTICAL }
    val title = getString(R.string.ring_title_en).let { if (ui.landscape) it else it.replace(' ', '\n') }
    val titleSize = ui.pick(330f, 388f)
    middle.addView(
      pageText(ui.fitText(titleSize, BLACK, 800, condensed = true)).apply {
        text = title
        letterSpacing = -0.03f
        setLineSpacing(0f, ui.tightSpacing(TITLE_LINE))
      },
      // 「O」左边自带一点空，往左让 8 才和下面的字对齐。
      ui.tightLine(titleSize, TITLE_LINE).apply { marginStart = -ui.px(8) },
    )
    val chineseSize = ui.pick(128f, 152f)
    middle.addView(
      pageText(ui.fitText(chineseSize, BLACK)).apply { setText(R.string.ring_title_zh) },
      ui.tightLine(chineseSize, 1f, top = ui.pick(30, 54)),
    )
    val why = ui.row()
    bell = ui.icon(R.drawable.ic_ui_bell, 64, BLACK)
    why.addView(bell, ui.box(64, 64))
    val whyTexts = ui.column().apply {
      addView(pageText(ui.text(ui.pick(34f, 38f), BLACK, 500)).apply { setText(R.string.ring_why_en) })
      addView(pageText(ui.text(ui.pick(34f, 38f), BLACK, 500)).apply { setText(R.string.ring_why_zh) }, ui.wrap(top = 6))
    }
    why.addView(whyTexts, ui.growWidth(start = 24))
    middle.addView(why, ui.fillWidth(top = ui.pick(36, 52)))
    column.addView(middle, ui.growHeight())

    val bar = buildStopBar()
    column.addView(bar, ui.fillWidth())
    root = column
    stopBar = bar
    ui.onInsets(column) { left, top, right, bottom ->
      val start = max(left, ui.px(52))
      val end = max(right, ui.px(52))
      middle.setPadding(start, top, end, 0)
      bar.setPadding(start, ui.px(ui.pick(34, 46)), end, max(bottom + ui.px(20), ui.px(ui.pick(40, 56))))
    }
    setContentView(column)
  }

  /** 整条底边都是停止键。横屏一行排开，竖屏两行。 */
  private fun buildStopBar(): View {
    val english = barText(ui.text(ui.pick(52f, 62f), Color.WHITE, 700)).apply { setText(R.string.ring_stop_en) }
    val chinese = barText(ui.text(ui.pick(42f, 52f), Color.WHITE, 700)).apply { setText(R.string.ring_stop_zh) }
    seconds = barText(ui.text(42f, Color.WHITE, 700)).apply {
      // 每秒都在变，读屏只念按钮本身。
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    val bar: LinearLayout = if (ui.landscape) {
      ui.row().apply {
        addView(english)
        addView(chinese, ui.growWidth(start = 30))
        addView(seconds, ui.wrap(start = 30))
      }
    } else {
      ui.column().apply {
        addView(english)
        val second = ui.row().apply {
          addView(chinese, ui.growWidth())
          addView(seconds, ui.wrap(start = 30))
        }
        addView(second, ui.fillWidth(top = 8))
      }
    }
    return bar.apply {
      contentDescription = getString(R.string.ring_stop_en) + " " + getString(R.string.ring_stop_zh)
      isClickable = true
      isFocusable = true
      ui.asButton(this)
      setOnClickListener { stopRinging() }
    }
  }

  private fun pageText(view: TextView): TextView = view.also { pageTexts.add(it) }

  private fun barText(view: TextView): TextView = view.apply { maxLines = 1 }.also { barTexts.add(it) }

  private companion object {
    const val YELLOW = 0xFFFFD21F.toInt()
    const val BLACK = 0xFF0B0F14.toInt()
    /** 大字的行高倍数：竖屏两行挨紧，上下不留多余的空。 */
    const val TITLE_LINE = 0.84f
  }
}
