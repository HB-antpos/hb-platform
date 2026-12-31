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
import com.hbweb.deviceagent.ui.Palette

/**
 * 查找设备四个前台服务（唤醒通道、响铃、远程拍照、丢失模式的高频定位）的通知。渠道都不出声（响铃的声音由管家自己放，不靠通知）。
 * 锁机时通知栏多半拉不下来，所以停止响铃的主入口是全屏页上的大按钮，通知上的「停止」只是补充。
 */
internal object FindDeviceNotifications {
  private const val CHANNEL_WAKE = "find_device"
  private const val CHANNEL_RING = "find_device_ring"
  private const val CHANNEL_PHOTO = "find_device_photo"
  private const val CHANNEL_LOST = "lost_mode"
  const val ID_WAKE = 1001
  const val ID_RING = 1002
  const val ID_PHOTO = 1003
  const val ID_LOST = 1004

  /** 唤醒通道常驻的那一条：低优先级，只说明「查找设备已开启」。 */
  fun wake(context: Context): Notification {
    ensureChannel(context, CHANNEL_WAKE, R.string.find_wake_channel, NotificationManager.IMPORTANCE_LOW)
    return Notification.Builder(context, CHANNEL_WAKE)
      .setSmallIcon(R.drawable.ic_stat_agent)
      .setColor(Palette.INK)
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
      .setSmallIcon(R.drawable.ic_stat_agent)
      .setColor(Palette.INK)
      .setContentTitle(context.getString(R.string.find_ring_notification))
      .setContentIntent(open)
      .setOngoing(true)
      .setCategory(Notification.CATEGORY_ALARM)
      .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      .addAction(Notification.Action.Builder(null, context.getString(R.string.find_ring_stop), stop).build())
      .build()
  }

  /** 远程拍照期间那一条：静音、低优先级，只说明「查找设备正在拍照」，没有按钮。 */
  fun photo(context: Context): Notification {
    ensureChannel(context, CHANNEL_PHOTO, R.string.find_photo_channel, NotificationManager.IMPORTANCE_LOW)
    return Notification.Builder(context, CHANNEL_PHOTO)
      .setSmallIcon(R.drawable.ic_stat_agent)
      .setColor(Palette.INK)
      .setContentTitle(context.getString(R.string.find_photo_notification))
      .setOngoing(true)
      .setShowWhen(false)
      .setCategory(Notification.CATEGORY_SERVICE)
      // 拍照总共十几秒：不让系统把通知推迟显示，拍的时候通知栏里就看得到。
      .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  /** 丢失模式高频定位常驻的那一条：「此设备已报失，正在定位」。拿着平板的人看得到，不藏着定位。 */
  fun lost(context: Context): Notification {
    ensureChannel(context, CHANNEL_LOST, R.string.lost_channel, NotificationManager.IMPORTANCE_LOW)
    return Notification.Builder(context, CHANNEL_LOST)
      .setSmallIcon(R.drawable.ic_stat_agent)
      .setColor(Palette.INK)
      .setContentTitle(context.getString(R.string.lost_notification))
      .setOngoing(true)
      .setShowWhen(false)
      .setCategory(Notification.CATEGORY_SERVICE)
      .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  /**
   * 把丢失模式的定位服务转成 location 类型的前台服务。只带这一个类型：没有它，后台应用每小时只给几次位置。
   * @return 失败原因；成功为 null。
   */
  fun startLocationForeground(service: Service, id: Int, notification: Notification): String? = try {
    service.startForeground(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
    null
  } catch (error: RuntimeException) {
    "${error.javaClass.simpleName}: ${error.message.orEmpty()}"
  }

  /**
   * 把拍照服务转成 camera 类型的前台服务（只带这一个类型；systemExempted 不给相机访问权，见方案「系统能不能做」第 5 行）。
   * @return 失败原因（ForegroundServiceStartNotAllowedException、缺权限或不在豁免情形的 SecurityException 等）；成功为 null。
   */
  fun startCameraForeground(service: Service, id: Int, notification: Notification): String? = try {
    service.startForeground(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)
    null
  } catch (error: RuntimeException) {
    "${error.javaClass.simpleName}: ${error.message.orEmpty()}"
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
