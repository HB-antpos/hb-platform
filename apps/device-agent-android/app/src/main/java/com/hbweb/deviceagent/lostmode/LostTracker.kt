package com.hbweb.deviceagent.lostmode

import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.UserManager
import android.util.Log
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.battery.BatteryReader
import com.hbweb.deviceagent.battery.BatteryStore
import com.hbweb.deviceagent.core.LocationReason
import com.hbweb.deviceagent.core.LostRuntime
import com.hbweb.deviceagent.core.LostSendResult
import com.hbweb.deviceagent.core.LostServiceState
import com.hbweb.deviceagent.core.LostUploader
import com.hbweb.deviceagent.finddevice.FindDeviceNotifications
import com.hbweb.deviceagent.finddevice.LocationCollector
import com.hbweb.deviceagent.net.AgentApi
import com.hbweb.deviceagent.net.ApiException
import java.lang.ref.WeakReference
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * 丢失模式的高频定位：每 2 分钟（电量低且没插电时 10 分钟）取一次位置，进本机队列，马上传；断网就攒着，联网后补。
 *
 * 循环跑在 [LostModeService] 里（location 类型的前台服务，不然后台应用每小时只给几次位置），写法照唤醒通道。
 * 要不要跑只看本机状态 [LostRuntime.tracking]，不看缓存的策略。平板重启后没解锁时不跑（服务不支持解锁前运行），解锁后恢复。
 *
 * 熄屏久了系统进入 Doze 时前台服务还能不能联网、取位置，文档说不准，要看真机验证清单第 7 条。
 * 不行的话再加「允许空闲时触发」的精确闹钟做退路（每 9 分钟以上醒一次），这一期没做。
 */
internal object LostTracker {
  private const val TAG = "DeviceAgent"
  private val lock = Any()
  private val main = Handler(Looper.getMainLooper())

  /** 每次启停加一；循环线程发现自己的代号不是最新的就退出。 */
  @Volatile
  private var generation = 0L
  private var thread: Thread? = null
  private var runningGeneration = -1L

  /** 最近一次起前台服务被系统拒绝。起成了就清掉。 */
  @Volatile
  private var startFailed = false

  /** 已经请系统起服务、服务还没报到。这期间不能去停它：请过前台服务又没转前台就结束，系统会让进程崩溃。 */
  @Volatile
  private var startPending = false

  /** 循环这一轮在给哪个案件定位。 */
  @Volatile
  private var trackedCaseId: Long? = null

  /** 循环线程在两次定位之间歇在这里；停掉、换案件、重新联网时叫醒它。 */
  private val pauseLock = ReentrantLock()
  private val wakeUp = pauseLock.newCondition()
  private var newCase = false
  private var reconnected = false

  /** 定位线程和同步线程都会来传：同时传同一批虽然无害（主后台按 seq 去重），但会白占每分钟 10 次的名额。 */
  private val uploadLock = ReentrantLock()

  // ---------------------------------------------------------------- 启停

  /**
   * 按本机状态确保启动或停掉。同步每轮、进程起来、开机解锁后都调，可以在主线程调（不联网、不等待）。
   * 起不来只记下来随心跳上报，下一轮同步再试。启动是异步的，要等结果用 [awaitStarted]。
   */
  fun ensure(context: Context) {
    val app = context.applicationContext
    val runtime = AgentStore(app).lostRuntime
    if (!runtime.tracking || !eligible(app)) {
      stop()
      return
    }
    if (isRunning()) {
      // 总部直接换了案件：马上给新案件取一次，不等上一个案件的间隔走完。
      if (trackedCaseId != runtime.caseId) signal { newCase = true }
      return
    }
    val collector = LocationCollector(app)
    // 缺权限或系统定位关着时，location 类型的服务转前台必然被拒：不去试，心跳里按各自的原因报。
    if (!collector.hasPermission() || !collector.isLocationEnabled()) return
    startFailed = false
    startPending = true
    try {
      // 设备所有者在「后台启动前台服务」和「使用中权限」两份豁免名单里，后台定位权限也由管家自己授过；联想上要真机定论（清单第 5 条）。
      app.startForegroundService(Intent(app, LostModeService::class.java))
    } catch (error: RuntimeException) {
      startPending = false
      startRejected("${error.javaClass.simpleName}: ${error.message.orEmpty()}")
    }
  }

  /** 停掉循环和前台服务；没传完的点留在队列里，由之后的同步补传。 */
  private fun stop() {
    synchronized(lock) {
      generation++
      runningGeneration = -1
      thread = null
      trackedCaseId = null
      startFailed = false
    }
    signal {}
    main.post { LostModeService.finishIfRunning() }
  }

  /** 服务起来后调：循环没在跑就起一个。 */
  internal fun startLoop(context: Context) {
    val app = context.applicationContext
    synchronized(lock) {
      startFailed = false
      if (isRunning()) return
      val gen = ++generation
      runningGeneration = gen
      thread = Thread({ loop(app, gen) }, "lost-mode-track").apply {
        isDaemon = true
        start()
      }
    }
  }

