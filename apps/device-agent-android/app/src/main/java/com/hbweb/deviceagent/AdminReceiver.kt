package com.hbweb.deviceagent

import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PersistableBundle
import com.hbweb.deviceagent.battery.BatterySampler
import com.hbweb.deviceagent.core.EnrollmentParams
import com.hbweb.deviceagent.finddevice.FindDevice
import com.hbweb.deviceagent.lostmode.LostNotice
import com.hbweb.deviceagent.sync.PolicySyncJobService

/**
 * 设备管理员入口。组件名 `com.hbweb.deviceagent/.AdminReceiver` 写进开通二维码和
 * `dpm set-device-owner` 命令，类名与包路径都不能改。
 */
class AdminReceiver : DeviceAdminReceiver() {
  override fun onEnabled(context: Context, intent: Intent) {
    PolicySyncJobService.schedulePeriodic(context)
  }

  override fun onProfileProvisioningComplete(context: Context, intent: Intent) {
    rememberProvisioningExtras(context, intent)
    PolicySyncJobService.schedulePeriodic(context)
  }

  companion object {
    fun component(context: Context): ComponentName = ComponentName(context, AdminReceiver::class.java)

    fun isDeviceOwner(context: Context): Boolean =
      context.getSystemService(DevicePolicyManager::class.java).isDeviceOwnerApp(context.packageName)

    /** 把二维码附加参数（开通令牌、门店号）存下来，等登记时用。 */
    internal fun rememberProvisioningExtras(context: Context, intent: Intent) {
      val extras = provisioningExtras(intent) ?: return
      val values = extras.keySet().associateWith { key -> extras.getString(key) }
      val params = EnrollmentParams.from(values) ?: return
      AgentStore(context).rememberEnrollmentParams(params)
    }

    /** 取出二维码附加参数。带类型的取法安卓 13 才有，旧系统用老接口。 */
    internal fun provisioningExtras(intent: Intent): PersistableBundle? {
      val key = DevicePolicyManager.EXTRA_PROVISIONING_ADMIN_EXTRAS_BUNDLE
      return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableExtra(key, PersistableBundle::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableExtra(key)
      }
    }
  }
}

/**
 * 开机、以及管家自己被覆盖升级之后，重新挂上定时同步并立刻同步一次。
 * 开机分两次：还没解锁时系统先发 LOCKED_BOOT_COMPLETED（这一次同步只处理总部指令，见 PolicySync），
 * 解锁之后再发 BOOT_COMPLETED。解锁之后还恢复查找设备的唤醒通道和丢失模式的高频定位（未解锁时都不运行）。
 * 电池采样闹钟同样被重启、升级清掉，三种广播都重排（未解锁时也采样）。
 */
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      Intent.ACTION_LOCKED_BOOT_COMPLETED, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> {
        PolicySyncJobService.schedulePeriodic(context)
        PolicySyncJobService.requestNow(context)
        FindDevice.restore(context)
        if (intent.action == Intent.ACTION_LOCKED_BOOT_COMPLETED) LostNotice.onBootCompleted(context)
        // 重排要读本机文件、碰系统密钥库（判断是否已登记），放到后台线程，不占开机广播的主线程。
        val app = context.applicationContext
        val pending = goAsync()
        BatterySampler.executor.execute {
          try {
            BatterySampler.rescheduleAfterBoot(app)
          } finally {
            pending.finish()
          }
        }
      }
    }
  }
}
