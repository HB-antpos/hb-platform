package com.hbweb.deviceagent.sync

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * 定时同步：每 15 分钟一次（系统允许的最短周期），只在有网络时跑，重启后自动恢复。
 * 系统一次最多让任务跑十分钟左右；被叫停时把下载停在当前位置，下一轮接着来。
 */
class PolicySyncJobService : JobService() {
  private val stopped = ConcurrentHashMap.newKeySet<Int>()

  override fun onStartJob(params: JobParameters): Boolean {
    stopped.remove(params.jobId)
    executor.execute {
      PolicySync(applicationContext).run(onStep = {}, cancelled = { params.jobId in stopped })
      jobFinished(params, false)
    }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    stopped += params.jobId
    // 周期任务会按周期再来；一次性任务要求系统稍后重排。
    return params.jobId == ONE_OFF_JOB_ID
  }

  companion object {
    private const val PERIODIC_JOB_ID = 1
    private const val ONE_OFF_JOB_ID = 2
    private const val PERIOD_MS = 15 * 60 * 1000L
    private val executor = Executors.newSingleThreadExecutor()

    /** 挂上周期任务。已经挂着就不动它，免得每次调用都把周期重新计时。 */
    fun schedulePeriodic(context: Context) {
      val scheduler = context.getSystemService(JobScheduler::class.java)
      if (scheduler.getPendingJob(PERIODIC_JOB_ID) != null) return
      scheduler.schedule(
        JobInfo.Builder(PERIODIC_JOB_ID, component(context))
          .setPeriodic(PERIOD_MS)
          .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
          .setPersisted(true)
          .build(),
      )
    }

    /** 尽快同步一次（有网络时）。 */
    fun requestNow(context: Context) {
      context.getSystemService(JobScheduler::class.java).schedule(
        JobInfo.Builder(ONE_OFF_JOB_ID, component(context))
          .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
          .build(),
      )
    }

    private fun component(context: Context) = ComponentName(context, PolicySyncJobService::class.java)
  }
}
