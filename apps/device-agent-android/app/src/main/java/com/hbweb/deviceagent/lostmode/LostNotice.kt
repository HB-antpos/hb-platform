package com.hbweb.deviceagent.lostmode

import android.annotation.SuppressLint
import android.app.Activity
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.core.LostNoticeText
import com.hbweb.deviceagent.core.LostRuntime
import com.hbweb.deviceagent.kiosk.KioskController
import com.hbweb.deviceagent.ui.AgentUi
import java.lang.ref.WeakReference
import kotlin.concurrent.thread
import kotlin.math.max

/**
 * 丢失全屏页什么时候出现、什么时候收起。在案期间平板一锁屏就盖在系统锁屏上面，人一拿起来就看到电话号码；
 * 系统锁屏上的小字（见 LostNoticeText.lockScreen）照样设着，这一页因为任何原因没出来时它就是退路。
 *
 * - 熄屏就把页面放到最前面：亮屏时看到的就是它。
 * - 亮屏时还锁着，再放一次：熄着屏时别的页面可能排到了它前面（例如管家重启后系统恢复了锁机桌面页），等不到下一次熄屏。
 * - 每轮核对之后、管家进程（重新）起来时补一次；页面已经在了只更新文字，不重新盖上来，免得盖住正在输的 PIN。
 * - 凭 PIN 解锁、或总部解除之后收起。
 */
internal object LostNotice {
  private const val TAG = "DeviceAgent"
  private const val UNLOCK_SETTLE_MS = 3_000L
  private const val UNLOCK_POLL_MS = 100L
  /** 开机后多久之内算「刚开机」：平板从上电到锁屏出来不到一分钟，留足余量。 */
  private const val BOOTING_MS = 3 * 60_000L
  private const val BOOT_FALLBACK_MS = 10_000L
  private const val BOOT_SETTLE_MS = 2_000L
  private val main = Handler(Looper.getMainLooper())
  private var receiver: BroadcastReceiver? = null

  /** 按此刻落盘的状态显示、更新或收起。哪个线程都能调，从不抛异常。 */
  fun sync(context: Context) {
    val app = context.applicationContext
    main.post {
      val runtime = AgentStore(app).lostRuntime
      val page = LostNoticeActivity.current
      when {
        !wanted(runtime) -> {
          unwatch(app)
          page?.finishAndRemoveTask()
        }
        else -> {
          watch(app)
          if (page != null) page.show(runtime) else if (covered(app)) start(app)
        }
      }
    }
  }

  /**
   * 管家进程起来时补一次。刚开机时进程起得比系统锁屏还早，这时弹出来系统不会把它登记成「盖住锁屏」，
   * 锁屏的大时钟会叠在电话号码上（模拟器实测），所以等「开机完成」再弹（[onBootCompleted]）；收不到那条广播时 10 秒后兜底。
   */
  fun restore(context: Context) {
    val app = context.applicationContext
    if (SystemClock.elapsedRealtime() < BOOTING_MS) main.postDelayed({ sync(app) }, BOOT_FALLBACK_MS) else sync(app)
  }

  /** 「开机完成」时系统锁屏刚画出来，再让它两秒。 */
  fun onBootCompleted(context: Context) {
    val app = context.applicationContext
    if (wanted(AgentStore(app).lostRuntime)) main.postDelayed({ sync(app) }, BOOT_SETTLE_MS)
  }

  /** 此刻锁屏上该盖着全屏页。哪个线程都能调。 */
  fun covering(context: Context): Boolean = wanted(AgentStore(context).lostRuntime) && covered(context.applicationContext)

