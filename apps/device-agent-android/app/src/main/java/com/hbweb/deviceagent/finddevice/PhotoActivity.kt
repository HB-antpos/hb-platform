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
import android.os.SystemClock
import android.text.format.DateFormat
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.core.PhotoNoticeVariant
import com.hbweb.deviceagent.kiosk.KioskHomeMath
import com.hbweb.deviceagent.ui.AgentUi
import com.hbweb.deviceagent.ui.DashDrawable
import com.hbweb.deviceagent.ui.Palette
import com.hbweb.deviceagent.ui.TicketDrawable
import java.lang.ref.WeakReference
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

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
    val ui = AgentUi(this)
    ui.edgeToEdge(darkStatusIcons = false, darkNavigationIcons = false)
    setContentView(
      ui.column().apply {
        gravity = Gravity.CENTER
        setBackgroundColor(TAKING_BACKGROUND)
        ui.pad(this, 60, 60)
        addView(ui.icon(R.drawable.ic_ui_camera, 110, Color.WHITE), ui.box(110, 110))
        addView(
          ui.text(52f, Color.WHITE, 700).apply {
            setText(R.string.photo_taking_en)
            gravity = Gravity.CENTER
          },
          ui.wrap(top = 26),
        )
        addView(
          ui.text(36f, TAKING_MUTED, 500).apply {
            setText(R.string.photo_taking_zh)
            gravity = Gravity.CENTER
          },
          ui.wrap(top = 26),
        )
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
    const val TAKING_BACKGROUND = 0xFF05090E.toInt()
    const val TAKING_MUTED = 0xFFC8D4E0.toInt()

    /** 当前这一页；拍完时关它（转屏等重建后是新的实例）。只在主线程读写。 */
    var page: WeakReference<PhotoActivity>? = null
  }
}

/**
 * 拍完提示页（拍板第 1 条：拍完立刻弹，不事先提示）：亮屏、锁屏上可见，中英文同屏，10 秒自动关，或按「OK 知道了」关。
 * 做成一张小票：谁拍的、为什么、哪只摄像头、几点。让店员知道总部拍过——总部也就不敢随便拿它看员工。
 * 只说「总部」，不显示发起人。
 * 写法照响铃页：单独一个任务、不进最近任务，关掉后下面的收银 App（或锁机桌面页）直接回到前台；锁机时也能弹出。
 */
