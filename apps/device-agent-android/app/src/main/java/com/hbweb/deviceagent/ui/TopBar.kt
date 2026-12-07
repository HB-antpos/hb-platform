package com.hbweb.deviceagent.ui

import android.content.Context
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import android.text.TextUtils
import android.text.format.DateFormat
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextClock
import android.widget.TextView
import com.hbweb.deviceagent.AgentLocale
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.core.KioskState
import com.hbweb.deviceagent.sync.SyncWatchdog
import java.util.Locale

/**
 * 管家页面的藏青顶栏：标志、门店、时钟、日期，右边三个状态（网络、锁机、上次同步）和中 / 英文切换。
 * 桌面页和解锁页共用。页面在 onStart / onStop 调 [start] / [stop]：顶栏在前台时自己跟着网络变化刷新，
 * 后台同步不会通知页面，所以「上次同步」每 30 秒刷新一次。
 */
internal class TopBar(private val ui: AgentUi, private val store: AgentStore, private val onNetworkChanged: () -> Unit = {}) {
  private class Chip(val view: View, val icon: FrameLayout, val dot: View, val text: TextView)

  private val activity = ui.activity
  private val timer = Handler(Looper.getMainLooper())
  private val tick = object : Runnable {
    override fun run() {
      refresh()
      timer.postDelayed(this, REFRESH_MS)
    }
  }
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  /**
   * 大字：有名称写名称，没有就写「门店 1042」。限宽，店名再长也不挤掉右边的状态和语言按钮；
   * 放不下时省掉中间：几家店开头都一样（Discount General …），认店靠的是最后那个地名。
   */
  private val storeTitle = ui.text(22f, Color.WHITE, 700).apply {
    setSingleLine()
    ellipsize = TextUtils.TruncateAt.MIDDLE
    maxWidth = ui.px(ui.pick(340, 200))
  }
  /** 有名称时下面一行小字写门店号：单独一行，店名被截断时号也还在。 */
  private val storeNumber = ui.text(16f, Palette.ON_CHROME_MUTED, 500).apply { maxLines = 1 }
  private val networkChip = chip()
  private val lockChip = chip()
  /** 竖屏放不下第三个，「上次同步」在「检查这台平板」里看。 */
  private val syncChip: Chip? = if (ui.landscape) chip() else null

  /** 系统验证过能上网才算有网；连上 Wi-Fi 但出不去（要网页登录、断网）算没有。 */
  var networkOk = false
    private set

  val view: LinearLayout = build()

  fun start() {
    watchNetwork()
    refresh()
    timer.removeCallbacks(tick)
    timer.postDelayed(tick, REFRESH_MS)
  }

