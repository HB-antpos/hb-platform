package com.hbweb.deviceagent.kiosk

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.format.DateFormat
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.core.SpellOut
import com.hbweb.deviceagent.core.UnlockAction
import com.hbweb.deviceagent.core.UnlockChallenge
import com.hbweb.deviceagent.core.UnlockCode
import com.hbweb.deviceagent.ui.AgentUi
import com.hbweb.deviceagent.ui.DashDrawable
import com.hbweb.deviceagent.ui.HoldButton
import com.hbweb.deviceagent.ui.Palette
import com.hbweb.deviceagent.ui.TicketDrawable
import com.hbweb.deviceagent.ui.TopBar
import java.util.Date
import kotlin.math.max

/**
 * 总部解锁：左边小票上是这次的口令（逐字配读法，店员念给总部听），右边输入总部给的 8 位应答码。
 * 应答码里编着动作，不用店员选：维护多少分钟直接生效；「完全解除锁机」多问一次，按住 2 秒才生效。
 *
 * 口令 10 分钟内有效、用一次就换，连输错 5 次等 10 分钟；这些状态都在 [UnlockChallenge] 里落盘，重开页面绕不过去。
 * 和桌面页在同一个任务里（清单里 taskAffinity 相同）：按主屏键、解锁完都回到桌面页。
 */
class KioskUnlockActivity : Activity() {
  private enum class Phase { TYPING, WRONG, CONFIRM_OFF, COOLDOWN }

  private lateinit var store: AgentStore
  private lateinit var ui: AgentUi
  private lateinit var topBar: TopBar
  private val handler = Handler(Looper.getMainLooper())
  private val tick = object : Runnable {
    override fun run() {
      checkChallenge()
      if (!isFinishing) handler.postDelayed(this, TICK_MS)
    }
  }
  private var phase = Phase.TYPING
  private var typed = ""
  /** 页面上正显示着的口令；过期后换新的要提醒店员重念。 */
  private var shownChallenge: String? = null
  private var renewed = false
  /** 输错过的那行红字；留到下一次提交，中途收起会让键盘上下挪位、按错键。 */
  private var wrongShown = false
  private var lastTouchAt = 0L

