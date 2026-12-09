package com.hbweb.deviceagent

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.BatteryManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.InputType
import android.text.format.DateFormat
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.hbweb.deviceagent.core.AppCheck
import com.hbweb.deviceagent.core.BatteryNormalize
import com.hbweb.deviceagent.core.CheckLevel
import com.hbweb.deviceagent.core.CheckVerdict
import com.hbweb.deviceagent.core.DevicePolicy
import com.hbweb.deviceagent.core.EnrollmentParams
import com.hbweb.deviceagent.core.InstallOutcome
import com.hbweb.deviceagent.core.ManagedPackages
import com.hbweb.deviceagent.core.PolicyFormatException
import com.hbweb.deviceagent.core.PolicyParser
import com.hbweb.deviceagent.core.RemoteHelp
import com.hbweb.deviceagent.core.RemoteHelpSummary
import com.hbweb.deviceagent.core.RemoteVerdict
import com.hbweb.deviceagent.core.SetupCode
import com.hbweb.deviceagent.core.SyncStep
import com.hbweb.deviceagent.core.TabletCheck
import com.hbweb.deviceagent.core.TabletFacts
import com.hbweb.deviceagent.core.UpgradeWindow
import com.hbweb.deviceagent.finddevice.CameraShooter
import com.hbweb.deviceagent.install.PackageInspector
import com.hbweb.deviceagent.kiosk.KioskController
import com.hbweb.deviceagent.kiosk.KioskTaskbar
import com.hbweb.deviceagent.policy.BaselineApplier
import com.hbweb.deviceagent.provisioning.ScanCodeActivity
import com.hbweb.deviceagent.remote.RemoteHelpActivity
import com.hbweb.deviceagent.remote.RemoteHelpProbe
import com.hbweb.deviceagent.sync.PageSync
import com.hbweb.deviceagent.sync.SyncStatus
import com.hbweb.deviceagent.ui.AgentUi
import com.hbweb.deviceagent.ui.AgentUi.ButtonKind
import com.hbweb.deviceagent.ui.Palette
import com.hbweb.deviceagent.ui.SetupPage
import com.hbweb.deviceagent.ui.TopBar
import java.time.LocalTime
import java.util.Calendar
import kotlin.math.max

/**
 * 「检查这台平板」：先给一句结论（绿色就是没事），再列五项，右边写明总部能对这台平板做什么、打电话时要念什么。
 * 给店员看的字里没有包名和英文代号，只有出问题时才在「打电话给总部时念这些」里带上。
 *
 * 还没登记的平板（用 adb 开通的没有二维码参数，或二维码里的开通码用不了）在这里显示登记页：扫总部网页上的开通二维码，
 * 或手填开通码。不用填门店：开通码是给哪家店生成的，总部就把平板登记到哪家店。
 * 这一页没有任何能解除锁机、解除丢失模式的动作。
 */
class StatusActivity : Activity() {
  private enum class Page { CHECK, REGISTER }

  private lateinit var store: AgentStore
  private lateinit var ui: AgentUi
  private lateinit var topBar: TopBar
  private var page: Page? = null
  private val syncListener: () -> Unit = { onSyncChanged() }
  private val handler = Handler(Looper.getMainLooper())
  private val tick = object : Runnable {
    override fun run() {
      render()
      handler.postDelayed(this, REFRESH_MS)
    }
  }
  /** 打开页面时很久没联系上总部，自动检查一次；每次打开只自动一次，之后由店员按。 */
  private var autoChecked = false

  // 检查页：各块单独更新，按钮只在样子变了时才换——每秒都在变的下载进度如果连按钮一起重建，正点下去的那一下会丢。
  private lateinit var verdictHolder: FrameLayout
  private lateinit var rowsHolder: LinearLayout
  private lateinit var cardsHolder: LinearLayout
  private lateinit var actions: LinearLayout
  private var actionsShown: List<Any>? = null
  private var busyText: TextView? = null
  private var busyTrack: View? = null
  private var busyBar: View? = null

  // 登记页
  private var codeInput: EditText? = null
  private var registerError: TextView? = null
  private lateinit var scanHolder: FrameLayout
  private var hasCamera = false
  private lateinit var setup: SetupPage
  private var registering: Boolean? = null
  /** 重建页面前填到一半的内容。 */
  private var savedCodeText = ""

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    store = AgentStore(this)
    ui = AgentUi(this)
    topBar = TopBar(ui, store) { render() }
    ui.edgeToEdge(darkStatusIcons = false, darkNavigationIcons = true)
    KioskTaskbar.attach(ui, store)
    savedInstanceState?.let { saved ->
      autoChecked = saved.getBoolean(KEY_AUTO_CHECKED)
      savedCodeText = saved.getString(KEY_CODE_TEXT).orEmpty()
    }
    showPage()
    // 系统重建页面（切了语言、转屏）时不再处理启动参数：意图还是原来那个，再处理一遍会重复同步、重复设崩溃开关。
    if (savedInstanceState == null) adoptDebugExtras(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    adoptDebugExtras(intent)
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putBoolean(KEY_AUTO_CHECKED, autoChecked)
    outState.putString(KEY_CODE_TEXT, codeInput?.text?.toString().orEmpty())
  }

