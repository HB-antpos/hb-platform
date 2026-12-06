package com.hbweb.deviceagent.finddevice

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
import com.hbweb.deviceagent.core.PhotoNoticeVariant
import java.lang.ref.WeakReference

/**
 * 远程拍照的备用路线（PhotoRoute.USE_ACTIVITY_ROUTE = true 时才用）：先弹这个全屏页，管家成为前台应用，再拍。
 * 主路线（camera 前台服务）在真机上拍不到时改用它；代价是拍之前平板会亮屏、盖住收银，拿着平板的人看得见。
 *
 * 写法照响铃页 RingActivity：亮屏、锁屏上可见、单独一个任务、不进最近任务；锁机时管家包在锁定任务名单里，可以弹出来。
 * 拍照本身在 PhotoJob 的线程里跑（与主路线同一套代码），页面只负责「在最上层」，拍完自己关掉。
 * 有人按返回或主屏键离开时不拦：相机随之被系统收回，这一只镜头如实记 CAMERA_IN_USE / CAMERA_ERROR / TIMEOUT。
 */
class PhotoActivity : Activity() {
  private val main = Handler(Looper.getMainLooper())

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    page = WeakReference(this)
    setContentView(
      TextView(this).apply {
        setText(R.string.photo_taking_title)
        textSize = 22f
        gravity = Gravity.CENTER
        setTextColor(Color.WHITE)
        setBackgroundColor(Color.BLACK)
      },
    )
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
  }

  override fun onResume() {
    super.onResume()
    // 到了最上层才开始拍：这时管家是前台应用，相机一定能用。
    val job = PhotoCapture.jobFor(intent.getLongExtra(PhotoCapture.EXTRA_COMMAND_ID, -1))
    if (job == null || job.over) {
      finishAndRemoveTask()
      return
    }
    job.hostStarted(this) { main.post { page?.get()?.finishAndRemoveTask() } }
  }

  override fun onDestroy() {
    if (page?.get() === this) page = null
    super.onDestroy()
  }

  private companion object {
    /** 当前这一页；拍完时关它（转屏等重建后是新的实例）。只在主线程读写。 */
    var page: WeakReference<PhotoActivity>? = null
  }
}

/**
 * 拍完提示页（拍板第 1 条：拍完立刻弹，不事先提示）：亮屏、锁屏上可见，中英文同屏，10 秒自动关，或按「知道了 / OK」关。
 * 让店员知道总部拍过——总部也就不敢随便拿它看员工。只说「总部」，不显示发起人。
 * 写法照响铃页：单独一个任务、不进最近任务，关掉后下面的收银 App（或锁机桌面页）直接回到前台；锁机时也能弹出。
 */
class PhotoNoticeActivity : Activity() {
  private val main = Handler(Looper.getMainLooper())
  private val autoClose = Runnable { finishAndRemoveTask() }
  private lateinit var message: TextView

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    buildUi()
    showFor(intent)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { finishAndRemoveTask() }
    }
  }

  /** 10 秒内又拍了一次：换成新的措辞，重新计 10 秒。 */
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    showFor(intent)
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

  private fun showFor(intent: Intent) {
    val variant = PhotoNoticeVariant.entries.firstOrNull { it.name == intent.getStringExtra(EXTRA_VARIANT) } ?: PhotoNoticeVariant.BOTH
    message.setText(
      when (variant) {
        PhotoNoticeVariant.BOTH -> R.string.photo_notice_both
        PhotoNoticeVariant.FRONT_ONLY -> R.string.photo_notice_front
        PhotoNoticeVariant.BACK_ONLY -> R.string.photo_notice_back
      },
    )
    main.removeCallbacks(autoClose)
    main.postDelayed(autoClose, DISPLAY_MS)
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
    message = TextView(this).apply {
      textSize = 26f
      gravity = Gravity.CENTER
      setTextColor(Color.WHITE)
      setPadding(0, 0, 0, padding)
    }
    root.addView(message)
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
    private const val TAG = "DeviceAgent"
    private const val EXTRA_VARIANT = "com.hbweb.deviceagent.finddevice.PHOTO_NOTICE_VARIANT"
    /** 显示 10 秒后自动关。 */
    private const val DISPLAY_MS = 10_000L
    /** 深蓝灰底白字：是告知，不是警报（响铃页是深红）。 */
    private const val BACKGROUND = 0xFF1E3A5F.toInt()

    /** 亮屏弹出提示页。设备所有者不受「后台不能弹界面」的限制（响铃页 12-06 真机已验）；弹不出来只记日志。 */
    internal fun show(context: Context, variant: PhotoNoticeVariant) {
      try {
        context.startActivity(
          Intent(context, PhotoNoticeActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(EXTRA_VARIANT, variant.name),
        )
      } catch (error: RuntimeException) {
        Log.w(TAG, "拍完提示页没弹出来", error)
      }
    }
  }
}
