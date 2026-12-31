package com.hbweb.deviceagent.kiosk

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import java.util.concurrent.Executors

/**
 * 维护模式到点后收回临时放行的包。
 *
 * 不要求联网：维护模式多半是在平板离线时凭应答码开的，定时同步（要网络）在那时不会跑。
 * 只按本机缓存的策略再算一轮锁机，不取策略、不装东西。任务跨重启保留（setPersisted），开机那一轮同步也会顺带检查到期。
 */
class KioskTimerJobService : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    executor.execute {
      KioskController(applicationContext).reconcileFromCache(launchHome = false)
      jobFinished(params, false)
    }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean = true

  companion object {
    private const val JOB_ID = 3
    /** 到点后最多再等这么久系统就必须执行（不精确的定时，不需要额外权限）。 */
    private const val DEADLINE_SLACK_MS = 60_000L
    private val executor = Executors.newSingleThreadExecutor()

    fun schedule(context: Context, delayMs: Long) {
      val delay = delayMs.coerceAtLeast(0)
      context.getSystemService(JobScheduler::class.java).schedule(
        JobInfo.Builder(JOB_ID, ComponentName(context, KioskTimerJobService::class.java))
          .setMinimumLatency(delay)
          .setOverrideDeadline(delay + DEADLINE_SLACK_MS)
          // 维护期间重启、开机后又没网时，同步那一轮跑不起来；任务跨重启保留，到点照样收回。
          .setPersisted(true)
          .build(),
      )
    }

    fun cancel(context: Context) {
      context.getSystemService(JobScheduler::class.java).cancel(JOB_ID)
    }
  }
}
