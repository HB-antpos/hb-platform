package com.hbweb.deviceagent.finddevice

import android.app.Activity
import android.app.NotificationManager
import android.app.Service
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.core.BeepPattern
import com.hbweb.deviceagent.core.DndState
import com.hbweb.deviceagent.core.FindDeviceCommands
import com.hbweb.deviceagent.core.MediaOutput
import com.hbweb.deviceagent.core.MediaVolume
import com.hbweb.deviceagent.core.RingEndReason
import com.hbweb.deviceagent.core.RingRuntime
import com.hbweb.deviceagent.core.SoundStatus
import java.lang.ref.WeakReference
import java.util.concurrent.Executors

/**
 * 远程响铃：固定 60 秒的蜂鸣 + 亮屏全屏页。
 *
 * - 声音：管家现场合成的蜂鸣（[BeepPattern]），用途设为闹钟，指定从机身扬声器出——门店平板接了 HDMI 客显后
 *   声音默认全走 HDMI（12-03 发现），找平板时声音必须从平板自己发出来。整机静音先取消，闹钟音量调到最大，结束时都还原。
 * - 进程：响铃期间挂一个前台服务（[RingService]），免得被系统当成后台进程结束。
 * - 界面：亮屏弹出 [RingActivity]，锁屏上也能看到；按「找到了，停止」结束。
 *
 * 状态只在本进程里：同步线程（ring / stop_ring 指令）、全屏页、通知按钮、到点定时都调进来，用一把锁串行。
 * 开始和结束的记录落盘（[RingRuntime]），进程在响的时候被结束了，下次进程起来时由 [recover] 还原音量并记成 ERROR。
 */
internal object RingController {
  private const val TAG = "DeviceAgent"
  private val lock = Any()
  private val main = Handler(Looper.getMainLooper())
  /** 到点、按停这类结束动作放到这个线程做：要写盘、要动音频，不放在主线程。 */
  private val worker = Executors.newSingleThreadExecutor()

  private var track: AudioTrack? = null
  private var timeout: Runnable? = null
  /** 全屏页；响铃结束时把它关掉。只在主线程读写。 */
  private var page: WeakReference<Activity>? = null

  @Volatile
  var ringing: Boolean = false
    private set

  /** 到点自动停的时刻（SystemClock.uptimeMillis，与定时回调同一个时钟）；全屏页的倒计时只看它。 */
  @Volatile
  var endsAtUptimeMs: Long = 0L
    private set

  /**
   * 开始响（已经在响就重新计满 60 秒）。在后台线程调用。
   * @return 失败原因（[FindDeviceCommands.AUDIO_ERROR]）；开始响了为 null。
   */
  fun start(context: Context): String? {
    val app = context.applicationContext
    synchronized(lock) {
      val store = AgentStore(app)
      val now = System.currentTimeMillis()
      if (ringing) {
        store.ringRuntime = store.ringRuntime.restarted(now)
        armTimeout(app)
        launchPage(app)
        return null
      }
      // 上一次被进程结束打断、还没还原的，先还原，免得把「已经调到最大的音量」当成原值记下。
      recoverLocked(app, store)

      // 先把声音准备好：准备不出来就直接回失败，不去拉前台服务。
      val audio = app.getSystemService(AudioManager::class.java)
      val newTrack = buildTrack(audio) ?: return FindDeviceCommands.AUDIO_ERROR

      // 先记原值再改：改到一半进程被结束，下次起来照记录还原。
      val dpm = app.getSystemService(DevicePolicyManager::class.java)
      val admin = AdminReceiver.component(app)
      val originalVolume = audio.getStreamVolume(AudioManager.STREAM_ALARM)
      val masterMuted = try {
        dpm.isMasterVolumeMuted(admin)
      } catch (error: SecurityException) {
        false
      }
      store.ringRuntime = store.ringRuntime.started(now, originalVolume, masterMuted)
      if (masterMuted) {
        try {
          dpm.setMasterVolumeMuted(admin, false)
        } catch (error: SecurityException) {
          // 不是设备所有者时设不了；照样响，只是可能没声音。
        }
      }
      try {
        audio.setStreamVolume(AudioManager.STREAM_ALARM, audio.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0)
      } catch (error: SecurityException) {
        // 勿扰模式下个别机型不让改音量：照样响。勿扰状态随心跳上报。
      }

      try {
        newTrack.play()
      } catch (error: IllegalStateException) {
        newTrack.release()
        restoreVolume(app, store.ringRuntime)
        store.ringRuntime = store.ringRuntime.ended(System.currentTimeMillis(), RingEndReason.ERROR)
        return FindDeviceCommands.AUDIO_ERROR
      }
      track = newTrack
      ringing = true

      // 前台服务拉不起来也照样响：声音才是目的，进程这 60 秒里多半还被唤醒通道的前台服务护着。
      try {
        app.startForegroundService(Intent(app, RingService::class.java))
      } catch (error: RuntimeException) {
        Log.w(TAG, "响铃的前台服务没拉起来", error)
      }
      armTimeout(app)
      launchPage(app)
      return null
    }
  }

