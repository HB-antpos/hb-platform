package com.hbweb.deviceagent.finddevice

import android.Manifest
import android.app.Service
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.os.UserManager
import android.util.Log
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.core.CameraPermissionState
import com.hbweb.deviceagent.core.CameraStatus
import com.hbweb.deviceagent.core.CommandOutcome
import com.hbweb.deviceagent.core.FindDevicePolicy
import com.hbweb.deviceagent.core.LensAvailability
import com.hbweb.deviceagent.core.LensResult
import com.hbweb.deviceagent.core.LensStatus
import com.hbweb.deviceagent.core.PhotoCaptureRecord
import com.hbweb.deviceagent.core.PhotoCommands
import com.hbweb.deviceagent.core.PhotoLens
import com.hbweb.deviceagent.core.PhotoNoticeVariant
import com.hbweb.deviceagent.core.PhotoRoute
import com.hbweb.deviceagent.core.PhotoRules
import com.hbweb.deviceagent.core.PhotoSizing
import com.hbweb.deviceagent.core.PhotoTiming
import com.hbweb.deviceagent.core.PhotoUpload
import com.hbweb.deviceagent.core.PhotoUploadVerdict
import com.hbweb.deviceagent.core.QueuedPhoto
import com.hbweb.deviceagent.net.AgentApi
import com.hbweb.deviceagent.net.ApiException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * 远程拍照（查找设备 · 第 1 期）在管家里的入口：执行 `photo` 指令、拍完提示、心跳 `camera` 一节、上传本机队列。
 *
 * 一条 `photo` 指令在同步线程里同步执行（方案「为什么拍照在同步线程里同步做」）：
 * 1. 前置检查（策略开 → 已解锁 → CAMERA 已授 → 相机没被策略停用 → 至少一只镜头），不过直接 FAILED，不起服务；
 * 2. 起拍照的宿主：主路线是只带 camera 类型的前台服务 [PhotoService]，备用路线是全屏页 [PhotoActivity]（[PhotoRoute]）；
 * 3. 宿主处在能用相机的状态后，在单独的线程里先前摄后后摄各拍一张（[CameraShooter]），拍到的进本机队列；
 * 4. 同步线程阻塞等结果（带总超时），记本机「最近一次拍照」，按策略弹拍完提示，返回指令结果。
 *
 * **不在开机广播里起相机服务**（安卓 15 起 BOOT_COMPLETED 接收器不能起 camera 类型前台服务）：
 * 拍照服务只在收到指令时启动，FindDevice.restore 等开机 / 升级恢复流程里不碰它。
 */
internal object PhotoCapture {
  private const val TAG = "DeviceAgent"
  const val EXTRA_COMMAND_ID = "com.hbweb.deviceagent.finddevice.PHOTO_COMMAND_ID"

  private val lock = Any()
  /** 最近一次拍照。同一时刻最多一次；同步线程等超时放弃之后，它可能还在拍（这时新指令回 BUSY）。 */
  private var current: PhotoJob? = null

  /**
   * 执行一条 `photo` 指令。在同步线程里调用，最多阻塞约 35 秒（宿主起来 10 秒 + 拍照 20 秒 + 余量）。
   * @return 指令结果（约定第 2 节）。
   */
  fun execute(context: Context, commandId: Long, policy: FindDevicePolicy, unlocked: Boolean): Pair<CommandOutcome, String> {
    val app = context.applicationContext
    val rejected = PhotoCommands.precheck(
      enabled = policy.photoEnabled,
      unlocked = unlocked,
      permissionGranted = { PhotoFacts.cameraGranted(app) },
      cameraDisabled = { PhotoFacts.cameraDisabledByPolicy(app) },
      lenses = { PhotoFacts.lenses(app) },
    )
    if (rejected != null) return CommandOutcome.FAILED to rejected

    val job = PhotoJob(commandId, System.currentTimeMillis())
    synchronized(lock) {
      if (current?.over == false) return CommandOutcome.FAILED to PhotoCommands.BUSY
      current = job
    }
    val launchFailure = launchHost(app, commandId)
    if (launchFailure != null) {
      Log.w(TAG, "远程拍照的宿主起不来：$launchFailure")
      job.abandon()
      return CommandOutcome.FAILED to PhotoCommands.FGS_NOT_ALLOWED
    }

    val (front, back) = job.await() ?: return CommandOutcome.FAILED to PhotoCommands.FGS_NOT_ALLOWED
    // 真正开始拍过才记「最近一次拍照」（状态页、心跳 camera.lastCapture）。只记时刻与结果，不记发起人。
    AgentStore(app).photoLastCapture = PhotoCaptureRecord(commandId, job.startedAtMs, front.status, back.status)
    // 拍板第 1 条：拍完立刻亮屏弹 10 秒提示（策略 noticeAfterCapture，默认开）；一张都没拍到不弹。
    PhotoNoticeVariant.toShow(policy.photo.noticeAfterCapture, front.status, back.status)?.let { PhotoNoticeActivity.show(app, it, job.startedAtMs) }
    return PhotoCommands.outcome(front, back)
  }

