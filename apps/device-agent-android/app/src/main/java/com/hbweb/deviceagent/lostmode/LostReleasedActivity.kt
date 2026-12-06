package com.hbweb.deviceagent.lostmode

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.kiosk.KioskHomeMath
import com.hbweb.deviceagent.ui.AgentUi
import com.hbweb.deviceagent.ui.Palette
import com.hbweb.deviceagent.ui.TopBar
import kotlin.math.max

/**
 * 解除丢失模式后的提示页：亮屏、中英文同屏「平板恢复正常了」，10 秒自动关，或按「OK 知道了」关。
 * 写法照拍完提示页 PhotoNoticeActivity：单独一个任务、不进最近任务，关掉后下面的收银 App（或锁机桌面页）直接回到前台；
 * 锁机时管家包在锁定任务名单里，可以弹出来。
 */
class LostReleasedActivity : Activity() {
  private lateinit var ui: AgentUi
  private lateinit var topBar: TopBar
  private lateinit var countdown: TextView
  private val main = Handler(Looper.getMainLooper())
  /** 自动关掉的时刻（SystemClock.uptimeMillis）。 */
  private var closeAt = 0L
  private val tick = object : Runnable {
    override fun run() {
      val left = KioskHomeMath.secondsLeft(SystemClock.uptimeMillis(), closeAt)
      if (left <= 0) {
        finishAndRemoveTask()
        return
      }
      countdown.text = getString(R.string.ring_seconds, left)
      main.postDelayed(this, 1_000L)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    ui = AgentUi(this)
    topBar = TopBar(ui, AgentStore(this))
    ui.edgeToEdge(darkStatusIcons = false, darkNavigationIcons = true)
    buildUi()
    // 转屏重建时接着原来的 10 秒走，不重新计。
    val latest = SystemClock.uptimeMillis() + DISPLAY_MS
    closeAt = savedInstanceState?.getLong(KEY_CLOSE_AT)?.coerceAtMost(latest) ?: latest
    tick.run()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { finishAndRemoveTask() }
    }
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putLong(KEY_CLOSE_AT, closeAt)
  }

  override fun onStart() {
    super.onStart()
    topBar.start()
  }

  override fun onStop() {
    topBar.stop()
    super.onStop()
  }

  override fun onDestroy() {
    main.removeCallbacks(tick)
    super.onDestroy()
  }

  // 按返回等于「知道了」。两条返回路径都接（见 KioskHomeActivity 的同名说明）。
  @SuppressLint("GestureBackNavigation")
  @Deprecated("没走预测返回的系统用；走预测返回的由 onCreate 里注册的回调处理")
  override fun onBackPressed() {
    finishAndRemoveTask()
  }

  private fun buildUi() {
    val body = FrameLayout(this)
    val width = ui.px(ui.pick(760, 755))
    body.addView(card(), FrameLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
    val root = ui.column().apply {
      setBackgroundColor(Palette.CANVAS)
      addView(topBar.view, ui.fillWidth())
      addView(body, ui.growHeight())
    }
    ui.onInsets(root) { left, top, right, bottom ->
      topBar.view.setPadding(max(left, ui.px(28)), top + ui.px(8), max(right, ui.px(28)), ui.px(10))
      body.setPadding(left, 0, right, bottom)
    }
    setContentView(root)
  }

  private fun card(): View = ui.card().apply {
    gravity = Gravity.CENTER_HORIZONTAL
    ui.pad(this, 48, ui.pick(38, 46))
    val badge = ui.pick(130, 150)
    addView(ui.badge(R.drawable.ic_ui_check, badge, ui.pick(78, 90), Palette.GREEN_SOFT, Palette.GREEN), ui.box(badge, badge))
    addView(line(ui.fitText(64f, Palette.INK), R.string.lost_released_title_en), ui.fillWidth(top = 22))
    addView(line(ui.text(34f, Palette.INK, 700), R.string.lost_released_title_zh), ui.fillWidth(top = 10))
    addView(line(ui.text(25f, Palette.INK_2), R.string.lost_released_body_en), ui.fillWidth(top = 22))
    addView(line(ui.text(25f, Palette.MUTED), R.string.lost_released_body_zh), ui.fillWidth(top = 6))
    val ok = ui.button(AgentUi.ButtonKind.PRIMARY, getString(R.string.photo_ok), 96, 30f) { finishAndRemoveTask() }
    countdown = ui.text(23f, Color.WHITE, 500).apply { importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
    ok.addView(countdown, ui.wrap(start = 18))
    addView(ok, ui.fillWidth(top = 32, height = 96))
  }

  private fun line(view: TextView, text: Int): TextView = view.apply {
    setText(text)
    gravity = Gravity.CENTER
    setLineSpacing(0f, 1.15f)
  }

  companion object {
    /** 显示 10 秒后自动关。 */
    private const val DISPLAY_MS = 10_000L
    private const val KEY_CLOSE_AT = "closeAt"

    /** 弹出提示页；弹不出来只记日志，不影响解除。 */
    internal fun show(context: Context) {
      try {
        context.startActivity(Intent(context, LostReleasedActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      } catch (error: RuntimeException) {
        Log.w("DeviceAgent", "丢失模式解除提示页没弹出来", error)
      }
    }
  }
}
