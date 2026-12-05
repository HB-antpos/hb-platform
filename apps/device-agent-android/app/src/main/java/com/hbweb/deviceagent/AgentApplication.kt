package com.hbweb.deviceagent

import android.app.Application
import com.hbweb.deviceagent.core.CrashLoopGuard
import com.hbweb.deviceagent.kiosk.KioskController

/**
 * 管家进程的入口。只做一件事：锁机时的崩溃自救。
 *
 * 桌面页是默认主屏，它起不来系统会反复重启它，平板就废了。所以锁机期间管家进程每次崩溃都记一笔，
 * 进程再起来时（在显示任何界面之前）看最近 5 分钟崩了几次，到 3 次就本机解除锁机。
 * 不锁机时不记、不查，对一期二期的行为没有影响。
 */
class AgentApplication : Application() {
  override fun onCreate() {
    super.onCreate()
    val store = AgentStore(this)
    if (store.kioskRuntime.active) {
      val now = System.currentTimeMillis()
      if (CrashLoopGuard.shouldRelease(store.crashHistory, now)) {
        KioskController(this).selfRelease()
        store.crashHistory = emptyList()
      }
    }

    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, error ->
      try {
        val crashed = AgentStore(this)
        if (crashed.kioskRuntime.active) {
          crashed.crashHistory = CrashLoopGuard.record(crashed.crashHistory, System.currentTimeMillis())
        }
      } catch (ignored: Throwable) {
        // 记不下来也要把崩溃交还给系统，不能在这里吞掉。
      }
      previous?.uncaughtException(thread, error)
    }
  }
}
