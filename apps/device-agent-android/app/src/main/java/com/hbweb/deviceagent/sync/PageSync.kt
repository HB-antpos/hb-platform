package com.hbweb.deviceagent.sync

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.hbweb.deviceagent.core.SetupChecklist
import com.hbweb.deviceagent.core.SyncStep
import kotlin.concurrent.thread

/**
 * 有人在页面上按出来的那一轮同步（「检查这台平板」「登记」、首次开通）。进度放在进程里，不放在页面里：
 * 转屏、切语言重建页面后接着显示；店员离开页面，正在下的安装包也接着下完。
 * 字段只在主线程读写。
 */
internal object PageSync {
  private const val BUSY_WAIT_MS = 2_000L
  private const val MAX_BUSY_WAITS = 300
  private val main = Handler(Looper.getMainLooper())
  private var listener: (() -> Unit)? = null

  var running = false
    private set
  /** 这一轮走到哪一步；还没开始走（在等别的同步跑完）为 null。 */
  var step: SyncStep? = null
    private set
  var checklist = SetupChecklist()
    private set
  /** 上一轮的结果；正在跑、或进程起来后还没跑过为 null。 */
  var report: SyncReport? = null
    private set

  fun attach(onChanged: () -> Unit) {
    listener = onChanged
  }

  /** 页面重建时新页面先接上、旧页面后脱开，所以只脱开自己。 */
  fun detach(onChanged: () -> Unit) {
    if (listener === onChanged) listener = null
  }

  fun start(context: Context) {
    if (running) return
    val app = context.applicationContext
    running = true
    step = null
    checklist = SetupChecklist()
    report = null
    PolicySyncJobService.schedulePeriodic(app)
    listener?.invoke()
    thread(name = "page-sync") {
      val sync = PolicySync(app)
      var result: SyncReport
      var waited = 0
      // 定时任务、唤醒通道可能正好在跑：等它跑完再跑自己的这一轮，店员不用管。
      while (true) {
        result = sync.run(onStep = { next -> main.post { advance(next) } }, cancelled = { false }, byHand = true)
        if (result.status != SyncStatus.BUSY || waited >= MAX_BUSY_WAITS) break
        waited++
        Thread.sleep(BUSY_WAIT_MS)
      }
      main.post { finish(result) }
    }
  }

  private fun advance(next: SyncStep) {
    step = next
    checklist = checklist.on(next)
    listener?.invoke()
  }

  private fun finish(result: SyncReport) {
    running = false
    step = null
    report = result
    listener?.invoke()
  }
}