  override fun onStart() {
    super.onStart()
    PageSync.attach(syncListener)
    topBar.start()
  }

  override fun onResume() {
    super.onResume()
    render()
    handler.removeCallbacks(tick)
    handler.postDelayed(tick, REFRESH_MS)
    refreshRemoteHelp()
  }

  /** 远程协助配好了没有、远程号是多少：问 RustDesk 一遍（从远程协助页回来也会走这里），和上次不同才重画。 */
  private fun refreshRemoteHelp() {
    if (page != Page.CHECK) return
    val before = RemoteHelpProbe.last
    RemoteHelpProbe.read(this) { facts ->
      if (!isDestroyed && page == Page.CHECK && facts != before) render()
    }
  }

  override fun onPause() {
    handler.removeCallbacks(tick)
    super.onPause()
  }

  override fun onStop() {
    topBar.stop()
    PageSync.detach(syncListener)
    super.onStop()
  }

  /**
   * 只有调试包认：用 adb 启动本页时带上开通参数，省得在试验平板上手敲。
   * 正式包里这个页面是导出的，任何应用都能发意图过来，所以一律不读。
   */
  private fun adoptDebugExtras(intent: Intent) {
    if (!BuildConfig.ALLOW_SERVER_OVERRIDE) return
    // 验证锁机崩溃自救用：adb shell am start -n com.hbweb.deviceagent/.StatusActivity --ez kioskCrashTest true
    if (intent.hasExtra(KEY_KIOSK_CRASH_TEST)) store.kioskCrashTest = intent.getBooleanExtra(KEY_KIOSK_CRASH_TEST, false)
    // 验证崩溃一次之后自动锁回：--ez kioskCrashOnce true，之后回到桌面页时崩一次。
    if (intent.hasExtra(KEY_KIOSK_CRASH_ONCE)) store.armKioskCrashOnce(intent.getBooleanExtra(KEY_KIOSK_CRASH_ONCE, false))
    // 看远程协助页各状态用（模拟器上没有公司版 RustDesk）：--es remoteHelpDemo steps|ready|wait|old|off。
    intent.getStringExtra(KEY_REMOTE_HELP_DEMO)?.let { RemoteHelpProbe.setDemo(it) }
    val params = EnrollmentParams.from(
      mapOf(
        EnrollmentParams.KEY_TOKEN to intent.getStringExtra(EnrollmentParams.KEY_TOKEN),
        EnrollmentParams.KEY_STORE to intent.getStringExtra(EnrollmentParams.KEY_STORE),
        EnrollmentParams.KEY_SERVER to intent.getStringExtra(EnrollmentParams.KEY_SERVER),
      ),
    ) ?: return
    store.rememberEnrollmentParams(params)
    PageSync.start(this)
  }

  /** 同步走了一步。只是下载进度在走时只改那一行字，别的不动。 */
  private fun onSyncChanged() {
    if (page == Page.CHECK && PageSync.running && busyText != null) updateBusy() else render()
  }

  private fun currentPage(): Page = if (AdminReceiver.isDeviceOwner(this) && !store.isEnrolled) Page.REGISTER else Page.CHECK

  private fun showPage() {
    page = currentPage()
    if (page == Page.REGISTER) buildRegisterPage() else buildCheckPage()
  }

  private fun render() {
    // 刚登记上：换成检查页，接着显示下载和安装。
    if (page != currentPage()) showPage()
    if (page == Page.REGISTER) renderRegister() else renderCheck()
  }

  // ---------------------------------------------------------------- 检查页

  private fun buildCheckPage() {
    verdictHolder = FrameLayout(this)
    rowsHolder = ui.card().apply { setPadding(ui.px(28), ui.px(4), ui.px(28), ui.px(4)) }
    cardsHolder = ui.column()
    actions = ui.row()
    actionsShown = null
    busyText = null
    registering = null

    val body = LinearLayout(this)
    if (ui.landscape) {
      body.orientation = LinearLayout.HORIZONTAL
      val left = ui.column().apply {
        addView(verdictHolder, ui.fillWidth())
        addView(rowsHolder, ui.growHeight(top = 20))
      }
      val right = ui.column().apply {
        addView(scrolling(cardsHolder), ui.growHeight())
        addView(actions, ui.fillWidth(top = 20))
      }
      body.addView(left, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1.25f))
      body.addView(right, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply { marginStart = ui.px(22) })
    } else {
      body.orientation = LinearLayout.VERTICAL
      val content = ui.column().apply {
        addView(verdictHolder, ui.fillWidth())
        addView(rowsHolder, ui.fillWidth(top = 18))
        addView(cardsHolder, ui.fillWidth(top = 18))
      }
      body.addView(scrolling(content), ui.growHeight())
      body.addView(actions, ui.fillWidth(top = 18))
    }

