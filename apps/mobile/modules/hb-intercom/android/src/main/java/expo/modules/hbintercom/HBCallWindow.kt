package expo.modules.hbintercom

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.view.WindowManager
import java.lang.ref.WeakReference

/**
 * 通话时 App 主窗口的样子：锁着屏也能显示、视频时不息屏、语音贴着耳朵时黑屏。
 * 锁屏上能看到的只有通话页：JS 在通话时用它盖住整个屏幕，没解锁就不给缩小；挂断后马上收回，回到锁屏。
 */
object HBCallWindow {
  private var activity = WeakReference<Activity>(null)
  private var proximity: PowerManager.WakeLock? = null

  /** MainActivity 建好时调一次。 */
  @JvmStatic
  fun attach(activity: Activity) {
    this.activity = WeakReference(activity)
    apply(HBCallCenter.call?.takeIf { it.phase == HBCallCenter.Phase.Active })
  }

  internal fun apply(call: HBCallCenter.Call?) {
    activity.get()?.let { window ->
      showWhenLocked(window, call != null)
      keepScreenOn(call?.kind == "video")
    }
    if (call == null) setNearEar(false)
  }

  /** 打到一半开关摄像头也会变，所以由 JS 来说。 */
  fun keepScreenOn(on: Boolean) {
    val window = activity.get()?.window ?: return
    if (on) {
      window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    } else {
      window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }

  /** 用听筒时贴着耳朵自动黑屏，免得脸碰到按钮。没有距离感应器的设备没有这个锁。 */
  fun setNearEar(on: Boolean) {
    val lock = proximity ?: run {
      val power = activity.get()?.getSystemService(PowerManager::class.java) ?: return
      if (!power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return
      power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "hb:call").apply { setReferenceCounted(false) }
        .also { proximity = it }
    }
    // 最长 60 分钟的通话，多留一点；不给时限的话万一漏了释放会一直占着。
    if (on) lock.acquire(65 * 60_000L) else if (lock.isHeld) lock.release()
  }

  internal fun showWhenLocked(activity: Activity, show: Boolean) {
    if (Build.VERSION.SDK_INT >= 27) {
      activity.setShowWhenLocked(show)
      activity.setTurnScreenOn(show)
    } else {
      @Suppress("DEPRECATION")
      val flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
      if (show) activity.window.addFlags(flags) else activity.window.clearFlags(flags)
    }
  }

  fun isLocked(context: Context): Boolean =
    context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true

  /** 请用户解锁。锁屏上想离开通话页时用。 */
  fun requestUnlock() {
    val activity = activity.get() ?: return
    if (Build.VERSION.SDK_INT >= 26) {
      activity.getSystemService(KeyguardManager::class.java)?.requestDismissKeyguard(activity, null)
    }
  }

  internal fun open(context: Context) {
    val intent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    runCatching { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
  }
}
