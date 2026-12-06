package com.hbweb.deviceagent.battery

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.core.BatteryPolicy
import com.hbweb.deviceagent.core.BatteryReport
import com.hbweb.deviceagent.core.BatterySchedule
import java.util.concurrent.Executors

/**
 * 电池采样：本机定时采一条进缓冲，样本随下一次心跳批量带上去（见 core/Battery.kt）。
 *
 * - 闹钟：`AlarmManager.set(ELAPSED_REALTIME, …)`，非唤醒、不精确，不申请精确闹钟权限。
 *   插着电每 N 分钟、没插电每 max(15, N) 分钟（N 是策略 battery.sampleIntervalMinutes，默认 5）；N = 0 时不排闹钟。
 *   平板息屏睡着时闹钟顺延到下次醒来（例如看门狗那一下），不额外叫醒设备；所以样本间隔不一定均匀，主后台按此处理。
 * - 每次同步发心跳前也采一条（N = 0 时只有这一种）。
 * - 只有管家是设备所有者、并且已登记，才采、才排闹钟。
 * - 闹钟在重启、管家升级后会被系统清掉：开机（含未解锁开机）、升级后由 BootReceiver 重排，每轮同步结束时再确认一次。
 */
internal object BatterySampler {
  private const val ACTION_SAMPLE = "com.hbweb.deviceagent.battery.SAMPLE"
  private const val REQUEST_SAMPLE = 1
  private const val TAG = "DeviceAgent"
  private const val MINUTE_MS = 60_000L

  /** 闹钟与开机重排在这里跑（要读写本机文件、可能碰系统密钥库，不放在主线程）。 */
  val executor = Executors.newSingleThreadExecutor()

  /** 闹钟到点：采一条进缓冲，再按这次的插电状态排下一次。 */
  fun onAlarm(context: Context) {
    try {
      if (!eligible(context)) {
        cancel(context)
        return
      }
      val reading = record(context)
      schedule(context, reading.pluggedIn)
    } catch (error: RuntimeException) {
      Log.w(TAG, "电池采样失败", error)
      // 采失败也要接着排，免得闹钟就此断掉。
      try {
        schedule(context, null)
      } catch (ignored: RuntimeException) {
        // 排不上就等下一轮同步结束时再排。
      }
    }
  }

  /**
   * 同步发心跳前：采一条进缓冲，返回心跳要带的 battery 一节（当前读数 + 缓冲里最早的最多 96 条）。
   * 调用方已确认是设备所有者且已登记。任何异常都吞掉、返回 null：电池出问题不能拖住心跳（这一次心跳就不带 battery）。
   */
  fun sampleForHeartbeat(context: Context): BatteryReport? = try {
    val store = BatteryStore(context)
    val report = store.locked {
      val reading = BatteryReader(context, store).read()
      val buffer = store.loadBuffer().appended(reading)
      store.saveBuffer(buffer)
      BatteryReport(reading, buffer.batch(), buffer.dropped)
    }
    // 这一次就算一次采样：下一次从现在起算。
    schedule(context, report.current.pluggedIn)
    report
  } catch (error: RuntimeException) {
    Log.w(TAG, "心跳前电池采样失败", error)
    null
  }

  /** 心跳 2xx：删掉这一批里 seq ≤ 最大 seq 的样本。这期间闹钟新采的 seq 更大，不受影响。 */
  fun acknowledge(context: Context, report: BatteryReport) {
    val upTo = report.maxSeq ?: return
    try {
      val store = BatteryStore(context)
      store.locked { store.saveBuffer(store.loadBuffer().acknowledged(upTo)) }
    } catch (error: RuntimeException) {
      // 删不掉下一次心跳再带一遍，主后台按（设备、seq）去重。
      Log.w(TAG, "确认电池样本失败", error)
    }
  }

  /** 同步拿到策略后：记下采样间隔；变了就按新间隔重排（0 就撤掉闹钟）。 */
  fun applyPolicy(context: Context, policy: BatteryPolicy) {
    try {
      val store = BatteryStore(context)
      val changed = store.locked {
        val old = store.sampleIntervalMinutes
        if (old != policy.sampleIntervalMinutes) store.sampleIntervalMinutes = policy.sampleIntervalMinutes
        old != policy.sampleIntervalMinutes
      }
      if (changed) schedule(context, BatteryReader(context, store).pluggedIn())
    } catch (error: RuntimeException) {
      Log.w(TAG, "更新电池采样间隔失败", error)
    }
  }

