package com.hbweb.deviceagent.remote

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Toast
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.core.ManagedPackages
import com.hbweb.deviceagent.core.RemoteHelp
import com.hbweb.deviceagent.core.RemoteHelpFacts
import com.hbweb.deviceagent.core.RemoteHelpSummary
import com.hbweb.deviceagent.core.RemoteRowState
import com.hbweb.deviceagent.core.RemoteStep
import com.hbweb.deviceagent.core.RemoteVerdict
import com.hbweb.deviceagent.install.PackageInspector
import com.hbweb.deviceagent.kiosk.KioskController
import com.hbweb.deviceagent.kiosk.KioskTaskbar
import com.hbweb.deviceagent.ui.AgentUi
import com.hbweb.deviceagent.ui.AgentUi.ButtonKind
import com.hbweb.deviceagent.ui.DashDrawable
import com.hbweb.deviceagent.ui.Palette
import com.hbweb.deviceagent.ui.TicketDrawable
import com.hbweb.deviceagent.ui.TopBar
import com.hbweb.deviceagent.ui.storeLine
import kotlin.math.max

/**
 * 「远程协助」页：从桌面的远程协助块、检查页的远程协助那一行进来。
 *
 * - 总览：一句结论、六项清单、远程号小票；没配好时主按钮是「一键配置」；
 * - 一键配置：要店员本人点的几项（悬浮窗、无障碍、录屏授权）逐项带过去，每项写清楚点哪里，
 *   回到本页后自动读状态、进入下一项。悬浮窗与无障碍两页在系统设置里，锁机时由 [KioskController.beginRemoteSetup]
 *   临时放行，做完、跳过或离开本页就收回。
 *
 * 状态问公司版 RustDesk 的登记服务（[RemoteHelpProbe]），hb9 起才肯回答管家；旧版只显示「要更新」，仍能打开 RustDesk。
 */
