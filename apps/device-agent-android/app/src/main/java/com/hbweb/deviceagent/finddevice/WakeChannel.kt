package com.hbweb.deviceagent.finddevice

import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.os.UserManager
import android.util.Log
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.core.PolicyFormatException
import com.hbweb.deviceagent.core.PolicyParser
import com.hbweb.deviceagent.core.WaitResult
import com.hbweb.deviceagent.core.WakeChannelState
import com.hbweb.deviceagent.core.WakeChannelStatus
import com.hbweb.deviceagent.core.WakeEvent
import com.hbweb.deviceagent.core.WakeLoop
import com.hbweb.deviceagent.core.WakeLoopPlanner
import com.hbweb.deviceagent.core.WakeReply
import com.hbweb.deviceagent.net.AgentApi
import com.hbweb.deviceagent.net.ApiException
import com.hbweb.deviceagent.sync.PolicySync
import com.hbweb.deviceagent.sync.SyncStatus
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * 唤醒通道：让总部的「立即定位 / 响铃」几秒内到平板，而不是等下一轮 15 分钟的同步。
 *
 * 自建长轮询，不依赖谷歌推送：常驻前台服务里循环调 `GET /api/device-agent/commands/wait?after={已处理到的编号}&lostRev={案件号.版本}`，
 * 服务端最多挂 25 秒；有新指令、或者丢失模式有变化（syncNow）就立刻在本线程跑一轮 [PolicySync]，跑完接着听——所以这一轮不等新定位。
 * 节奏（退避、BUSY、最小间隔、无进展退避）全部由 [WakeLoopPlanner] 算，这里只负责执行。
 *
 * 只在「是设备所有者 + 已登记 + 已解锁 + 当前策略 findDevice.enabled=true」时运行。服务端说不在范围内（enabled=false）就停，
 * 等下一份策略打开再开。前台服务被系统结束了也不要紧：每 15 分钟的同步照样兜底，下一轮同步会把它重新拉起来。
 */
internal object WakeChannel {
  private const val TAG = "DeviceAgent"
  private val lock = Any()
  private val main = Handler(Looper.getMainLooper())

  /** 每次启停加一；循环线程发现自己的代号不是最新的就退出。 */
  @Volatile
  private var generation = 0L
  private var thread: Thread? = null
  private var runningGeneration = -1L
  /** 正在挂着的那次等待请求，停的时候直接断开，不用等它挂满 25 秒。 */
  private val inFlight = AtomicReference<HttpURLConnection?>()
  /** 循环线程在两次请求之间歇在这里；停的时候叫醒它。 */
  private val pauseLock = ReentrantLock()
  private val wakeUp = pauseLock.newCondition()

  @Volatile
  private var state = WakeChannelState.OFF
  @Volatile
  private var lastOkAtMs = 0L

  /** 心跳里的 `wakeChannel` 一节。 */
  fun status(): WakeChannelStatus = WakeChannelStatus(if (isRunning()) state else WakeChannelState.OFF, lastOkAtMs.takeIf { it > 0 })

  /**
   * 按开关确保启动或停止。PolicySync 每轮套完策略后调；进程起来、开机解锁后按缓存的策略调。
   * @return 启动失败的原因（随心跳上报）；没问题为 null。
   */
  fun ensure(context: Context, enabled: Boolean): String? {
    val app = context.applicationContext
    if (!enabled || !eligible(app)) {
      stop(app)
      return null
    }
    if (isRunning()) return null
    return try {
      // 设备所有者可以从后台拉起前台服务（官方豁免列表）。
      app.startForegroundService(Intent(app, WakeChannelService::class.java))
      null
    } catch (error: RuntimeException) {
      "唤醒通道启动失败：${error.message ?: error.javaClass.simpleName}"
    }
  }

  /** 按本机缓存的策略恢复（进程起来、开机解锁后、管家升级后）。不联网，只读本机状态。 */
  fun restoreFromCache(context: Context) {
    val app = context.applicationContext
    ensure(app, cachedEnabled(app))?.let { Log.w(TAG, it) }
  }

  /** 停掉循环和前台服务。 */
  fun stop(context: Context) {
    synchronized(lock) {
      generation++
      runningGeneration = -1
      val current = thread
      thread = null
      state = WakeChannelState.OFF
      // 循环线程自己调进来（它跑的那轮同步关掉了查找设备）时不断开、不打断：它手上的心跳还要发出去。
      if (current != null && current !== Thread.currentThread()) inFlight.get()?.disconnect()
    }
    pauseLock.withLock { wakeUp.signalAll() }
    main.post { WakeChannelService.finishIfRunning() }
  }

  /** 服务起来后调：循环没在跑就起一个。 */
  internal fun startLoop(context: Context) {
    val app = context.applicationContext
    synchronized(lock) {
      if (isRunning()) return
      val gen = ++generation
      runningGeneration = gen
      state = WakeChannelState.CONNECTED
      thread = Thread({ loop(app, gen) }, "find-device-wake").apply {
        isDaemon = true
        start()
      }
    }
  }

  /** 是设备所有者、已登记、已解锁。查找设备开没开另外看策略。 */
  internal fun eligible(context: Context): Boolean =
    context.getSystemService(UserManager::class.java).isUserUnlocked &&
      AdminReceiver.isDeviceOwner(context) &&
      AgentStore(context).isEnrolled