  /** 宿主（服务 / 全屏页）按指令编号找到这次拍照；对不上（早就结束、或进程重来过）为 null。 */
  fun jobFor(commandId: Long): PhotoJob? = synchronized(lock) { current?.takeIf { it.commandId == commandId } }

  /**
   * 每轮同步（已解锁时）套完策略后调：拍照关着就删掉本机所有未传的照片（方案「关掉拍照子开关时」第 3 条）。
   * CAMERA 固定为拒绝、撤销 DISALLOW_CAMERA_TOGGLE 在 BaselineApplier 里做。
   */
  fun reconcile(context: Context, photoEnabled: Boolean) {
    if (!photoEnabled) PhotoQueueStore(context).clear()
  }

  /** 心跳里的 `camera` 一节（约定第 4 节）。只在已解锁、查找设备与拍照都开着时调。 */
  fun cameraStatus(context: Context): CameraStatus {
    val app = context.applicationContext
    return CameraStatus(
      permission = CameraPermissionState.of(PhotoFacts.cameraGranted(app), PhotoFacts.adminCanGrantSensors(app)),
      lenses = PhotoFacts.lenses(app),
      disabledByPolicy = PhotoFacts.cameraDisabledByPolicy(app),
      toggleLocked = PhotoFacts.toggleLocked(app),
      pendingUploads = PhotoQueueStore(app).count(),
      lastCapture = AgentStore(app).photoLastCapture,
    )
  }

  /**
   * 每轮同步（已解锁时）发完心跳之后，把本机队列里的照片传上去（约定第 3 节）：先放弃入队满 24 小时的，再按入队先后逐张传。
   * 2xx 删；网络错 / 401 / 408 / 429 / 5xx 留着并结束这一轮（下一轮同步再试）；其它 4xx 永久失败，删掉不再试。
   * 在同步线程里调用（持同步锁）。
   */
  fun uploadPending(context: Context, api: AgentApi) {
    val queue = PhotoQueueStore(context)
    val expired = queue.dropExpired(System.currentTimeMillis())
    if (expired > 0) Log.w(TAG, "远程拍照：$expired 张照片 24 小时内没传上去，已放弃删除")
    for (photo in queue.load().uploadOrder()) {
      val bytes = queue.read(photo)
      if (bytes == null || bytes.isEmpty() || bytes.size > PhotoSizing.MAX_UPLOAD_BYTES) {
        // 文件没了或超了上限（拍照时已保证不会）：传不了，出队。
        queue.remove(photo)
        continue
      }
      when (upload(api, photo, bytes)) {
        PhotoUploadVerdict.DONE -> queue.remove(photo)
        PhotoUploadVerdict.DROP -> {
          Log.w(TAG, "远程拍照：主后台拒收 ${photo.fileName}，不再重试")
          queue.remove(photo)
        }
        // 连不上、限流、服务端出错：后面的多半也一样，这一轮到此为止。
        PhotoUploadVerdict.RETRY -> return
      }
    }
  }

  private fun upload(api: AgentApi, photo: QueuedPhoto, bytes: ByteArray): PhotoUploadVerdict = try {
    api.uploadPhoto(PhotoUpload.path(photo.commandId, photo.lens), bytes, photo.capturedAtMs, photo.dark)
    PhotoUploadVerdict.DONE
  } catch (error: ApiException) {
    PhotoUpload.classify(error.status)
  }

