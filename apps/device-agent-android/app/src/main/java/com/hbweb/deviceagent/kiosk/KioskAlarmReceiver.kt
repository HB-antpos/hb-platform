package com.hbweb.deviceagent.kiosk

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import com.hbweb.deviceagent.core.ConvergingAlarm
import java.util.concurrent.Executors

/**
 * 锁机用的两个闹钟，都只按本机缓存的策略再算一轮锁机，不联网：
 *
 * - 维护模式到点：收回临时放行的包。KioskTimerJobService 那个任务仍然留着（它跨重启保留），
 *   但平板温控升到 2 级时系统不让后台任务跑——联想实测到点后任务一直被压着，
 *   维护名单里的应用开在前台就收不回来。闹钟不受温控限制。
 * - 管家进程崩溃之后（锁机期间崩溃时进程是安静退出的，见 AgentApplication）：几秒后把进程叫起来再算一轮，
 *   锁定掉了就重新拉起桌面页。系统报「已锁」时前台一定是名单里的任务，不去打断正在用的收银。
 *   连续崩溃时由 AgentApplication 的崩溃自救接手（第 3 次之后解除锁机），不会一直循环。
 */
class KioskAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val relock = intent.action == ACTION_RELOCK
    if (!relock && intent.action != ACTION_MAINTENANCE) return
    val app = context.applicationContext
    val pending = goAsync()
    executor.execute {
      try {
        // 维护还没到点（闹钟分几步逼近目标时刻）时，这一轮什么都不改，只是按剩余时间再排下一步。
        KioskController(app).reconcileFromCache(launchHome = relock)
      } finally {
        pending.finish()
      }
    }
  }

  companion object {
    private const val ACTION_MAINTENANCE = "com.hbweb.deviceagent.kiosk.MAINTENANCE_TIMER"
    private const val ACTION_RELOCK = "com.hbweb.deviceagent.kiosk.RELOCK"
    private const val REQUEST_MAINTENANCE = 1
    private const val REQUEST_RELOCK = 2
    /** 系统对普通应用的闹钟有 5 秒的最短间隔，定得再近也是 5 秒后响。 */
    private const val RELOCK_DELAY_MS = 5_000L
    private val executor = Executors.newSingleThreadExecutor()

    /** 维护模式还剩 [remainingMs] 到点：排下一步闹钟（见 ConvergingAlarm）。 */
    fun scheduleMaintenance(context: Context, remainingMs: Long) {
      val delay = ConvergingAlarm.nextDelayMs(remainingMs)
      if (delay <= 0) return
      set(context, delay, pendingIntent(context, ACTION_MAINTENANCE, REQUEST_MAINTENANCE))
    }

    fun cancelMaintenance(context: Context) {
      context.getSystemService(AlarmManager::class.java)
        .cancel(pendingIntent(context, ACTION_MAINTENANCE, REQUEST_MAINTENANCE))
    }

    /** 进程就要退出了：几秒后把自己叫起来重新锁上。在崩溃处理里调用，只做一次系统调用。 */
    fun scheduleRelock(context: Context) {
      set(context, RELOCK_DELAY_MS, pendingIntent(context, ACTION_RELOCK, REQUEST_RELOCK))
    }

    private fun set(context: Context, delayMs: Long, operation: PendingIntent) {
      // 不精确的闹钟，不需要额外权限；同一个 PendingIntent 再排一次就是改期。
      context.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(
        AlarmManager.ELAPSED_REALTIME_WAKEUP,
        SystemClock.elapsedRealtime() + delayMs,
        operation,
      )
    }

    private fun pendingIntent(context: Context, action: String, requestCode: Int): PendingIntent =
      PendingIntent.getBroadcast(
        context,
        requestCode,
        Intent(context, KioskAlarmReceiver::class.java).setAction(action),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
  }
}