  private lateinit var body: FrameLayout
  private lateinit var boxRow: LinearLayout
  /** 键盘下面的按钮有三个样子，叠在一起只切换显示，理由同 [edit]。 */
  private lateinit var submitOff: View
  private lateinit var submitGo: View
  private lateinit var submitAgain: View

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    store = AgentStore(this)
    ui = AgentUi(this)
    topBar = TopBar(ui, store)
    // 转屏、切语言时系统重建本页：已经输的几位和口令都还在。
    savedInstanceState?.let { saved ->
      typed = saved.getString(KEY_TYPED).orEmpty()
      shownChallenge = saved.getString(KEY_CHALLENGE)
      phase = Phase.entries.firstOrNull { it.name == saved.getString(KEY_PHASE) } ?: Phase.TYPING
      wrongShown = saved.getBoolean(KEY_WRONG_SHOWN)
    }
    lastTouchAt = SystemClock.uptimeMillis()
    ui.edgeToEdge(darkStatusIcons = false, darkNavigationIcons = true)
    buildFrame()
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putString(KEY_TYPED, typed)
    outState.putString(KEY_CHALLENGE, shownChallenge)
    outState.putString(KEY_PHASE, phase.name)
    outState.putBoolean(KEY_WRONG_SHOWN, wrongShown)
  }

  override fun onStart() {
    super.onStart()
    topBar.start()
  }

  override fun onResume() {
    super.onResume()
    if (store.deviceKey == null) {
      finish()
      return
    }
    showCurrent()
    handler.removeCallbacks(tick)
    handler.postDelayed(tick, TICK_MS)
  }

  override fun onPause() {
    handler.removeCallbacks(tick)
    super.onPause()
  }

  override fun onStop() {
    topBar.stop()
    super.onStop()
  }

  override fun onUserInteraction() {
    super.onUserInteraction()
    lastTouchAt = SystemClock.uptimeMillis()
  }

  // ---------------------------------------------------------------- 口令与应答码

  /** 每秒核对一次：口令过期就换新的，冷却到点就放开；没人在用了就回桌面页（桌面页会自动回收银）。 */
  private fun checkChallenge() {
    val now = System.currentTimeMillis()
    val state = store.unlockChallenge
    val idle = SystemClock.uptimeMillis() - lastTouchAt > IDLE_MS
    when {
      phase == Phase.COOLDOWN -> if (idle) finish() else if (!state.coolingDown(now)) showCurrent()
      !state.isValid(now) || state.challenge != shownChallenge -> if (idle) finish() else showCurrent()
    }
  }

  /** 取当前有效的口令（过期了换一个）并重画整页。 */
  private fun showCurrent() {
    val now = System.currentTimeMillis()
    val state = store.unlockChallenge.current(now) { UnlockCode.newChallenge() }
    store.unlockChallenge = state
    if (state.coolingDown(now)) {
      phase = Phase.COOLDOWN
      typed = ""
      wrongShown = false
      shownChallenge = null
      render()
      return
    }
    val challenge = state.challenge
    if (shownChallenge != challenge) {
      // 第一次打开不算「换了新的」。
      renewed = shownChallenge != null
      shownChallenge = challenge
      typed = ""
      wrongShown = false
      phase = Phase.TYPING
    } else if (phase == Phase.COOLDOWN) {
      phase = Phase.TYPING
    }
    render()
  }

  /** 输错后按任何键都从头输。只更新格子和下面的按钮，键盘不重建：重建的一瞬间点下去的键会丢，按得快就漏字。 */
  private fun edit(change: (String) -> String) {
    typed = change(if (phase == Phase.WRONG) "" else typed).take(UnlockCode.CODE_LENGTH)
    phase = Phase.TYPING
    refreshTyped()
  }

  private fun submit() {
    val deviceKey = store.deviceKey ?: return finish()
    val now = System.currentTimeMillis()
    val state = store.unlockChallenge
    val challenge = shownChallenge
    // 口令在页面开着的时候过期或被换掉了：不算错，换新口令重来。
    if (challenge == null || state.challenge != challenge || !state.isValid(now) || state.coolingDown(now)) {
      showCurrent()
      return
    }
    val action = UnlockCode.match(deviceKey, challenge, typed)
    if (action == null) {
      val next = state.failed(now)
      store.unlockChallenge = next
      if (next.coolingDown(now)) {
        showCurrent()
      } else {
        phase = Phase.WRONG
        wrongShown = true
        render()
      }
      return
    }
    if (action == UnlockAction.SUSPEND) {
      // 先不作废口令：店员在下一页可以反悔，按住 2 秒才真的解除（到时重新核对一遍）。
      phase = Phase.CONFIRM_OFF
      render()
      return
    }
    store.unlockChallenge = state.consumed()
    KioskController(this).applyUnlock(action)
    Toast.makeText(this, getString(R.string.kiosk_unlock_maintenance, action.maintenanceMinutes), Toast.LENGTH_LONG).show()
    finish()
  }

  private fun turnLockOff() {
    val deviceKey = store.deviceKey ?: return finish()
    val now = System.currentTimeMillis()
    val state = store.unlockChallenge
    val challenge = shownChallenge
    val stillValid = challenge != null && state.challenge == challenge && state.isValid(now) && !state.coolingDown(now) &&
      UnlockCode.match(deviceKey, challenge, typed) == UnlockAction.SUSPEND
    if (!stillValid) {
      showCurrent()
      return
    }
    store.unlockChallenge = state.consumed()
    KioskController(this).applyUnlock(UnlockAction.SUSPEND)
    Toast.makeText(this, R.string.kiosk_unlock_suspended, Toast.LENGTH_LONG).show()
    // 连同下面的桌面页一起结束，回到系统原来的桌面。
    finishAffinity()
  }

  // ---------------------------------------------------------------- 搭界面

  private fun buildFrame() {
    val root = ui.column().apply { setBackgroundColor(Palette.CANVAS) }
    root.addView(topBar.view, ui.fillWidth())
    val title = ui.row().apply { setPadding(ui.px(32), ui.px(14), ui.px(32), 0) }
    val back = FrameLayout(this).apply {
      contentDescription = getString(R.string.ui_back)
      addView(ui.icon(R.drawable.ic_ui_back, 28, Palette.INK))
      ui.pressable(this, ui.rounded(Palette.SURFACE, 12f, Palette.INK, 2f), 12f)
      ui.asButton(this)
      setOnClickListener { finish() }
    }
    title.addView(back, ui.box(64, 60))
    title.addView(ui.text(34f, Palette.INK, 700).apply { setText(R.string.home_unlock) }, ui.wrap(start = 20))
    root.addView(title, ui.fillWidth())
    body = FrameLayout(this)
    root.addView(body, ui.growHeight())
    ui.onInsets(root) { left, top, right, bottom ->
      topBar.view.setPadding(max(left, ui.px(28)), top + ui.px(8), max(right, ui.px(28)), ui.px(10))
      title.setPadding(max(left, ui.px(32)), ui.px(14), max(right, ui.px(32)), 0)
      body.setPadding(max(left, ui.px(32)), ui.px(18), max(right, ui.px(32)), max(bottom + ui.px(6), ui.px(32)))
    }
    setContentView(root)
  }

  private fun render() {
    val content = when (phase) {
      Phase.TYPING, Phase.WRONG -> typingPage()
      Phase.CONFIRM_OFF -> confirmPage()
      Phase.COOLDOWN -> cooldownPage()
    }
    body.removeAllViews()
    val centered = phase == Phase.CONFIRM_OFF || phase == Phase.COOLDOWN
    body.addView(
      content,
      if (centered) {
        FrameLayout.LayoutParams(ui.px(ui.pick(960, 755)), ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER)
      } else {
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
      },
    )
  }

  private fun typingPage(): View = LinearLayout(this).apply {
    orientation = if (ui.landscape) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
    if (ui.landscape) {
      addView(ticket(), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1.12f))
      addView(pad(), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply { marginStart = ui.px(28) })
    } else {
      addView(ticket(), ui.fillWidth())
      addView(pad(), ui.growHeight(top = 22))
    }
  }

  private fun step(number: String, title: Int, hint: String, hintColor: Int = Palette.MUTED): View = ui.row().apply {
    gravity = Gravity.TOP
    addView(
      ui.text(26f, Color.WHITE, 700).apply {
        text = number
        gravity = Gravity.CENTER
        background = ui.rounded(Palette.INK, 26f)
      },
      ui.box(52, 52),
    )
    val texts = ui.column().apply {
      addView(ui.text(29f, Palette.INK, 700).apply { setText(title) })
      addView(ui.text(20f, hintColor, if (hintColor == Palette.MUTED) 400 else 700).apply { text = hint }, ui.wrap(top = 8))
    }
    addView(texts, ui.growWidth(start = 18))
  }

  private fun ticket(): View = ui.column().apply {
    background = TicketDrawable(ui, tornTop = false, cornerRadius = 14f)
    setPadding(ui.px(34), ui.px(28), ui.px(34), ui.px(24 + TicketDrawable.TOOTH))
    val until = DateFormat.getTimeFormat(context).format(Date(store.unlockChallenge.issuedAtMs + UnlockChallenge.VALID_MS))
    addView(
      if (renewed) {
        step("1", R.string.unlock_read, getString(R.string.unlock_renewed), Palette.RED)
      } else {
        step("1", R.string.unlock_read, getString(R.string.unlock_valid_until, until))
      },
      ui.fillWidth(),
    )
    val letters = letters()
    addView(letters, if (ui.landscape) ui.growHeight(top = 24) else ui.fillWidth(top = 18))
    addView(View(context).apply { background = DashDrawable(ui) }, ui.fillWidth(top = 22, height = 3))
    val foot = ui.row().apply {
      addView(ui.text(20f, Palette.MUTED, 500).apply { text = getString(R.string.kiosk_store_line, store.storeCode ?: getString(R.string.status_none)) }, ui.growWidth())
      readSerial()?.let { serial -> addView(ui.text(20f, Palette.MUTED, 500).apply { text = getString(R.string.unlock_tablet, serial) }) }
    }
    addView(foot, ui.fillWidth(top = 14))
  }

  /** 口令 8 个字，两行四列，每个字下面是读法。 */
  private fun letters(): View {
    val challenge = shownChallenge.orEmpty()
    val chinese = resources.configuration.locales[0].language == "zh"
    return ui.column().apply {
      for ((line, chars) in challenge.chunked(4).withIndex()) {
        val row = LinearLayout(context)
        for ((index, char) in chars.withIndex()) {
          val word = SpellOut.word(char, chinese)
          val cell = ui.column().apply {
            gravity = Gravity.CENTER
            background = ui.rounded(Palette.SURFACE_ALT, 14f, Palette.LINE)
            setPadding(0, ui.px(14), 0, ui.px(14))
            addView(ui.text(ui.pick(92f, 76f), Palette.INK, 700).apply { text = char.toString() }, ui.wrap())
            addView(ui.text(22f, Palette.MUTED, 500).apply { text = word }, ui.wrap(top = ui.pick(8, 4)))
            // 读屏把一格念成「K，Kilo」。
            contentDescription = "$char，$word"
            isFocusable = true
          }
          val height = if (ui.landscape) ViewGroup.LayoutParams.MATCH_PARENT else ViewGroup.LayoutParams.WRAP_CONTENT
          row.addView(cell, LinearLayout.LayoutParams(0, height, 1f).apply { marginStart = if (index == 0) 0 else ui.px(14) })
        }
        val top = if (line == 0) 0 else 14
        addView(row, if (ui.landscape) ui.growHeight(top = top) else ui.fillWidth(top = top))
      }
    }
  }

  private fun pad(): View = ui.column().apply {
    background = ui.rounded(Palette.SURFACE, 18f, Palette.LINE)
    ui.pad(this, 30, 24)
    addView(step("2", R.string.unlock_type, if (wrongShown) "" else getString(R.string.unlock_type_hint)), ui.fillWidth())
    boxRow = LinearLayout(context)
    addView(boxRow, ui.fillWidth(top = 14, height = 70))
    if (wrongShown) {
      val left = UnlockChallenge.MAX_FAILURES - store.unlockChallenge.failures
      val line = ui.row().apply {
        addView(ui.icon(R.drawable.ic_ui_alert, 28, Palette.RED), ui.box(28, 28))
        val texts = ui.column().apply {
          addView(ui.text(21f, Palette.RED, 700).apply { text = getString(R.string.unlock_wrong, left) })
          addView(ui.text(20f, Palette.RED).apply { setText(R.string.unlock_wrong_hint) }, ui.wrap(top = 4))
        }
        addView(texts, ui.growWidth(start = 14))
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_ASSERTIVE
      }
      addView(line, ui.fillWidth(top = 12))
    }
    addView(keys(), ui.growHeight(top = 14))
    submitOff = ui.text(24f, Palette.DISABLED_INK, 700).apply {
      setText(R.string.unlock_submit)
      gravity = Gravity.CENTER
      background = ui.rounded(Palette.DISABLED, 12f, Palette.LINE)
      isEnabled = false
      ui.asButton(this)
    }
    submitGo = ui.button(AgentUi.ButtonKind.PRIMARY, getString(R.string.unlock_submit), 72, 24f) { submit() }
    submitAgain = ui.button(AgentUi.ButtonKind.PRIMARY, getString(R.string.unlock_again), 72, 24f) { edit { "" } }
    val submitHolder = FrameLayout(context)
    for (view in listOf(submitOff, submitGo, submitAgain)) submitHolder.addView(view)
    addView(submitHolder, ui.fillWidth(top = 14, height = 72))
    refreshTyped()
  }

  /** 按现在输了几位更新 8 个格子和「解锁」按钮。 */
  private fun refreshTyped() {
    val wrong = phase == Phase.WRONG
    boxRow.removeAllViews()
    boxRow.contentDescription = getString(R.string.unlock_typed, typed.toList().joinToString(" "))
    for (index in 0 until UnlockCode.CODE_LENGTH) {
      val digit = typed.getOrNull(index)?.toString().orEmpty()
      val stroke = when {
        wrong -> Palette.RED
        index == typed.length -> Palette.ACCENT
        digit.isNotEmpty() -> Palette.INK
        else -> Palette.LINE
      }
      val fill = if (wrong) Palette.RED_SOFT else if (digit.isEmpty() && index != typed.length) Palette.SURFACE_ALT else Palette.SURFACE
      val box = ui.text(38f, if (wrong) Palette.RED else Palette.INK, 700).apply {
        text = digit
        gravity = Gravity.CENTER
        background = ui.rounded(fill, 10f, stroke, if (index == typed.length && !wrong) 3f else 2f)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      }
      // 4 位一组，中间空大一点。
      val gap = if (index == 0) 0 else if (index == 4) 24 else 8
      boxRow.addView(box, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply { marginStart = ui.px(gap) })
    }
    val current = if (wrong) submitAgain else if (typed.length == UnlockCode.CODE_LENGTH) submitGo else submitOff
    for (view in listOf(submitOff, submitGo, submitAgain)) view.visibility = if (view === current) View.VISIBLE else View.INVISIBLE
  }

  private fun keys(): View = ui.column().apply {
    val rows = listOf(listOf("1", "2", "3"), listOf("4", "5", "6"), listOf("7", "8", "9"), listOf(KEY_CLEAR, "0", KEY_DELETE))
    for ((line, keys) in rows.withIndex()) {
      val row = LinearLayout(context)
      for ((index, key) in keys.withIndex()) {
        row.addView(keyButton(key), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply { marginStart = if (index == 0) 0 else ui.px(10) })
      }
      addView(row, ui.growHeight(top = if (line == 0) 0 else 10))
    }
  }

  private fun keyButton(key: String): View {
    val view: View = when (key) {
      KEY_DELETE -> FrameLayout(this).apply {
        contentDescription = getString(R.string.unlock_delete)
        addView(ui.icon(R.drawable.ic_ui_backspace, 36, Palette.INK))
      }
      KEY_CLEAR -> ui.text(22f, Palette.MUTED, 700).apply {
        setText(R.string.unlock_clear)
        gravity = Gravity.CENTER
      }
      else -> ui.text(36f, Palette.INK, 700).apply {
        text = key
        gravity = Gravity.CENTER
      }
    }
    ui.pressable(view, ui.raised(Palette.SURFACE, KEY_EDGE, 12f, 3f), 12f)
    // 白底的键描一圈边，和底下的白卡片分开。
    view.foreground = ui.rounded(Color.TRANSPARENT, 12f, Palette.LINE)
    ui.asButton(view)
    view.setOnClickListener {
      edit { current ->
        when (key) {
          KEY_CLEAR -> ""
          KEY_DELETE -> current.dropLast(1)
          else -> current + key
        }
      }
    }
    return view
  }

  private fun card(): LinearLayout = ui.column().apply {
    gravity = Gravity.CENTER_HORIZONTAL
    background = ui.rounded(Palette.SURFACE, 18f, Palette.LINE)
    ui.pad(this, 48, ui.pick(36, 44))
    val badge = ui.pick(110, 136)
    addView(ui.badge(if (phase == Phase.CONFIRM_OFF) R.drawable.ic_ui_unlock else R.drawable.ic_ui_clock, badge, ui.pick(62, 76), Palette.YELLOW_SOFT, Palette.YELLOW_INK), ui.box(badge, badge))
  }

  private fun centered(view: TextView): TextView = view.apply {
    gravity = Gravity.CENTER
    setLineSpacing(0f, 1.15f)
  }

  /** 完全解除锁机前再问一次：默认的大按钮是「保持锁机」，解除要按住 2 秒。横屏高度不够，两个按钮并排。 */
  private fun confirmPage(): View = card().apply {
    addView(centered(ui.fitText(56f, Palette.INK)).apply { setText(R.string.unlock_off_title) }, ui.fillWidth(top = 26))
    addView(centered(ui.text(28f, Palette.INK)).apply { setText(R.string.unlock_off_body) }, ui.fillWidth(top = 16))
    addView(View(context).apply { setBackgroundColor(Palette.LINE) }, ui.fillWidth(top = 26, height = 2))
    addView(note(R.drawable.ic_ui_clock, R.string.unlock_off_auto), ui.fillWidth(top = 22))
    addView(note(R.drawable.ic_ui_store, R.string.unlock_off_phone), ui.fillWidth(top = 16))
    val keep = ui.button(AgentUi.ButtonKind.PRIMARY, getString(R.string.unlock_off_keep), 96, ui.pick(25f, 28f)) { finish() }
    val look = HoldButton.Look(
      textSize = ui.pick(25f, 28f),
      color = Palette.RED,
      hintColor = Palette.RED,
      fill = Palette.RED_LINE,
      radius = 12f,
      iconRes = null,
      background = ui.rounded(Palette.SURFACE, 12f, Palette.RED_LINE, 2f),
      shortBackground = ui.rounded(Palette.YELLOW_SOFT, 12f, Palette.YELLOW_LINE, 2f),
    )
    val turnOff = HoldButton(ui, look, getString(R.string.unlock_off_hold), null) { turnLockOff() }
    if (ui.landscape) {
      val buttons = ui.row().apply {
        addView(keep, ui.growWidth(height = 96))
        addView(turnOff, ui.growWidth(start = 16, height = 96))
      }
      addView(buttons, ui.fillWidth(top = 30))
    } else {
      addView(keep, ui.fillWidth(top = 34, height = 96))
      addView(turnOff, ui.fillWidth(top = 16, height = 96))
    }
  }

  private fun note(iconRes: Int, textRes: Int): View = ui.row().apply {
    addView(ui.icon(iconRes, 28, Palette.MUTED), ui.box(28, 28))
    addView(ui.text(23f, Palette.INK).apply { setText(textRes) }, ui.growWidth(start = 16))
  }

  private fun cooldownPage(): View = card().apply {
    val until = DateFormat.getTimeFormat(context).format(Date(store.unlockChallenge.cooldownUntilMs))
    addView(centered(ui.fitText(50f, Palette.INK)).apply { setText(R.string.unlock_cooldown_title) }, ui.fillWidth(top = 26))
    addView(centered(ui.text(28f, Palette.INK)).apply { text = getString(R.string.unlock_cooldown_body, until) }, ui.fillWidth(top = 16))
    addView(ui.button(AgentUi.ButtonKind.PRIMARY, getString(R.string.ui_back), 96, 28f) { finish() }, ui.fillWidth(top = 34, height = 96))
  }

  @SuppressLint("MissingPermission", "HardwareIds")
  private fun readSerial(): String? = try {
    Build.getSerial().takeIf { it.isNotEmpty() && it != Build.UNKNOWN }
  } catch (error: SecurityException) {
    null
  }

  private companion object {
    const val TICK_MS = 1_000L
    /** 停在这页多久没人碰，口令过期时就不再换新的，回桌面页。 */
    const val IDLE_MS = 5 * 60_000L
    const val KEY_TYPED = "typed"
    const val KEY_CHALLENGE = "challenge"
    const val KEY_PHASE = "phase"
    const val KEY_WRONG_SHOWN = "wrongShown"
    const val KEY_CLEAR = "clear"
    const val KEY_DELETE = "delete"
    const val KEY_EDGE = 0xFFE7E2D6.toInt()
  }
}