  /** 开机、管家升级之后：系统已经清掉了闹钟，不看本机记录，直接按现在的插电状态重排。 */
  fun rescheduleAfterBoot(context: Context) {
    try {
      if (!eligible(context)) {
        cancel(context)
        return
      }
      schedule(context, BatteryReader(context, BatteryStore(context)).pluggedIn())
    } catch (error: RuntimeException) {
      Log.w(TAG, "开机重排电池采样失败", error)
    }
  }

  /**
   * 每轮同步结束时确保闹钟排着：本机记着的那次还在将来、又不晚于现在该有的间隔，就不动它
   * （见 BatterySchedule.keepPending）；否则重排。不是设备所有者或还没登记时撤掉闹钟。
   */
  fun ensureScheduled(context: Context) {
    try {
      if (!eligible(context)) {
        cancel(context)
        return
      }
      val store = BatteryStore(context)
      val plugged = BatteryReader(context, store).pluggedIn()
      val minutes = BatterySchedule.intervalMinutes(store.sampleIntervalMinutes, plugged)
      if (minutes == null) {
        cancel(context)
        return
      }
      if (BatterySchedule.keepPending(store.alarmDueAtElapsedMs, SystemClock.elapsedRealtime(), minutes * MINUTE_MS)) return
      schedule(context, plugged)
    } catch (error: RuntimeException) {
      Log.w(TAG, "确认电池采样闹钟失败", error)
    }
  }

  /** 采一条进缓冲，返回这次读数。 */
  private fun record(context: Context) = BatteryStore(context).let { store ->
    store.locked {
      val reading = BatteryReader(context, store).read()
      store.saveBuffer(store.loadBuffer().appended(reading))
      reading
    }
  }

  /**
   * 按存着的间隔与 [plugged] 排下一次；间隔为 0 时撤掉。同一个 PendingIntent 再排一次就是改期。
   * 排闹钟和记「几时响」放在同一把锁里：闹钟线程和同步线程同时排时，本机记录与系统里实际排着的那次保持一致。
   */
  private fun schedule(context: Context, plugged: Boolean?) {
    val store = BatteryStore(context)
    store.locked {
      val minutes = BatterySchedule.intervalMinutes(store.sampleIntervalMinutes, plugged)
      if (minutes == null) {
        cancel(context)
      } else {
        val dueAt = SystemClock.elapsedRealtime() + minutes * MINUTE_MS
        // 非唤醒、不精确：不为采样单独叫醒平板，也不需要精确闹钟权限。
        context.getSystemService(AlarmManager::class.java).set(AlarmManager.ELAPSED_REALTIME, dueAt, pendingIntent(context))
        store.alarmDueAtElapsedMs = dueAt
      }
    }
  }

  private fun cancel(context: Context) {
    val store = BatteryStore(context)
    store.locked {
      context.getSystemService(AlarmManager::class.java).cancel(pendingIntent(context))
      if (store.alarmDueAtElapsedMs != null) store.alarmDueAtElapsedMs = null
    }
  }

  /** 是设备所有者并且已登记。 */
  private fun eligible(context: Context): Boolean =
    AdminReceiver.isDeviceOwner(context) && AgentStore(context).isEnrolled

  private fun pendingIntent(context: Context): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      REQUEST_SAMPLE,
      Intent(context, BatterySampleReceiver::class.java).setAction(ACTION_SAMPLE),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  internal fun isSampleAction(action: String?): Boolean = action == ACTION_SAMPLE
}

/** 电池采样闹钟的接收器，只收本应用自己排的闹钟。只读电池、写本机缓冲、再排下一次，不联网。未解锁时也运行。 */
class BatterySampleReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (!BatterySampler.isSampleAction(intent.action)) return
    val app = context.applicationContext
    val pending = goAsync()
    BatterySampler.executor.execute {
      try {
        BatterySampler.onAlarm(app)
      } finally {
        pending.finish()
      }
    }
  }
}
