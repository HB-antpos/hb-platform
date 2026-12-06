package com.hbweb.deviceagent.provisioning

import android.annotation.SuppressLint
import android.app.Activity
import android.content.res.ColorStateList
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.core.InstallOutcome
import com.hbweb.deviceagent.core.SetupChecklist
import com.hbweb.deviceagent.core.SetupItem
import com.hbweb.deviceagent.core.SetupRow
import com.hbweb.deviceagent.core.SetupState
import com.hbweb.deviceagent.sync.PageSync
import com.hbweb.deviceagent.sync.SyncReport
import com.hbweb.deviceagent.sync.SyncStatus
import com.hbweb.deviceagent.ui.AgentUi
import com.hbweb.deviceagent.ui.AgentUi.ButtonKind
import com.hbweb.deviceagent.ui.Palette
import com.hbweb.deviceagent.ui.SetupPage

/**
 * 开机向导在管家成为设备所有者之后调起的「合规」页：登记本机、装收银 App 与远程协助、套基线设置。
 * 五行清单，看得见走到哪一步；哪一步没成、怎么办就写在那一行。
 *
 * 全部完成自动放行。任何一步没成（包括应用被 Play 保护机制拦下）都**不**让向导失败——
 * 向导失败等于恢复出厂重来。这里给「再试一次」和「先跳过」两个选择：跳过之后管家在后台按退避接着装，
 * 没登记上的可以在「检查这台平板」里补填开通码。
 */
class PolicyComplianceActivity : Activity() {
  private class Line(val mark: FrameLayout, val title: TextView, val note: TextView, val percent: TextView, var shown: SetupState? = null)

