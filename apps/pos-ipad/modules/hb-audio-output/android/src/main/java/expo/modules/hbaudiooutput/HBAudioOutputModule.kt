package expo.modules.hbaudiooutput

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.sharedobjects.SharedRef
import java.lang.ref.WeakReference

private const val LOG_TAG = "HBAudioOutput"

/** 系统在音量档位或静音状态变化时发的广播（AudioManager 里是隐藏常量）。 */
private const val VOLUME_CHANGED_ACTION = "android.media.VOLUME_CHANGED_ACTION"
private const val STREAM_MUTE_CHANGED_ACTION = "android.media.STREAM_MUTE_CHANGED_ACTION"

private const val PREFERENCES_NAME = "hb_audio_output"
private const val SPEAKER_INDEX_KEY = "speaker_music_volume_index"

/**
 * 安卓平板：接着 HDMI 外接屏（顾客屏）时，让收银提示音仍从平板内置喇叭出来，并跟着用户调的音量走。
 *
 * 安卓默认把媒体声音整个路由到 HDMI，顾客屏没喇叭或静音时，收银员听不到按钮音和扫码失败提示。
 * 这里只给 JS 交过来的播放器设「首选输出设备」和播放器增益，不改系统音频模式与系统音量，
 * 顾客屏上广告视频的声音不受影响。
 */
@androidx.annotation.OptIn(UnstableApi::class)
class HBAudioOutputModule : Module() {
  // 以下状态只在主线程读写：expo-audio 的 ExoPlayer 绑定主线程，设备回调和音量广播也在主线程。
  private val players = mutableListOf<WeakReference<ExoPlayer>>()
  private var watchedManager: AudioManager? = null
  private var watchedContext: Context? = null

  /** 外接屏热插拔后重新分配；注册时系统会立即回调一次现有设备。 */
  private val deviceCallback = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) = routeAll()

    override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) = routeAll()
  }

  /** 用户按音量键或拖滑块：只更新增益，不重设输出设备。 */
  private val volumeReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = applyVolumeToAll()
  }

  override fun definition() = ModuleDefinition {
    Name("HBAudioOutput")

    // 参数是 expo-audio 的 AudioPlayer（SharedRef<ExoPlayer>）；不是播放器的共享对象返回 false。
    AsyncFunction("keepOffHdmi") { player: SharedRef<*> ->
      val exoPlayer = player.ref as? ExoPlayer
      val manager = exoPlayer?.let { watchDevices() }
      if (exoPlayer == null || manager == null) {
        Log.w(LOG_TAG, "keepOffHdmi ignored: player=${exoPlayer != null} audioManager=${manager != null}")
        false
      } else {
        remember(exoPlayer)
        val outputs = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        route(exoPlayer, outputs, cueVolume(manager, outputs))
        true
      }
    }.runOnQueue(Queues.MAIN)

    OnDestroy {
      Handler(Looper.getMainLooper()).post { stopWatching() }
    }
  }

  private fun watchDevices(): AudioManager? {
    watchedManager?.let { return it }
    val context = appContext.reactContext?.applicationContext ?: return null
    val manager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return null
    watchedContext = context
    watchedManager = manager
    manager.registerAudioDeviceCallback(deviceCallback, Handler(Looper.getMainLooper()))
    val filter = IntentFilter(VOLUME_CHANGED_ACTION).apply { addAction(STREAM_MUTE_CHANGED_ACTION) }
    // 收到后只是重读一次系统音量，被别的应用伪造也无害；NOT_EXPORTED 在部分系统上收不到系统广播。
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.registerReceiver(volumeReceiver, filter, Context.RECEIVER_EXPORTED)
    } else {
      context.registerReceiver(volumeReceiver, filter)
    }
    return manager
  }

  private fun stopWatching() {
    watchedManager?.unregisterAudioDeviceCallback(deviceCallback)
    try {
      watchedContext?.unregisterReceiver(volumeReceiver)
    } catch (error: IllegalArgumentException) {
      Log.w(LOG_TAG, "volume receiver was not registered", error)
    }
    watchedManager = null
    watchedContext = null
    players.clear()
  }

  private fun remember(player: ExoPlayer) {
    players.removeAll { it.get() == null }
    if (players.none { it.get() === player }) players.add(WeakReference(player))
  }

  private fun livePlayers(): List<ExoPlayer> {
    players.removeAll { it.get() == null }
    return players.mapNotNull { it.get() }
  }

  private fun routeAll() {
    val manager = watchedManager ?: return
    val outputs = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    val volume = cueVolume(manager, outputs)
    livePlayers().forEach { route(it, outputs, volume) }
  }

  private fun applyVolumeToAll() {
    val manager = watchedManager ?: return
    val volume = cueVolume(manager, manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS))
    livePlayers().forEach { player -> guarded("setVolume") { player.volume = volume } }
  }

  /**
   * 没接 HDMI：系统自己按喇叭音量处理，播放器保持 1，顺手记下喇叭现在的档位。
   * 接着 HDMI：当前媒体音量是用户给顾客屏那一路调的档位，换算成喇叭上的增益。
   */
  private fun cueVolume(manager: AudioManager, outputs: Array<AudioDeviceInfo>): Float {
    val types = IntArray(outputs.size) { outputs[it].type }
    val preferences = watchedContext?.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)
    val current = manager.getStreamVolume(AudioManager.STREAM_MUSIC)
    if (preferredOutputIndex(types) == null) {
      if (isSpeakerOnlyOutput(types)) preferences?.edit()?.putInt(SPEAKER_INDEX_KEY, current)?.apply()
      return 1f
    }
    if (manager.isVolumeFixed) return 1f
    val max = manager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
    // 还没记到过喇叭档位（装好后一直接着顾客屏）时按满格算。
    val speakerIndex = preferences?.getInt(SPEAKER_INDEX_KEY, max) ?: max
    return try {
      val raw = FloatArray(max + 1) {
        manager.getStreamVolumeDb(AudioManager.STREAM_MUSIC, it, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
      }
      cueGain(toAmplitudes(raw), current, speakerIndex).also {
        Log.d(LOG_TAG, "hdmi volume user=$current speaker=$speakerIndex gain=$it")
      }
    } catch (error: IllegalArgumentException) {
      Log.w(LOG_TAG, "speaker volume curve unavailable", error)
      1f
    }
  }

  private fun route(player: ExoPlayer, outputs: Array<AudioDeviceInfo>, volume: Float) {
    val preferred = preferredOutputIndex(IntArray(outputs.size) { outputs[it].type })
      ?.let { outputs[it] }
    guarded("route") {
      player.setPreferredAudioDevice(preferred)
      player.volume = volume
      Log.d(LOG_TAG, "routed preferred=${if (preferred == null) "system" else "speaker"}")
    }
  }

  private fun guarded(label: String, block: () -> Unit) {
    try {
      block()
    } catch (error: RuntimeException) {
      // 播放器可能刚被释放；路由或音量失败只影响提示音本身，不能影响收银。
      Log.w(LOG_TAG, "$label failed", error)
    }
  }
}
