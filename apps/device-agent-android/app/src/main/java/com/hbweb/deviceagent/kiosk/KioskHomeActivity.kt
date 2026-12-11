package com.hbweb.deviceagent.kiosk

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.drawable.ClipDrawable
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.LayerDrawable
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.text.TextUtils
import android.text.format.DateFormat
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.StatusActivity
import com.hbweb.deviceagent.core.KioskState
import com.hbweb.deviceagent.core.ManagedPackages
import com.hbweb.deviceagent.core.RemoteHelp
import com.hbweb.deviceagent.core.RemoteVerdict
import com.hbweb.deviceagent.remote.RemoteHelpActivity
import com.hbweb.deviceagent.remote.RemoteHelpProbe
import com.hbweb.deviceagent.ui.AgentUi
import com.hbweb.deviceagent.ui.HoldButton
import com.hbweb.deviceagent.ui.Palette
import com.hbweb.deviceagent.ui.TopBar
import java.util.Date
import kotlin.math.max

/**
 * 锁机时的桌面页：默认主屏，一启动就进入锁定任务模式（清单里 lockTaskMode="if_whitelisted"）。
 *
 * 只用系统自带控件，不联网、不做耗时操作：它一旦起不来，整台平板就没有主屏
 * （起不来时由 AgentApplication 里的崩溃自救解除锁机）。
 * 清单里默认停用，锁机打开时 KioskController 才启用它并设为默认主屏。
 *
 * 版式（12-07 定的设计图 A「收银同款」）：藏青顶栏（门店、时钟、状态），橙色「开始收银」大块带自动进入倒计时，
 * 旁边一列其余入口；没有网络、维护中时在上面横一条说明要做什么；最下面「检查这台平板」和要按住 2 秒的「总部解锁」。
 * 没接电源时不自动进收银，停在这一页（见 KioskHomeMath.autoLaunches）。
 */