    val title = ui.titleRow(R.string.home_check) { finish() }
    val root = ui.column().apply {
      setBackgroundColor(Palette.CANVAS)
      addView(topBar.view, ui.fillWidth())
      addView(title, ui.fillWidth())
      addView(body, ui.growHeight())
    }
    ui.onInsets(root) { left, top, right, bottom ->
      topBar.view.setPadding(max(left, ui.px(28)), top + ui.px(8), max(right, ui.px(28)), ui.px(10))
      title.setPadding(max(left, ui.px(32)), ui.px(14), max(right, ui.px(32)), 0)
      body.setPadding(max(left, ui.px(32)), ui.px(22), max(right, ui.px(32)), max(bottom + ui.px(6), ui.px(32)))
    }
    setContentView(root)
  }

  private fun scrolling(content: View): View = ScrollView(this).apply {
    isVerticalScrollBarEnabled = false
    addView(content, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
  }

  private fun renderCheck() {
    // 顶栏的「已同步」和下面「上次联系上总部」要一起变。
    topBar.refresh()
    val now = System.currentTimeMillis()
    val policy = cachedPolicy()
    val inspector = PackageInspector(this)
    val minute = LocalTime.now().toSecondOfDay() / 60
    fun check(packageName: String): AppCheck? {
      val rule = ManagedPackages.find(packageName) ?: return null
      val target = policy?.apps?.firstOrNull { it.packageName == packageName }
      return TabletCheck.app(target, rule, inspector.installed(packageName), store.ledger.get(packageName), minute, now)
    }
    val (batteryPercent, pluggedIn) = battery()
    val facts = TabletFacts(
      managed = AdminReceiver.isDeviceOwner(this),
      online = topBar.networkOk,
      lastContactAtMs = store.lastContactAtMs,
      nowMs = now,
      // 策略里没有收银、平板上也没装：还没取到策略，或者总部就没配，按没装说。
      pos = check(ManagedPackages.CASHIER) ?: AppCheck.NOT_INSTALLED,
      batteryPercent = batteryPercent,
      pluggedIn = pluggedIn,
      kiosk = store.kioskRuntime.state,
    )
    val verdict = TabletCheck.verdict(facts)
    if (verdict == CheckVerdict.NO_CONTACT && !autoChecked && !PageSync.running) {
      autoChecked = true
      PageSync.start(this)
      return
    }

    verdictHolder.removeAllViews()
    busyText = null
    verdictHolder.addView(if (PageSync.running) busyVerdict() else verdictCard(verdict, facts))
    renderRows(facts, check(ManagedPackages.RUSTDESK), policy)
    cardsHolder.removeAllViews()
    val noInternet = verdict == CheckVerdict.NO_INTERNET && !PageSync.running
    val settings = canOpenSettings()
    // 没网时先告诉店员怎么连，「总部能做什么」让出位置。
    if (noInternet) cardsHolder.addView(stepsCard(settings), ui.fillWidth()) else cardsHolder.addView(powersCard(policy), ui.fillWidth())
    // 安装记录留着上次失败的原因；应用已经就绪（后来装上了，或策略不再要求）就不念了。
    val unfinished = ManagedPackages.packageNames.filter { name -> check(name).let { it != null && it != AppCheck.READY } }
    cardsHolder.addView(phoneCard(problemCodes(verdict, unfinished)), ui.fillWidth(top = 18))
    renderActions(checkable = facts.managed, openSettings = noInternet && settings)
  }

  private fun verdictCard(verdict: CheckVerdict, facts: TabletFacts): View {
    val (icon, title, text) = when (verdict) {
      CheckVerdict.OK -> Triple(R.drawable.ic_ui_check, R.string.check_ok, getString(R.string.check_ok_hint))
      CheckVerdict.NO_INTERNET -> Triple(
        R.drawable.ic_ui_wifi_off,
        R.string.home_offline_title,
        getString(R.string.check_last_contact, contactTime(facts)),
      )
      CheckVerdict.NO_CONTACT -> Triple(R.drawable.ic_ui_store, R.string.check_no_contact, getString(R.string.check_no_contact_hint))
      CheckVerdict.POS_MISSING -> Triple(R.drawable.ic_ui_register, R.string.home_pos_missing, getString(R.string.check_pos_missing_hint))
      CheckVerdict.LOCK_PROBLEM -> Triple(R.drawable.ic_ui_lock, R.string.check_lock_problem, getString(R.string.check_lock_problem_hint))
      CheckVerdict.BATTERY_LOW -> Triple(R.drawable.ic_ui_battery, R.string.check_battery_low, getString(R.string.check_battery_low_hint))
      CheckVerdict.NOT_MANAGED -> Triple(R.drawable.ic_ui_alert, R.string.check_not_managed, getString(R.string.check_not_managed_hint))
    }
    val ok = verdict == CheckVerdict.OK
    val ink = if (ok) Color.WHITE else Palette.INK
    return banner(icon, if (ok) Palette.GREEN else Palette.YELLOW, if (ok) Palette.GREEN else Palette.INK, ink, getString(title), text).first
  }

  private fun busyVerdict(): View {
    val (view, text) = banner(R.drawable.ic_ui_sync, Palette.BLUE, Palette.BLUE, Color.WHITE, getString(R.string.check_busy), "")
    busyText = text
    val bar = View(this).apply {
      setBackgroundColor(Color.WHITE)
      pivotX = 0f
    }
    val track = FrameLayout(this).apply {
      setBackgroundColor(BUSY_TRACK)
      addView(bar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }
    busyBar = bar
    busyTrack = track
    view.addView(track, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ui.px(12), Gravity.BOTTOM))
    updateBusy()
    return view
  }

  private fun updateBusy() {
    val step = PageSync.step
    val doing = when (step) {
      null, SyncStep.FetchingPolicy, SyncStep.Registering, is SyncStep.AppFinished -> getString(R.string.check_step_asking)
      is SyncStep.Downloading -> getString(R.string.check_step_downloading, appName(step.packageName), step.percent)
      is SyncStep.Installing -> getString(R.string.check_step_installing, appName(step.packageName))
      SyncStep.Applying -> getString(R.string.check_step_applying)
      SyncStep.Reporting -> getString(R.string.check_step_reporting)
    }
    busyText?.text = getString(R.string.check_busy_text, doing)
    val percent = (step as? SyncStep.Downloading)?.percent
    busyTrack?.visibility = if (percent == null) View.GONE else View.VISIBLE
    busyBar?.scaleX = (percent ?: 0) / 100f
  }

  private fun appName(packageName: String): String = getString(
    when (packageName) {
      ManagedPackages.CASHIER -> R.string.check_row_pos
      ManagedPackages.RUSTDESK -> R.string.home_help
      else -> R.string.app_name
    },
  )

  /** 整条结论：圆图标、大字、一句说明。返回说明那一行，检查时要一直更新它。 */
  private fun banner(icon: Int, fill: Int, iconTint: Int, ink: Int, title: String, text: String): Pair<FrameLayout, TextView> {
    val line = ui.text(24f, ink, 500).apply {
      this.text = text
      setLineSpacing(0f, 1.1f)
    }
    val words = ui.column().apply {
      addView(ui.fitText(54f, ink).apply { this.text = title }, ui.fillWidth())
      addView(line, ui.fillWidth(top = 8))
    }
    val row = ui.row().apply {
      // 两行说明也放得下的高度：检查中和查完之间不跳。
      minimumHeight = ui.px(184)
      ui.pad(this, 34, 26)
      addView(ui.badge(icon, 104, 58, Color.WHITE, iconTint), ui.box(104, 104))
      addView(words, ui.growWidth(start = 28))
    }
    val view = FrameLayout(this).apply {
      background = ui.rounded(fill, 18f)
      clipToOutline = true
      addView(row)
    }
    return view to line
  }

  private fun renderRows(facts: TabletFacts, help: AppCheck?, policy: DevicePolicy?) {
    rowsHolder.removeAllViews()
    if (facts.online) {
      addRow(R.drawable.ic_ui_wifi, R.string.check_row_internet, getString(R.string.check_connected), CheckLevel.GOOD)
    } else {
      addRow(R.drawable.ic_ui_wifi_off, R.string.check_row_internet, getString(R.string.check_not_connected), CheckLevel.BAD)
    }
    val fresh = TabletCheck.contactFresh(facts.lastContactAtMs, facts.nowMs)
    addRow(R.drawable.ic_ui_store, R.string.check_row_head_office, contactTime(facts), if (fresh) CheckLevel.GOOD else CheckLevel.WAIT)
    addRow(R.drawable.ic_ui_register, R.string.check_row_pos, appText(facts.pos, ManagedPackages.CASHIER, policy, R.string.check_up_to_date), TabletCheck.level(facts.pos))
    // 装上了这一行就能点，进「远程协助」页看远程号、一键配置。
    val openHelp = if (help != null && help != AppCheck.NOT_INSTALLED) ({ openRemoteHelp() }) else null
    when {
      help == null -> Unit
      help == AppCheck.READY && facts.online -> {
        val (text, level) = remoteText(RemoteHelpProbe.last?.let(RemoteHelp::summarize))
        addRow(R.drawable.ic_ui_headset, R.string.home_help, text, level, openHelp)
      }
      help == AppCheck.NOT_INSTALLED || facts.online ->
        addRow(R.drawable.ic_ui_headset, R.string.home_help, appText(help, ManagedPackages.RUSTDESK, policy, R.string.check_ready), TabletCheck.level(help), openHelp)
      else -> addRow(R.drawable.ic_ui_headset, R.string.home_help, getString(R.string.check_needs_internet), CheckLevel.BAD, openHelp)
    }
    facts.batteryPercent?.let { percent ->
      val low = TabletCheck.batteryLow(percent, facts.pluggedIn)
      val text = when {
        low -> R.string.check_battery_plug_in
        facts.pluggedIn == true -> R.string.check_battery_plugged
        else -> R.string.check_battery_plain
      }
      addRow(R.drawable.ic_ui_battery, R.string.check_row_battery, getString(text, percent), if (low) CheckLevel.BAD else CheckLevel.GOOD)
    }
  }

  /** 装好、版本也对时，「远程协助」那一行写配置情况：还差几步、等收银员登录；读不到（旧版）就照旧写「已就绪」。 */
  private fun remoteText(summary: RemoteHelpSummary?): Pair<String, CheckLevel> = when (summary?.verdict) {
    RemoteVerdict.STEPS_LEFT -> {
      val taps = summary.tapSteps.size
      resources.getQuantityString(R.plurals.remote_steps, taps, taps) to CheckLevel.WAIT
    }
    RemoteVerdict.WAIT_REGISTER -> getString(R.string.check_remote_wait) to CheckLevel.WAIT
    else -> getString(R.string.check_ready) to CheckLevel.GOOD
  }

  private fun openRemoteHelp() {
    startActivity(Intent(this, RemoteHelpActivity::class.java))
  }

  /** [onClick] 不为 null 时整行能点，右边多一个箭头。 */
  private fun addRow(icon: Int, label: Int, value: String, level: CheckLevel, onClick: (() -> Unit)? = null) {
    if (rowsHolder.childCount > 0) {
      rowsHolder.addView(View(this).apply { setBackgroundColor(Palette.LINE_SOFT) }, ui.fillWidth(height = 2))
    }
    val (mark, soft, ink) = when (level) {
      CheckLevel.GOOD -> Triple(R.drawable.ic_ui_check, Palette.GREEN_SOFT, Palette.GREEN)
      CheckLevel.WAIT -> Triple(R.drawable.ic_ui_clock, Palette.YELLOW_SOFT, Palette.YELLOW_INK)
      CheckLevel.BAD -> Triple(R.drawable.ic_ui_cross, Palette.RED_SOFT, Palette.RED)
    }
    val row = ui.row().apply {
      minimumHeight = ui.px(ui.pick(64, 74))
      addView(ui.icon(icon, 28, Palette.MUTED), ui.box(28, 28))
      addView(ui.text(23f, Palette.INK).apply { setText(label) }, ui.wrap(start = 18))
      addView(
        ui.text(23f, if (level == CheckLevel.BAD) Palette.RED else Palette.INK, 700).apply {
          text = value
          gravity = Gravity.END
        },
        ui.growWidth(start = 18),
      )
      addView(ui.badge(mark, 36, if (level == CheckLevel.WAIT) 22 else 20, soft, ink), ui.box(36, 36, start = 18))
      if (onClick != null) {
        addView(ui.icon(R.drawable.ic_ui_chevron, 24, ROW_CHEVRON), ui.box(24, 24, start = 10))
        // 按下去有水波纹；左右各借出一点边距，水波纹不贴着字。
        ui.pressable(this, ui.rounded(Color.TRANSPARENT, 12f), 12f)
        ui.asButton(this)
        setOnClickListener { onClick() }
      }
    }
    rowsHolder.addView(row, if (ui.landscape) ui.growHeight() else ui.fillWidth())
  }

  private fun appText(check: AppCheck, packageName: String, policy: DevicePolicy?, ready: Int): String = when (check) {
    AppCheck.READY -> getString(ready)
    AppCheck.NOT_INSTALLED -> getString(R.string.check_not_installed)
    AppCheck.UPDATE_DUE -> getString(if (PageSync.running) R.string.check_updating else R.string.check_update_waiting)
    AppCheck.UPDATE_FAILED -> getString(R.string.check_update_retry)
    AppCheck.UPDATE_LATER -> {
      val window = policy?.apps?.firstOrNull { it.packageName == packageName }?.upgradeWindow
      if (window == null || window == UpgradeWindow.CLOSED) getString(R.string.check_update_waiting) else getString(R.string.check_update_at, clockTime(window.startMinutes))
    }
  }

  private fun clockTime(minutes: Int): String = Calendar.getInstance().run {
    set(Calendar.HOUR_OF_DAY, minutes / 60)
    set(Calendar.MINUTE, minutes % 60)
    DateFormat.getTimeFormat(this@StatusActivity).format(time)
  }

  private fun contactTime(facts: TabletFacts): String =
    if (facts.lastContactAtMs > 0) ui.shortTime(facts.lastContactAtMs, facts.nowMs) else getString(R.string.check_never)

  private fun cardWithHeading(heading: Int): LinearLayout = ui.card().apply {
    ui.pad(this, 28, 20)
    addView(ui.text(20f, Palette.MUTED, 700).apply { setText(heading) }, ui.fillWidth())
  }

  private fun stepsCard(settings: Boolean): View = cardWithHeading(R.string.check_steps_heading).apply {
    val steps = if (settings) {
      listOf(R.string.check_step_settings, R.string.check_step_wifi, R.string.check_step_again)
    } else {
      listOf(R.string.check_step_router, R.string.check_step_again, R.string.check_step_call)
    }
    for ((index, step) in steps.withIndex()) {
      val row = ui.row().apply {
        addView(
          ui.text(23f, Color.WHITE, 700).apply {
            text = getString(R.string.check_step_number, index + 1)
            gravity = Gravity.CENTER
            background = ui.rounded(Palette.INK, 23f)
          },
          ui.box(46, 46),
        )
        addView(ui.text(24f, Palette.INK, 500).apply { setText(step) }, ui.growWidth(start = 18))
      }
      addView(row, ui.fillWidth(top = 14))
    }
  }

  private fun powersCard(policy: DevicePolicy?): View = cardWithHeading(R.string.check_powers_heading).apply {
    // 远程看屏幕：装了远程协助、读得到配置情况才写（读不到时写「开」也说不准）。等登记时总部用临时密码也能连，算「开」。
    val remote = RemoteHelpProbe.last?.let(RemoteHelp::summarize)
    when (remote?.verdict) {
      RemoteVerdict.STEPS_LEFT -> {
        val taps = remote.tapSteps.size
        val note = resources.getQuantityString(R.plurals.check_power_remote_note, taps, taps)
        addView(
          powerRow(R.drawable.ic_ui_monitor, getString(R.string.check_power_remote), note, on = false, state = getString(R.string.home_help_todo_tag), stateColor = Palette.YELLOW_INK),
          ui.fillWidth(top = 6),
        )
      }
      RemoteVerdict.READY, RemoteVerdict.WAIT_REGISTER ->
        addView(powerRow(R.drawable.ic_ui_monitor, getString(R.string.check_power_remote), null, on = true), ui.fillWidth(top = 6))
      else -> Unit
    }
    val find = policy?.findDevice
    addView(powerRow(R.drawable.ic_ui_pin, getString(R.string.check_power_location), null, find?.enabled == true), ui.fillWidth(top = if (childCount > 1) 0 else 6))
    addView(powerRow(R.drawable.ic_ui_bell, getString(R.string.check_power_ring), null, find?.enabled == true), ui.fillWidth())
    // 拍过就一直写着最近一次是什么时候（拍照关掉之后也写），只说「总部」，不显示是谁发起的。
    val last = store.photoLastCapture?.let { ui.shortTime(it.atMs) } ?: getString(R.string.check_never)
    addView(
      powerRow(R.drawable.ic_ui_camera, getString(R.string.check_power_photo), getString(R.string.check_last_photo, last), find?.photoEnabled == true),
      ui.fillWidth(),
    )
  }

  /** [state] 不为 null 时右边写它（如「待配置」），不写开 / 关。 */
  private fun powerRow(icon: Int, title: String, note: String?, on: Boolean, state: String? = null, stateColor: Int = Palette.MUTED): View = ui.row().apply {
    minimumHeight = ui.px(56)
    addView(ui.icon(icon, 26, Palette.MUTED), ui.box(26, 26))
    val words = ui.column().apply {
      addView(ui.text(22f, Palette.INK).apply { text = title })
      if (note != null) addView(ui.text(17f, Palette.MUTED).apply { text = note }, ui.wrap(top = 3))
    }
    addView(words, ui.growWidth(start = 16))
    addView(
      ui.text(22f, if (state != null) stateColor else if (on) Palette.GREEN else Palette.MUTED, 700).apply {
        if (state != null) text = state else setText(if (on) R.string.check_on else R.string.check_off)
      },
      ui.wrap(start = 16),
    )
  }

  private fun phoneCard(codes: List<String>): View = cardWithHeading(R.string.check_phone_heading).apply {
    val none = getString(R.string.status_none)
    addFact(R.string.check_fact_tablet, DeviceSerial.read() ?: none)
    RemoteHelpProbe.last?.status?.id?.let { addFact(R.string.remote_id_label, RemoteHelp.groupId(it).joinToString(" ")) }
    addFact(R.string.check_fact_agent, "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})")
    addFact(R.string.check_fact_settings, store.appliedPolicyVersion?.let { getString(R.string.check_fact_settings_value, it) } ?: none)
    // 丢失模式：只写案件号和 PIN 设上没有，永远不显示 PIN（本机也没存）。解除只听总部。
    val lost = store.lostRuntime
    if (lost.active) {
      val pin = getString(if (lost.pinApplied) R.string.check_lost_pin_set else R.string.check_lost_pin_missing)
      addFact(R.string.check_fact_lost, listOfNotNull("#${lost.caseId}", pin, lost.pinError).joinToString(" · "))
    }
    if (codes.isNotEmpty()) addFact(R.string.check_fact_code, codes.joinToString("\n"))
  }

  /** 出问题时给总部听的原始代号；没问题时一个都没有，店员看不到。 */
  private fun problemCodes(verdict: CheckVerdict, unfinished: List<String>): List<String> {
    val codes = mutableListOf<String>()
    if (verdict == CheckVerdict.LOCK_PROBLEM) codes += listOfNotNull(store.kioskRuntime.state.name, store.kioskRuntime.detail).joinToString(" ")
    if (verdict == CheckVerdict.NO_CONTACT || verdict == CheckVerdict.POS_MISSING) store.lastSyncSummary?.let { codes += it }
    for (packageName in unfinished) {
      val record = store.ledger.get(packageName) ?: continue
      if (record.outcome == InstallOutcome.SUCCESS) continue
      codes += listOfNotNull(appName(packageName), record.outcome.name, record.detail).joinToString(" ")
    }
    return codes
  }

  private fun LinearLayout.addFact(label: Int, value: String) {
    val row = LinearLayout(context).apply {
      addView(ui.text(21f, Palette.MUTED).apply { setText(label) }, ui.wrap())
      addView(
        ui.text(21f, Palette.INK, 700).apply {
          text = value
          gravity = Gravity.END
          setTextIsSelectable(true)
        },
        ui.growWidth(start = 24),
      )
    }
    addView(row, ui.fillWidth(top = 8))
  }

  private fun renderActions(checkable: Boolean, openSettings: Boolean) {
    val busy = PageSync.running
    val locked = store.kioskRuntime.active
    val shown = listOf(checkable, openSettings, busy, locked)
    if (shown == actionsShown) return
    actionsShown = shown
    actions.removeAllViews()
    if (checkable) {
      val again = if (busy) {
        ui.button(ButtonKind.OFF, getString(R.string.check_busy), 80, 24f) {}
      } else {
        ui.button(ButtonKind.SECONDARY, getString(R.string.check_again), 80, 24f, R.drawable.ic_ui_sync) { PageSync.start(this) }
      }
      actions.addView(again, ui.wrap())
    }
    val main = if (openSettings) {
      ui.button(ButtonKind.PRIMARY, getString(R.string.home_offline_button), 80, 24f) { launchSettings() }
    } else {
      // 没锁机的平板上是从系统桌面点图标进来的，没有「首页」可回。
      ui.button(ButtonKind.PRIMARY, getString(if (locked) R.string.check_back_home else R.string.check_close), 80, 24f) { finish() }
    }
    actions.addView(main, ui.growWidth(start = if (checkable) 16 else 0))
  }

  /** 锁机时总部可能没放行系统设置；没锁机就都能开。 */
  private fun canOpenSettings(): Boolean = !store.kioskRuntime.active || KioskController(this).homeEntries().settings

  private fun launchSettings() {
    try {
      startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (error: ActivityNotFoundException) {
      Toast.makeText(this, R.string.kiosk_app_missing, Toast.LENGTH_SHORT).show()
    } catch (error: SecurityException) {
      Toast.makeText(this, R.string.kiosk_app_missing, Toast.LENGTH_SHORT).show()
    }
  }

  private fun cachedPolicy(): DevicePolicy? = store.policyJson?.let {
    try {
      PolicyParser.parse(it)
    } catch (error: PolicyFormatException) {
      null
    }
  }

  /** 电量百分比、插没插电。读粘性广播的最新内容，不注册接收器；读不到为 null。 */
  private fun battery(): Pair<Int?, Boolean?> {
    val intent = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return null to null
    fun int(key: String): Int? = if (intent.hasExtra(key)) intent.getIntExtra(key, 0) else null
    return BatteryNormalize.level(int(BatteryManager.EXTRA_LEVEL), int(BatteryManager.EXTRA_SCALE)) to int(BatteryManager.EXTRA_PLUGGED)?.let { it != 0 }
  }

  // ---------------------------------------------------------------- 登记页

  private fun buildRegisterPage() {
    setup = SetupPage(ui)
    setup.title.setText(R.string.register_title)
    setup.subtitle.setText(R.string.register_hint)
    ui.pad(setup.card, 34, 32)
    hasCamera = CameraShooter.lenses(this).any
    scanHolder = FrameLayout(this)
    if (hasCamera) setup.card.addView(scanHolder, ui.fillWidth())
    val codeField = codeInput(savedCodeText)
    codeField.setOnEditorActionListener { _, action, _ ->
      if (action != EditorInfo.IME_ACTION_DONE) return@setOnEditorActionListener false
      register()
      true
    }
    codeInput = codeField
    setup.card.addView(
      ui.text(22f, Palette.INK, 700).apply {
        setText(if (hasCamera) R.string.register_type_code else R.string.register_code)
        labelFor = codeField.id
      },
      ui.fillWidth(top = if (hasCamera) 30 else 0),
    )
    setup.card.addView(codeField, ui.fillWidth(top = 12, height = 80))
    val error = ui.text(23f, Palette.RED, 700).apply { visibility = View.GONE }
    registerError = error
    setup.card.addView(error, ui.fillWidth(top = 22))
    registering = null
    setContentView(setup.view)
  }

  /** 不联想、不改字：开通码不是单词。大小写和中间的横线都不要紧，总部会统一。 */
  private fun codeInput(text: String): EditText = EditText(this).apply {
    id = View.generateViewId()
    inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
    // 横屏时键盘不要换成整屏的输入框，店员要看得见这一页。
    imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_EXTRACT_UI
    ui.style(this, 32f, Palette.INK, 700)
    setSingleLine()
    setPadding(ui.px(24), 0, ui.px(24), 0)
    setText(text)
    fun paint(focused: Boolean) {
      background = if (focused) ui.rounded(Palette.SURFACE, 12f, Palette.ACCENT, 3f) else ui.rounded(Palette.SURFACE, 12f, Palette.LINE_STRONG, 2f)
    }
    paint(false)
    setOnFocusChangeListener { _, focused -> paint(focused) }
  }

  /** 相机权限平时是收回的：点了扫码才由设备所有者给自己开，登记完再收回（见 BaselineApplier.releaseCamera）。 */
  private fun scan() {
    if (PageSync.running) return
    if (BaselineApplier.grantCameraForScan(this)) openScanner() else requestPermissions(arrayOf(Manifest.permission.CAMERA), REQUEST_CAMERA)
  }

  /** 开通时选了「不允许管理员代授传感器权限」的平板走这里：由人在系统弹窗里点允许。 */
  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode != REQUEST_CAMERA) return
    if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) openScanner() else showRegisterError(getString(R.string.register_no_camera))
  }

  private fun openScanner() {
    showRegisterError(null)
    @Suppress("DEPRECATION")
    startActivityForResult(Intent(this, ScanCodeActivity::class.java), REQUEST_SCAN)
  }

  @Deprecated("系统推荐的写法要引入 androidx，这里只有这一处用到")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    @Suppress("DEPRECATION")
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode != REQUEST_SCAN || resultCode != RESULT_OK || page != Page.REGISTER) return
    val text = data?.getStringExtra(ScanCodeActivity.EXTRA_TEXT) ?: return
    // 扫到就直接登记，不用再按一下。码留在框里：连不上总部时看得到、可以再试。
    codeInput?.setText(SetupCode.read(text)?.token ?: return)
    register(text)
  }

  /** [text] 是手填的、扫码枪打进来的或相机扫到的内容。认不出形状的也照样交给总部判断，免得总部改了开通码的样子旧管家就登记不了。 */
  private fun register(text: String = codeInput?.text?.toString().orEmpty()) {
    if (PageSync.running) return
    val params = SetupCode.read(text) ?: EnrollmentParams.from(mapOf(EnrollmentParams.KEY_TOKEN to text))
    if (params == null) {
      showRegisterError(getString(if (hasCamera) R.string.register_need_scan_or_code else R.string.register_need_code))
      codeInput?.requestFocus()
      return
    }
    store.rememberEnrollmentParams(params)
    PageSync.start(this)
  }

  private fun renderRegister() {
    val busy = PageSync.running
    if (busy != registering) {
      registering = busy
      setup.actions.removeAllViews()
      setup.actions.addView(
        if (busy) ui.button(ButtonKind.OFF, getString(R.string.register_busy), 80, 24f) {}
        // 有相机时主要动作是扫码，「登记」让出橙色。
        else ui.button(if (hasCamera) ButtonKind.DARK else ButtonKind.PRIMARY, getString(R.string.register_button), 80, 24f) { register() },
        ui.growWidth(),
      )
      scanHolder.removeAllViews()
      scanHolder.addView(
        ui.button(if (busy) ButtonKind.OFF else ButtonKind.PRIMARY, getString(R.string.register_scan), 96, 28f, R.drawable.ic_ui_scan) { scan() },
      )
      codeInput?.isEnabled = !busy
      // 填的内容留着：开通码打错一个字，改了再试就行。
      val report = PageSync.report
      showRegisterError(
        when {
          busy || report?.status != SyncStatus.ENROLL_FAILED -> null
          report.unreachable -> getString(R.string.register_unreachable)
          else -> getString(R.string.register_rejected, report.detail.orEmpty())
        },
      )
    }
  }

  private fun showRegisterError(text: String?) {
    registerError?.text = text
    registerError?.visibility = if (text == null) View.GONE else View.VISIBLE
  }

  private companion object {
    const val REFRESH_MS = 30_000L
    const val REQUEST_CAMERA = 1
    const val REQUEST_SCAN = 2
    const val BUSY_TRACK = 0x40000000
    const val ROW_CHEVRON = 0xFF9AA6B2.toInt()
    const val KEY_KIOSK_CRASH_TEST = "kioskCrashTest"
    const val KEY_KIOSK_CRASH_ONCE = "kioskCrashOnce"
    const val KEY_REMOTE_HELP_DEMO = "remoteHelpDemo"
    const val KEY_AUTO_CHECKED = "autoChecked"
    const val KEY_CODE_TEXT = "codeText"
  }
}
