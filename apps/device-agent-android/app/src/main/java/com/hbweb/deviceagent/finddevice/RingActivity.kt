package com.hbweb.deviceagent.finddevice

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.core.RingEndReason

/**
 * 响铃时的全屏页：亮屏、锁屏上也看得到，中英文同屏（店员可能只看得懂其中一种），一个大按钮「找到了，停止」。
 *
 * 单独一个任务（清单里 taskAffinity 单独、不进最近任务）：按停之后结束整个任务，下面原来的收银 App
 * （或锁机桌面页）直接回到前台，不会把管家的状态页带出来。锁机时管家包本来就在锁定任务名单里，可以弹出来。
 * 只用系统自带控件，不联网。
 */
class RingActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    RingController.attach(this)
    buildUi()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { stopRinging() }
    }
  }

  override fun onResume() {
    super.onResume()
    // 响铃已经结束（到点、总部停了）之后才被带到前台：直接关掉。
    if (!RingController.ringing) finishAndRemoveTask()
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
      setText(R.string.find_ring_title)
      textSize = 34f
      gravity = Gravity.CENTER
      setTextColor(Color.WHITE)
      setPadding(0, 0, 0, padding)
    })
    root.addView(Button(this).apply {
      setText(R.string.find_ring_button)
      textSize = 30f
      isAllCaps = false
      setTextColor(BACKGROUND)
      setBackgroundColor(Color.WHITE)
      minHeight = (density * 160).toInt()
      setOnClickListener { stopRinging() }
      layoutParams = LinearLayout.LayoutParams((density * 520).toInt(), LinearLayout.LayoutParams.WRAP_CONTENT)
    })
    setContentView(root)
  }

  private companion object {
    /** 深红底白字：一眼看得出这不是收银界面。 */
    const val BACKGROUND = 0xFFB71C1C.toInt()
  }
}