class RemoteHelpActivity : Activity() {
  private lateinit var store: AgentStore
  private lateinit var ui: AgentUi
  private lateinit var topBar: TopBar
  private lateinit var controller: KioskController
  private lateinit var content: FrameLayout
  private val handler = Handler(Looper.getMainLooper())
  private lateinit var facts: RemoteHelpFacts
  /** 一键配置正在带店员做的那一项；null = 总览。 */
  private var running: RemoteStep? = null
  /** 开始一键配置时一共要点几项（「第 x 步，共 n 步」）。 */
  private var runTotal = 0
  private var resumed = false
  /** 上一次画的内容；轮询读到的状态没变就不重画，免得页面闪。 */
  private var shown: Any? = null
  private val poll = Runnable { refresh() }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    store = AgentStore(this)
    ui = AgentUi(this)
    controller = KioskController(this)
    topBar = TopBar(ui, store)
    ui.edgeToEdge(darkStatusIcons = false, darkNavigationIcons = true)
    KioskTaskbar.attach(ui, store)
    // 先用上一次读到的画（桌面页刚读过），读不到就只按「装没装」画「正在查看」。
    facts = RemoteHelpProbe.last ?: placeholderFacts()
    savedInstanceState?.let { saved ->
      running = saved.getString(KEY_RUNNING)?.let { name -> RemoteStep.entries.firstOrNull { it.name == name } }
      runTotal = saved.getInt(KEY_TOTAL)
    }
    build()
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putString(KEY_RUNNING, running?.name)
    outState.putInt(KEY_TOTAL, runTotal)
  }

  override fun onStart() {
    super.onStart()
    topBar.start()
  }

  override fun onResume() {
    super.onResume()
    resumed = true
    render()
    // 从系统设置、录屏授权框回来：马上再读一遍，好了就进下一项。
    refresh()
  }

  override fun onPause() {
    resumed = false
    handler.removeCallbacks(poll)
    super.onPause()
  }

  override fun onStop() {
    topBar.stop()
    super.onStop()
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    // 店员离开本页（返回、按主屏键回到桌面）时收回临时放行的设置；转屏重建不算离开。
    if (isFinishing) controller.endRemoteSetup()
    super.onDestroy()
  }

  private fun placeholderFacts(): RemoteHelpFacts {
    val installed = PackageInspector(this).installed(ManagedPackages.RUSTDESK) != null
    return RemoteHelpFacts(installed, if (installed) RemoteHelpProbe.accessibilityOn(this) else null, status = null, statusError = null)
  }

  // ---------------------------------------------------------------- 读状态

  private fun refresh() {
    handler.removeCallbacks(poll)
    RemoteHelpProbe.read(this) { read ->
      if (isDestroyed) return@read
      facts = read
      onFacts()
    }
  }

  private fun onFacts() {
    val summary = RemoteHelp.summarize(facts)
    if (running != null) {
      // 旧版 RustDesk（读不到状态）时只剩无障碍一项看得出要点，照样带店员做完它。
      val next = RemoteHelp.nextSetupStep(summary)
      running = next
      // 全部点完（或者读不到了）：回到总览，收回临时放行的设置。
      if (next == null) controller.endRemoteSetup()
    }
    render()
    // 配置期间每 2 秒再读一次：录屏授权点了「开始」之后服务要过一会儿才报就绪。
    if (running != null && resumed) handler.postDelayed(poll, POLL_MS)
  }

  // ---------------------------------------------------------------- 画页面

  private fun build() {
    content = FrameLayout(this)
    val title = ui.titleRow(R.string.home_help) { finish() }
    val root = ui.column().apply {
      setBackgroundColor(Palette.CANVAS)
      addView(topBar.view, ui.fillWidth())
      addView(title, ui.fillWidth())
      addView(content, ui.growHeight())
    }
    ui.onInsets(root) { left, top, right, bottom ->
      topBar.view.setPadding(max(left, ui.px(28)), top + ui.px(8), max(right, ui.px(28)), ui.px(10))
      title.setPadding(max(left, ui.px(32)), ui.px(14), max(right, ui.px(32)), 0)
      content.setPadding(max(left, ui.px(32)), ui.px(22), max(right, ui.px(32)), max(bottom + ui.px(6), ui.px(32)))
    }
    setContentView(root)
  }

  private fun render() {
    val summary = RemoteHelp.summarize(facts)
    val key = listOf(facts, running, runTotal)
    if (key == shown) return
    shown = key
    content.removeAllViews()
    val step = running
    val page = if (step == null) overview(summary) else runningPage(summary, step)
    content.addView(page, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  private fun overview(summary: RemoteHelpSummary): View {
    val actions = overviewActions(summary)
    if (ui.landscape) {
      val left = ui.column().apply {
        addView(verdictCard(summary), ui.fillWidth())
        addView(rowsCard(summary), ui.growHeight(top = 20))
      }
      val right = ui.column().apply {
        addView(idCard(), ui.fillWidth())
        noteCard(summary)?.let { addView(it, ui.fillWidth(top = 18)) }
        addView(ui.spacer(), ui.growHeight())
        addView(actions, ui.fillWidth(top = 20))
      }
      return LinearLayout(this).apply {
        addView(left, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1.25f))
        addView(right, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply { marginStart = ui.px(22) })
      }
    }
    // 竖屏：说明卡放不下，省掉（设计图同样处理）；按钮钉在底部。
    val scrolled = ui.column().apply {
      addView(verdictCard(summary), ui.fillWidth())
      addView(rowsCard(summary), ui.fillWidth(top = 18))
      addView(idCard(), ui.fillWidth(top = 18))
    }
    return ui.column().apply {
      addView(scrolling(scrolled), ui.growHeight())
      addView(actions, ui.fillWidth(top = 18))
    }
  }

  private fun scrolling(view: View): View = ScrollView(this).apply {
    isVerticalScrollBarEnabled = false
    addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
  }

  /** 与检查页同一种结论条：圆图标、大字、一句说明。就绪绿色，其余黄色，读状态时蓝色。 */
  private fun verdictCard(summary: RemoteHelpSummary): View {
    val taps = summary.tapSteps.size
    data class Look(val icon: Int, val fill: Int, val title: String, val text: String)
    val look = when (summary.verdict) {
      RemoteVerdict.LOADING -> Look(R.drawable.ic_ui_sync, Palette.BLUE, getString(R.string.remote_loading), getString(R.string.remote_loading_hint))
      RemoteVerdict.NOT_INSTALLED -> Look(R.drawable.ic_ui_download, Palette.YELLOW, getString(R.string.remote_not_installed), getString(R.string.remote_not_installed_hint))
      RemoteVerdict.NEEDS_UPDATE -> Look(R.drawable.ic_ui_alert, Palette.YELLOW, getString(R.string.remote_needs_update), getString(R.string.remote_needs_update_hint))
      RemoteVerdict.STEPS_LEFT -> Look(
        R.drawable.ic_ui_headset,
        Palette.YELLOW,
        resources.getQuantityString(R.plurals.remote_steps, taps, taps),
        resources.getQuantityString(R.plurals.remote_steps_hint, taps, taps),
      )
      RemoteVerdict.WAIT_REGISTER -> Look(R.drawable.ic_ui_book, Palette.YELLOW, getString(R.string.remote_wait_register), getString(R.string.remote_wait_register_hint))
      RemoteVerdict.READY -> Look(R.drawable.ic_ui_check, Palette.GREEN, getString(R.string.remote_ready), getString(R.string.remote_ready_hint))
    }
    val ink = if (look.fill == Palette.YELLOW) Palette.INK else Color.WHITE
    val iconTint = if (look.fill == Palette.YELLOW) Palette.INK else look.fill
    val words = ui.column().apply {
      addView(ui.fitText(48f, ink).apply { text = look.title }, ui.fillWidth())
      addView(ui.text(23f, ink, 500).apply {
        text = look.text
        setLineSpacing(0f, 1.1f)
      }, ui.fillWidth(top = 8))
    }
    return ui.row().apply {
      minimumHeight = ui.px(168)
      background = ui.rounded(look.fill, 18f)
      ui.pad(this, 32, 24)
      addView(ui.badge(look.icon, 96, 54, Color.WHITE, iconTint), ui.box(96, 96))
      addView(words, ui.growWidth(start = 26))
    }
  }

  private fun rowsCard(summary: RemoteHelpSummary): View = ui.card().apply {
    setPadding(ui.px(28), ui.px(4), ui.px(28), ui.px(4))
    for ((index, row) in summary.rows.withIndex()) {
      if (index > 0) addView(View(context).apply { setBackgroundColor(Palette.LINE_SOFT) }, ui.fillWidth(height = 2))
      val line = ui.row().apply {
        minimumHeight = ui.px(ui.pick(60, 70))
        addView(ui.icon(stepIcon(row.step), 28, Palette.MUTED), ui.box(28, 28))
        addView(ui.text(22f, Palette.INK).apply { text = getString(stepLabel(row.step)) }, ui.growWidth(start = 18))
        addView(
          ui.text(22f, if (row.state == RemoteRowState.TAP) TAP_INK else Palette.INK, 700).apply {
            text = stateText(row.step, row.state)
            gravity = Gravity.END
          },
          ui.wrap(start = 18),
        )
        val (mark, soft, ink) = when (row.state) {
          RemoteRowState.AUTO, RemoteRowState.OK -> Triple(R.drawable.ic_ui_check, Palette.GREEN_SOFT, Palette.GREEN)
          RemoteRowState.TAP -> Triple(R.drawable.ic_ui_tap, Palette.YELLOW_SOFT, Palette.YELLOW_INK)
          RemoteRowState.WAIT -> Triple(R.drawable.ic_ui_clock, Palette.YELLOW_SOFT, Palette.YELLOW_INK)
          RemoteRowState.UNKNOWN -> Triple(R.drawable.ic_ui_clock, Palette.SURFACE_ALT, Palette.MUTED)
        }
        addView(ui.badge(mark, 36, 21, soft, ink), ui.box(36, 36, start = 16))
      }
      addView(line, if (ui.landscape) ui.growHeight() else ui.fillWidth())
    }
  }

  /** 远程号小票：总部问起时照着念。读不到号码时写怎么才能看到。 */
  private fun idCard(): View = ui.column().apply {
    background = TicketDrawable(ui, tornTop = false, cornerRadius = 14f)
    setPadding(ui.px(30), ui.px(24), ui.px(30), ui.px(20 + TicketDrawable.TOOTH))
    val head = ui.row().apply {
      addView(ui.icon(R.drawable.ic_ui_phone, 26, Palette.MUTED), ui.box(26, 26))
      addView(ui.text(22f, Palette.INK, 700).apply { setText(R.string.remote_id_heading) }, ui.growWidth(start = 14))
    }
    addView(head, ui.fillWidth())
    val id = facts.status?.id
    val numbers = LinearLayout(context)
    if (id == null) {
      numbers.addView(
        ui.text(24f, Palette.MUTED, 700).apply {
          // 旧版 RustDesk 不把号码告诉管家，只能在它里面看；新版读不到号码是因为它还没打开过（配置目录没建）。
          setText(if (facts.installed && facts.status == null && facts.statusError != null) R.string.remote_id_in_app else R.string.remote_id_missing)
          gravity = Gravity.CENTER
          background = ui.rounded(Palette.SURFACE_ALT, 14f, Palette.LINE)
          ui.pad(this, 16, 26)
        },
        ui.growWidth(),
      )
    } else {
      val groups = RemoteHelp.groupId(id)
      for ((index, group) in groups.withIndex()) {
        numbers.addView(
          ui.fitText(ui.pick(66f, 58f), Palette.INK).apply {
            text = group
            gravity = Gravity.CENTER
            background = ui.rounded(Palette.SURFACE_ALT, 14f, Palette.LINE)
            setPadding(ui.px(6), ui.px(16), ui.px(6), ui.px(14))
          },
          ui.growWidth(start = if (index == 0) 0 else 12),
        )
      }
      // 读屏把三组连起来念。
      numbers.contentDescription = getString(R.string.remote_id_label) + " " + groups.joinToString(" ")
      numbers.isFocusable = true
    }
    addView(numbers, ui.fillWidth(top = 18))
    addView(View(context).apply { background = DashDrawable(ui) }, ui.fillWidth(top = 20, height = 3))
    val foot = ui.row().apply {
      addView(ui.text(19f, Palette.MUTED, 500).apply { setText(R.string.remote_id_label) }, ui.wrap())
      addView(
        ui.text(19f, Palette.MUTED, 500).apply {
          text = listOfNotNull(storeLine(context, store), store.cashierLink?.deviceCode).joinToString(" · ")
          gravity = Gravity.END
        },
        ui.growWidth(start = 16),
      )
    }
    addView(foot, ui.fillWidth(top = 12))
  }

  private fun noteCard(summary: RemoteHelpSummary): View? {
    val (title, body) = when (summary.verdict) {
      RemoteVerdict.READY -> R.string.remote_note_ready_title to R.string.remote_note_ready
      RemoteVerdict.STEPS_LEFT -> R.string.remote_note_steps_title to R.string.remote_note_steps
      RemoteVerdict.WAIT_REGISTER -> R.string.remote_note_wait_title to R.string.remote_note_wait
      RemoteVerdict.NEEDS_UPDATE -> R.string.remote_note_update_title to R.string.remote_note_update
      RemoteVerdict.LOADING, RemoteVerdict.NOT_INSTALLED -> return null
    }
    return ui.card().apply {
      ui.pad(this, 26, 20)
      addView(ui.text(21f, Palette.INK, 700).apply { setText(title) }, ui.fillWidth())
      addView(ui.text(20f, Palette.INK_2).apply {
        setText(body)
        setLineSpacing(0f, 1.3f)
      }, ui.fillWidth(top = 8))
    }
  }

  private fun overviewActions(summary: RemoteHelpSummary): View = ui.row().apply {
    val installed = facts.installed
    if (installed) {
      addView(ui.button(ButtonKind.SECONDARY, getString(R.string.remote_open_rustdesk), 80, 23f, R.drawable.ic_ui_external) { openRustDesk() }, ui.wrap())
    }
    // 有要店员点的就给「一键配置」：旧版 RustDesk 读不到别的状态，但无障碍开关管家自己看得到，也能带着做。
    val main = if (summary.tapSteps.isNotEmpty()) {
      ui.button(ButtonKind.PRIMARY, getString(R.string.remote_setup), 80, 24f, R.drawable.ic_ui_wand) { startSetup(summary) }
    } else {
      // 没锁机的平板上是从系统桌面点图标进来的，没有「首页」可回。
      val locked = store.kioskRuntime.active
      ui.button(ButtonKind.PRIMARY, getString(if (locked) R.string.check_back_home else R.string.check_close), 80, 24f) { finish() }
    }
    addView(main, ui.growWidth(start = if (installed) 16 else 0))
  }

  // ---------------------------------------------------------------- 一键配置

  private fun startSetup(summary: RemoteHelpSummary) {
    val first = RemoteHelp.nextSetupStep(summary) ?: return
    runTotal = summary.tapSteps.size
    running = first
    render()
  }

  private fun runningPage(summary: RemoteHelpSummary, current: RemoteStep): View {
    val remaining = RemoteHelp.SETUP_ORDER.filter { summary.state(it) == RemoteRowState.TAP }
    // 第几步：开始时一共 runTotal 项，已经点好的不再是 TAP。
    val number = (runTotal - remaining.size + 1).coerceAtLeast(1)
    val total = max(runTotal, number)
    var guide: View? = null
    var nowRow: View? = null
    val list = ui.card().apply {
      setPadding(ui.px(28), ui.px(6), ui.px(28), ui.px(6))
      for (row in summary.rows) {
        val now = row.step == current
        val order = number + remaining.indexOf(row.step)
        val line = runRow(row.step, row.state, now, order)
        addView(line, ui.fillWidth())
        if (now) {
          nowRow = line
          guide = howTo(current).also { addView(it, ui.fillWidth().apply { setMargins(ui.px(62), ui.px(4), 0, ui.px(14)) }) }
        }
      }
    }
    val scroll = scrolling(list) as ScrollView
    // 平板横屏放不下整张清单时，滚到「正在做的这一项 + 怎么点」完整露出来；做完的几项留在上面，往上滑能看到。
    scroll.post {
      val row = nowRow ?: return@post
      val bottom = (guide?.bottom ?: row.bottom) + list.paddingBottom
      val overflow = bottom - scroll.height
      if (overflow > 0) scroll.scrollTo(0, minOf(overflow, row.top))
    }
    val actions = ui.row().apply {
      addView(ui.button(ButtonKind.SECONDARY, getString(R.string.remote_skip), 80, 23f) { stopSetup() }, ui.wrap())
      addView(ui.button(ButtonKind.PRIMARY, getString(R.string.remote_go), 80, 24f, R.drawable.ic_ui_external) { perform(current) }, ui.growWidth(start = 16))
    }
    return ui.column().apply {
      addView(ui.fitText(ui.pick(44f, 46f), Palette.INK).apply { setText(R.string.remote_run_title) }, ui.fillWidth())
      addView(ui.text(23f, Palette.INK_2).apply { text = getString(R.string.remote_run_progress, number, total) }, ui.fillWidth(top = 8))
      addView(scroll, ui.growHeight(top = 20))
      addView(actions, ui.fillWidth(top = 20))
    }
  }

  /**
   * 配置中的一行：做完的打勾，正在做的橙色圈，后面要点的空心圈。
   * 只有正在做的那一项写两行（下面紧跟着「怎么点」）；其余一行写完，省出高度给「怎么点」。
   */
  private fun runRow(step: RemoteStep, state: RemoteRowState, now: Boolean, order: Int): View = ui.row().apply {
    minimumHeight = ui.px(if (now) 78 else 56)
    val done = state == RemoteRowState.AUTO || state == RemoteRowState.OK
    val size = if (now) 40 else 34
    val mark = when {
      done -> ui.badge(R.drawable.ic_ui_check, size, 19, Palette.GREEN, Color.WHITE)
      state == RemoteRowState.WAIT -> ui.badge(R.drawable.ic_ui_clock, size, 19, Palette.YELLOW_SOFT, Palette.YELLOW_INK)
      now -> View(context).apply { background = ui.rounded(Palette.ACCENT_SOFT, 20f, Palette.ACCENT, 4f) }
      else -> View(context).apply { background = ui.rounded(Palette.SURFACE, 17f, Palette.LINE_STRONG, 2.5f) }
    }
    addView(mark, ui.box(size, size, start = if (now) 0 else 3))
    val note = when {
      done -> getString(if (state == RemoteRowState.AUTO) R.string.remote_run_done_auto else R.string.remote_run_done)
      state == RemoteRowState.WAIT -> stateText(step, state)
      state == RemoteRowState.TAP && now -> getString(R.string.remote_run_now, order)
      state == RemoteRowState.TAP -> getString(R.string.remote_run_later, order)
      else -> getString(R.string.remote_state_unknown)
    }
    if (now) {
      val words = ui.column().apply {
        addView(ui.text(25f, Palette.INK, 700).apply { setText(stepLabel(step)) })
        addView(ui.text(19f, Palette.ACCENT_PRESSED, 700).apply { text = note }, ui.wrap(top = 3))
      }
      addView(words, ui.growWidth(start = 22))
    } else {
      addView(ui.text(22f, if (done) Palette.INK_2 else Palette.INK, 500).apply { setText(stepLabel(step)) }, ui.growWidth(start = 25))
      addView(ui.text(18f, Palette.MUTED).apply { text = note }, ui.wrap(start = 16))
    }
  }

  /** 当前这一项怎么点：左边一张系统页面的示意小图，右边三句。 */
  private fun howTo(step: RemoteStep): View = ui.row().apply {
    background = ui.rounded(Palette.SURFACE_ALT, 14f, Palette.LINE)
    ui.pad(this, 22, 18)
    if (ui.landscape) addView(miniScreen(step), LinearLayout.LayoutParams(ui.px(250), ViewGroup.LayoutParams.WRAP_CONTENT).apply { gravity = Gravity.CENTER_VERTICAL })
    val lines = when (step) {
      RemoteStep.OVERLAY -> listOf(R.string.remote_how_overlay_1, R.string.remote_how_overlay_2, R.string.remote_how_back)
      RemoteStep.INPUT -> listOf(R.string.remote_how_input_1, R.string.remote_how_input_2, R.string.remote_how_back)
      else -> listOf(R.string.remote_how_share_1, R.string.remote_how_share_2, R.string.remote_how_auto_back)
    }
    val list = ui.column()
    for ((index, line) in lines.withIndex()) {
      val item = ui.row().apply {
        gravity = Gravity.TOP
        addView(
          ui.text(17f, Color.WHITE, 700).apply {
            text = getString(R.string.check_step_number, index + 1)
            gravity = Gravity.CENTER
            background = ui.rounded(Palette.INK, 15f)
          },
          ui.box(30, 30),
        )
        addView(ui.text(21f, Palette.INK, if (index == 0) 700 else 400).apply {
          setText(line)
          setLineSpacing(0f, 1.15f)
        }, ui.growWidth(start = 12))
      }
      list.addView(item, ui.fillWidth(top = if (index == 0) 0 else 12))
    }
    addView(list, ui.growWidth(start = if (ui.landscape) 24 else 0))
  }

  /** 系统页面的示意：开关那一行（悬浮窗、无障碍）和确认框（无障碍、录屏），要点的地方描橙边。 */
  private fun miniScreen(step: RemoteStep): View = ui.column().apply {
    background = ui.rounded(Palette.SURFACE, 12f, MINI_EDGE, 1.5f)
    ui.pad(this, 14, 12)
    val title = when (step) {
      RemoteStep.OVERLAY -> "RustDesk"
      RemoteStep.INPUT -> "RustDesk Input"
      else -> null
    }
    if (title != null) {
      val head = ui.row().apply {
        addView(ui.icon(R.drawable.ic_ui_back, 16, Palette.INK), ui.box(16, 16))
        addView(ui.text(15f, Palette.INK, 700).apply { text = title }, ui.wrap(start = 8))
      }
      addView(head, ui.fillWidth())
      val row = ui.row().apply {
        background = ui.rounded(MINI_ROW, 10f)
        ui.pad(this, 12, 10)
        addView(ui.text(14f, Palette.INK, 700).apply {
          setText(if (step == RemoteStep.OVERLAY) R.string.remote_mini_overlay_row else R.string.remote_mini_input_row)
        }, ui.growWidth())
        addView(switchMock(), ui.box(40, 22, start = 8))
      }
      addView(row, ui.fillWidth(top = 10))
    }
    if (step != RemoteStep.OVERLAY) {
      addView(ui.text(14f, Palette.INK_2).apply {
        setText(if (step == RemoteStep.INPUT) R.string.remote_mini_input_ask else R.string.remote_mini_share_ask)
        setLineSpacing(0f, 1.2f)
      }, ui.fillWidth(top = if (title == null) 4 else 12))
      val buttons = ui.row().apply {
        gravity = Gravity.END or Gravity.CENTER_VERTICAL
        addView(ui.text(14f, Palette.BLUE, 700).apply {
          setText(if (step == RemoteStep.INPUT) R.string.remote_mini_deny else R.string.remote_mini_cancel)
        }, ui.wrap())
        addView(ui.text(14f, Palette.BLUE, 700).apply {
          setText(if (step == RemoteStep.INPUT) R.string.remote_mini_allow else R.string.remote_mini_start)
          background = ui.rounded(Color.TRANSPARENT, 4f, Palette.ACCENT, 2.5f)
          ui.pad(this, 6, 2)
        }, ui.wrap(start = 12))
      }
      addView(buttons, ui.fillWidth(top = 8))
    }
    // 整块只是示意，读屏跳过。
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
  }

  private fun switchMock(): View = FrameLayout(this).apply {
    background = ui.rounded(MINI_SWITCH, 11f, Palette.ACCENT, 2.5f)
    addView(
      View(context).apply { background = ui.rounded(Color.WHITE, 8f) },
      FrameLayout.LayoutParams(ui.px(16), ui.px(16), Gravity.START or Gravity.CENTER_VERTICAL).apply { marginStart = ui.px(3) },
    )
  }

  /** 「去打开」：把店员带到这一项的系统页面；回来时 onResume 会再读状态。 */
  private fun perform(step: RemoteStep) {
    when (step) {
      RemoteStep.OVERLAY -> {
        // 悬浮窗开关在系统设置里：锁机时临时放行（每次都续上 10 分钟，店员慢慢来也不会被挡）。
        controller.beginRemoteSetup()
        // RustDesk 自己的一键设置页直接跳到它的悬浮窗开关（受管平板不再弹电池优化）；旧版没有这一页就开系统的列表页。
        val own = Intent().setClassName(ManagedPackages.RUSTDESK, RemoteHelpProbe.SETUP_ACTIVITY_CLASS)
        if (!open(own) && !open(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${ManagedPackages.RUSTDESK}")))) failed()
      }
      RemoteStep.INPUT -> {
        controller.beginRemoteSetup()
        // 直达 RustDesk Input 那一页的意图只给系统用，这里开无障碍列表，店员照第 2 句找到它（与收银 App 的一键设置相同）。
        if (!open(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))) failed()
      }
      RemoteStep.SHARE -> RemoteHelpProbe.startService(this) { error ->
        if (isDestroyed) return@startService
        // 缺悬浮窗时 RustDesk 回 PERMISSIONS_MISSING：读一遍状态，悬浮窗那一项会重新变成「要你点」，自动先做它。
        if (error != null && error != "PERMISSIONS_MISSING") Toast.makeText(this, R.string.remote_share_failed, Toast.LENGTH_LONG).show()
        refresh()
      }
      else -> Unit
    }
  }

  /** 在本页的任务里打开（不加 NEW_TASK）：店员按返回键就回到这里。 */
  private fun open(intent: Intent): Boolean = try {
    startActivity(intent)
    true
  } catch (error: ActivityNotFoundException) {
    false
  } catch (error: SecurityException) {
    false
  }

  private fun failed() = Toast.makeText(this, R.string.remote_open_failed, Toast.LENGTH_LONG).show()

  private fun stopSetup() {
    running = null
    controller.endRemoteSetup()
    render()
  }

  private fun openRustDesk() {
    val intent = packageManager.getLaunchIntentForPackage(ManagedPackages.RUSTDESK)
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

  // ---------------------------------------------------------------- 文案

  private fun stepIcon(step: RemoteStep): Int = when (step) {
    RemoteStep.INSTALL -> R.drawable.ic_ui_download
    RemoteStep.REGISTER -> R.drawable.ic_ui_book
    RemoteStep.BOOT -> R.drawable.ic_ui_power
    RemoteStep.OVERLAY -> R.drawable.ic_ui_layers
    RemoteStep.INPUT -> R.drawable.ic_ui_tap
    RemoteStep.SHARE -> R.drawable.ic_ui_monitor
  }

  private fun stepLabel(step: RemoteStep): Int = when (step) {
    RemoteStep.INSTALL -> R.string.remote_step_install
    RemoteStep.REGISTER -> R.string.remote_step_register
    RemoteStep.BOOT -> R.string.remote_step_boot
    RemoteStep.OVERLAY -> R.string.remote_step_overlay
    RemoteStep.INPUT -> R.string.remote_step_input
    RemoteStep.SHARE -> R.string.remote_step_share
  }

  private fun stateText(step: RemoteStep, state: RemoteRowState): String = getString(
    when (state) {
      RemoteRowState.TAP -> R.string.remote_state_tap
      RemoteRowState.UNKNOWN -> R.string.remote_state_unknown
      RemoteRowState.WAIT -> when (step) {
        RemoteStep.INSTALL -> R.string.check_not_installed
        RemoteStep.REGISTER -> R.string.remote_state_register_wait
        else -> R.string.remote_state_unknown
      }
      RemoteRowState.AUTO, RemoteRowState.OK -> when (step) {
        RemoteStep.INSTALL -> R.string.remote_state_installed
        RemoteStep.REGISTER -> R.string.remote_state_registered
        RemoteStep.BOOT -> R.string.remote_state_agent_done
        RemoteStep.OVERLAY -> R.string.remote_state_allowed
        RemoteStep.INPUT -> R.string.remote_state_on
        RemoteStep.SHARE -> R.string.remote_state_started
      }
    },
  )

  private companion object {
    const val POLL_MS = 2_000L
    const val KEY_RUNNING = "running"
    const val KEY_TOTAL = "runTotal"
    const val TAP_INK = 0xFF8A5A00.toInt()
    const val MINI_EDGE = 0xFFCFC9BC.toInt()
    const val MINI_ROW = 0xFFEEF2F6.toInt()
    const val MINI_SWITCH = 0xFF9AA6B2.toInt()
  }
}