class KioskHomeActivity : Activity() {
  private lateinit var store: AgentStore
  private lateinit var controller: KioskController
  private lateinit var ui: AgentUi
  private lateinit var topBar: TopBar
  private val handler = Handler(Looper.getMainLooper())
  private val autoLaunch = Runnable {
    clearCountdown()
    launchCashier()
  }
  /** 倒计时每秒刷新一次文字和细条。 */
  private val countdownTick = object : Runnable {
    override fun run() {
      renderCountdown()
      if (autoLaunchDueAt > 0) handler.postDelayed(this, 1_000L)
    }
  }
  /** 刚回到页面、切换 Wi-Fi 时系统要一两秒才验证完网络：没网满 3 秒才横出提示，不然会闪一下。 */
  private val showOfflineLater = Runnable { renderBanner(offline = !topBar.networkOk) }
  /** 这个页面实例第一次回到前台（开机、桌面页重建）时更快自动进收银。 */
  private var firstResume = true
  /** 自动进收银的起点和到点时刻（SystemClock.uptimeMillis，与 Handler 同一个时钟）；0 表示没在倒计时。 */
  private var autoLaunchStartAt = 0L
  private var autoLaunchDueAt = 0L
  /** 接没接电源；系统没给出来为 null。只在页面停在前台时跟着系统更新。 */
  private var pluggedIn: Boolean? = null
  /** 停在桌面页时插上或拔掉电源：插上从 60 秒开始倒计时，拔掉马上停。电量、温度变了也会收到，不理会。 */
  private val powerReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      val now = readPlugged(intent)
      if (now == pluggedIn) return
      pluggedIn = now
      scheduleAutoLaunch(IDLE_MS)
    }
  }
  private var cashierInstalled = false
  private var lastTilesHeight = 0

  private lateinit var bannerHolder: FrameLayout
  private lateinit var hero: FrameLayout
  private lateinit var heroTitle: TextView
  private lateinit var heroHint: TextView
  private lateinit var heroBar: ProgressBar
  private lateinit var heroGo: View
  private lateinit var tilesScroll: ScrollView
  private lateinit var tilesColumn: LinearLayout

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    store = AgentStore(this)
    // 只有调试包认：验证崩溃自救（真机验证清单第 3 项）。
    if (store.kioskCrashTest) throw IllegalStateException("调试开关：桌面页故意崩溃")
    controller = KioskController(this)
    // 系统重建页面（顶栏切了语言、转屏）时带着保存的状态：那是有人正在用，不算「开机后第一次」，
    // 倒计时照常 60 秒，不然刚点完语言 10 秒就跳进收银。开机、崩溃后重新拉起时没有保存的状态（清单里 stateNotNeeded）。
    firstResume = savedInstanceState == null
    ui = AgentUi(this)
    topBar = TopBar(ui, store) { scheduleOfflineBanner() }
    ui.edgeToEdge(darkStatusIcons = false, darkNavigationIcons = true)
    KioskTaskbar.attach(ui, store)
    buildUi()
    swallowBack()
  }

  override fun onStart() {
    super.onStart()
    topBar.start()
    scheduleOfflineBanner()
  }

  override fun onResume() {
    super.onResume()
    // 只有调试包认：验证崩溃一次之后自动锁回（真机验证清单第 3 项）。
    if (store.takeKioskCrashOnce()) throw IllegalStateException("调试开关：桌面页故意崩一次")
    controller.onHomeResumed(this)
    controller.refreshMaintenance()
    render()
    watchPower()
    scheduleAutoLaunch(if (firstResume) FIRST_IDLE_MS else IDLE_MS)
    firstResume = false
  }

  override fun onPause() {
    handler.removeCallbacks(autoLaunch)
    handler.removeCallbacks(countdownTick)
    unwatchPower()
    super.onPause()
  }

  override fun onStop() {
    handler.removeCallbacks(showOfflineLater)
    topBar.stop()
    super.onStop()
  }

  override fun onUserInteraction() {
    super.onUserInteraction()
    scheduleAutoLaunch(IDLE_MS)
  }

  // 两条路都要吞：没走预测返回的系统（安卓 12、以及 13–15 上没声明 enableOnBackInvokedCallback 的应用）
  // 返回键 / 返回手势仍走这里；走预测返回的（targetSdk 36 跑在安卓 16 上）由 swallowBack() 注册的回调接住。
  // lint 不区分这两条路，只要看到 onBackPressed 就报错，所以这里压掉。
  @SuppressLint("GestureBackNavigation")
  @Deprecated("没走预测返回的系统用；走预测返回的由 swallowBack() 处理")
  override fun onBackPressed() {
    // 桌面页上返回键什么都不做。
  }

  private fun swallowBack() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) {}
    }
  }

  private fun scheduleAutoLaunch(delayMs: Long) {
    handler.removeCallbacks(autoLaunch)
    handler.removeCallbacks(countdownTick)
    autoLaunchStartAt = 0
    autoLaunchDueAt = 0
    val home = controller.homeEntries()
    // 只在桌面页上自动回收银：店员停在浏览器、设置里时不抢前台（管家不从后台拉界面）。
    if (KioskHomeMath.autoLaunches(home.autoLaunchCashier, home.cashier, home.state, pluggedIn)) {
      val now = SystemClock.uptimeMillis()
      autoLaunchStartAt = now
      autoLaunchDueAt = now + delayMs
      handler.postAtTime(autoLaunch, autoLaunchDueAt)
      handler.postDelayed(countdownTick, 1_000L)
    }
    renderCountdown()
  }

  private fun clearCountdown() {
    handler.removeCallbacks(countdownTick)
    autoLaunchStartAt = 0
    autoLaunchDueAt = 0
    renderCountdown()
  }

  /**
   * 开始盯电源。电池广播是粘性的，注册时就把当前状态交回来，所以排倒计时之前已经知道接没接电源。
   * 不用「接上 / 断开电源」那两条广播：它们不带当前状态，收到时粘性广播可能还是旧的。
   */
  private fun watchPower() {
    pluggedIn = try {
      registerReceiver(powerReceiver, IntentFilter(Intent.ACTION_BATTERY_CHANGED))?.let(::readPlugged)
    } catch (error: RuntimeException) {
      // 桌面页不能因为读不到电源而起不来：当作不知道，照旧自动进收银。
      Log.w(TAG, "桌面页读不到电源状态", error)
      null
    }
  }

  private fun unwatchPower() {
    try {
      unregisterReceiver(powerReceiver)
    } catch (error: IllegalArgumentException) {
      // 没注册上。
    }
  }

  private fun readPlugged(intent: Intent): Boolean? =
    if (intent.hasExtra(BatteryManager.EXTRA_PLUGGED)) intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0 else null

  // ---------------------------------------------------------------- 刷新内容

  private fun render() {
    val home = controller.homeEntries()
    cashierInstalled = home.cashier
    topBar.refresh()
    renderBanner(offline = false)
    scheduleOfflineBanner()
    renderHero()
    renderTiles(home)
    renderCountdown()
    if (home.remoteAssist) refreshRemoteHelp()
  }

  /** 问一遍 RustDesk 远程协助配好了没有（只绑定一下它的服务，很快）；和上次不一样才重画入口。 */
  private fun refreshRemoteHelp() {
    val before = RemoteHelpProbe.last?.let(RemoteHelp::summarize) to RemoteHelpProbe.last?.status?.id
    RemoteHelpProbe.read(this) { facts ->
      if (isDestroyed) return@read
      val after = RemoteHelp.summarize(facts) to facts.status?.id
      if (after != before) renderTiles(controller.homeEntries())
    }
  }

  private fun renderHero() {
    heroGo.visibility = if (cashierInstalled) View.VISIBLE else View.GONE
    heroTitle.setText(if (cashierInstalled) R.string.home_open_pos else R.string.home_pos_missing)
    // 没装收银时整块变灰：橙色只留给「点了真能开始收银」。
    if (cashierInstalled) {
      ui.pressable(hero, ui.rounded(Palette.ACCENT, HERO_RADIUS), HERO_RADIUS, Palette.RIPPLE_LIGHT)
    } else {
      hero.background = ui.rounded(Palette.MUTED, HERO_RADIUS)
    }
    hero.isEnabled = cashierInstalled
  }

  /** 收银大块下面那行字：在倒计时就显示剩几秒，没装收银就说清楚。 */
  private fun renderCountdown() {
    val due = autoLaunchDueAt
    when {
      !cashierInstalled -> {
        heroHint.setText(R.string.home_pos_missing_hint)
        heroBar.visibility = View.GONE
      }
      due <= 0 -> {
        heroHint.setText(R.string.home_open_hint)
        heroBar.visibility = View.GONE
      }
      else -> {
        val now = SystemClock.uptimeMillis()
        heroHint.text = getString(R.string.home_open_countdown, KioskHomeMath.secondsLeft(now, due))
        heroBar.visibility = View.VISIBLE
        heroBar.setProgress(KioskHomeMath.elapsedPermille(now, autoLaunchStartAt, due), true)
      }
    }
  }

  private fun scheduleOfflineBanner() {
    handler.removeCallbacks(showOfflineLater)
    if (topBar.networkOk) renderBanner(offline = false) else handler.postDelayed(showOfflineLater, OFFLINE_BANNER_DELAY_MS)
  }

  /** 顶栏下面横一条：没有网络（告诉店员怎么连）优先，其次维护中到几点。平时没有。 */
  private fun renderBanner(offline: Boolean) {
    val home = controller.homeEntries()
    val view = when {
      offline -> banner(
        R.drawable.ic_ui_wifi_off,
        getString(R.string.home_offline_title),
        getString(if (home.settings) R.string.home_offline_settings else R.string.home_offline_call),
      ).apply {
        if (home.settings) {
          addView(
            ui.button(AgentUi.ButtonKind.DARK, getString(R.string.home_offline_button), 60, 21f) { launch(Intent(Settings.ACTION_SETTINGS)) },
            ui.wrap(start = 20),
          )
        }
      }
      home.maintenanceUntilMs > 0 -> banner(
        R.drawable.ic_ui_clock,
        getString(R.string.home_maintenance_title, DateFormat.getTimeFormat(this).format(Date(home.maintenanceUntilMs))),
        getString(R.string.home_maintenance_body),
      )
      else -> null
    }
    bannerHolder.removeAllViews()
    view?.let { bannerHolder.addView(it, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)) }
    bannerHolder.visibility = if (view == null) View.GONE else View.VISIBLE
  }

  private fun banner(iconRes: Int, title: String, body: String): LinearLayout = ui.row().apply {
    background = ui.rounded(Palette.YELLOW_SOFT, 16f, Palette.YELLOW_LINE)
    setPadding(ui.px(26), ui.px(16), ui.px(20), ui.px(16))
    addView(ui.icon(iconRes, 34, Palette.YELLOW_INK), ui.box(34, 34))
    val texts = ui.column().apply {
      addView(ui.text(26f, Palette.INK, 700).apply { text = title })
      addView(ui.text(20f, BANNER_BODY).apply { text = body }, ui.wrap(top = 6))
    }
    addView(texts, ui.growWidth(start = 20))
  }

  private fun renderTiles(home: KioskController.HomeEntries) {
    tilesColumn.removeAllViews()
    if (home.remoteAssist) tilesColumn.addView(helpTile())
    home.browser?.let { browser ->
      tilesColumn.addView(tile(R.drawable.ic_ui_globe, R.string.home_browser, R.string.home_browser_caption) {
        val intent = browser.startUrl?.let { Intent(Intent.ACTION_VIEW, Uri.parse(it)).setPackage(browser.packageName) }
          ?: packageManager.getLaunchIntentForPackage(browser.packageName)
        launch(intent)
      })
    }
    if (home.settings) {
      tilesColumn.addView(tile(R.drawable.ic_ui_sliders, R.string.home_settings, R.string.home_settings_caption) {
        launch(Intent(Settings.ACTION_SETTINGS))
      })
    }
    // 维护模式临时放行的 App：用它自己的图标和名字，标「临时」。
    for (packageName in home.maintenancePackages) {
      val info = try {
        packageManager.getApplicationInfo(packageName, 0)
      } catch (error: Exception) {
        null
      }
      val label = info?.let { packageManager.getApplicationLabel(it).toString() } ?: packageName
      val appIcon = ImageView(this).apply {
        info?.let { setImageDrawable(packageManager.getApplicationIcon(it)) }
        layoutParams = FrameLayout.LayoutParams(ui.px(48), ui.px(48), Gravity.CENTER)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      }
      tilesColumn.addView(tile(appIcon, label, getString(R.string.home_temp_caption), temp = true) {
        launch(packageManager.getLaunchIntentForPackage(packageName))
      })
    }
    val count = tilesColumn.childCount
    tilesScroll.visibility = if (count > 0) View.VISIBLE else View.GONE
    tilesScroll.scrollTo(0, 0)
    // 竖屏时入口在收银大块下面，高度由块数定（超过 4 块就露出半块，提示能往下滑）；横屏时占满右边一列。
    if (!ui.landscape) {
      tilesScroll.layoutParams = tilesScroll.layoutParams.apply { height = KioskHomeMath.tilesViewport(ui.px(PORTRAIT_TILE), count, ui.px(TILE_GAP)) }
    }
    lastTilesHeight = 0
    applyTileHeights()
  }

  /** 按这一列实际高度给每块定高（见 KioskHomeMath.tileExtent）；第一次排版前高度是 0，等排版回调再算。 */
  private fun applyTileHeights() {
    val viewport = if (ui.landscape) tilesScroll.height else tilesScroll.layoutParams.height
    if (viewport <= 0 || viewport == lastTilesHeight) return
    lastTilesHeight = viewport
    val gap = ui.px(TILE_GAP)
    val height = KioskHomeMath.tileExtent(viewport, tilesColumn.childCount, gap)
    for (index in 0 until tilesColumn.childCount) {
      tilesColumn.getChildAt(index).layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height).apply {
        topMargin = if (index == 0) 0 else gap
      }
    }
  }

  // ---------------------------------------------------------------- 打开 App

  private fun launchCashier() {
    launch(packageManager.getLaunchIntentForPackage(ManagedPackages.CASHIER))
  }

  private fun launch(intent: Intent?) {
    if (intent == null) {
      Toast.makeText(this, R.string.kiosk_app_missing, Toast.LENGTH_SHORT).show()
      return
    }
    try {
      startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (error: ActivityNotFoundException) {
      Toast.makeText(this, R.string.kiosk_app_missing, Toast.LENGTH_SHORT).show()
    } catch (error: SecurityException) {
      Toast.makeText(this, R.string.kiosk_app_missing, Toast.LENGTH_SHORT).show()
    }
  }

  /** 打开「总部解锁」页。没登记的平板没有本机凭据，算不出应答码，直接说明。 */
  private fun openUnlock() {
    if (store.deviceKey == null) {
      Toast.makeText(this, R.string.kiosk_unlock_not_enrolled, Toast.LENGTH_LONG).show()
      return
    }
    startActivity(Intent(this, KioskUnlockActivity::class.java))
  }

  // ---------------------------------------------------------------- 搭界面

  private fun buildUi() {
    val root = ui.column().apply { setBackgroundColor(Palette.CANVAS) }
    root.addView(topBar.view, ui.fillWidth())

    val body = ui.column()
    bannerHolder = FrameLayout(this).apply { visibility = View.GONE }
    body.addView(bannerHolder, ui.fillWidth().apply { bottomMargin = ui.px(BODY_GAP) })
    val main = LinearLayout(this).apply { orientation = if (ui.landscape) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL }
    buildHero()
    buildTiles()
    if (ui.landscape) {
      main.addView(hero, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1.62f))
      main.addView(tilesScroll, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply { marginStart = ui.px(BODY_GAP) })
    } else {
      main.addView(hero, ui.growHeight())
      main.addView(tilesScroll, ui.fillWidth(top = BODY_GAP))
    }
    body.addView(main, ui.growHeight())
    body.addView(buildFooter(), ui.fillWidth(top = BODY_GAP, height = 68))
    root.addView(body, ui.growHeight())

    ui.onInsets(root) { left, top, right, bottom ->
      // 顶栏的藏青铺到状态栏底下；正文避开手势条和挖孔，四边至少留设计图上的空。
      topBar.view.setPadding(max(left, ui.px(28)), top + ui.px(8), max(right, ui.px(28)), ui.px(10))
      body.setPadding(max(left, ui.px(32)), ui.px(28), max(right, ui.px(32)), max(bottom + ui.px(6), ui.px(30)))
    }
    setContentView(root)
  }

  /** 橙色「开始收银」大块：整块可点；右下角白色圆按钮只是视觉提示，点它等于点整块。 */
  private fun buildHero() {
    hero = FrameLayout(this).apply {
      // 倒计时细条贴着底边，跟着大块的圆角裁。
      clipToOutline = true
      setOnClickListener { launchCashier() }
      ui.asButton(this)
    }
    val content = ui.column().apply { setPadding(ui.px(44), ui.px(40), ui.px(44), ui.px(46)) }
    content.addView(ui.badge(R.drawable.ic_ui_register, 108, 62, Color.WHITE, Palette.ACCENT, radius = 22f), ui.box(108, 108))
    content.addView(ui.spacer(), ui.growHeight())
    heroTitle = ui.fitText(ui.pick(104f, 108f), Color.WHITE)
    heroHint = ui.text(28f, Color.WHITE, 500).apply {
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
    }
    // 右边让出圆按钮的位置，字再长也不会压到按钮上。
    content.addView(heroTitle, ui.fillWidth().apply { marginEnd = ui.px(HERO_GO_SPACE) })
    content.addView(heroHint, ui.fillWidth(top = 14).apply { marginEnd = ui.px(HERO_GO_SPACE) })
    hero.addView(content, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    heroGo = ui.badge(R.drawable.ic_ui_arrow_forward, 104, 52, Color.WHITE, Palette.ACCENT)
    hero.addView(
      heroGo,
      FrameLayout.LayoutParams(ui.px(104), ui.px(104), Gravity.BOTTOM or Gravity.END).apply { setMargins(0, 0, ui.px(44), ui.px(48)) },
    )
    heroBar = countdownBar()
    hero.addView(heroBar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ui.px(14), Gravity.BOTTOM))
  }

  /** 自动进收银的倒计时细条：系统横向进度条，换成深橙底 + 白色进度，贴着大块底边。 */
  private fun countdownBar(): ProgressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
    isIndeterminate = false
    max = 1000
    minHeight = ui.px(14)
    maxHeight = ui.px(14)
    setPadding(0, 0, 0, 0)
    val fill = ClipDrawable(ColorDrawable(Color.WHITE), Gravity.START, ClipDrawable.HORIZONTAL)
    progressDrawable = LayerDrawable(arrayOf<Drawable>(ColorDrawable(Palette.ACCENT_PRESSED), fill)).apply {
      setId(0, android.R.id.background)
      setId(1, android.R.id.progress)
      // 白条收在深橙底条里面：贴着大块的左下圆角会和米白背景连成一片，像缺了一角。
      setLayerInset(1, ui.px(HERO_RADIUS), ui.px(4), ui.px(HERO_RADIUS), ui.px(4))
    }
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  private fun buildTiles() {
    tilesColumn = ui.column()
    tilesScroll = ScrollView(this).apply {
      isVerticalScrollBarEnabled = false
      overScrollMode = View.OVER_SCROLL_NEVER
      addView(tilesColumn, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      // 这一列的高度要排版后才知道：高度变了（第一次排版、横条出现）就重新给每块定高。
      addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
        if (bottom - top != oldBottom - oldTop) post { applyTileHeights() }
      }
    }
  }

  /** 一块入口：左边图标方块，中间标题和一行说明；临时放行的用暖色底并标「临时」。 */
  private fun tile(iconRes: Int, titleRes: Int, captionRes: Int, onClick: () -> Unit): View =
    tile(ui.icon(iconRes, 38, Palette.BLUE), getString(titleRes), getString(captionRes), temp = false, onClick = onClick)

  /**
   * [warn]：要店员处理（远程协助没配好）——与临时放行同一种暖色底，但仍带箭头，右边挂 [tag]；
   * [dot]：图标方块右上角的小圆点（黄 = 待配置，绿勾 = 就绪）。
   */
  private fun tile(
    iconView: View,
    title: String,
    caption: String,
    temp: Boolean,
    warn: Boolean = false,
    captionColor: Int = Palette.MUTED,
    tag: String? = null,
    dot: View? = null,
    onClick: () -> Unit,
  ): View = ui.row().apply {
    val warm = temp || warn
    val fill = if (warm) TEMP_BG else Palette.SURFACE
    ui.pressable(this, ui.rounded(fill, 18f, if (warm) Palette.YELLOW_LINE else Palette.LINE), 18f)
    ui.asButton(this)
    setPadding(ui.px(24), 0, ui.px(24), 0)
    setOnClickListener { onClick() }
    // 小圆点压在方块的角外面一点，方块和这一行都不裁子视图。
    clipChildren = false
    val box = FrameLayout(context).apply {
      background = ui.rounded(if (warm) Palette.YELLOW_SOFT else Palette.BLUE_SOFT, 16f)
      clipChildren = false
      addView(iconView)
      if (dot != null) {
        addView(dot, FrameLayout.LayoutParams(ui.px(24), ui.px(24), Gravity.TOP or Gravity.END).apply { setMargins(0, -ui.px(6), -ui.px(6), 0) })
      }
    }
    addView(box, ui.box(72, 72))
    val texts = ui.column().apply {
      addView(ui.text(29f, Palette.INK, 700).apply {
        text = title
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
      })
      addView(ui.text(19f, captionColor, if (captionColor == Palette.MUTED) 400 else 500).apply {
        text = caption
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
      }, ui.wrap(top = 6))
    }
    addView(texts, ui.growWidth(start = 20))
    val label = if (temp) getString(R.string.home_temp_tag) else tag
    if (label != null) {
      addView(
        ui.text(16f, Palette.YELLOW_INK, 700).apply {
          text = label
          background = ui.rounded(Palette.YELLOW_SOFT, 8f, if (warn) Palette.YELLOW_LINE else null)
          ui.pad(this, 12, 7)
        },
        ui.wrap(start = 12),
      )
    }
    if (!temp) addView(ui.icon(R.drawable.ic_ui_chevron, 26, CHEVRON), ui.box(26, 26, start = 12))
  }

  /**
   * 远程协助块：点了进「远程协助」页（远程号、清单、一键配置），不再直接打开 RustDesk。
   * 副标题按最近一次读到的状态：还差几步就整块转黄；就绪写远程号；读不到（旧版 RustDesk、还没读完）照旧一句说明。
   */
  private fun helpTile(): View {
    val summary = RemoteHelpProbe.last?.let(RemoteHelp::summarize)
    val open = { startActivity(Intent(this, RemoteHelpActivity::class.java)) }
    val icon = ui.icon(R.drawable.ic_ui_headset, 38, Palette.BLUE)
    val title = getString(R.string.home_help)
    return when (summary?.verdict) {
      RemoteVerdict.STEPS_LEFT -> {
        val taps = summary.tapSteps.size
        icon.imageTintList = android.content.res.ColorStateList.valueOf(Palette.YELLOW_INK)
        val dot = View(this).apply { background = ui.rounded(Palette.DOT_WARN, 12f, Color.WHITE, 3f) }
        tile(
          icon,
          title,
          resources.getQuantityString(R.plurals.home_help_todo, taps, taps),
          temp = false,
          warn = true,
          captionColor = HELP_TODO_INK,
          tag = getString(R.string.home_help_todo_tag),
          dot = dot,
          onClick = open,
        ).apply { contentDescription = "$title, ${getString(R.string.home_help_attention)}" }
      }
      RemoteVerdict.READY -> {
        val id = RemoteHelpProbe.last?.status?.id
        val dot = FrameLayout(this).apply {
          background = ui.rounded(Palette.GREEN, 12f, Color.WHITE, 3f)
          addView(ui.icon(R.drawable.ic_ui_check, 12, Color.WHITE))
        }
        val caption = id?.let { getString(R.string.home_help_ready, RemoteHelp.groupId(it).joinToString(" ")) } ?: getString(R.string.home_help_ready_no_id)
        tile(icon, title, caption, temp = false, captionColor = Palette.GREEN, dot = dot, onClick = open)
      }
      RemoteVerdict.WAIT_REGISTER -> tile(icon, title, getString(R.string.home_help_wait_register), temp = false, onClick = open)
      else -> tile(icon, title, getString(R.string.home_help_caption), temp = false, onClick = open)
    }
  }

  /** 最下面一行：左边店员用的「检查这台平板」，右边隔开放「总部解锁」（按住 2 秒才进，防误点）。 */
  private fun buildFooter(): View = ui.row().apply {
    addView(
      ui.button(AgentUi.ButtonKind.SECONDARY, getString(R.string.home_check), 68, 21f, R.drawable.ic_ui_tablet) {
        startActivity(Intent(this@KioskHomeActivity, StatusActivity::class.java))
      },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )
    addView(ui.spacer(), ui.growWidth())
    val look = HoldButton.Look(
      textSize = 21f,
      color = Palette.INK_2,
      hintColor = Palette.MUTED,
      fill = HOLD_FILL,
      radius = 12f,
      iconRes = R.drawable.ic_ui_lock,
      background = ui.rounded(Color.TRANSPARENT, 12f, Palette.LINE_STRONG),
      shortBackground = ui.rounded(Palette.YELLOW_SOFT, 12f, Palette.YELLOW_LINE),
    )
    addView(
      HoldButton(ui, look, getString(R.string.home_unlock), getString(R.string.home_unlock_hold)) { openUnlock() },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )
  }

  private companion object {
    const val TAG = "DeviceAgent"
    /** 桌面页上没人碰多久自动回收银（接着电源时）。 */
    const val IDLE_MS = 60_000L
    /** 开机后桌面页第一次出现时，留一点时间给店员点别的入口。 */
    const val FIRST_IDLE_MS = 10_000L
    const val OFFLINE_BANNER_DELAY_MS = 3_000L

    // 以下尺寸是设计图上的数（见 AgentUi.px）。
    const val BODY_GAP = 22
    const val TILE_GAP = 16
    const val PORTRAIT_TILE = 124
    const val HERO_RADIUS = 20f
    /** 圆按钮 104 + 间隔 20。 */
    const val HERO_GO_SPACE = 124

    const val BANNER_BODY = 0xFF5E4A16.toInt()
    const val TEMP_BG = 0xFFFFFBEF.toInt()
    /** 远程协助块没配好时副标题的暖褐色（黄底上读得清）。 */
    const val HELP_TODO_INK = 0xFF6B5112.toInt()
    const val CHEVRON = 0xFF7F8C99.toInt()
    const val HOLD_FILL = 0xFFF3C9B8.toInt()
  }
}
