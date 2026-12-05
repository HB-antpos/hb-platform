package com.hbweb.deviceagent.sync

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import com.hbweb.deviceagent.AgentStore

/**
 * 定时同步的看门狗：每 15 分钟左右看一眼，太久没同步成功就补一次加急同步。
 *
 * 联想实测平板温控升到 2 级（而且会卡在 2 级不降）时，系统不让后台的普通任务跑，
 * 15 分钟一次的定时同步整段停掉：策略下不来、心跳也断了。闹钟不受温控限制，
 * 加急任务第一次执行时也放行，所以由闹钟叫起这里，再排一次加急的同步。
 * 平时定时同步正常跑，看门狗每次看都「不久前刚同步过」，什么也不做。
 * 用不精确的闹钟，不申请精确闹钟权限（清单权限保持最小）。
 */
object SyncWatchdog {
  private const val ACTION_CHECK = "com.hbweb.deviceagent.sync.WATCHDOG"
  private const val INTERVAL_MS = 15 * 60 * 1000L
  /**
   * 多久没同步成功算「卡住了」。周期任务每 15 分钟一个窗口、窗口里哪一刻跑由系统定，
   * 正常情况下两次之间也可能隔将近 30 分钟，偶尔多补一次同步无害。
   */
  const val STALE_AFTER_MS = 25 * 60 * 1000L

  /** 排下一次检查；已排着就改期到 15 分钟后。开机、升级、挂周期任务时和每次检查完都调。 */
  fun arm(context: Context) {
    context.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(
      AlarmManager.ELAPSED_REALTIME_WAKEUP,
      SystemClock.elapsedRealtime() + INTERVAL_MS,
      pendingIntent(context),
    )
  }

  /** 距上次同步成功多久算卡住；从没同步过（刚开通）也算，开通那一刻本来就会立刻同步。 */
  fun isStale(lastSyncAtMs: Long, nowMs: Long): Boolean = lastSyncAtMs <= 0 || nowMs - lastSyncAtMs > STALE_AFTER_MS

  internal fun check(context: Context) {
    arm(context)
    if (isStale(AgentStore(context).lastSyncAtMs, System.currentTimeMillis())) {
      PolicySyncJobService.requestNowIfIdle(context)
    }
  }

  private fun pendingIntent(context: Context): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      0,
      Intent(context, SyncWatchdogReceiver::class.java).setAction(ACTION_CHECK),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
}

/** 看门狗闹钟的接收器，只收本应用自己排的闹钟。只读本机状态、排一个任务，不在这里联网。 */
class SyncWatchdogReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    SyncWatchdog.check(context.applicationContext)
  }
}