  internal fun startRejected(reason: String) {
    Log.w(TAG, "丢失模式：定位服务起不来：$reason")
    startFailed = true
  }

  /** 服务报到了（起成了、被拒绝或自己结束了）。主线程调用。 */
  internal fun startSettled() {
    startPending = false
  }

  internal fun isStartPending(): Boolean = startPending

  /** 请过系统起服务的话，等它报到，最多 [timeoutMs]。服务在主线程上起，所以在主线程上不等。 */
  fun awaitStarted(timeoutMs: Long) {
    if (Looper.myLooper() == Looper.getMainLooper()) return
    val deadline = SystemClock.elapsedRealtime() + timeoutMs
    while (startPending && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(50)
  }

  internal fun shouldRun(context: Context): Boolean = AgentStore(context).lostRuntime.tracking && eligible(context)

  internal fun loopRunning(): Boolean = isRunning()

  /** 心跳 `lostMode.service`。 */
  fun state(context: Context, runtime: LostRuntime, userUnlocked: Boolean): LostServiceState {
    val collector = LocationCollector(context)
    return LostServiceState.of(
      tracking = runtime.tracking,
      userUnlocked = userUnlocked,
      hasPermission = collector.hasPermission(),
      locationEnabled = collector.isLocationEnabled(),
      running = isRunning(),
      startFailed = startFailed,
    )
  }

  /** 按此刻的电量与插没插电，两次定位隔多少秒。 */
  fun intervalSeconds(context: Context, runtime: LostRuntime): Int {
    val percent = try {
      context.getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY).takeIf { it in 0..100 }
    } catch (error: RuntimeException) {
      null
    }
    return runtime.intervals.secondsFor(percent, BatteryReader(context, BatteryStore(context)).pluggedIn())
  }

  private fun eligible(context: Context): Boolean =
    context.getSystemService(UserManager::class.java).isUserUnlocked &&
      AdminReceiver.isDeviceOwner(context) &&
      AgentStore(context).isEnrolled

  private fun isRunning(): Boolean = synchronized(lock) {
    thread?.isAlive == true && runningGeneration == generation
  }

  private fun alive(gen: Long) = generation == gen

  // ---------------------------------------------------------------- 循环

  private fun loop(app: Context, gen: Long) {
    val store = AgentStore(app)
    // 上一次循环留下的信号不算数。
    signal {
      newCase = false
      reconnected = false
    }
    // 熄屏后 CPU 会睡，循环就停了：整个循环期间持唤醒锁。带超时、每轮续期——线程万一卡死，最多多耗一个间隔的电。
    val wakeLock = app.getSystemService(PowerManager::class.java)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DeviceAgent:lost-track")
      .apply { setReferenceCounted(false) }
    val watcher = NetworkWatcher(app).apply { register() }
    try {
      while (alive(gen)) {
        val runtime = store.lostRuntime
        val caseId = runtime.caseId
        if (caseId == null || !shouldRun(app)) {
          if (alive(gen)) stop()
          return
        }
        trackedCaseId = caseId
        val startedAt = SystemClock.elapsedRealtime()
        var intervalMs = runtime.intervals.normalSeconds * 1000L
        try {
          intervalMs = intervalSeconds(app, runtime) * 1000L
          wakeLock.acquire(intervalMs + WAKE_LOCK_MARGIN_MS)
          captureOnce(app, gen, caseId)
          upload(app, api = null)
        } catch (error: RuntimeException) {
          // 哪一步都不该抛，但这里一崩整个管家就崩（锁机的平板还会触发崩溃自救、解开锁机）：记下来，下一轮照常。
          Log.w(TAG, "丢失模式：这一次定位出错", error)
        }
        // 从这一次开始的时刻算起，取位置花掉的时间不往后累加。
        waitForNext(app, gen, startedAt + intervalMs)
      }
    } finally {
      watcher.unregister()
      if (wakeLock.isHeld) wakeLock.release()
    }
  }

  /** 取一次，进队列。取不到坐标也记一条（Wi-Fi、电量同样是线索）。 */
  private fun captureOnce(app: Context, gen: Long, caseId: Long) {
    val attemptAt = System.currentTimeMillis()
    val report = LocationCollector(app).capture(LocationReason.LOST, cancelled = { !alive(gen) })
    // 取的过程中被停掉（总部解除了）：这一条不要了。
    if (alive(gen)) LostLocationStore(app).record(caseId, report, attemptAt)
  }