  fun stop() {
    timer.removeCallbacks(tick)
    val callback = networkCallback ?: return
    networkCallback = null
    try {
      activity.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback)
    } catch (error: RuntimeException) {
      // 已经注销过。
    }
  }

  fun refresh() {
    val number = ui.string(R.string.kiosk_store_line, store.storeCode ?: ui.string(R.string.status_none))
    val name = store.storeName
    storeTitle.text = name ?: number
    storeNumber.text = number
    storeNumber.visibility = if (name == null) View.GONE else View.VISIBLE
    if (networkOk) {
      set(networkChip, R.drawable.ic_ui_wifi, ui.string(R.string.ui_online), Palette.DOT_OK)
    } else {
      set(networkChip, R.drawable.ic_ui_wifi_off, ui.string(R.string.ui_offline), Palette.DOT_BAD)
    }
    val (lockText, lockDot) = when (store.kioskRuntime.state) {
      KioskState.LOCKED -> R.string.kiosk_lock_locked to Palette.DOT_OK
      KioskState.MAINTENANCE -> R.string.kiosk_lock_maintenance to Palette.DOT_WARN
      KioskState.GRACE -> R.string.kiosk_lock_grace to Palette.DOT_WARN
      KioskState.PENDING_HOME -> R.string.kiosk_lock_pending to Palette.DOT_WARN
      KioskState.SUSPENDED -> R.string.kiosk_lock_suspended to Palette.DOT_WARN
      KioskState.OFF -> R.string.kiosk_lock_off to Palette.ON_CHROME_MUTED
      // 自动解除、前置检查不过、调系统接口失败：店里只需要知道锁机出了问题，细节在「检查这台平板」和总部后台。
      KioskState.SELF_RELEASED, KioskState.BLOCKED, KioskState.FAILED -> R.string.kiosk_lock_problem to Palette.DOT_BAD
    }
    set(lockChip, R.drawable.ic_ui_lock, ui.string(lockText), lockDot)
    syncChip?.let { chip ->
      val last = store.lastContactAtMs
      val now = System.currentTimeMillis()
      // 超过看门狗门槛（25 分钟）没联系上总部变黄。
      val dot = if (SyncWatchdog.isStale(last, now)) Palette.DOT_WARN else Palette.DOT_OK
      set(chip, R.drawable.ic_ui_sync, if (last > 0) ui.string(R.string.ui_synced_at, ui.shortTime(last, now)) else ui.string(R.string.ui_never_synced), dot)
    }
  }

  // ---------------------------------------------------------------- 网络

  private fun watchNetwork() {
    val manager = activity.getSystemService(ConnectivityManager::class.java) ?: return
    networkOk = manager.getNetworkCapabilities(manager.activeNetwork)?.let { online(it) } ?: false
    if (networkCallback != null) return
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = updateNetwork(online(capabilities))
      override fun onLost(network: Network) = updateNetwork(false)
    }
    try {
      manager.registerDefaultNetworkCallback(callback, timer)
      networkCallback = callback
    } catch (error: RuntimeException) {
      // 注册不上（系统回调数到上限等）就只在页面回到前台时刷新一次，不影响页面本身。
    }
  }

  private fun updateNetwork(ok: Boolean) {
    if (ok == networkOk) return
    networkOk = ok
    refresh()
    onNetworkChanged()
  }

  private fun online(capabilities: NetworkCapabilities): Boolean =
    capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
      capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)

  // ---------------------------------------------------------------- 搭界面

  private fun build(): LinearLayout {
    val bar = ui.row()
    bar.addView(logo(ui), ui.box(46, 46))
    val storeBlock = ui.column().apply {
      addView(storeTitle, ui.wrap())
      addView(storeNumber, ui.wrap(top = 3))
    }
    bar.addView(storeBlock, ui.wrap(start = 14))
    bar.addView(View(activity).apply { setBackgroundColor(CHROME_LINE) }, ui.box(2, 32, start = 18))
    bar.addView(clock(30f, Color.WHITE, 700, "h:mm", "HH:mm"), ui.wrap(start = 18))
    // 12 小时制时跟一个小号的 am / pm：只写「7:35」分不清早晚。24 小时制给空格式，什么都不显示。
    bar.addView(
      clock(18f, Color.WHITE, 500, "a", "").apply { importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO },
      ui.wrap(start = 5),
    )
    if (ui.landscape) {
      val datePattern = DateFormat.getBestDateTimePattern(Locale.getDefault(), "MMMdEEE")
      bar.addView(clock(18f, Palette.ON_CHROME_MUTED, 500, datePattern, datePattern), ui.wrap(start = 14))
    }
    bar.addView(ui.spacer(), ui.growWidth())
    for (chip in listOfNotNull(networkChip, lockChip, syncChip)) bar.addView(chip.view, ui.wrap(start = 12))
    // 安卓 12 没有应用语言接口，不放按钮（见 AgentLocale）。
    if (AgentLocale.supported) bar.addView(languageButton(ui), ui.box(60, 48, start = 14))

    return ui.column().apply {
      setBackgroundColor(Palette.INK)
      addView(bar, ui.fillWidth(height = 58))
      setPadding(ui.px(28), 0, ui.px(28), ui.px(10))
    }
  }

  private fun clock(size: Float, color: Int, weight: Int, format12: String, format24: String) = TextClock(activity).apply {
    ui.style(this, size, color, weight)
    format12Hour = format12
    format24Hour = format24
    maxLines = 1
  }

  private fun chip(): Chip {
    val icon = FrameLayout(activity)
    val dot = View(activity)
    val text = ui.text(17f, Color.WHITE, 700).apply { maxLines = 1 }
    val holder = FrameLayout(activity).apply {
      addView(icon, FrameLayout.LayoutParams(ui.px(20), ui.px(20), Gravity.CENTER_VERTICAL or Gravity.START))
      addView(dot, FrameLayout.LayoutParams(ui.px(11), ui.px(11), Gravity.TOP or Gravity.END))
    }
    val view = ui.row().apply {
      background = ui.rounded(CHIP, 21f)
      setPadding(ui.px(14), 0, ui.px(16), 0)
      minimumHeight = ui.px(42)
      addView(holder, ui.box(26, 24))
      addView(text, ui.wrap(start = 7))
    }
    return Chip(view, icon, dot, text)
  }

  private fun set(chip: Chip, iconRes: Int, text: String, dotColor: Int) {
    chip.icon.removeAllViews()
    chip.icon.addView(ui.icon(iconRes, 20, CHIP_ICON))
    // 圆点描一圈和状态块同色的边，压在图标上也分得开。
    chip.dot.background = ui.rounded(dotColor, 6f, CHIP_SOLID)
    chip.text.text = text
  }

  private companion object {
    const val REFRESH_MS = 30_000L
    const val CHROME_LINE = 0x59FFFFFF
    const val CHIP = 0x1AFFFFFF
    const val CHIP_SOLID = 0xFF283B4E.toInt()
    const val CHIP_ICON = 0xFFC8D4E0.toInt()
  }
}