  /** 开始留意熄屏、亮屏和解锁。锁屏之前先调：lockNow 马上就熄屏，晚一步就收不到那一次。 */
  @Synchronized
  fun watch(context: Context) {
    if (receiver != null) return
    val app = context.applicationContext
    val created = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_USER_PRESENT) {
          LostNoticeActivity.current?.finishAndRemoveTask()
          // 锁着屏时管家重启过的话锁机可能还没恢复（见 KioskController 第 6 步），现在补；本来就锁着时什么都不变。
          thread(name = "lost-unlocked") { relockKiosk(app) }
          return
        }
        val keyguard = app.getSystemService(KeyguardManager::class.java)
        // 刚熄屏时系统可能还没来得及锁上，不看锁没锁；亮屏时没锁着就别挡人。
        val locked = intent.action == Intent.ACTION_SCREEN_OFF || keyguard.isKeyguardLocked
        if (locked && keyguard.isDeviceSecure && wanted(AgentStore(app).lostRuntime)) start(app)
      }
    }
    val filter = IntentFilter(Intent.ACTION_SCREEN_OFF).apply {
      addAction(Intent.ACTION_SCREEN_ON)
      addAction(Intent.ACTION_USER_PRESENT)
    }
    try {
      // 必须是 EXPORTED：「已解锁」是系统界面（不是系统核心）发的，标成 NOT_EXPORTED 就收不到（模拟器实测）。
      // 三条都是受保护的广播，别的应用发不出来，开着也不怕冒充。
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        app.registerReceiver(created, filter, Context.RECEIVER_EXPORTED)
      } else {
        app.registerReceiver(created, filter)
      }
      receiver = created
    } catch (error: RuntimeException) {
      Log.w(TAG, "丢失全屏页：留意熄屏亮屏失败，只能靠每轮核对补", error)
    }
  }

  /** 「已解锁」的广播可能比系统自己的锁屏状态先到，等状态跟上再核对，否则会被当成还锁着、又不拉桌面页。 */
  private fun relockKiosk(app: Context) {
    val deadline = SystemClock.elapsedRealtime() + UNLOCK_SETTLE_MS
    while (covering(app) && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(UNLOCK_POLL_MS)
    KioskController(app).reconcileFromCache()
  }

  @Synchronized
  private fun unwatch(app: Context) {
    val current = receiver ?: return
    receiver = null
    try {
      app.unregisterReceiver(current)
    } catch (error: RuntimeException) {
      // 已经注销过。
    }
  }

  private fun wanted(runtime: LostRuntime): Boolean = runtime.active && !runtime.releasing

  /** 平板有密码，并且正锁着或熄着屏。没有密码时盖上去没有意义：谁都能划掉。 */
  private fun covered(app: Context): Boolean {
    val keyguard = app.getSystemService(KeyguardManager::class.java)
    return keyguard.isDeviceSecure && (keyguard.isKeyguardLocked || !app.getSystemService(PowerManager::class.java).isInteractive)
  }

  private fun start(app: Context) {
    try {
      app.startActivity(Intent(app, LostNoticeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (error: RuntimeException) {
      Log.w(TAG, "丢失全屏页没弹出来，锁屏上还有文字", error)
    }
  }
}

/**
 * 丢失全屏页：整屏红，电话号码横贯屏幕；「员工未归还」是蓝的，不写丢失、也不写定位拍照。
 * 中英文同屏，不按语言切换。整条底边是「店员：输入 PIN 解锁」，按了由系统出 PIN 键盘，这一页碰不到 PIN。
 *
 * 不亮屏、不常亮：只在有人自己点亮屏幕时才看得到，不多耗电。
 * 单独一个任务（写法照响铃页）：收起之后下面的收银 App（或锁机桌面页）直接回到前台。
 */
class LostNoticeActivity : Activity() {
  private lateinit var ui: AgentUi
  private var shown: LostRuntime? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    current = this
    setShowWhenLocked(true)
    try {
      ui = AgentUi(this)
      ui.edgeToEdge(darkStatusIcons = false, darkNavigationIcons = false)
      show(AgentStore(this).lostRuntime)
      // 返回不收起：这一页只有输对 PIN 才让开。
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) {}
      }
    } catch (error: RuntimeException) {
      // 这一页是熄屏时自己弹的，搭不出来绝不能崩：锁机时反复崩溃会触发自救、把锁机解除。退回系统锁屏上的文字。
      Log.e("DeviceAgent", "丢失全屏页搭不出来，退回系统锁屏", error)
      finishAndRemoveTask()
    }
  }

  override fun onResume() {
    super.onResume()
    // 没锁着就亮了屏（熄屏后几秒内又点亮、系统还没来得及锁）：不挡着人用。
    val locked = getSystemService(KeyguardManager::class.java).isKeyguardLocked
    if (!locked && getSystemService(PowerManager::class.java).isInteractive) finishAndRemoveTask()
  }

  override fun onDestroy() {
    if (current === this) current = null
    super.onDestroy()
  }

  @SuppressLint("MissingSuperCall", "GestureBackNavigation")
  @Deprecated("没走预测返回的系统用；走预测返回的由 onCreate 里注册的回调处理")
  override fun onBackPressed() = Unit

  /** 总部改了文字或电话时也走这里；内容没变不重搭。 */
  internal fun show(runtime: LostRuntime) {
    val before = shown
    if (before != null && before.message == runtime.message && before.phone == runtime.phone && before.titleEn == runtime.titleEn &&
      before.titleZh == runtime.titleZh && before.mayTrack == runtime.mayTrack
    ) {
      return
    }
    shown = runtime
    setContentView(page(runtime))
  }

  /** 交给系统出 PIN 键盘。输对了收起；系统说不行（例如这时不支持）也收起，露出系统锁屏自己的解锁办法，不能把店员挡在外面。 */
  private fun enterPin() {
    getSystemService(KeyguardManager::class.java).requestDismissKeyguard(
      this,
      object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() = finishAndRemoveTask()
        override fun onDismissError() = finishAndRemoveTask()
      },
    )
  }

  private fun page(runtime: LostRuntime): View {
    val tracked = runtime.mayTrack
    val paper = if (tracked) RED else BLUE
    val heading = heading(LostNoticeText.titleEnglish(runtime.titleEn, tracked), LostNoticeText.titleChinese(runtime.titleZh, tracked))
    val message = ui.text(ui.pick(33f, 42f), Color.WHITE, 500).apply {
      text = LostNoticeText.messageLines(runtime.message)
      setLineSpacing(0f, 1.16f)
    }
    val number = ui.fitText(ui.pick(208f, 131f), paper, 700, condensed = true).apply {
      text = runtime.phone
      letterSpacing = -0.02f
      setBackgroundColor(Color.WHITE)
      visibility = if (runtime.phone.isBlank()) View.GONE else View.VISIBLE
    }
    val locked = ui.row().apply {
      addView(ui.icon(R.drawable.ic_ui_lock, 34, Color.WHITE), ui.box(34, 34))
      addView(
        ui.text(ui.pick(25f, 29f), Color.WHITE).apply {
          setText(if (tracked) R.string.lost_locked_tracked else R.string.lost_locked)
          setLineSpacing(0f, 1.16f)
        },
        ui.growWidth(start = 18),
      )
    }
    val bar = pinBar(if (tracked) RED_DEEP else BLUE_DEEP)

    // 每一块先拿够自己要的高度，剩下的由两段弹性空白分：总部写的标题、留言长短不一，不能被电话号码那一栏压住。
    val notice = ui.column().apply {
      addView(heading, ui.fillWidth())
      addView(ui.spacer(), ui.growHeight(weight = 2.2f))
      addView(message, ui.fillWidth(top = 12))
      addView(number, ui.fillWidth(top = 22))
      addView(ui.spacer(), ui.growHeight(weight = 1f))
      addView(locked, ui.fillWidth(top = 22))
    }
    val root = ui.column().apply {
      setBackgroundColor(paper)
      // 按钮单独占位，文字再多也挤不掉它。
      addView(notice, ui.growHeight())
      addView(bar, ui.fillWidth())
    }
    ui.onInsets(root) { left, top, right, bottom ->
      val start = max(left, ui.px(52))
      val end = max(right, ui.px(52))
      heading.setPadding(start, top + ui.px(ui.pick(10, 34)), end, 0)
      message.setPadding(start, 0, end, 0)
      number.setPadding(start, ui.px(ui.pick(0, 30)), end, ui.px(ui.pick(4, 34)))
      locked.setPadding(start, 0, end, ui.px(ui.pick(26, 44)))
      bar.setPadding(start, ui.px(30), end, max(bottom + ui.px(14), ui.px(34)))
    }
    return root
  }

  /** 大标题：横屏英文在左、中文在右排一行；总部设的标题太长、排一行会挤得很小时改成上下两行。竖屏都是两行。 */
  private fun heading(english: String, chinese: String): View {
    if (ui.landscape) {
      val size = 200f
      val big = headingText(size, condensed = true, english)
      val small = headingText(82f, condensed = false, chinese)
      val room = ui.px(CONTENT_WIDTH - HEADING_GAP) - small.paint.measureText(chinese)
      if (big.paint.measureText(english) * MIN_HEADING_SCALE <= room) {
        // 一行：按文字底线对齐（横排布局默认就是），字大小差很多也不会一高一低。
        return LinearLayout(this).apply {
          val line = ui.tightLine(size, TITLE_LINE).apply {
            width = 0
            weight = 1f
            marginStart = -ui.px(6)
          }
          addView(big, line)
          // 横排布局对齐底线时不算上边距：英文收行高用的负边距，中文也要带上，否则会低一截、下沿被切掉。
          addView(small, ui.wrap(start = HEADING_GAP).apply { topMargin = line.topMargin })
        }
      }
    }
    return ui.column().apply {
      addHeadingLine(english, ui.pick(132f, 186f), condensed = true)
      addHeadingLine(chinese, ui.pick(66f, 118f), condensed = false, top = ui.pick(16, 30))
    }
  }

  /** 单独占一行的标题；一行要缩到六成以下才放得下时，改用六成的字号折行。 */
  private fun LinearLayout.addHeadingLine(words: String, size: Float, condensed: Boolean, top: Int = 0) {
    val line = headingText(size, condensed, words)
    if (line.paint.measureText(words) * MIN_HEADING_SCALE <= ui.px(if (ui.landscape) CONTENT_WIDTH else CONTENT_WIDTH_PORTRAIT)) {
      addView(line, if (condensed) ui.tightLine(size, TITLE_LINE, top).apply { marginStart = -ui.px(6) } else ui.fillWidth(top))
      return
    }
    val smaller = size * MIN_HEADING_SCALE
    val wrapped = ui.text(smaller, Color.WHITE, 700, condensed).apply {
      text = words
      setLineSpacing(0f, ui.tightSpacing(WRAPPED_LINE))
    }
    addView(wrapped, ui.fillWidth(top))
  }

  private fun headingText(size: Float, condensed: Boolean, words: String): TextView = ui.fitText(size, Color.WHITE, 700, condensed).apply {
    if (condensed) letterSpacing = -0.025f
    text = words
  }

  private fun pinBar(fill: Int): View = ui.row().apply {
    gravity = android.view.Gravity.CENTER
    setBackgroundColor(fill)
    addView(ui.icon(R.drawable.ic_ui_unlock, 34, Color.WHITE), ui.box(34, 34))
    val size = ui.pick(30f, 33f)
    addView(ui.text(size, Color.WHITE, 700).apply { setText(R.string.lost_pin_en) }, ui.wrap(start = 16))
    addView(ui.text(size, Color.WHITE, 500).apply { setText(R.string.lost_pin_zh) }, ui.wrap(start = 18))
    isClickable = true
    isFocusable = true
    ui.asButton(this)
    setOnClickListener { enterPin() }
  }

  internal companion object {
    private const val RED = 0xFFB3261E.toInt()
    private const val RED_DEEP = 0xFF7A1812.toInt()
    private const val BLUE = 0xFF1B4B7A.toInt()
    private const val BLUE_DEEP = 0xFF10253A.toInt()
    private const val TITLE_LINE = 0.92f
    private const val WRAPPED_LINE = 1.02f
    /** 设计图上横屏、竖屏的可用宽度。 */
    private const val CONTENT_WIDTH = 1296
    private const val CONTENT_WIDTH_PORTRAIT = 771
    private const val HEADING_GAP = 40
    /** 排一行时标题最多缩到六成。 */
    private const val MIN_HEADING_SCALE = 0.6f

    /** 正开着的这一页（转屏重建后是新的）。只在主线程读写。 */
    private var page: WeakReference<LostNoticeActivity>? = null
    var current: LostNoticeActivity?
      get() = page?.get()?.takeIf { !it.isFinishing && !it.isDestroyed }
      private set(value) {
        page = value?.let { WeakReference(it) }
      }
  }
}