  /**
   * 歇到 [untilElapsedMs]。中途重新联网了就先补传一次再接着歇；换了案件、被停掉、或主后台说不用再定位了，立刻返回。
   */
  private fun waitForNext(app: Context, gen: Long, untilElapsedMs: Long) {
    while (true) {
      var uploadNow = false
      pauseLock.withLock {
        while (alive(gen) && !newCase && !reconnected) {
          val left = untilElapsedMs - SystemClock.elapsedRealtime()
          if (left <= 0) return
          try {
            wakeUp.await(left, TimeUnit.MILLISECONDS)
          } catch (error: InterruptedException) {
            Thread.currentThread().interrupt()
            return
          }
        }
        // 已经被停掉（可能又起了新的循环）：信号是给新循环的，别拿走。
        if (!alive(gen)) return
        uploadNow = reconnected
        reconnected = false
        if (newCase) {
          newCase = false
          return
        }
      }
      if (!AgentStore(app).lostRuntime.tracking) return
      if (uploadNow) {
        try {
          upload(app, api = null)
        } catch (error: RuntimeException) {
          Log.w(TAG, "丢失模式：补传出错", error)
        }
      }
    }
  }

  private fun signal(change: () -> Unit) {
    pauseLock.withLock {
      change()
      wakeUp.signalAll()
    }
  }

  // ---------------------------------------------------------------- 上传

  /**
   * 把队列里的点传上去（最多几批，见 [LostUploader]）。另一个线程正在传就不重复传。
   * @param api 同步线程传自己现成的；定位线程传 null，用到时才建。
   */
  fun upload(context: Context, api: AgentApi?) {
    if (!uploadLock.tryLock()) return
    try {
      val store = AgentStore(context)
      val ended = LostUploader.drain(LostLocationStore(context)) { body ->
        try {
          val client = api ?: AgentApi(store.serverBaseUrl, store.deviceId, store.deviceKey)
          LostSendResult.Answered(client.uploadLostLocations(body))
        } catch (error: ApiException) {
          LostSendResult.Failed(error.status)
        }
      }
      if (ended.isEmpty()) return
      // 主后台说当前案件不用再定位了：只停定位，锁屏和 PIN 不动——解除只认策略里明确的 active=false。
      // 记进本机状态，进程重来也不会又跑起来；要恢复由下一份新取的策略说。
      val before = store.lostRuntime
      val after = store.updateLostRuntime { if (it.caseId in ended) it.copy(trackLocation = false) else it }
      if (before.tracking && !after.tracking) stop()
    } finally {
      uploadLock.unlock()
    }
  }

  /** 「重新联网」时叫醒循环补传：低电量时两次定位隔 10 分钟，等到下一次才传就太晚了。 */
  private class NetworkWatcher(context: Context) {
    private val manager = context.getSystemService(ConnectivityManager::class.java)
    private var online = false

    private val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
        // 信号强弱变化也会走到这里，只认「不能上网 → 能上网」那一下。
        val now = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        if (now && !online) signal { reconnected = true }
        online = now
      }

      override fun onLost(network: Network) {
        online = false
      }
    }

    fun register() {
      try {
        manager.registerDefaultNetworkCallback(callback)
      } catch (error: RuntimeException) {
        // 注册不上（系统回调数到上限等）：等下一次定位时再传。
        Log.w(TAG, "丢失模式：监听网络失败", error)
      }
    }

    fun unregister() {
      try {
        manager.unregisterNetworkCallback(callback)
      } catch (error: RuntimeException) {
        // 没注册上或已经注销过。
      }
    }
  }

  /** 唤醒锁比一个间隔多留这么久：取位置最多 30 秒，再加上传（连接 15 秒、读 60 秒）。 */
  private const val WAKE_LOCK_MARGIN_MS = 3 * 60_000L
}

/**
 * 高频定位的前台服务：通知栏常驻一条「此设备已报失，正在定位」。循环本身在 [LostTracker] 里。
 * 被系统结束后会被重新拉起（START_STICKY）；拉起时已经不该定位了就自己结束。
 */
class LostModeService : Service() {
  override fun onCreate() {
    super.onCreate()
    current = WeakReference(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = try {
    start()
  } finally {
    LostTracker.startSettled()
  }

  private fun start(): Int {
    // 先转前台：startForegroundService 拉起的服务不转前台会被系统判为异常，哪怕马上就要停。
    val failure = FindDeviceNotifications.startLocationForeground(this, FindDeviceNotifications.ID_LOST, FindDeviceNotifications.lost(this))
    if (failure != null) {
      LostTracker.startRejected(failure)
      stopSelf()
      return START_NOT_STICKY
    }
    if (!LostTracker.shouldRun(this)) {
      stopSelf()
      return START_NOT_STICKY
    }
    LostTracker.startLoop(this)
    return START_STICKY
  }

  override fun onDestroy() {
    if (current?.get() === this) current = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  companion object {
    /** 只在主线程读写。 */
    private var current: WeakReference<LostModeService>? = null

    /** 停掉服务（循环已经停了）。主线程调用。停之后又马上被重新打开（循环又跑起来了，或正要起）时不动。 */
    internal fun finishIfRunning() {
      if (LostTracker.loopRunning() || LostTracker.isStartPending()) return
      current?.get()?.let {
        it.stopForeground(STOP_FOREGROUND_REMOVE)
        it.stopSelf()
      }
    }
  }
}
