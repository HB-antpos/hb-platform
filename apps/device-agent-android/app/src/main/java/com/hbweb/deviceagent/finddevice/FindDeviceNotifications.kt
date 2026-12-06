package com.hbweb.deviceagent.finddevice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import com.hbweb.deviceagent.R

/**
 * 查找设备两个前台服务的通知。两个渠道都不出声（响铃的声音由管家自己放，不靠通知）。
 * 锁机时通知栏多半拉不下来，所以停止响铃的主入口是全屏页上的大按钮，通知上的「停止」只是补充。
 */
internal object FindDeviceNotifications {
  private const val CHANNEL_WAKE = "find_device"
  private const val CHANNEL_RING = "find_device_ring"
  const val ID_WAKE = 1001
  const val ID_RING = 1002

  /** 唤醒通道常驻的那一条：低优先级，只说明「查找设备已开启」。 */
  fun wake(context: Context): Notification {
    ensureChannel(context, CHANNEL_WAKE, R.string.find_wake_channel, NotificationManager.IMPORTANCE_LOW)
    return Notification.Builder(context, CHANNEL_WAKE)
      .setSmallIcon(android.R.drawable.ic_menu_mylocation)
      .setContentTitle(context.getString(R.string.find_wake_notification))
      .setOngoing(true)
      .setShowWhen(false)
      .setCategory(Notification.CATEGORY_SERVICE)
      .build()
  }

  /** 响铃期间那一条，带「停止」按钮。 */
  fun ring(context: Context): Notification {
    ensureChannel(context, CHANNEL_RING, R.string.find_ring_channel, NotificationManager.IMPORTANCE_HIGH)
    val stop = PendingIntent.getService(
      context,
      0,
      Intent(context, RingService::class.java).setAction(RingService.ACTION_STOP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val open = PendingIntent.getActivity(
      context,
      0,
      Intent(context, RingActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    return Notification.Builder(context, CHANNEL_RING)
      .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
      .setContentTitle(context.getString(R.string.find_ring_notification))
      .setContentIntent(open)
      .setOngoing(true)
      .setCategory(Notification.CATEGORY_ALARM)
      .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      .addAction(Notification.Action.Builder(null, context.getString(R.string.find_ring_stop), stop).build())
      .build()
  }

  /**
   * 把服务转成前台服务。安卓 14 起用 systemExempted 类型（设备所有者可用，不受前台服务时长与类型限制）；
   * 更旧的系统不带类型。@return 失败原因；成功为 null。
   */
  fun startForeground(service: Service, id: Int, notification: Notification): String? = try {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      service.startForeground(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED)
    } else {
      service.startForeground(id, notification)
    }
    null
  } catch (error: RuntimeException) {
    // ForegroundServiceStartNotAllowedException、类型不符的 SecurityException 等。
    error.message ?: error.javaClass.simpleName
  }

  private fun ensureChannel(context: Context, id: String, nameRes: Int, importance: Int) {
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(id) != null) return
    manager.createNotificationChannel(
      NotificationChannel(id, context.getString(nameRes), importance).apply {
        setSound(null, null)
        enableVibration(false)
        setShowBadge(false)
      },
    )
  }
}
