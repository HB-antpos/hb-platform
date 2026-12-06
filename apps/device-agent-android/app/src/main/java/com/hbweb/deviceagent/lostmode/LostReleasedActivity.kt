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
import android.util.Log
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import com.hbweb.deviceagent.R

/**
 * 解除丢失模式后的提示页：亮屏、中英文同屏「总部已解除丢失模式」，10 秒自动关，或按「知道了 / OK」关。
 * 写法照拍完提示页 PhotoNoticeActivity：单独一个任务、不进最近任务，关掉后下面的收银 App（或锁机桌面页）直接回到前台；
 * 锁机时管家包在锁定任务名单里，可以弹出来。
 */
class LostReleasedActivity : Activity() {
  private val main = Handler(Looper.getMainLooper())
  private val autoClose = Runnable { finishAndRemoveTask() }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    buildUi()
    main.postDelayed(autoClose, DISPLAY_MS)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { finishAndRemoveTask() }
    }
  }

  override fun onDestroy() {
    main.removeCallbacks(autoClose)
    super.onDestroy()
  }

  // 按返回等于「知道了」。两条返回路径都接（见 KioskHomeActivity 的同名说明）。
  @SuppressLint("GestureBackNavigation")
  @Deprecated("没走预测返回的系统用；走预测返回的由 onCreate 里注册的回调处理")
  override fun onBackPressed() {
    finishAndRemoveTask()
  }

  private fun buildUi() {
    val density = resources.displayMetrics.density
    val padding = (density * 32).toInt()
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setPadding(padding, padding, padding, padding)
      setBackgroundColor(BACKGROUND)
    }
    root.addView(TextView(this).apply {
      setText(R.string.lost_released_notice)
      textSize = 26f
      gravity = Gravity.CENTER
      setTextColor(Color.WHITE)
      setPadding(0, 0, 0, padding)
    })
    root.addView(Button(this).apply {
      setText(R.string.photo_notice_button)
      textSize = 26f
      isAllCaps = false
      setTextColor(BACKGROUND)
      setBackgroundColor(Color.WHITE)
      minHeight = (density * 120).toInt()
      setOnClickListener { finishAndRemoveTask() }
      layoutParams = LinearLayout.LayoutParams((density * 420).toInt(), LinearLayout.LayoutParams.WRAP_CONTENT)
    })
    setContentView(root)
  }

  companion object {
    /** 显示 10 秒后自动关。 */
    private const val DISPLAY_MS = 10_000L
    /** 与拍完提示页同一个深蓝灰：是告知，不是警报。 */
    private const val BACKGROUND = 0xFF1E3A5F.toInt()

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
