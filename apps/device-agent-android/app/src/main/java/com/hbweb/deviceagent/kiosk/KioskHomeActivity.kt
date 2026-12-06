package com.hbweb.deviceagent.kiosk

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ClipDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.RippleDrawable
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.text.InputType
import android.text.TextUtils
import android.text.format.DateFormat
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextClock
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import com.hbweb.deviceagent.AgentLocale
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.BuildConfig
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.StatusActivity
import com.hbweb.deviceagent.core.KioskState
import com.hbweb.deviceagent.core.ManagedPackages
import com.hbweb.deviceagent.core.UnlockAction
import com.hbweb.deviceagent.core.UnlockChallenge
import com.hbweb.deviceagent.core.UnlockCode
import com.hbweb.deviceagent.sync.SyncWatchdog
import java.io.File
import java.time.ZoneId
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

/**
 * 锁机时的桌面页：默认主屏，一启动就进入锁定任务模式（清单里 lockTaskMode="if_whitelisted"）。
 *
 * 只用系统自带控件，不联网、不做耗时操作：它一旦起不来，整台平板就没有主屏
 * （起不来时由 AgentApplication 里的崩溃自救解除锁机）。
 * 清单里默认停用，锁机打开时 KioskController 才启用它并设为默认主屏。
 *
 * 版式（12-06 定的设计图 A）：左边深色信息卡（门店、时钟、锁机 / 网络 / 同步状态），
 * 右边蓝色「收银」大块带自动进入倒计时，下面一排其余入口，最下面「设备状态」、中 / 英文切换和「管理员解锁」。
 */
class KioskHomeActivity : Activity() {
  private lateinit var store: AgentStore
  private lateinit var controller: KioskController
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
  /** 后台同步不会通知页面，页面开着时定时刷新「上次同步」。 */
  private val factsTick = object : Runnable {
    override fun run() {
      renderFacts()
      handler.postDelayed(this, FACTS_REFRESH_MS)
    }
  }
  /** 这个页面实例第一次回到前台（开机、桌面页重建）时更快自动进收银。 */
  private var firstResume = true
  private var dialogOpen = false
  /** 自动进收银的起点和到点时刻（SystemClock.uptimeMillis，与 Handler 同一个时钟）；0 表示没在倒计时。 */
  private var autoLaunchStartAt = 0L
  private var autoLaunchDueAt = 0L
  private var cashierInstalled = false
  private var networkOk = false
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private var lastTilesWidth = 0

