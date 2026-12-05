package com.hbweb.deviceagent.kiosk

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.InputType
import android.text.format.DateFormat
import android.view.Gravity
import android.view.WindowInsetsController
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.StatusActivity
import com.hbweb.deviceagent.core.KioskState
import com.hbweb.deviceagent.core.ManagedPackages
import com.hbweb.deviceagent.core.UnlockAction
import com.hbweb.deviceagent.core.UnlockChallenge
import com.hbweb.deviceagent.core.UnlockCode
import java.util.Date

/**
 * 锁机时的桌面页：默认主屏，一启动就进入锁定任务模式（清单里 lockTaskMode="if_whitelisted"）。
 *
 * 只用系统自带控件，不联网、不做耗时操作：它一旦起不来，整台平板就没有主屏
 * （起不来时由 AgentApplication 里的崩溃自救解除锁机）。
 * 清单里默认停用，锁机打开时 KioskController 才启用它并设为默认主屏。
 */
class KioskHomeActivity : Activity() {
  private lateinit var store: AgentStore
  private lateinit var controller: KioskController
  private lateinit var stateLine: TextView
  private lateinit var entries: LinearLayout
  private val handler = Handler(Looper.getMainLooper())
  private val autoLaunch = Runnable { launchCashier() }
  /** 这个页面实例第一次回到前台（开机、桌面页重建）时更快自动进收银。 */
  private var firstResume = true
  private var dialogOpen = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    store = AgentStore(this)
    // 只有调试包认：验证崩溃自救（真机验证清单第 3 项）。
    if (store.kioskCrashTest) throw IllegalStateException("调试开关：桌面页故意崩溃")
    controller = KioskController(this)
    buildUi()
    darkStatusBarIcons()
    swallowBack()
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
  }

  override fun onPause() {
    handler.removeCallbacks(autoLaunch)
    super.onPause()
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

  /** 页面是浅色底：状态栏的时间、电量改用深色字（联想上默认白字，看不清）。 */
  private fun darkStatusBarIcons() {
    window.insetsController?.setSystemBarsAppearance(
      WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS,
      WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS,
    )
  }

  private fun swallowBack() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) {}
    }
  }

  private fun scheduleAutoLaunch(delayMs: Long) {
    handler.removeCallbacks(autoLaunch)
    val home = controller.homeEntries()
    // 只在桌面页上自动回收银：店员停在浏览器、设置里时不抢前台（管家不从后台拉界面）。
    if (!dialogOpen && home.autoLaunchCashier && home.cashier && home.state == KioskState.LOCKED) {
      handler.postDelayed(autoLaunch, delayMs)
    }
  }

  private fun render() {
    val home = controller.homeEntries()
    val storeCode = store.storeCode ?: getString(R.string.status_none)
    stateLine.text = if (home.maintenanceUntilMs > 0) {
      getString(R.string.kiosk_maintenance_until, DateFormat.format("HH:mm", Date(home.maintenanceUntilMs)))
    } else {
      getString(R.string.kiosk_store_line, storeCode)
    }

    entries.removeAllViews()
    if (home.cashier) entries.addView(entryButton(getString(R.string.kiosk_cashier), large = true) { launchCashier() })
    if (home.remoteAssist) {
      entries.addView(entryButton(getString(R.string.kiosk_remote_assist)) {
        launch(packageManager.getLaunchIntentForPackage(ManagedPackages.RUSTDESK))
      })
    }
    home.browser?.let { browser ->
      entries.addView(entryButton(getString(R.string.kiosk_browser)) {
        val intent = browser.startUrl?.let { Intent(Intent.ACTION_VIEW, Uri.parse(it)).setPackage(browser.packageName) }
          ?: packageManager.getLaunchIntentForPackage(browser.packageName)
        launch(intent)
      })
    }
    if (home.settings) entries.addView(entryButton(getString(R.string.kiosk_settings)) { launch(Intent(Settings.ACTION_SETTINGS)) })
    for (packageName in home.maintenancePackages) {
      val label = try {
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(packageName, 0)).toString()
      } catch (error: Exception) {
        packageName
      }
      entries.addView(entryButton(label) { launch(packageManager.getLaunchIntentForPackage(packageName)) })
    }
    entries.addView(entryButton(getString(R.string.kiosk_status)) {
      startActivity(Intent(this, StatusActivity::class.java))
    })
    entries.addView(entryButton(getString(R.string.kiosk_unlock)) {
      Toast.makeText(this, R.string.kiosk_unlock_hint, Toast.LENGTH_SHORT).show()
    }.apply {
      setOnLongClickListener {
        showUnlockDialog()
        true
      }
    })
  }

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
    dialogOpen = true
    handler.removeCallbacks(autoLaunch)
    AlertDialog.Builder(this)
      .setTitle(R.string.kiosk_unlock_title)
      .setMessage(getString(R.string.kiosk_unlock_message, challenge.chunked(4).joinToString(" ")))
      .setView(input)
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

  private fun buildUi() {
    val density = resources.displayMetrics.density
    val padding = (density * 32).toInt()
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(padding, padding, padding, padding)
    }
    root.addView(TextView(this).apply {
      setText(R.string.kiosk_title)
      textSize = 28f
      gravity = Gravity.CENTER
    })
    stateLine = TextView(this).apply {
      textSize = 16f
      gravity = Gravity.CENTER
      setPadding(0, padding / 4, 0, padding / 2)
    }
    root.addView(stateLine)
    entries = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      // 按钮定宽 480dp，整列要居中，否则在横屏大平板上全挤在左边（联想实测）。
      gravity = Gravity.CENTER_HORIZONTAL
    }
    root.addView(entries)
    setContentView(ScrollView(this).apply { addView(root) })
  }

  private fun entryButton(text: String, large: Boolean = false, onClick: () -> Unit): Button {
    val density = resources.displayMetrics.density
    return Button(this).apply {
      this.text = text
      textSize = if (large) 26f else 18f
      minHeight = (density * if (large) 120 else 64).toInt()
      isAllCaps = false
      setOnClickListener { onClick() }
      layoutParams = LinearLayout.LayoutParams(
        (density * 480).toInt(),
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { setMargins(0, (density * 8).toInt(), 0, (density * 8).toInt()) }
    }
  }

  private companion object {
    /** 桌面页上没人碰多久自动回收银。 */
    const val IDLE_MS = 60_000L
    /** 开机后桌面页第一次出现时，留一点时间给店员点别的入口。 */
    const val FIRST_IDLE_MS = 10_000L
  }
}
