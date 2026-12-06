package com.hbweb.deviceagent.finddevice

import android.content.Context
import android.os.UserManager
import android.util.Log
import com.hbweb.deviceagent.core.RingEndReason
import com.hbweb.deviceagent.lostmode.LostTracker

/**
 * 查找设备在管家里的几个接入点。权限、定位开关、no_config_location 这些基线在 BaselineApplier 里套，
 * 定位采集在 [LocationCollector]，响铃在 [RingController]，唤醒通道在 [WakeChannel]。
 */
internal object FindDevice {
  /**
   * 一轮同步套完策略之后：按开关确保唤醒通道启动 / 停止；关掉时正在响的也停掉（记 REMOTE_STOP）。
   * @return 问题，随心跳的 policyProblems 上报。
   */
  fun reconcile(context: Context, enabled: Boolean): List<String> {
    if (!enabled) RingController.stop(context, RingEndReason.REMOTE_STOP)
    return listOfNotNull(WakeChannel.ensure(context, enabled))
  }

  /**
   * 管家进程起来时、开机解锁后、管家升级后：上一次响铃被打断的先还原音量，再按缓存的策略恢复唤醒通道，
   * 按本机的丢失状态恢复高频定位。还没解锁时什么都不做（这些服务和响铃页面都不在未解锁时运行）。不联网，出错只记日志，不能让进程起不来。
   */
  fun restore(context: Context) {
    try {
      if (!context.getSystemService(UserManager::class.java).isUserUnlocked) return
      RingController.recover(context)
      WakeChannel.restoreFromCache(context)
      LostTracker.ensure(context)
    } catch (error: RuntimeException) {
      Log.w("DeviceAgent", "查找设备恢复失败", error)
    }
  }
}