  private lateinit var storeLine: TextView
  private lateinit var maintenanceChip: TextView
  private lateinit var lockFact: TextView
  private lateinit var networkFact: TextView
  private lateinit var syncFact: TextView
  private lateinit var heroHint: TextView
  private lateinit var heroBar: ProgressBar
  private lateinit var heroGo: View
  private lateinit var tilesScroll: HorizontalScrollView
  private lateinit var tilesRow: LinearLayout

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    store = AgentStore(this)
    // 只有调试包认：验证崩溃自救（真机验证清单第 3 项）。
    if (store.kioskCrashTest) throw IllegalStateException("调试开关：桌面页故意崩溃")
    controller = KioskController(this)
    // 系统重建页面（底栏切了语言、转屏）时带着保存的状态：那是有人正在用，不算「开机后第一次」，
    // 倒计时照常 60 秒，不然刚点完语言 10 秒就跳进收银。开机、崩溃后重新拉起时没有保存的状态（清单里 stateNotNeeded）。
    firstResume = savedInstanceState == null
    buildUi()
    setUpSystemBars()
    swallowBack()
  }

  override fun onStart() {
    super.onStart()
    watchNetwork()
  }

  override fun onResume() {
    super.onResume()
    // 只有调试包认：验证崩溃一次之后自动锁回（真机验证清单第 3 项）。
    if (store.takeKioskCrashOnce()) throw IllegalStateException("调试开关：桌面页故意崩一次")
    controller.onHomeResumed(this)
    controller.refreshMaintenance()
    render()
    scheduleAutoLaunch(if (firstResume) FIRST_IDLE_MS else IDLE_MS)
    firstResume = false
    handler.removeCallbacks(factsTick)
    handler.postDelayed(factsTick, FACTS_REFRESH_MS)
  }

  override fun onPause() {
    handler.removeCallbacks(autoLaunch)
    handler.removeCallbacks(countdownTick)
    handler.removeCallbacks(factsTick)
    super.onPause()
  }

  override fun onStop() {
    unwatchNetwork()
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

  /**
   * 页面铺到状态栏和导航条底下（安卓 15 起系统强制这样，14 上手动打开，两边看起来一致），
   * 页面是浅色底：状态栏的时间、电量和手势条改用深色（联想上默认白字，看不清）。
   */
  private fun setUpSystemBars() {
    window.setDecorFitsSystemWindows(false)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      @Suppress("DEPRECATION")
      window.statusBarColor = Color.TRANSPARENT
      @Suppress("DEPRECATION")
      window.navigationBarColor = Color.TRANSPARENT
    }
    val light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
    window.insetsController?.setSystemBarsAppearance(light, light)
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
    if (!dialogOpen && home.autoLaunchCashier && home.cashier && home.state == KioskState.LOCKED) {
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

  // ---------------------------------------------------------------- 刷新内容

  private fun render() {
    val home = controller.homeEntries()
    cashierInstalled = home.cashier
    storeLine.text = getString(R.string.kiosk_store_line, store.storeCode ?: getString(R.string.status_none))
    if (home.maintenanceUntilMs > 0) {
      val until = DateFormat.getTimeFormat(this).format(Date(home.maintenanceUntilMs))
      maintenanceChip.text = getString(R.string.kiosk_maintenance_until, until)
      maintenanceChip.visibility = View.VISIBLE
    } else {
      maintenanceChip.visibility = View.GONE
    }
    heroGo.visibility = if (home.cashier) View.VISIBLE else View.GONE
    renderTiles(home)
    renderFacts()
    renderCountdown()
  }

  /** 收银大块下面那行字：在倒计时就显示剩几秒，没装收银就说清楚。 */
  private fun renderCountdown() {
    val due = autoLaunchDueAt
    when {
      !cashierInstalled -> {
        heroHint.setText(R.string.kiosk_cashier_missing)
        heroBar.visibility = View.GONE
      }
      due <= 0 -> {
        heroHint.setText(R.string.kiosk_cashier_hint)
        heroBar.visibility = View.GONE
      }
      else -> {
        val now = SystemClock.uptimeMillis()
        heroHint.text = getString(R.string.kiosk_cashier_countdown, KioskHomeMath.secondsLeft(now, due))
        heroBar.visibility = View.VISIBLE
        heroBar.setProgress(KioskHomeMath.elapsedPermille(now, autoLaunchStartAt, due), true)
      }
    }
  }

  private fun renderTiles(home: KioskController.HomeEntries) {
    tilesRow.removeAllViews()
    if (home.remoteAssist) {
      tilesRow.addView(tile(icon(R.drawable.ic_kiosk_headset, 30, BRAND), R.string.kiosk_remote_assist, R.string.kiosk_remote_assist_caption) {
        launch(packageManager.getLaunchIntentForPackage(ManagedPackages.RUSTDESK))
      })
    }
    home.browser?.let { browser ->
      tilesRow.addView(tile(icon(R.drawable.ic_kiosk_globe, 30, BRAND), R.string.kiosk_browser, R.string.kiosk_browser_caption) {
        val intent = browser.startUrl?.let { Intent(Intent.ACTION_VIEW, Uri.parse(it)).setPackage(browser.packageName) }
          ?: packageManager.getLaunchIntentForPackage(browser.packageName)
        launch(intent)
      })
    }
    if (home.settings) {
      tilesRow.addView(tile(icon(R.drawable.ic_kiosk_sliders, 30, BRAND), R.string.kiosk_settings, R.string.kiosk_settings_caption) {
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
        layoutParams = FrameLayout.LayoutParams(dp(40), dp(40), Gravity.CENTER)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      }
      tilesRow.addView(tile(appIcon, label, getString(R.string.kiosk_temp_caption), temp = true) {
        launch(packageManager.getLaunchIntentForPackage(packageName))
      })
    }
    tilesScroll.visibility = if (tilesRow.childCount > 0) View.VISIBLE else View.GONE
    tilesScroll.scrollTo(0, 0)
    lastTilesWidth = 0
    applyTileWidths()
  }

  /** 按这排实际宽度给每块定宽（见 KioskHomeMath.tileWidth）；第一次排版前宽度是 0，等排版回调再算。 */
  private fun applyTileWidths() {
    val viewport = tilesScroll.width - tilesScroll.paddingLeft - tilesScroll.paddingRight
    if (viewport <= 0 || viewport == lastTilesWidth) return
    lastTilesWidth = viewport
    val gap = dp(TILE_GAP_DP)
    val width = KioskHomeMath.tileWidth(viewport, tilesRow.childCount, gap)
    for (index in 0 until tilesRow.childCount) {
      val child = tilesRow.getChildAt(index)
      child.layoutParams = LinearLayout.LayoutParams(width, ViewGroup.LayoutParams.MATCH_PARENT).apply {
        marginStart = if (index == 0) 0 else gap
      }
    }
  }

  /** 左边卡片下面的三行状态。 */
  private fun renderFacts() {
    val runtime = store.kioskRuntime
    val (lockText, lockDot) = when (runtime.state) {
      KioskState.LOCKED -> R.string.kiosk_lock_locked to OK
      KioskState.MAINTENANCE -> R.string.kiosk_lock_maintenance to WARN
      KioskState.GRACE -> R.string.kiosk_lock_grace to WARN
      KioskState.PENDING_HOME -> R.string.kiosk_lock_pending to WARN
      KioskState.SUSPENDED -> R.string.kiosk_lock_suspended to WARN
      KioskState.OFF -> R.string.kiosk_lock_off to ON_DARK_MUTED
      // 自动解除、前置检查不过、调系统接口失败：店里只需要知道锁机出了问题，细节在「设备状态」和总部后台。
      KioskState.SELF_RELEASED, KioskState.BLOCKED, KioskState.FAILED -> R.string.kiosk_lock_problem to ERROR
    }
    setFact(lockFact, getString(lockText), lockDot)
    setFact(networkFact, getString(if (networkOk) R.string.kiosk_network_ok else R.string.kiosk_network_none), if (networkOk) OK else WARN)

    val last = store.lastSyncAtMs
    val now = System.currentTimeMillis()
    val syncText = if (last > 0) {
      val skeleton = KioskHomeMath.syncTimeSkeleton(last, now, ZoneId.systemDefault(), DateFormat.is24HourFormat(this))
      DateFormat.format(DateFormat.getBestDateTimePattern(Locale.getDefault(), skeleton), Date(last)).toString()
    } else {
      getString(R.string.status_none)
    }
    // 超过看门狗门槛（25 分钟）没同步上才加黄点，平时这行不带点。
    setFact(syncFact, syncText, if (SyncWatchdog.isStale(last, now)) WARN else null)
  }

  private fun setFact(view: TextView, text: String, dotColor: Int?) {
    view.text = text
    val dot = dotColor?.let {
      GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(it)
        setSize(dp(9), dp(9))
      }
    }
    view.setCompoundDrawablesRelativeWithIntrinsicBounds(dot, null, null, null)
  }

  // ---------------------------------------------------------------- 网络

  /** 页面在前台时跟着系统的默认网络变化刷新「网络」一行。 */
  private fun watchNetwork() {
    val manager = getSystemService(ConnectivityManager::class.java) ?: return
    networkOk = manager.getNetworkCapabilities(manager.activeNetwork)?.let { online(it) } ?: false
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = updateNetwork(online(capabilities))
      override fun onLost(network: Network) = updateNetwork(false)
    }
    try {
      manager.registerDefaultNetworkCallback(callback, handler)
      networkCallback = callback
    } catch (error: RuntimeException) {
      // 注册不上（系统回调数到上限等）就只在页面回到前台时刷新一次，不影响桌面页本身。
    }
    renderFacts()
  }

  private fun unwatchNetwork() {
    val callback = networkCallback ?: return
    networkCallback = null
    try {
      getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback)
    } catch (error: RuntimeException) {
      // 已经注销过。
    }
  }

  private fun updateNetwork(ok: Boolean) {
    if (ok == networkOk) return
    networkOk = ok
    renderFacts()
  }

  /** 系统验证过能上网才算已连接；连上 Wi-Fi 但出不去（要网页登录、断网）算未连接。 */
  private fun online(capabilities: NetworkCapabilities): Boolean =
    capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
      capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)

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

  // ---------------------------------------------------------------- 管理员解锁

  /** 管理员解锁：显示口令，店员报给总部，输入总部给的应答码。应答码里编着动作，不用店员选。 */
  private fun showUnlockDialog() {
    val deviceKey = store.deviceKey
    if (deviceKey == null) {
      Toast.makeText(this, R.string.kiosk_unlock_not_enrolled, Toast.LENGTH_LONG).show()
      return
    }
    val now = System.currentTimeMillis()
    val state = store.unlockChallenge.current(now) { UnlockCode.newChallenge() }
    store.unlockChallenge = state
    if (state.coolingDown(now)) {
      val minutes = ((state.cooldownUntilMs - now + 59_999) / 60_000).toInt()
      Toast.makeText(this, getString(R.string.kiosk_unlock_cooldown, minutes), Toast.LENGTH_LONG).show()
      return
    }
    val challenge = state.challenge ?: return

    val input = EditText(this).apply {
      inputType = InputType.TYPE_CLASS_NUMBER
      setHint(R.string.kiosk_unlock_code_hint)
    }
    // AlertDialog.setView 直接放控件时系统不加左右内边距，输入框会贴着对话框边（联想实测）。
    // 外面包一层留 20dp：EditText 自带约 4dp 内缩，合起来和标题、正文的 24dp 左边对齐。
    val inputFrame = FrameLayout(this).apply {
      setPadding(dp(20), dp(8), dp(20), 0)
      addView(input, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    dialogOpen = true
    handler.removeCallbacks(autoLaunch)
    clearCountdown()
    AlertDialog.Builder(this)
      .setTitle(R.string.kiosk_unlock_title)
      .setMessage(getString(R.string.kiosk_unlock_message, challenge.chunked(4).joinToString(" ")))
      .setView(inputFrame)
      .setNegativeButton(android.R.string.cancel, null)
      .setPositiveButton(android.R.string.ok) { _, _ -> submitUnlock(deviceKey, challenge, input.text.toString()) }
      .setOnDismissListener {
        dialogOpen = false
        scheduleAutoLaunch(IDLE_MS)
      }
      .show()
  }

  private fun submitUnlock(deviceKey: String, challenge: String, typed: String) {
    val now = System.currentTimeMillis()
    val state = store.unlockChallenge
    // 口令在对话框开着的时候过期或被换掉了：不算错，请店员重新取口令。
    if (state.challenge != challenge || !state.isValid(now) || state.coolingDown(now)) {
      Toast.makeText(this, R.string.kiosk_unlock_expired, Toast.LENGTH_LONG).show()
      return
    }
    val action = UnlockCode.match(deviceKey, challenge, typed)
    if (action == null) {
      val next = state.failed(now)
      store.unlockChallenge = next
      val left = UnlockChallenge.MAX_FAILURES - next.failures
      val message = if (next.coolingDown(now)) {
        getString(R.string.kiosk_unlock_cooldown, (UnlockChallenge.COOLDOWN_MS / 60_000).toInt())
      } else {
        getString(R.string.kiosk_unlock_wrong, left)
      }
      Toast.makeText(this, message, Toast.LENGTH_LONG).show()
      return
    }
    store.unlockChallenge = state.consumed()
    controller.applyUnlock(action)
    val message = if (action == UnlockAction.SUSPEND) {
      getString(R.string.kiosk_unlock_suspended)
    } else {
      getString(R.string.kiosk_unlock_maintenance, action.maintenanceMinutes)
    }
    Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    if (action == UnlockAction.SUSPEND) finish() else render()
  }

  // ---------------------------------------------------------------- 搭界面

  private fun buildUi() {
    val config = resources.configuration
    // 横屏（门店平板的常态）左右两栏；竖屏时信息卡放上面、高度随内容。
    val landscape = config.screenWidthDp >= config.screenHeightDp
    val root = LinearLayout(this).apply {
      orientation = if (landscape) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
      setBackgroundColor(PAGE)
      // 内容避开状态栏、手势条和挖孔；四边至少留 32dp（顶上状态栏下再空 8dp）。
      setOnApplyWindowInsetsListener { view, insets ->
        val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
        view.setPadding(
          maxOf(bars.left, dp(32)),
          maxOf(bars.top + dp(8), dp(32)),
          maxOf(bars.right, dp(32)),
          maxOf(bars.bottom + dp(8), dp(32)),
        )
        WindowInsets.CONSUMED
      }
    }

    // 信息卡宽度：联想横屏约 1400dp 宽时正好 440dp，窄一些的屏幕按比例缩，最窄 340dp。
    val infoWidthDp = (config.screenWidthDp * 0.315f).coerceIn(340f, 440f)
    val info = buildInfoCard(landscape, infoWidthDp)
    root.addView(
      info,
      if (landscape) {
        LinearLayout.LayoutParams(dp(infoWidthDp), ViewGroup.LayoutParams.MATCH_PARENT)
      } else {
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
      },
    )
    root.addView(
      buildActions(),
      if (landscape) {
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply { marginStart = dp(24) }
      } else {
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f).apply { topMargin = dp(24) }
      },
    )
    setContentView(root)
  }

  private fun buildInfoCard(landscape: Boolean, widthDp: Float): View {
    val card = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      background = rounded(DARK, 28f)
      setPadding(dp(40), dp(36), dp(40), dp(32))
    }

    // 品牌行：HB 方块 + 「HB 收银平板 / 门店 1042」。
    val brand = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    brand.addView(
      text(17f, Color.WHITE, 700).apply {
        setText(R.string.kiosk_logo)
        gravity = Gravity.CENTER
        letterSpacing = 0.03f
        background = rounded(BRAND, 12f)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      },
      LinearLayout.LayoutParams(dp(44), dp(44)),
    )
    val names = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    // 必须显式给 wrap：竖排 LinearLayout 的默认参数是撑满宽度，外层又是按内容定宽，
    // 结果整列宽度只按下面「门店 1042」算，标题被裁成「HB 收」（联想实测）。
    names.addView(text(21f, ON_DARK, 600).apply { setText(R.string.kiosk_title) }, wrap())
    storeLine = text(15f, ON_DARK_MUTED)
    names.addView(storeLine, wrap().apply { topMargin = dp(2) })
    brand.addView(names, wrap().apply { marginStart = dp(14) })
    card.addView(brand)

    // 横屏时把时钟压到卡片下半部；竖屏卡片高度随内容，中间只空一段。
    card.addView(View(this), if (landscape) LinearLayout.LayoutParams(1, 0, 1f) else LinearLayout.LayoutParams(1, dp(28)))

    // 大时钟：用 dp 而不是 sp，店里把系统字体调大也不会撑破卡片；卡片窄时按宽度缩小。
    val clockDp = ((widthDp - 80f) * 0.36f).coerceAtMost(120f)
    // 时钟一行：大字时分 + 12 小时制时跟一个小号的 am/pm（按基线对齐）。
    // 系统没设 12/24 小时制时按语言默认，澳洲英文默认 12 小时制：只写「7:35」分不清早晚（联想实测）。
    val clockRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
    clockRow.addView(
      TextClock(this).apply {
        format12Hour = "h:mm"
        format24Hour = "HH:mm"
        setTextSize(TypedValue.COMPLEX_UNIT_DIP, clockDp)
        setTextColor(ON_DARK)
        typeface = clockTypeface()
        fontFeatureSettings = "tnum"
        letterSpacing = -0.025f
        includeFontPadding = false
        maxLines = 1
      },
      wrap(),
    )
    clockRow.addView(
      TextClock(this).apply {
        // 24 小时制给空格式：什么都不显示。TextClock 自己监听系统 12/24 小时设置，切换后两段一起变。
        format12Hour = "a"
        format24Hour = ""
        setTextSize(TypedValue.COMPLEX_UNIT_DIP, clockDp * 0.24f)
        setTextColor(ON_DARK_DATE)
        includeFontPadding = false
        maxLines = 1
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      },
      wrap().apply { marginStart = dp(10) },
    )
    card.addView(clockRow, wrap())
    val datePattern = DateFormat.getBestDateTimePattern(Locale.getDefault(), "MMMMdEEEE")
    card.addView(
      TextClock(this).apply {
        format12Hour = datePattern
        format24Hour = datePattern
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
        setTextColor(ON_DARK_DATE)
        maxLines = 1
      },
      wrap().apply { topMargin = dp(14) },
    )

    maintenanceChip = text(16f, CHIP_INK, 600).apply {
      gravity = Gravity.CENTER_VERTICAL
      background = rounded(CHIP_BG, 18f)
      setPadding(dp(16), 0, dp(16), 0)
      compoundDrawablePadding = dp(8)
      setCompoundDrawablesRelative(sizedIcon(R.drawable.ic_kiosk_lock, 18, CHIP_INK), null, null, null)
      maxLines = 1
      visibility = View.GONE
    }
    card.addView(maintenanceChip, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)).apply { topMargin = dp(22) })

    // 分隔线 + 三行状态。
    card.addView(
      View(this).apply { setBackgroundColor(DARK_LINE) },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply { topMargin = dp(28) },
    )
    lockFact = factRow(card, R.string.kiosk_fact_lock, dp(18))
    networkFact = factRow(card, R.string.kiosk_fact_network, dp(12))
    syncFact = factRow(card, R.string.kiosk_fact_last_sync, dp(12))

    card.addView(
      text(13f, META).apply {
        text = readSerial()?.let { getString(R.string.kiosk_meta, BuildConfig.VERSION_NAME, it) }
          ?: getString(R.string.kiosk_meta_no_serial, BuildConfig.VERSION_NAME)
        fontFeatureSettings = "tnum"
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
      },
      wrap().apply { topMargin = dp(18) },
    )
    return card
  }

  private fun factRow(card: LinearLayout, labelRes: Int, top: Int): TextView {
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    row.addView(text(16f, ON_DARK_MUTED).apply { setText(labelRes) }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    val value = text(16f, ON_DARK, 500).apply {
      compoundDrawablePadding = dp(8)
      fontFeatureSettings = "tnum"
      maxLines = 1
    }
    row.addView(value)
    card.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = top })
    return value
  }

  private fun buildActions(): View {
    val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    column.addView(buildHero(), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

    tilesRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
    tilesScroll = HorizontalScrollView(this).apply {
      isHorizontalScrollBarEnabled = false
      overScrollMode = View.OVER_SCROLL_NEVER
      clipToPadding = false
      addView(tilesRow, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT))
      // 这排的宽度要排版后才知道：宽度变了（第一次排版、转屏）就重新给每块定宽。
      addOnLayoutChangeListener { _, left, _, right, _, oldLeft, _, oldRight, _ ->
        if (right - left != oldRight - oldLeft) post { applyTileWidths() }
      }
    }
    column.addView(tilesScroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(196)).apply { topMargin = dp(20) })

    column.addView(buildFooter(), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(68)).apply { topMargin = dp(20) })
    return column
  }

  /** 蓝色「收银」大块：整块可点；右下角白色圆按钮只是视觉提示，点它等于点整块。 */
  private fun buildHero(): View {
    val hero = FrameLayout(this).apply {
      pressable(this, rounded(BRAND, 28f), HERO_RIPPLE, 28f)
      setOnClickListener { launchCashier() }
    }
    val content = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(44), dp(40), dp(44), dp(40))
    }
    val badge = FrameLayout(this).apply { background = rounded(HERO_BADGE, 24f) }
    badge.addView(icon(R.drawable.ic_kiosk_cash, 46, Color.WHITE))
    content.addView(badge, LinearLayout.LayoutParams(dp(84), dp(84)))
    content.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f))
    content.addView(text(72f, Color.WHITE, 600).apply {
      setText(R.string.kiosk_cashier)
      letterSpacing = 0.028f
      includeFontPadding = false
      maxLines = 1
    })
    // 右边让出圆按钮的位置（88dp 宽 + 24dp 间隔），字再长也不会压到按钮上。
    heroHint = text(22f, HERO_HINT).apply {
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
    }
    content.addView(heroHint, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
      topMargin = dp(16)
      marginEnd = dp(112)
    })
    heroBar = countdownBar()
    content.addView(heroBar, LinearLayout.LayoutParams(dp(420), dp(6)).apply { topMargin = dp(22) })
    hero.addView(content, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    heroGo = FrameLayout(this).apply {
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(Color.WHITE)
      }
      addView(icon(R.drawable.ic_kiosk_arrow, 40, BRAND))
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    hero.addView(heroGo, FrameLayout.LayoutParams(dp(88), dp(88), Gravity.BOTTOM or Gravity.END).apply { setMargins(0, 0, dp(44), dp(44)) })
    return hero
  }

  /** 自动进收银的倒计时细条：系统横向进度条，换成半透明白底 + 白色进度。 */
  private fun countdownBar(): ProgressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
    isIndeterminate = false
    max = 1000
    minHeight = dp(6)
    maxHeight = dp(6)
    val track = rounded(HERO_TRACK, 3f)
    val fill = ClipDrawable(rounded(Color.WHITE, 3f), Gravity.START, ClipDrawable.HORIZONTAL)
    progressDrawable = LayerDrawable(arrayOf<Drawable>(track, fill)).apply {
      setId(0, android.R.id.background)
      setId(1, android.R.id.progress)
    }
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  /** 一块入口：上面图标方块，下面标题和一行说明；临时放行的用暖色底并在右上角标「临时」。 */
  private fun tile(iconView: View, titleRes: Int, captionRes: Int, onClick: () -> Unit): View =
    tile(iconView, getString(titleRes), getString(captionRes), temp = false, onClick)

  private fun tile(iconView: View, title: String, caption: String, temp: Boolean, onClick: () -> Unit): View {
    val frame = FrameLayout(this).apply {
      pressable(this, rounded(if (temp) TEMP_BG else Color.WHITE, 24f, if (temp) TEMP_LINE else LINE), TILE_RIPPLE, 24f)
      setOnClickListener { onClick() }
    }
    val column = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(28), dp(26), dp(28), dp(24))
    }
    val box = FrameLayout(this).apply { background = rounded(if (temp) WARN_SOFT else BRAND_SOFT, 16f) }
    box.addView(iconView)
    column.addView(box, LinearLayout.LayoutParams(dp(56), dp(56)))
    column.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f))
    column.addView(text(24f, INK, 600).apply {
      text = title
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    })
    column.addView(
      text(15f, MUTED).apply {
        text = caption
        // 4 块并排时每块文字区只有约 144dp（15sp 中文约 9 个字），说明文案按这个长度写；
        // 只留一行，几块的标题才对得齐（折行时联想实测各块标题高低不一）。
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
      },
      wrap().apply { topMargin = dp(6) },
    )
    frame.addView(column, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    if (temp) {
      frame.addView(
        text(14f, WARN_INK, 600).apply {
          setText(R.string.kiosk_temp_tag)
          gravity = Gravity.CENTER
          background = rounded(WARN_SOFT, 14f)
          setPadding(dp(12), 0, dp(12), 0)
        },
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(28), Gravity.TOP or Gravity.END).apply { setMargins(0, dp(22), dp(22), 0) },
      )
    }
    return frame
  }

  /**
   * 最下面一行：左边「设备状态 / 立即同步」和中 / 英文切换，右边「管理员解锁」（单击提示要长按，长按出对话框）。
   * 语言按钮跟店员用的「设备状态」放在一起，和要长按的「管理员解锁」隔开。
   */
  private fun buildFooter(): View {
    val footer = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    val status = pill(filled = true).apply {
      addView(icon(R.drawable.ic_kiosk_sync, 24, INK_2))
      addView(text(18f, INK_2, 500).apply { setText(R.string.kiosk_status) }, wrap().apply { marginStart = dp(12) })
      setOnClickListener { startActivity(Intent(this@KioskHomeActivity, StatusActivity::class.java)) }
    }
    footer.addView(status, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(60)))
    // 安卓 12 没有应用语言接口，不放按钮（见 AgentLocale）。
    if (AgentLocale.supported) {
      footer.addView(languageButton(), LinearLayout.LayoutParams(dp(80), dp(60)).apply { marginStart = dp(12) })
    }
    footer.addView(View(this), LinearLayout.LayoutParams(0, 1, 1f))
    val unlock = pill(filled = false).apply {
      addView(icon(R.drawable.ic_kiosk_lock, 22, MUTED))
      addView(text(18f, INK_2, 500).apply { setText(R.string.kiosk_unlock) }, wrap().apply { marginStart = dp(12) })
      addView(text(14f, MUTED).apply { setText(R.string.kiosk_unlock_hold) }, wrap().apply { marginStart = dp(8) })
      setOnClickListener { Toast.makeText(this@KioskHomeActivity, R.string.kiosk_unlock_hint, Toast.LENGTH_SHORT).show() }
      setOnLongClickListener {
        showUnlockDialog()
        true
      }
    }
    footer.addView(unlock, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(60)))
    return footer
  }

  /**
   * 中 / 英文切换（照收银 App 顶栏的语言按钮）：字写要切到的语言，现在中文显示「EN」、现在英文显示「中」；
   * 读屏念「将界面语言切换为英文」。样式同底栏胶囊；定宽，两种字形来回切时不跳动。
   * 点了由系统重建页面（AgentLocale），新页面按「有人在用」从 60 秒重新倒计时。
   */
  private fun languageButton(): View = text(20f, INK_2, 700).apply {
    setText(R.string.language_switch_glyph)
    contentDescription = getString(R.string.language_switch_label)
    gravity = Gravity.CENTER
    letterSpacing = 0.04f
    includeFontPadding = false
    maxLines = 1
    pressable(this, rounded(Color.WHITE, 30f, LINE), TILE_RIPPLE, 30f)
    setOnClickListener { AgentLocale.toggle(this@KioskHomeActivity) }
  }

  private fun pill(filled: Boolean): LinearLayout = LinearLayout(this).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    setPadding(dp(24), 0, dp(24), 0)
    pressable(this, rounded(if (filled) Color.WHITE else Color.TRANSPARENT, 30f, LINE), TILE_RIPPLE, 30f)
  }

  // ---------------------------------------------------------------- 小工具

  /**
   * 大时钟用细体。联想 ZUI 把系统默认字体换成了主题字体（persist.sys.zui.theme.fontname=Rookery，只有一种粗细），
   * 按字重要 200 也还是常规粗细，所以直接用系统自带的可变字体 Roboto 并把字重轴设到 200；
   * 读不到这个文件的平板退回按字重取系统字体，原生安卓上效果相同。
   */
  private fun clockTypeface(): Typeface {
    val roboto = File(SYSTEM_ROBOTO)
    if (roboto.canRead()) {
      try {
        val thin: Typeface? = Typeface.Builder(roboto).setFontVariationSettings("'wght' 200").build()
        if (thin != null) return thin
      } catch (error: RuntimeException) {
        // 文件不是可变字体或解析失败：用下面的退路。
      }
    }
    return Typeface.create(Typeface.create("sans-serif", Typeface.NORMAL), 200, false)
  }

  @SuppressLint("MissingPermission", "HardwareIds")
  private fun readSerial(): String? = try {
    Build.getSerial().takeIf { it.isNotEmpty() && it != Build.UNKNOWN }
  } catch (error: SecurityException) {
    null
  }

  private fun dp(value: Int): Int = (value * resources.displayMetrics.density).roundToInt()

  private fun dp(value: Float): Int = (value * resources.displayMetrics.density).roundToInt()

  private fun wrap() = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)

  private fun text(sizeSp: Float, color: Int, weight: Int = 400): TextView = TextView(this).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
    setTextColor(color)
    typeface = Typeface.create(Typeface.DEFAULT, weight, false)
  }

  private fun rounded(fill: Int, radiusDp: Float, stroke: Int? = null): GradientDrawable = GradientDrawable().apply {
    setColor(fill)
    cornerRadius = radiusDp * resources.displayMetrics.density
    if (stroke != null) setStroke(dp(1), stroke)
  }

  /** 按下有水波纹；遮罩用同样圆角，透明底的按钮按下时整块都有反馈，不只是描边。 */
  private fun pressable(view: View, content: Drawable, ripple: Int, radiusDp: Float) {
    view.background = RippleDrawable(ColorStateList.valueOf(ripple), content, rounded(Color.WHITE, radiusDp))
    view.isClickable = true
    view.isFocusable = true
  }

  /** 矢量图标统一按颜色着色。 */
  private fun icon(res: Int, sizeDp: Int, tint: Int): ImageView = ImageView(this).apply {
    setImageResource(res)
    imageTintList = ColorStateList.valueOf(tint)
    layoutParams = FrameLayout.LayoutParams(dp(sizeDp), dp(sizeDp), Gravity.CENTER)
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  private fun sizedIcon(res: Int, sizeDp: Int, tint: Int): Drawable? = getDrawable(res)?.mutate()?.apply {
    setTint(tint)
    setBounds(0, 0, dp(sizeDp), dp(sizeDp))
  }

  private companion object {
    /** 桌面页上没人碰多久自动回收银。 */
    const val IDLE_MS = 60_000L
    /** 开机后桌面页第一次出现时，留一点时间给店员点别的入口。 */
    const val FIRST_IDLE_MS = 10_000L
    /** 页面开着时多久刷新一次「上次同步」。 */
    const val FACTS_REFRESH_MS = 30_000L
    const val TILE_GAP_DP = 20
    /** 安卓 12 起系统自带的 Roboto 可变字体（带字重轴）。 */
    const val SYSTEM_ROBOTO = "/system/fonts/Roboto-Regular.ttf"

    // 颜色与设计图 A 一致。
    const val PAGE = 0xFFEEF1F5.toInt()
    const val INK = 0xFF0F172A.toInt()
    const val INK_2 = 0xFF334155.toInt()
    const val MUTED = 0xFF64748B.toInt()
    const val LINE = 0xFFDCE2EA.toInt()
    const val BRAND = 0xFF1677FF.toInt()
    const val BRAND_SOFT = 0xFFE8F1FF.toInt()
    const val DARK = 0xFF0F172A.toInt()
    const val DARK_LINE = 0xFF1E293B.toInt()
    const val ON_DARK = 0xFFF8FAFC.toInt()
    const val ON_DARK_MUTED = 0xFF94A3B8.toInt()
    const val ON_DARK_DATE = 0xFFCBD5E1.toInt()
    const val META = 0xFF64748B.toInt()
    const val OK = 0xFF22C55E.toInt()
    const val WARN = 0xFFF59E0B.toInt()
    const val ERROR = 0xFFEF4444.toInt()
    const val WARN_SOFT = 0xFFFFF4DB.toInt()
    const val WARN_INK = 0xFF92400E.toInt()
    const val TEMP_BG = 0xFFFFFBF2.toInt()
    const val TEMP_LINE = 0xFFF5C26B.toInt()
    const val CHIP_BG = 0x29F59E0B
    const val CHIP_INK = 0xFFFCD34D.toInt()
    const val HERO_BADGE = 0x29FFFFFF
    const val HERO_HINT = 0xD9FFFFFF.toInt()
    const val HERO_TRACK = 0x3DFFFFFF
    const val HERO_RIPPLE = 0x33FFFFFF
    const val TILE_RIPPLE = 0x1F1677FF
  }
}