  /** 停止响铃。@return 刚才是否在响。 */
  fun stop(context: Context, reason: RingEndReason): Boolean {
    val app = context.applicationContext
    synchronized(lock) {
      if (!ringing) return false
      finishLocked(app, reason)
      return true
    }
  }

  /** 在别的线程停（主线程上的按钮、通知、到点定时用）。 */
  fun stopAsync(context: Context, reason: RingEndReason) {
    val app = context.applicationContext
    worker.execute { stop(app, reason) }
  }

  /**
   * 进程起来时、发心跳前调用：本进程没在响、落盘记录却还开着（或还有没还原的音量），
   * 说明上一次响铃被进程结束打断了——还原音量与静音，把那次记成 ERROR。
   */
  fun recover(context: Context) {
    val app = context.applicationContext
    synchronized(lock) {
      if (!ringing) recoverLocked(app, AgentStore(app))
    }
  }

  /** 心跳里的 `sound` 一节。 */
  fun soundStatus(context: Context): SoundStatus {
    recover(context)
    val filter = try {
      context.getSystemService(NotificationManager::class.java).currentInterruptionFilter
    } catch (error: RuntimeException) {
      NotificationManager.INTERRUPTION_FILTER_UNKNOWN
    }
    return SoundStatus(
      DndState.fromInterruptionFilter(filter),
      ringing,
      AgentStore(context).ringRuntime.last,
      mediaVolume(context),
    )
  }

