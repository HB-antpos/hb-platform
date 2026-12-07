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
 * 平板温控升高时系统会把普通的后台任务整段压住，由 SyncWatchdog 补加急同步。
 */
class PolicySyncJobService : JobService() {
  private val stopped = ConcurrentHashMap.newKeySet<Int>()

  override fun onStartJob(params: JobParameters): Boolean {
    stopped.remove(params.jobId)
    executor.execute {
      val sync = PolicySync(applicationContext)
      sync.run(onStep = {}, cancelled = { params.jobId in stopped })
      jobFinished(params, false)
      // 放在报完「任务跑完」之后：真要收回时进程会在这一句里被系统结束。
      sync.releaseCamera()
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

    /** 挂上周期任务和看门狗。周期任务已经挂着就不动它，免得每次调用都把周期重新计时。 */
    fun schedulePeriodic(context: Context) {
      // 看门狗的闹钟在重启、管家升级后都会被系统清掉，每次都重排（只是改期，不触发同步）。
      SyncWatchdog.arm(context)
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

    /**
     * 尽快同步一次（有网络时）。用加急任务：平板温控升到 2 级时系统只放行加急任务的第一次执行，
     * 普通任务会一直被压着（联想实测）。加急额度用完时系统自动当普通任务跑，不会失败。
     */
    fun requestNow(context: Context) {
      context.getSystemService(JobScheduler::class.java).schedule(
        JobInfo.Builder(ONE_OFF_JOB_ID, component(context))
          .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
          .setExpedited(true)
          .build(),
      )
    }

    /** 看门狗用：一次性同步已经排着或正在跑就不动它——同一个编号再排一次会把正在跑的那次叫停。 */
    fun requestNowIfIdle(context: Context) {
      if (context.getSystemService(JobScheduler::class.java).getPendingJob(ONE_OFF_JOB_ID) != null) return
      requestNow(context)
    }

    private fun component(context: Context) = ComponentName(context, PolicySyncJobService::class.java)
  }
}