  internal fun cachedEnabled(context: Context): Boolean {
    val json = AgentStore(context).policyJson ?: return false
    return try {
      PolicyParser.parse(json).findDevice.enabled
    } catch (error: PolicyFormatException) {
      false
    }
  }

  internal fun loopRunning(): Boolean = isRunning()

  private fun isRunning(): Boolean = synchronized(lock) {
    thread?.isAlive == true && runningGeneration == generation
  }

  private fun alive(gen: Long) = generation == gen

  private fun loop(app: Context, gen: Long) {
    var plan = WakeLoop()
    while (alive(gen)) {
      // 每一轮都重新看一次：策略关了、被解除设备所有者、凭据没了，都要停。
      if (!eligible(app) || !cachedEnabled(app)) {
        if (alive(gen)) stop(app)
        return
      }
      val event = waitOnce(app, gen, plan) ?: return
      val step = WakeLoopPlanner.next(plan, event)
      plan = step.loop
      if (!alive(gen)) return
      state = step.state
      if (step.stop) {
        stop(app)
        return
      }
      pause(gen, step.delayMs)
    }
  }

  /** 发一次等待请求；有指令或丢失模式有变化就接着跑一轮同步。@return 这一次的结局；循环已经被停掉时为 null。 */
  private fun waitOnce(app: Context, gen: Long, plan: WakeLoop): WakeEvent? {
    val store = AgentStore(app)
    val startedAt = SystemClock.elapsedRealtime()
    // 等待时报给主后台的、和下面判断「有没有进展」用的是同一个值。
    val lostRev = store.lostRuntime.lostRev
    val result = try {
      val api = AgentApi(store.serverBaseUrl, store.deviceId, store.deviceKey)
      WaitResult.parse(api.waitForCommands(store.commandJournal.lastHandledId, lostRev, WakeLoopPlanner.READ_TIMEOUT_MS, inFlight))
    } catch (error: ApiException) {
      if (!alive(gen)) return null
      return if (error.status == HTTP_UNAUTHORIZED) WakeEvent.Unauthorized else WakeEvent.Failed
    }
    if (!alive(gen)) return null
    if (result == null) return WakeEvent.Failed
    lastOkAtMs = System.currentTimeMillis()
    state = WakeChannelState.CONNECTED
    when (WakeLoopPlanner.reply(result)) {
      WakeReply.STOP -> return WakeEvent.Disabled
      WakeReply.WAIT -> return WakeEvent.Empty(SystemClock.elapsedRealtime() - startedAt)
      WakeReply.SYNC -> Unit
    }

    // 两次唤醒同步之间至少隔 5 秒。
    pause(gen, WakeLoopPlanner.syncDelayMs(plan, SystemClock.elapsedRealtime()))
    if (!alive(gen)) return null
    val syncAt = SystemClock.elapsedRealtime()
    val before = store.commandJournal.lastHandledId
    val report = PolicySync(app).run(onStep = {}, cancelled = { !alive(gen) }, waitForFix = false)
    val after = AgentStore(app)
    return WakeEvent.Synced(
      busy = report.status == SyncStatus.BUSY,
      progressed = WakeLoopPlanner.progressed(before, after.commandJournal.lastHandledId, lostRev, after.lostRuntime.lostRev),
      atMs = syncAt,
    )
  }

  /** 歇 [delayMs]；被停掉时立刻醒。 */
  private fun pause(gen: Long, delayMs: Long) {
    if (delayMs <= 0) return
    val until = SystemClock.elapsedRealtime() + delayMs
    pauseLock.withLock {
      while (alive(gen)) {
        val left = until - SystemClock.elapsedRealtime()
        if (left <= 0) return
        try {
          wakeUp.await(left, TimeUnit.MILLISECONDS)
        } catch (error: InterruptedException) {
          Thread.currentThread().interrupt()
          return
        }
      }
    }
  }

  private const val HTTP_UNAUTHORIZED = 401
}

/**
 * 唤醒通道的常驻前台服务：通知栏一条低优先级通知「查找设备已开启」。循环本身在 [WakeChannel] 里。
 * 被系统结束后会被重新拉起（START_STICKY）；拉起时不再符合条件就自己结束。
 */
class WakeChannelService : Service() {
  override fun onCreate() {
    super.onCreate()
    current = WeakReference(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // 先转前台：startForegroundService 拉起的服务不转前台会被系统判为异常，哪怕马上就要停。
    val failure = FindDeviceNotifications.startForeground(this, FindDeviceNotifications.ID_WAKE, FindDeviceNotifications.wake(this))
    if (failure != null) {
      Log.w("DeviceAgent", "唤醒通道转前台失败：$failure")
      stopSelf()
      return START_NOT_STICKY
    }
    if (!WakeChannel.eligible(this) || !WakeChannel.cachedEnabled(this)) {
      stopSelf()
      return START_NOT_STICKY
    }
    WakeChannel.startLoop(this)
    return START_STICKY
  }

  override fun onDestroy() {
    if (current?.get() === this) current = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  companion object {
    /** 只在主线程读写。 */
    private var current: WeakReference<WakeChannelService>? = null

    /** 停掉服务（循环已经停了）。主线程调用。停之后又马上被重新打开（循环又跑起来了）时不动。 */
    internal fun finishIfRunning() {
      if (WakeChannel.loopRunning()) return
      current?.get()?.let {
        it.stopForeground(STOP_FOREGROUND_REMOVE)
        it.stopSelf()
      }
    }
  }
}