class PhotoNoticeActivity : Activity() {
  private lateinit var ui: AgentUi
  private val main = Handler(Looper.getMainLooper())
  private val tick = object : Runnable {
    override fun run() {
      if (SystemClock.uptimeMillis() >= closeAt) {
        finishAndRemoveTask()
        return
      }
      renderCountdown()
      main.postDelayed(this, 1_000L)
    }
  }
  /** 自动关掉的时刻（SystemClock.uptimeMillis）。 */
  private var closeAt = 0L
  private var countdown: TextView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    ui = AgentUi(this)
    ui.edgeToEdge(darkStatusIcons = false, darkNavigationIcons = false)
    // 转屏重建时接着原来的 10 秒走，不重新计。
    showFor(intent, savedInstanceState?.getLong(KEY_CLOSE_AT))
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { finishAndRemoveTask() }
    }
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putLong(KEY_CLOSE_AT, closeAt)
  }

  /** 10 秒内又拍了一次：换成新的内容，重新计 10 秒。 */
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    showFor(intent, null)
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

  private fun showFor(intent: Intent, keepCloseAt: Long?) {
    val variant = PhotoNoticeVariant.entries.firstOrNull { it.name == intent.getStringExtra(EXTRA_VARIANT) } ?: PhotoNoticeVariant.BOTH
    val takenAt = intent.getLongExtra(EXTRA_TAKEN_AT, 0L).takeIf { it > 0 } ?: System.currentTimeMillis()
    buildUi(variant, takenAt)
    closeAt = (SystemClock.uptimeMillis() + DISPLAY_MS).let { latest -> keepCloseAt?.coerceAtMost(latest) ?: latest }
    main.removeCallbacks(tick)
    tick.run()
  }

  private fun renderCountdown() {
    countdown?.text = getString(R.string.photo_closes, KioskHomeMath.secondsLeft(SystemClock.uptimeMillis(), closeAt))
  }

  private fun buildUi(variant: PhotoNoticeVariant, takenAt: Long) {
    val root = LinearLayout(this).apply {
      orientation = if (ui.landscape) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(Palette.INK)
    }
    root.addView(receipt(variant, takenAt), LinearLayout.LayoutParams(ui.px(ui.pick(720, 755)), LinearLayout.LayoutParams.WRAP_CONTENT))
    root.addView(okButton(), if (ui.landscape) ui.box(340, 300, start = 64) else ui.box(755, 140, top = 34))
    ui.onInsets(root) { left, top, right, bottom -> root.setPadding(left, top, right, bottom) }
    setContentView(root)
  }

  private fun receipt(variant: PhotoNoticeVariant, takenAt: Long): View = ui.column().apply {
    background = TicketDrawable(ui, tornTop = true, cornerRadius = 0f)
    val side = ui.px(ui.pick(46, 52))
    setPadding(side, ui.px(ui.pick(34, 50) + TicketDrawable.TOOTH), side, ui.px(ui.pick(30, 42) + TicketDrawable.TOOTH))
    val badge = ui.pick(100, 120)
    addView(ui.badge(R.drawable.ic_ui_camera, badge, 58, Palette.BLUE_SOFT, Palette.BLUE), ui.box(badge, badge))
    val both = variant == PhotoNoticeVariant.BOTH
    addView(
      ui.fitText(ui.pick(46f, 54f), Palette.INK).apply { setText(if (both) R.string.photo_title_many_en else R.string.photo_title_one_en) },
      ui.fillWidth(top = 20),
    )
    addView(ui.text(ui.pick(30f, 37f), Palette.INK, 700).apply { setText(R.string.photo_title_zh) }, ui.wrap(top = 12))
    addView(dash(), ui.fillWidth(top = ui.pick(24, 32), height = 3))
    addView(line(R.string.photo_why_label_en, R.string.photo_why_label_zh, getString(R.string.photo_why_en), getString(R.string.photo_why_zh)), ui.fillWidth(top = ui.pick(24, 32)))
    val (cameraEnglish, cameraChinese) = when (variant) {
      PhotoNoticeVariant.BOTH -> R.string.photo_camera_both_en to R.string.photo_camera_both_zh
      PhotoNoticeVariant.FRONT_ONLY -> R.string.photo_camera_front_en to R.string.photo_camera_front_zh
      PhotoNoticeVariant.BACK_ONLY -> R.string.photo_camera_back_en to R.string.photo_camera_back_zh
    }
    addView(
      line(R.string.photo_camera_label_en, R.string.photo_camera_label_zh, getString(cameraEnglish), getString(cameraChinese)),
      ui.fillWidth(top = ui.pick(16, 24)),
    )
    // 两种语言都写死格式（不跟系统语言走），只按平板设的 12 / 24 小时制换。
    val hours24 = DateFormat.is24HourFormat(context)
    val english = SimpleDateFormat(if (hours24) "HH:mm, EEE d MMM" else "h:mm a, EEE d MMM", Locale.forLanguageTag("en-AU")).format(Date(takenAt))
    val chinese = SimpleDateFormat(if (hours24) "M月d日 HH:mm" else "M月d日 ah:mm", Locale.SIMPLIFIED_CHINESE).format(Date(takenAt))
    addView(line(R.string.photo_when_label_en, R.string.photo_when_label_zh, english, chinese), ui.fillWidth(top = ui.pick(16, 24)))
    addView(dash(), ui.fillWidth(top = ui.pick(24, 32), height = 3))
    addView(ui.text(ui.pick(21f, 25f), Palette.INK_2).apply { setText(R.string.photo_later_en) }, ui.fillWidth(top = ui.pick(24, 32)))
    addView(ui.text(ui.pick(19f, 23f), Palette.MUTED).apply { setText(R.string.photo_later_zh) }, ui.fillWidth(top = 6))
  }

  private fun dash(): View = View(this).apply { background = DashDrawable(ui) }

  /** 小票上的一行：左边项目名，右边内容，都是英文在上中文在下。 */
  private fun line(labelEnglish: Int, labelChinese: Int, english: String, chinese: String): View = LinearLayout(this).apply {
    val large = ui.pick(26f, 31f)
    val small = ui.pick(20f, 25f)
    addView(
      ui.column().apply {
        addView(ui.text(large, Palette.MUTED).apply { setText(labelEnglish) })
        addView(ui.text(small, Palette.MUTED).apply { setText(labelChinese) }, ui.wrap(top = 4))
      },
      LinearLayout.LayoutParams(ui.px(ui.pick(160, 180)), LinearLayout.LayoutParams.WRAP_CONTENT),
    )
    addView(
      ui.column().apply {
        addView(ui.text(large, Palette.INK, 700).apply { text = english })
        addView(ui.text(small, Palette.MUTED).apply { text = chinese }, ui.wrap(top = 4))
      },
      ui.growWidth(),
    )
  }

  /** 右边（竖屏在下面）的大按钮：「OK 知道了」和还剩几秒自动关。 */
  private fun okButton(): View = LinearLayout(this).apply {
    orientation = if (ui.landscape) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
    gravity = Gravity.CENTER
    addView(ui.text(42f, Color.WHITE, 700).apply { setText(R.string.photo_ok) }, ui.wrap())
    val left = ui.text(22f, Color.WHITE, 500).apply {
      gravity = if (ui.landscape) Gravity.CENTER else Gravity.START
      setLineSpacing(0f, 1.15f)
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    countdown = left
    addView(left, if (ui.landscape) ui.wrap(top = 18) else ui.wrap(start = 34))
    contentDescription = getString(R.string.photo_ok)
    ui.pressable(this, ui.raised(Palette.ACCENT, Palette.ACCENT_PRESSED, 18f, 5f), 18f, Palette.RIPPLE_LIGHT)
    ui.asButton(this)
    setOnClickListener { finishAndRemoveTask() }
  }

  companion object {
    private const val TAG = "DeviceAgent"
    private const val EXTRA_VARIANT = "com.hbweb.deviceagent.finddevice.PHOTO_NOTICE_VARIANT"
    private const val EXTRA_TAKEN_AT = "com.hbweb.deviceagent.finddevice.PHOTO_NOTICE_TAKEN_AT"
    private const val KEY_CLOSE_AT = "closeAt"
    /** 显示 10 秒后自动关。 */
    private const val DISPLAY_MS = 10_000L

    /**
     * 亮屏弹出提示页。设备所有者不受「后台不能弹界面」的限制（响铃页 12-06 真机已验）；弹不出来只记日志。
     * @param takenAtMs 拍照时刻，与「检查这台平板」里记的是同一个。
     */
    internal fun show(context: Context, variant: PhotoNoticeVariant, takenAtMs: Long) {
      try {
        context.startActivity(
          Intent(context, PhotoNoticeActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(EXTRA_VARIANT, variant.name)
            .putExtra(EXTRA_TAKEN_AT, takenAtMs),
        )
      } catch (error: RuntimeException) {
        Log.w(TAG, "拍完提示页没弹出来", error)
      }
    }
  }
}
