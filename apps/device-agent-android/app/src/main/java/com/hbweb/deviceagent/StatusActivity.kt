package com.hbweb.deviceagent

import android.app.Activity
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Bundle
import android.text.format.DateFormat
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.hbweb.deviceagent.core.EnrollmentParams
import com.hbweb.deviceagent.core.ManagedPackages
import com.hbweb.deviceagent.core.PolicyFormatException
import com.hbweb.deviceagent.core.PolicyParser
import com.hbweb.deviceagent.install.PackageInspector
import com.hbweb.deviceagent.sync.PolicySync
import com.hbweb.deviceagent.sync.PolicySyncJobService
import java.util.Date
import kotlin.concurrent.thread
import kotlin.math.roundToInt

/**
 * 只读状态页：这台平板管没管住、登记到哪家店、各应用装到哪一版、卡在哪里。
 * 唯一的输入是「开通码」——用 adb 开通的平板没有二维码参数，在这里补填。
 */
class StatusActivity : Activity() {
  private lateinit var store: AgentStore
  private lateinit var status: TextView
  private lateinit var progress: TextView
  private lateinit var enrollForm: LinearLayout
  private lateinit var tokenInput: EditText
  private lateinit var storeInput: EditText
  private lateinit var syncButton: Button
  @Volatile private var destroyed = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    store = AgentStore(this)
    buildUi()
    // 系统重建页面（右上角切了语言、转屏）时不再处理启动参数：意图还是原来那个，再处理一遍会重复同步、重复设崩溃开关。
    if (savedInstanceState == null) adoptDebugExtras(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    adoptDebugExtras(intent)
  }

  override fun onResume() {
    super.onResume()
    render()
  }

  override fun onDestroy() {
    destroyed = true
    super.onDestroy()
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
    val params = EnrollmentParams.from(
      mapOf(
        EnrollmentParams.KEY_TOKEN to intent.getStringExtra(EnrollmentParams.KEY_TOKEN),
        EnrollmentParams.KEY_STORE to intent.getStringExtra(EnrollmentParams.KEY_STORE),
        EnrollmentParams.KEY_SERVER to intent.getStringExtra(EnrollmentParams.KEY_SERVER),
      ),
    ) ?: return
    store.rememberEnrollmentParams(params)
    syncNow()
  }

  private fun syncNow() {
    syncButton.isEnabled = false
    PolicySyncJobService.schedulePeriodic(this)
    thread(name = "status-sync") {
      PolicySync(applicationContext).run(
        onStep = { text -> runOnUiThread { progress.text = text } },
        cancelled = { destroyed },
      )
      runOnUiThread {
        if (!destroyed) {
          progress.text = ""
          syncButton.isEnabled = true
          render()
        }
      }
    }
  }

  private fun render() {
    val owner = AdminReceiver.isDeviceOwner(this)
    val inspector = PackageInspector(this)
    val ledger = store.ledger
    val policy = store.policyJson?.let {
      try {
        PolicyParser.parse(it)
      } catch (error: PolicyFormatException) {
        null
      }
    }
    val none = getString(R.string.status_none)
    val lines = mutableListOf<String>()
    lines += getString(if (owner) R.string.status_managed_yes else R.string.status_managed_no)
    lines += store.deviceId?.let { getString(R.string.status_enrolled, it) } ?: getString(R.string.status_not_enrolled)
    lines += getString(R.string.status_store, store.storeCode ?: none)
    lines += getString(R.string.status_policy, store.appliedPolicyVersion?.toString() ?: none)
    val lastSync = store.lastSyncAtMs.takeIf { it > 0 }?.let {
      "${DateFormat.format("yyyy-MM-dd HH:mm", Date(it))} · ${store.lastSyncSummary.orEmpty()}"
    } ?: getString(R.string.status_never)
    lines += getString(R.string.status_last_sync, lastSync)
    lines += getString(R.string.status_agent_version, "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})")
    val kiosk = store.kioskRuntime
    lines += getString(R.string.status_kiosk, listOfNotNull(kiosk.state.name, kiosk.detail).joinToString(" · "))
    // 丢失模式：只在在案时显示案件号和 PIN 设上没有，永远不显示 PIN（本机也没存）。这一页没有能解除它的动作，解除只听总部。
    val lost = store.lostRuntime
    if (lost.active) {
      val pin = getString(if (lost.pinApplied) R.string.status_lost_pin_set else R.string.status_lost_pin_missing)
      lines += getString(R.string.status_lost, lost.caseId.toString(), listOfNotNull(pin, lost.pinError).joinToString(" · "))
    }
    // 远程拍照：拍过就一直显示最近一次的时刻（只写「总部」，不显示发起人）；没拍过时只在拍照开着时显示「从未」。
    val lastPhoto = store.photoLastCapture
    if (lastPhoto != null || policy?.findDevice?.photoEnabled == true) {
      val at = lastPhoto?.let { DateFormat.format("yyyy-MM-dd HH:mm", Date(it.atMs)).toString() } ?: getString(R.string.status_never)
      lines += getString(R.string.status_last_photo, at)
    }
    lines += ""
    for (packageName in ManagedPackages.packageNames) {
      val installed = inspector.installed(packageName)?.versionCode?.toString()
        ?: getString(R.string.status_not_installed)
      val target = policy?.apps?.firstOrNull { it.packageName == packageName }?.versionCode?.toString() ?: none
      val record = ledger.get(packageName)
      val note = if (record == null) "" else " · ${record.outcome.name} ${record.detail.orEmpty()}".trimEnd()
      lines += getString(R.string.status_app_line, packageName, installed, target, note)
    }
    status.text = lines.joinToString("\n")
    enrollForm.visibility = if (owner && !store.isEnrolled) View.VISIBLE else View.GONE
    syncButton.visibility = if (owner) View.VISIBLE else View.GONE
  }