  /** 媒体音量现状，只读不改。读不到就不报，不能影响心跳。 */
  private fun mediaVolume(context: Context): MediaVolume? = try {
    val audio = context.getSystemService(AudioManager::class.java)
    MediaVolume(
      volume = audio.getStreamVolume(AudioManager.STREAM_MUSIC),
      maxVolume = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC),
      muted = audio.isStreamMute(AudioManager.STREAM_MUSIC),
      masterMuted = try {
        context.getSystemService(DevicePolicyManager::class.java).isMasterVolumeMuted(AdminReceiver.component(context))
      } catch (error: SecurityException) {
        null
      },
      outputs = mediaOutputs(audio),
    )
  } catch (error: RuntimeException) {
    Log.w(TAG, "媒体音量读不到", error)
    null
  }

  /** 媒体声音现在从哪里出。安卓 13 起才有公开接口，更早的返回 null。 */
  private fun mediaOutputs(audio: AudioManager): List<MediaOutput>? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return null
    val media = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()
    return audio.getAudioDevicesForAttributes(media).map { MediaOutput.fromDeviceType(it.type) }.distinct()
  }

  /** 全屏页挂上 / 摘下。主线程调用。 */
  fun attach(activity: Activity) {
    page = WeakReference(activity)
  }

  fun detach(activity: Activity) {
    if (page?.get() === activity) page = null
  }

  // ---------------------------------------------------------------- 内部（调用方持锁）

  private fun recoverLocked(app: Context, store: AgentStore) {
    val runtime = store.ringRuntime
    if (!runtime.needsRestore && runtime.last?.open != true) return
    restoreVolume(app, runtime)
    store.ringRuntime = runtime.interrupted(System.currentTimeMillis())
  }

  private fun finishLocked(app: Context, reason: RingEndReason) {
    timeout?.let(main::removeCallbacks)
    timeout = null
    track?.let { current ->
      try {
        current.stop()
      } catch (error: IllegalStateException) {
        // 已经停了。
      }
      current.release()
    }
    track = null
    ringing = false
    val store = AgentStore(app)
    restoreVolume(app, store.ringRuntime)
    store.ringRuntime = store.ringRuntime.ended(System.currentTimeMillis(), reason)
    main.post {
      // 刚结束又马上开始响了（总部紧接着又下了一次响铃）：服务和页面都留着。
      if (ringing) return@post
      RingService.finishIfRunning()
      // 关掉全屏页，下面的收银 App（或锁机桌面页）回到前台。
      page?.get()?.finishAndRemoveTask()
      page = null
    }
  }

  /** 把闹钟音量和整机静音还原成响之前的样子。只还原记录里有的。 */
  private fun restoreVolume(app: Context, runtime: RingRuntime) {
    if (runtime.alarmVolumeToRestore >= 0) {
      try {
        app.getSystemService(AudioManager::class.java)
          .setStreamVolume(AudioManager.STREAM_ALARM, runtime.alarmVolumeToRestore, 0)
      } catch (error: SecurityException) {
        // 勿扰模式下改不了，留着最大音量也无害。
      }
    }
    if (runtime.masterMutedToRestore) {
      try {
        app.getSystemService(DevicePolicyManager::class.java).setMasterVolumeMuted(AdminReceiver.component(app), true)
      } catch (error: SecurityException) {
        // 不再是设备所有者，改不了。
      }
    }
  }

  private fun armTimeout(app: Context) {
    timeout?.let(main::removeCallbacks)
    val runnable = Runnable { stopAsync(app, RingEndReason.TIMEOUT) }
    timeout = runnable
    endsAtUptimeMs = SystemClock.uptimeMillis() + RingRuntime.RING_DURATION_MS
    main.postAtTime(runnable, endsAtUptimeMs)
  }

  /** 亮屏弹出全屏页。设备所有者不受「后台不能弹界面」的限制；弹不出来不算失败（声音照响）。 */
  private fun launchPage(app: Context) {
    try {
      app.startActivity(Intent(app, RingActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (error: RuntimeException) {
      Log.w(TAG, "响铃全屏页没弹出来", error)
    }
  }

  /** 一段 1 秒的蜂鸣，静态缓冲无限循环；指定机身扬声器。准备失败返回 null。 */
  private fun buildTrack(audio: AudioManager): AudioTrack? {
    val pcm = BeepPattern.pcm16()
    val created = try {
      AudioTrack.Builder()
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build(),
        )
        .setAudioFormat(
          AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(BeepPattern.SAMPLE_RATE)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .build(),
        )
        .setTransferMode(AudioTrack.MODE_STATIC)
        .setBufferSizeInBytes(pcm.size * 2)
        .build()
    } catch (error: RuntimeException) {
      Log.w(TAG, "响铃音轨建不起来", error)
      return null
    }
    val ready = created.write(pcm, 0, pcm.size) == pcm.size &&
      created.state == AudioTrack.STATE_INITIALIZED &&
      created.setLoopPoints(0, pcm.size, -1) == AudioTrack.SUCCESS
    if (!ready) {
      created.release()
      return null
    }
    // 接着 HDMI 客显时声音默认走 HDMI：指定机身扬声器。找不到扬声器（极少见）就按系统默认路由。
    audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
      .firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
      ?.let { created.setPreferredDevice(it) }
    return created
  }
}

/**
 * 响铃期间的前台服务：只是让进程在这 60 秒里不被当成后台进程结束，声音本身由 [RingController] 管。
 * 通知上有「停止」按钮（[ACTION_STOP]）。
 */
class RingService : Service() {
  override fun onCreate() {
    super.onCreate()
    current = WeakReference(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      RingController.stopAsync(this, RingEndReason.LOCAL_STOP)
      if (!RingController.ringing) stopSelf()
      return START_NOT_STICKY
    }
    // startForegroundService 拉起的服务必须先转前台，哪怕马上就要停（响铃可能在服务起来之前就结束了）。
    val failure = FindDeviceNotifications.startForeground(this, FindDeviceNotifications.ID_RING, FindDeviceNotifications.ring(this))
    if (failure != null || !RingController.ringing) stopSelf()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    if (current?.get() === this) current = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  companion object {
    const val ACTION_STOP = "com.hbweb.deviceagent.finddevice.STOP_RING"

    /** 只在主线程读写。 */
    private var current: WeakReference<RingService>? = null

    /** 响铃结束：服务在跑就收掉前台通知并结束。主线程调用。刚结束又马上开始响了时不动。 */
    internal fun finishIfRunning() {
      if (RingController.ringing) return
      current?.get()?.let {
        it.stopForeground(STOP_FOREGROUND_REMOVE)
        it.stopSelf()
      }
    }
  }
}
