package com.hbweb.deviceagent

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.Process
import android.util.Log
import com.hbweb.deviceagent.core.CrashLoopGuard
import com.hbweb.deviceagent.finddevice.FindDevice
import com.hbweb.deviceagent.kiosk.KioskAlarmReceiver
import com.hbweb.deviceagent.kiosk.KioskController
import com.hbweb.deviceagent.lostmode.LostNotice
import kotlin.system.exitProcess

/**
 * 管家进程的入口。主要做一件事：锁机时的崩溃自救。
 *
 * 桌面页是默认主屏，它起不来系统会反复重启它，平板就废了。所以锁机期间管家进程每次崩溃都记一笔，
 * 进程再起来时（在显示任何界面之前）看最近 5 分钟崩了几次，到 3 次就本机解除锁机。
 * 不锁机时不记、不查，崩溃照旧交给系统，对一期二期的行为没有影响。
 *
 * 另外顺带恢复查找设备：响铃被进程结束打断时还原音量，按缓存的策略重新拉起唤醒通道，在丢失模式中的恢复高频定位（见 FindDevice.restore）。
 */
class AgentApplication : Application() {
  override fun onCreate() {
    super.onCreate()
    registerActivityLifecycleCallbacks(PageCounter)
    val store = AgentStore(this)
    if (store.kioskRuntime.active) {
      val now = System.currentTimeMillis()
      if (CrashLoopGuard.shouldRelease(store.crashHistory, now)) {
        KioskController(this).selfRelease()
        // 解除没成功（还算锁着）时留着记录：再崩几次就交还系统的崩溃处理，见 CrashLoopGuard.allowQuietExit。
        if (!store.kioskRuntime.active) store.crashHistory = emptyList()
      }
    }

    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, error ->
      var quietExit = false
      try {
        val crashed = AgentStore(this)
        if (crashed.kioskRuntime.active) {
          val now = System.currentTimeMillis()
          val history = CrashLoopGuard.record(crashed.crashHistory, now)
          crashed.crashHistory = history
          quietExit = CrashLoopGuard.allowQuietExit(history, now)
        }
      } catch (ignored: Throwable) {
        // 记不下来就交还给系统，不能在这里吞掉。
      }
      if (quietExit) exitQuietly(thread, error)
      previous?.uncaughtException(thread, error)
    }

    // 查找设备：进程（重新）起来时，上一次被打断的响铃先还原音量，再按缓存的策略恢复唤醒通道。未解锁时不做。
    FindDevice.restore(this)
    // 丢失全屏页：进程在锁屏时重新起来（平板重启、管家升级、被系统结束过），补上这一页。没解锁过也补。
    if (store.lostRuntime.active) LostNotice.restore(this)
  }

  /**
   * 锁机期间崩溃不走系统的崩溃处理，自己记日志后直接退出进程。联想实测系统的崩溃处理有两个问题：
   * - 第一次崩溃就弹「已停止运行」（系统设置 show_first_crash_dialog=1），弹窗点掉之前崩溃的进程一直挂着，
   *   管家什么都做不了；点掉之后系统结束被锁的任务，平板落在原来的桌面上，锁定退出。
   * - 一分钟内连崩两次，系统把管家标成「坏进程」，之后闹钟、定时任务都叫不起它（只有人手点开才行），
   *   崩溃自救数不到 3 次，锁机也重新锁不上。
   * 安静退出时系统只当进程没了：桌面页还在前台的话系统马上重新拉起它（清单里 stateNotNeeded），
   * 几秒后的闹钟再兜一次底（见 KioskAlarmReceiver）。代价是这次崩溃不进系统的崩溃记录，只在日志里。
   */
  private fun exitQuietly(thread: Thread, error: Throwable): Nothing {
    try {
      Log.e(TAG, "锁机期间管家崩溃（线程 ${thread.name}），安静退出，稍后自动重新锁上", error)
      KioskAlarmReceiver.scheduleRelock(this)
    } catch (ignored: Throwable) {
      // 排不上闹钟也照样退出：桌面页在前台时系统会重新拉起它，下一轮同步也会补上。
    }
    Process.killProcess(Process.myPid())
    exitProcess(10)
  }

  /** 数着屏幕上有几个管家页面。转屏重建时新旧两个页面会短暂同时在，所以用计数不用开关。 */
  private object PageCounter : ActivityLifecycleCallbacks {
    @Volatile
    var started = 0
      private set

    override fun onActivityStarted(activity: Activity) {
      started++
    }

    override fun onActivityStopped(activity: Activity) {
      started--
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit

    override fun onActivityResumed(activity: Activity) = Unit

    override fun onActivityPaused(activity: Activity) = Unit

    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit

    override fun onActivityDestroyed(activity: Activity) = Unit
  }

  companion object {
    private const val TAG = "DeviceAgent"

    /** 现在有没有管家页面正显示着（锁机桌面页也算）。 */
    val pageShowing: Boolean get() = PageCounter.started > 0
  }
}