  private lateinit var ui: AgentUi
  private lateinit var setup: SetupPage
  private val lines = LinkedHashMap<SetupRow, Line>()
  private val syncListener: () -> Unit = { render() }
  private var running: Boolean? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    AdminReceiver.rememberProvisioningExtras(this, intent)
    blockBackNavigation()
    ui = AgentUi(this)
    ui.edgeToEdge(darkStatusIcons = false, darkNavigationIcons = true)
    buildUi()
    // 转屏、切语言重建时接着看原来那一轮；进程被杀过（没有结果也没在跑）就重新来。
    if (savedInstanceState == null || (!PageSync.running && PageSync.report == null)) PageSync.start(this)
  }

  override fun onStart() {
    super.onStart()
    PageSync.attach(syncListener)
    render()
  }

  override fun onStop() {
    PageSync.detach(syncListener)
    super.onStop()
  }

  /**
   * 这一页不允许返回：中途退出会让开机向导判定开通失败（等于恢复出厂重来），只能点按钮离开。
   * 安卓 13 起返回手势走新的回调机制，目标版本为安卓 16 时旧的 onBackPressed 已不再被调用，两种都要拦。
   */
  private fun blockBackNavigation() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) {}
    }
  }

  @Deprecated("安卓 12 及更早的系统仍走这里。")
  @Suppress("OVERRIDE_DEPRECATION")
  @SuppressLint("MissingSuperCall", "GestureBackNavigation")
  override fun onBackPressed() = Unit

  private fun proceed() {
    setResult(RESULT_OK)
    finish()
  }

  private fun render() {
    val report = PageSync.report
    if (report?.status == SyncStatus.OK) {
      proceed()
      return
    }
    val checklist = if (report == null) PageSync.checklist else failed(PageSync.checklist, report)
    for (item in checklist.items) renderLine(item, report)
    if (report == null) {
      setup.title.setText(R.string.setup_title)
      setup.subtitle.setText(R.string.setup_hint)
    } else {
      val (title, hint) = when {
        checklist.state(SetupRow.REGISTER) == SetupState.FAILED -> getString(R.string.setup_not_registered) to getString(R.string.setup_register_later)
        checklist.failedApps == 1 -> getString(R.string.setup_one_app_missing) to getString(R.string.setup_keeps_trying)
        checklist.failedApps > 1 -> getString(R.string.setup_apps_missing, checklist.failedApps) to getString(R.string.setup_keeps_trying)
        else -> getString(R.string.setup_not_finished) to getString(R.string.setup_keeps_trying)
      }
      setup.title.text = title
      setup.subtitle.text = hint
    }
    renderActions()
  }

  /** 登记、取设置没成时同步直接结束，不会再报步骤，由结果补上是哪一行。 */
  private fun failed(checklist: SetupChecklist, report: SyncReport): SetupChecklist = when (report.status) {
    SyncStatus.NOT_OWNER, SyncStatus.NOT_ENROLLED, SyncStatus.ENROLL_FAILED -> checklist.failed(SetupRow.REGISTER)
    SyncStatus.POLICY_FAILED -> checklist.failed(SetupRow.SETTINGS)
    SyncStatus.OK, SyncStatus.BUSY, SyncStatus.APPS_PENDING -> checklist
  }

  private fun renderLine(item: SetupItem, report: SyncReport?) {
    val line = lines.getValue(item.row)
    // 转圈的控件不能每来一次下载进度就重建，会一直从头转。
    if (line.shown != item.state) {
      line.shown = item.state
      line.mark.removeAllViews()
      line.mark.addView(mark(item.state), FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
      val (color, weight) = when (item.state) {
        SetupState.TODO -> TODO_INK to 400
        SetupState.NOW -> Palette.INK to 700
        SetupState.DONE -> Palette.INK to 400
        SetupState.FAILED -> Palette.RED to 700
      }
      ui.style(line.title, titleSize(), color, weight)
    }
    val note = note(item, report)
    line.note.text = note
    line.note.visibility = if (note == null) View.GONE else View.VISIBLE
    line.percent.text = item.percent?.let { getString(R.string.setup_percent, it) }
  }

  private fun note(item: SetupItem, report: SyncReport?): String? = when (item.state) {
    SetupState.TODO -> null
    SetupState.NOW -> when {
      item.percent != null -> getString(R.string.setup_downloading)
      item.row == SetupRow.POS || item.row == SetupRow.REMOTE_HELP -> getString(R.string.setup_installing)
      else -> null
    }
    SetupState.DONE -> if (item.row == SetupRow.REGISTER) AgentStore(this).storeCode?.let { getString(R.string.kiosk_store_line, it) } else null
    SetupState.FAILED -> getString(
      when (item.row) {
        SetupRow.REGISTER -> when {
          report?.status == SyncStatus.NOT_ENROLLED -> R.string.setup_no_code
          report?.unreachable == true -> R.string.setup_unreachable
          else -> R.string.setup_code_rejected
        }
        SetupRow.SETTINGS, SetupRow.APPLY -> R.string.setup_unreachable
        SetupRow.POS, SetupRow.REMOTE_HELP -> when (item.failure) {
          InstallOutcome.DOWNLOAD_FAILED, null -> R.string.setup_download_failed
          // Play 保护机制拦下，或弹了框没人点：管家按间隔自己再试，这里再按也不会马上装。
          InstallOutcome.BLOCKED_BY_VERIFIER, InstallOutcome.TIMED_OUT, InstallOutcome.NEEDS_USER_ACTION -> R.string.setup_install_blocked
          else -> R.string.setup_install_failed
        }
      },
    )
  }

  private fun renderActions() {
    if (running == PageSync.running) return
    running = PageSync.running
    setup.actions.removeAllViews()
    if (PageSync.running) return
    setup.actions.addView(ui.button(ButtonKind.SECONDARY, getString(R.string.setup_skip), 80, 24f) { proceed() }, ui.wrap())
    setup.actions.addView(
      ui.button(ButtonKind.PRIMARY, getString(R.string.setup_retry), 80, 24f, R.drawable.ic_ui_sync) { PageSync.start(this) },
      ui.growWidth(start = 16),
    )
  }

  private fun buildUi() {
    setup = SetupPage(ui)
    ui.pad(setup.card, 32, 8)
    for (row in SetupRow.entries) {
      if (lines.isNotEmpty()) setup.card.addView(View(this).apply { setBackgroundColor(Palette.LINE_SOFT) }, ui.fillWidth(height = 2))
      val line = Line(
        mark = FrameLayout(this),
        title = ui.text(titleSize(), TODO_INK).apply { setText(title(row)) },
        note = ui.text(21f, Palette.MUTED),
        percent = ui.text(32f, Palette.ACCENT_PRESSED, 700),
      )
      lines[row] = line
      val words = ui.column().apply {
        addView(line.title, ui.fillWidth())
        addView(line.note, ui.fillWidth(top = 5))
      }
      val view = ui.row().apply {
        minimumHeight = ui.px(ui.pick(108, 124))
        setPadding(0, ui.px(10), 0, ui.px(10))
        addView(line.mark, ui.box(48, 48))
        addView(words, ui.growWidth(start = 22))
        addView(line.percent, ui.wrap(start = 16))
      }
      setup.card.addView(view, ui.fillWidth())
    }
    setContentView(setup.view)
  }

  private fun titleSize(): Float = ui.pick(28f, 31f)

  private fun title(row: SetupRow): Int = when (row) {
    SetupRow.REGISTER -> R.string.setup_row_register
    SetupRow.SETTINGS -> R.string.setup_row_settings
    SetupRow.POS -> R.string.setup_row_pos
    SetupRow.REMOTE_HELP -> R.string.setup_row_help
    SetupRow.APPLY -> R.string.setup_row_apply
  }

  private fun mark(state: SetupState): View = when (state) {
    SetupState.TODO -> View(this).apply { background = ui.rounded(Color.TRANSPARENT, 24f, Palette.DASH, 3f) }
    SetupState.NOW -> ProgressBar(this).apply { indeterminateTintList = ColorStateList.valueOf(Palette.ACCENT) }
    SetupState.DONE -> ui.badge(R.drawable.ic_ui_check, 48, 26, Palette.GREEN, Color.WHITE)
    SetupState.FAILED -> ui.badge(R.drawable.ic_ui_cross, 48, 26, Palette.RED, Color.WHITE)
  }

  private companion object {
    const val TODO_INK = 0xFF6F7B87.toInt()
  }
}
