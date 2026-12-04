package com.hbweb.deviceagent.provisioning

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.sync.PolicySync
import com.hbweb.deviceagent.sync.PolicySyncJobService
import com.hbweb.deviceagent.sync.SyncReport
import com.hbweb.deviceagent.sync.SyncStatus
import kotlin.concurrent.thread

/**
 * 开机向导在管家成为设备所有者之后调起的「合规」页：登记本机、装收银 App 与 RustDesk、套基线设置。
 *
 * 全部完成自动放行。任何一步没成（包括应用被 Play 保护机制拦下）都**不**让向导失败——
 * 向导失败等于恢复出厂重来。这里给「重试」和「继续」两个选择：继续之后管家在后台按退避接着装，
 * 没登记上的可以在状态页补填开通码。
 */
class PolicyComplianceActivity : Activity() {
  private lateinit var message: TextView
  private lateinit var step: TextView
  private lateinit var spinner: ProgressBar
  private lateinit var retry: Button
  private lateinit var proceed: Button
  @Volatile private var destroyed = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    AdminReceiver.rememberProvisioningExtras(this, intent)
    PolicySyncJobService.schedulePeriodic(this)
    blockBackNavigation()
    buildUi()
    start()
  }

  override fun onDestroy() {
    destroyed = true
    super.onDestroy()
  }

  /**
   * 这一页不允许返回：中途退出会让开机向导判定开通失败（等于恢复出厂重来），只能点「继续」离开。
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

  private fun start() {
    message.setText(R.string.setup_working)
    spinner.visibility = View.VISIBLE
    retry.visibility = View.GONE
    proceed.visibility = View.GONE
    thread(name = "compliance-sync") {
      var report: SyncReport
      var waited = 0
      // 定时任务可能正好在跑：等它跑完再跑自己的这一轮。
      while (true) {
        report = PolicySync(applicationContext).run(
          onStep = { text -> runOnUiThread { step.text = text } },
          cancelled = { destroyed },
        )
        if (report.status != SyncStatus.BUSY || destroyed || waited >= MAX_BUSY_WAITS) break
        waited++
        Thread.sleep(BUSY_WAIT_MS)
      }
      runOnUiThread { if (!destroyed) show(report) }
    }
  }

  private fun show(report: SyncReport) {
    if (report.status == SyncStatus.OK) {
      setResult(RESULT_OK)
      finish()
      return
    }
    spinner.visibility = View.GONE
    val enrollProblem = report.status == SyncStatus.ENROLL_FAILED || report.status == SyncStatus.NOT_ENROLLED
    message.setText(if (enrollProblem) R.string.setup_failed_enroll else R.string.setup_failed_apps)
    step.text = report.detail.orEmpty()
    retry.visibility = View.VISIBLE
    proceed.visibility = View.VISIBLE
  }

  private fun buildUi() {
    val padding = (resources.displayMetrics.density * 32).toInt()
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(padding, padding, padding, padding)
    }
    root.addView(TextView(this).apply {
      setText(R.string.setup_title)
      textSize = 26f
    })
    message = TextView(this).apply {
      textSize = 18f
      setPadding(0, padding / 2, 0, padding / 2)
    }
    root.addView(message)
    spinner = ProgressBar(this)
    root.addView(spinner)
    step = TextView(this).apply {
      textSize = 15f
      setPadding(0, padding / 2, 0, padding / 2)
    }
    root.addView(step)
    retry = Button(this).apply {
      setText(R.string.action_retry)
      setOnClickListener { start() }
    }
    root.addView(retry)
    proceed = Button(this).apply {
      setText(R.string.action_continue)
      setOnClickListener {
        setResult(RESULT_OK)
        finish()
      }
    }
    root.addView(proceed)
    setContentView(root)
  }

  private companion object {
    const val BUSY_WAIT_MS = 2_000L
    const val MAX_BUSY_WAITS = 300
  }
}