  private fun buildUi() {
    val padding = (resources.displayMetrics.density * 24).toInt()
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(padding, padding, padding, padding)
    }
    // 标题行：左边标题，右上角中 / 英文切换（安卓 12 不放，见 AgentLocale）。
    val titleRow = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, 0, 0, padding / 2)
    }
    titleRow.addView(
      TextView(this).apply {
        setText(R.string.status_title)
        textSize = 24f
      },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    if (AgentLocale.supported) {
      titleRow.addView(languageButton(), LinearLayout.LayoutParams(dp(52), dp(44)).apply { marginStart = dp(12) })
    }
    root.addView(titleRow)
    status = TextView(this).apply {
      textSize = 16f
      setTextIsSelectable(true)
    }
    root.addView(status)

    enrollForm = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    tokenInput = EditText(this).apply { setHint(R.string.enroll_token_hint) }
    storeInput = EditText(this).apply { setHint(R.string.enroll_store_hint) }
    enrollForm.addView(tokenInput)
    enrollForm.addView(storeInput)
    enrollForm.addView(Button(this).apply {
      setText(R.string.action_enroll)
      setOnClickListener {
        val params = EnrollmentParams.from(
          mapOf(
            EnrollmentParams.KEY_TOKEN to tokenInput.text.toString(),
            EnrollmentParams.KEY_STORE to storeInput.text.toString(),
          ),
        ) ?: return@setOnClickListener
        store.rememberEnrollmentParams(params)
        tokenInput.text.clear()
        syncNow()
      }
    })
    root.addView(enrollForm)

    syncButton = Button(this).apply {
      setText(R.string.action_sync_now)
      setOnClickListener { syncNow() }
    }
    root.addView(syncButton)
    progress = TextView(this).apply { textSize = 14f }
    root.addView(progress)

    setContentView(
      ScrollView(this).apply {
        addView(root)
        // 安卓 15 起系统强制页面铺到状态栏底下（targetSdk 36）：按状态栏、导航条和挖孔留白，
        // 不然标题和右上角的语言按钮会压在状态栏的时间、电量图标上（联想实测）。没铺到底下的系统上这里拿到的是 0。
        clipToPadding = false
        setOnApplyWindowInsetsListener { view, insets ->
          val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
          view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
          WindowInsets.CONSUMED
        }
      },
    )
  }

  /**
   * 中 / 英文切换，样子照收银 App 顶栏：描边圆角方块（52×44dp、圆角 8、描边 1.5dp），
   * 字写要切到的语言（现在中文显示「EN」、现在英文显示「中」），读屏念整句。点了系统重建本页。
   */
  private fun languageButton(): TextView {
    val density = resources.displayMetrics.density
    val outline = GradientDrawable().apply {
      cornerRadius = 8 * density
      setStroke((1.5f * density).roundToInt(), LANGUAGE_BORDER)
    }
    val mask = GradientDrawable().apply {
      cornerRadius = 8 * density
      setColor(Color.WHITE)
    }
    return TextView(this).apply {
      setText(R.string.language_switch_glyph)
      contentDescription = getString(R.string.language_switch_label)
      // 字色不设，沿用主题的正文颜色，与标题、状态文字一致。
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      typeface = Typeface.create(Typeface.DEFAULT, 900, false)
      gravity = Gravity.CENTER
      maxLines = 1
      background = RippleDrawable(ColorStateList.valueOf(LANGUAGE_PRESSED), outline, mask)
      isClickable = true
      isFocusable = true
      setOnClickListener { AgentLocale.toggle(this@StatusActivity) }
    }
  }

  private fun dp(value: Int): Int = (value * resources.displayMetrics.density).roundToInt()

  private companion object {
    /** 语言按钮描边与按下的底色（同收银 App 顶栏按钮的浅灰描边、按下变浅灰底）。 */
    const val LANGUAGE_BORDER = 0xFFCBD5E1.toInt()
    const val LANGUAGE_PRESSED = 0x1F0F172A
    const val KEY_KIOSK_CRASH_TEST = "kioskCrashTest"
    const val KEY_KIOSK_CRASH_ONCE = "kioskCrashOnce"
  }
}