  /** 起拍照的宿主。@return 起不来的原因；起来了（或至少系统接受了请求）为 null。 */
  private fun launchHost(app: Context, commandId: Long): String? = try {
    if (PhotoRoute.USE_ACTIVITY_ROUTE) {
      app.startActivity(
        Intent(app, PhotoActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          .putExtra(EXTRA_COMMAND_ID, commandId),
      )
    } else {
      // 设备所有者在「后台启动前台服务」与「使用中权限」两份豁免名单里（方案「系统能不能做」第 4 行，要真机定论）。
      app.startForegroundService(Intent(app, PhotoService::class.java).putExtra(EXTRA_COMMAND_ID, commandId))
    }
    null
  } catch (error: RuntimeException) {
    // ForegroundServiceStartNotAllowedException（IllegalStateException 的子类）、SecurityException 等。
    "${error.javaClass.simpleName}: ${error.message.orEmpty()}"
  }
}

/**
 * 一次拍照：同步线程在 [await] 里等，宿主在 [hostStarted] / [hostFailed] 里报到，拍照线程填结果。
 * 同步线程不等了（超时、宿主失败）之后拍到的照片不再入队，免得指令已经按失败报了、照片又冒出来。
 */
internal class PhotoJob(val commandId: Long, val startedAtMs: Long) {
  private val hostReady = CountDownLatch(1)
  private val done = CountDownLatch(1)
  private val captureStarted = AtomicBoolean(false)
  /** 同步线程已经不再等这次拍照了。 */
  private val abandoned = AtomicBoolean(false)
  @Volatile private var hostFailed = false
  private val results = ConcurrentHashMap<PhotoLens, LensResult>()

  /** 这次拍照已经彻底结束：拍照线程跑完了；或者还没开始拍、同步线程就已经放弃了。 */
  val over: Boolean
    get() = if (captureStarted.get()) done.count == 0L else abandoned.get()

  /**
   * 宿主已经处在能用相机的状态（服务转了前台 / 全屏页到了最上层）：在单独的线程里开始拍。
   * 只有第一次调用有效。拍完（或出错）后调 [onFinished]，宿主借此收起自己。
   * @return 这一次调用开始了拍照；同步线程已经放弃、或者已经开始过了为 false。
   */
  fun hostStarted(context: Context, onFinished: () -> Unit): Boolean {
    if (abandoned.get() || !captureStarted.compareAndSet(false, true)) return false
    hostReady.countDown()
    val app = context.applicationContext
    thread(name = "find-device-photo", isDaemon = true) {
      try {
        capture(app)
      } catch (error: RuntimeException) {
        Log.w(TAG, "远程拍照出错", error)
      } finally {
        done.countDown()
        onFinished()
      }
    }
    return true
  }

  /** 宿主起来了但转不了前台（主路线）：同步线程马上回 FGS_NOT_ALLOWED。 */
  fun hostFailed() {
    hostFailed = true
    hostReady.countDown()
  }

  /** 宿主根本没起来：不再等。 */
  fun abandon() {
    abandoned.set(true)
  }

  /**
   * 同步线程调用：等宿主报到（最多 10 秒），再等两只镜头拍完（最多 25 秒）。
   * @return 前后两只镜头的结果（没等到的记 TIMEOUT）；宿主没起来或转不了前台为 null（FGS_NOT_ALLOWED）。
   */
  fun await(): Pair<LensResult, LensResult>? {
    try {
      if (!hostReady.await(PhotoTiming.HOST_START_TIMEOUT_MS, TimeUnit.MILLISECONDS) || hostFailed) return null
      done.await(PhotoTiming.CAPTURE_WAIT_MS, TimeUnit.MILLISECONDS)
    } catch (error: InterruptedException) {
      Thread.currentThread().interrupt()
    } finally {
      abandoned.set(true)
    }
    val timeout = LensResult(LensStatus.TIMEOUT)
    return (results[PhotoLens.FRONT] ?: timeout) to (results[PhotoLens.BACK] ?: timeout)
  }

