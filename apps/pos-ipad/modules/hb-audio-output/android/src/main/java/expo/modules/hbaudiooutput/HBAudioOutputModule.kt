package expo.modules.hbaudiooutput

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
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

/**
 * 安卓平板：接着 HDMI 外接屏（顾客屏）时，让收银提示音仍从平板内置喇叭出来。
 *
 * 安卓默认把媒体声音整个路由到 HDMI，顾客屏没喇叭或静音时，收银员听不到按钮音和扫码失败提示。
 * 这里只给 JS 交过来的播放器设「首选输出设备」，不改系统音频模式，顾客屏上广告视频的声音不受影响。
 */
@androidx.annotation.OptIn(UnstableApi::class)
class HBAudioOutputModule : Module() {
  // 以下状态只在主线程读写：expo-audio 的 ExoPlayer 绑定主线程，设备回调也投到主线程。
  private val players = mutableListOf<WeakReference<ExoPlayer>>()
  private var watchedManager: AudioManager? = null

  /** 外接屏热插拔后重新分配；注册时系统会立即回调一次现有设备。 */
  private val deviceCallback = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) = routeAll()

    override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) = routeAll()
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
        route(exoPlayer, manager)
        true
      }
    }.runOnQueue(Queues.MAIN)

    OnDestroy {
      Handler(Looper.getMainLooper()).post { stopWatching() }
    }
  }

  private fun watchDevices(): AudioManager? {
    watchedManager?.let { return it }
    val manager = appContext.reactContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
      ?: return null
    manager.registerAudioDeviceCallback(deviceCallback, Handler(Looper.getMainLooper()))
    watchedManager = manager
    return manager
  }

  private fun stopWatching() {
    watchedManager?.unregisterAudioDeviceCallback(deviceCallback)
    watchedManager = null
    players.clear()
  }

  private fun remember(player: ExoPlayer) {
    players.removeAll { it.get() == null }
    if (players.none { it.get() === player }) players.add(WeakReference(player))
  }

  private fun routeAll() {
    val manager = watchedManager ?: return
    players.removeAll { it.get() == null }
    players.forEach { reference -> reference.get()?.let { route(it, manager) } }
  }

  private fun route(player: ExoPlayer, manager: AudioManager) {
    val outputs = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    val preferred = preferredOutputIndex(IntArray(outputs.size) { outputs[it].type })
      ?.let { outputs[it] }
    try {
      player.setPreferredAudioDevice(preferred)
      Log.d(LOG_TAG, "routed preferred=${if (preferred == null) "system" else "speaker"}")
    } catch (error: RuntimeException) {
      // 播放器可能刚被释放；路由失败只影响出声位置，不能影响收银。
      Log.w(LOG_TAG, "setPreferredAudioDevice failed", error)
    }
  }
}