private const val LANGUAGE_LINE = 0x73FFFFFF

/** 没登记的平板（首次开通、手动登记）用的顶栏：没有门店和状态可写，只有标志、名字和语言切换。 */
internal fun plainTopBar(ui: AgentUi): LinearLayout {
  val bar = ui.row()
  bar.addView(logo(ui), ui.box(46, 46))
  bar.addView(ui.text(22f, Color.WHITE, 700).apply { setText(R.string.app_name) }, ui.growWidth(start = 14))
  if (AgentLocale.supported) bar.addView(languageButton(ui), ui.box(60, 48, start = 14))
  return ui.column().apply {
    setBackgroundColor(Palette.INK)
    addView(bar, ui.fillWidth(height = 58))
  }
}

/** 一行写完的门店：有名称写「Orion · 1013」，没有就写「门店 1013」；连门店号都没有为 null。 */
internal fun storeLine(context: Context, store: AgentStore): String? {
  val code = store.storeCode ?: return null
  val name = store.storeName ?: return context.getString(R.string.kiosk_store_line, code)
  return context.getString(R.string.store_name_and_number, name, code)
}

private fun logo(ui: AgentUi): View = ui.icon(R.drawable.ic_ui_logo, 46, 0).apply { imageTintList = null }

/**
 * 中 / 英文切换（同收银 App 顶栏）：字写要切到的语言，现在中文显示「EN」、现在英文显示「中」；读屏念整句。
 * 点了由系统重建页面（AgentLocale）。
 */
private fun languageButton(ui: AgentUi): View = ui.text(19f, Color.WHITE, 900).apply {
  setText(R.string.language_switch_glyph)
  contentDescription = ui.string(R.string.language_switch_label)
  gravity = Gravity.CENTER
  maxLines = 1
  ui.pressable(this, ui.rounded(Color.TRANSPARENT, 10f, LANGUAGE_LINE), 10f, Palette.RIPPLE_LIGHT)
  ui.asButton(this)
  setOnClickListener { AgentLocale.toggle(ui.activity) }
}