  /** 先前摄后后摄；单只封顶 8 秒，两只合计封顶 20 秒（PhotoTiming）。 */
  private fun capture(app: Context) {
    val shooter = CameraShooter(app)
    val queue = PhotoQueueStore(app)
    val start = SystemClock.elapsedRealtime()
    for (lens in PhotoLens.ORDER) {
      if (abandoned.get()) {
        results[lens] = LensResult(LensStatus.TIMEOUT)
        continue
      }
      val shot = shooter.capture(lens, PhotoTiming.lensBudgetMs(SystemClock.elapsedRealtime() - start))
      results[lens] = settle(lens, shot, queue)
    }
  }

  /** 拍到的压到能上传的大小并入队；压不下来按 CAMERA_ERROR。 */
  private fun settle(lens: PhotoLens, shot: CameraShooter.Shot, queue: PhotoQueueStore): LensResult {
    val jpeg = shot.jpeg
    val size = shot.size
    if (shot.status != LensStatus.OK || jpeg == null || size == null) {
      return LensResult(if (shot.status == LensStatus.OK) LensStatus.CAMERA_ERROR else shot.status)
    }
    val fitted = PhotoJpeg.fit(jpeg, size) ?: return LensResult(LensStatus.CAMERA_ERROR)
    if (!abandoned.get()) {
      val queued = queue.enqueue(QueuedPhoto(commandId, lens, shot.capturedAtMs, shot.dark, System.currentTimeMillis()), fitted)
      // 存不进本机队列（磁盘满 / 写失败）这张就永远传不上去：按 CAMERA_ERROR 报，
      // 免得主后台把它算成「拍到了、待上传」一直等，也不对员工弹「拍了这只镜头」的提示。
      if (!queued) return LensResult(LensStatus.CAMERA_ERROR)
    }
    return LensResult(LensStatus.OK, shot.dark)
  }

  private companion object {
    const val TAG = "DeviceAgent"
  }
}

/** 远程拍照要读的几项系统事实。读不到时取对拍照最保守、又不误伤的值。 */
internal object PhotoFacts {
  fun cameraGranted(context: Context): Boolean =
    context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

  /** 有管理员停用了相机（`getCameraDisabled(null)` 查所有管理员）。读不到按没停用：真停用了开相机时会报错。 */
  fun cameraDisabledByPolicy(context: Context): Boolean = try {
    context.getSystemService(DevicePolicyManager::class.java).getCameraDisabled(null)
  } catch (error: RuntimeException) {
    false
  }

  /** 开通时有没有允许管理员代授传感器权限（安卓 12 起）；读不到为 null。 */
  fun adminCanGrantSensors(context: Context): Boolean? = try {
    context.getSystemService(DevicePolicyManager::class.java).canAdminGrantSensorsPermissions()
  } catch (error: RuntimeException) {
    null
  }

  /** 「相机访问」开关已经被锁住（DISALLOW_CAMERA_TOGGLE 已加上，不论是谁加的）。 */
  fun toggleLocked(context: Context): Boolean = try {
    context.getSystemService(UserManager::class.java).hasUserRestriction(PhotoRules.CAMERA_TOGGLE_RESTRICTION)
  } catch (error: RuntimeException) {
    false
  }

  fun lenses(context: Context): LensAvailability = CameraShooter.lenses(context)
}

/**
 * 主路线的宿主：只带 camera 类型的前台服务，没有界面，通知「HB 设备管家：查找设备正在拍照」（静音、低优先级）。
 * 转前台成功后才开始拍（进程这时有了相机访问权），拍完立刻收起。被系统结束后不重启（START_NOT_STICKY）。
 */
class PhotoService : Service() {
  private val main = Handler(Looper.getMainLooper())

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // startForegroundService 拉起的服务必须先转前台，哪怕马上就要停。
    val failure = FindDeviceNotifications.startCameraForeground(this, FindDeviceNotifications.ID_PHOTO, FindDeviceNotifications.photo(this))
    val job = PhotoCapture.jobFor(intent?.getLongExtra(PhotoCapture.EXTRA_COMMAND_ID, -1) ?: -1)
    if (failure != null) {
      Log.w(TAG, "拍照的前台服务转前台失败：$failure")
      job?.hostFailed()
      stopSelf(startId)
      return START_NOT_STICKY
    }
    val started = job != null && job.hostStarted(this) { main.post { finish(startId) } }
    if (!started) finish(startId)
    return START_NOT_STICKY
  }

  private fun finish(startId: Int) {
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf(startId)
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private companion object {
    const val TAG = "DeviceAgent"
  }
}
