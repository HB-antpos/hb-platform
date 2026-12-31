package expo.modules.hbintercom

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * 响铃和通话时的前台服务：响铃时保证进程不被收走（要一直问「还要不要响」），通话时让锁屏、切到别的 App 以后声音不断。
 * 铃声和震动由来电通知自己放，跟着手机的静音和勿扰设置走。
 */
class HBCallService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val call = HBCallCenter.call
    val notification = call?.let { build(this, it) }
    // 用 startForegroundService 起来的必须进一次前台，否则系统会结束 App；这时电话已经没了就进了再退。
    val entered = enterForeground(notification ?: placeholder(this), call)
    if (notification == null || !entered) {
      ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
      stopSelf()
      if (notification != null) notify(this, call, notification)
    }
    return START_NOT_STICKY
  }

  private fun enterForeground(notification: Notification, call: HBCallCenter.Call?): Boolean {
    val id = notificationId(call)
    val types = if (call?.phase == HBCallCenter.Phase.Active) {
      // 麦克风和摄像头这两种类型，没给权限或者不在前台时进不了；一种种退，最差也要留住声音。
      listOf(microphoneType() or cameraType(), microphoneType(), phoneCallType())
    } else {
      listOf(phoneCallType())
    }
    return types.distinct().any { type ->
      runCatching { ServiceCompat.startForeground(this, id, notification, type) }.isSuccess
    }
  }

  private fun phoneCallType() = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL else 0

  private fun microphoneType() = phoneCallType() or
    if (Build.VERSION.SDK_INT >= 30 && granted(Manifest.permission.RECORD_AUDIO)) {
      ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    } else {
      0
    }

  private fun cameraType() = if (Build.VERSION.SDK_INT >= 30 && granted(Manifest.permission.CAMERA)) {
    ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
  } else {
    0
  }

  private fun granted(permission: String) =
    ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

  companion object {
    /** 通知渠道的声音建好以后改不了，以后要换铃声得换一个编号。 */
    private const val CHANNEL_RING = "hb_call_ring"
    private const val CHANNEL_ONGOING = "hb_call_ongoing"
    private const val RING_ID = 0x4842_0011
    private const val ONGOING_ID = 0x4842_0012

    /** 响铃和通话用两条通知：换了编号，铃声随旧的那条一起停。 */
    private fun notificationId(call: HBCallCenter.Call?) =
      if (call?.phase == HBCallCenter.Phase.Ringing) RING_ID else ONGOING_ID

    /** 按 [HBCallCenter.call] 现在的样子换通知和前台类型。开始响、按了接听、接通、拿到麦克风和摄像头权限时各调一次。 */
    internal fun update(context: Context) {
      val call = HBCallCenter.call ?: return
      ensureChannels(context)
      if (call.phase != HBCallCenter.Phase.Ringing) manager(context).cancel(RING_ID)
      start(context)
    }

    internal fun stop(context: Context) {
      context.stopService(Intent(context, HBCallService::class.java))
      manager(context).cancel(RING_ID)
      manager(context).cancel(ONGOING_ID)
    }

    private fun start(context: Context) {
      try {
        ContextCompat.startForegroundService(context, Intent(context, HBCallService::class.java))
      } catch (_: Exception) {
        // 系统不让从后台起（PDA 上等来电的服务本来就在前台，进程不会被收走）：只发通知，照样响、照样能接。
        HBCallCenter.call?.let { notify(context, it, build(context, it)) }
      }
    }

    private fun notify(context: Context, call: HBCallCenter.Call, notification: Notification) {
      runCatching { manager(context).notify(notificationId(call), notification) }
    }

    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

    internal fun ensureChannels(context: Context) {
      if (Build.VERSION.SDK_INT < 26) return
      val ring = NotificationChannel(
        CHANNEL_RING, HBCallStore.label(context, "ringChannel", "Incoming calls"), NotificationManager.IMPORTANCE_HIGH,
      )
      ring.setSound(
        ringtone(context),
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build(),
      )
      ring.enableVibration(true)
      ring.vibrationPattern = VIBRATION
      ring.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      val ongoing = NotificationChannel(
        CHANNEL_ONGOING, HBCallStore.label(context, "ongoingChannel", "Calls"), NotificationManager.IMPORTANCE_LOW,
      )
      manager(context).createNotificationChannels(listOf(ring, ongoing))
    }

    private val VIBRATION = longArrayOf(0, 1_000, 1_000)

    /** 有些 PDA 没设来电铃声，取到的是空的：退到闹钟声，总之要有声音。 */
    private fun ringtone(context: Context) =
      RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_RINGTONE)
        ?: RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_ALARM)
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)

    private fun placeholder(context: Context): Notification {
      ensureChannels(context)
      return NotificationCompat.Builder(context, CHANNEL_ONGOING).setSmallIcon(R.drawable.hb_call).build()
    }

    private const val IMMUTABLE = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

    private fun hangUpIntent(context: Context) = PendingIntent.getBroadcast(
      context, 11, Intent(context, HBCallHangUpReceiver::class.java), IMMUTABLE,
    )

    private fun build(context: Context, call: HBCallCenter.Call): Notification {
      val invite = call.invite
      return if (call.phase == HBCallCenter.Phase.Ringing && invite != null) {
        ringing(context, invite)
      } else {
        ongoing(context, call)
      }
    }

    private fun ringing(context: Context, invite: CallInvite): Notification {
      fun screen(requestCode: Int, answer: Boolean) = PendingIntent.getActivity(
        context, requestCode,
        Intent(context, HBCallActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
          .putExtra(HBCallActivity.EXTRA_ANSWER, answer),
        IMMUTABLE,
      )
      val name = HBCallText.callerName(context, invite)
      val person = Person.Builder().setName(name).setImportant(true).build()
      val builder = NotificationCompat.Builder(context, CHANNEL_RING)
        .setSmallIcon(if (invite.isVideo) R.drawable.hb_call_video else R.drawable.hb_call)
        .setColor(0xFF1677FF.toInt())
        .setContentTitle(name)
        .setContentText(HBCallText.notificationLine(context, invite))
        .setCategory(NotificationCompat.CATEGORY_CALL)
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setOngoing(true)
        // 锁着屏直接弹出整屏来电；正在用手机时系统改成从顶上弹一条。
        .setFullScreenIntent(screen(12, answer = false), true)
        .setContentIntent(screen(12, answer = false))
        .setStyle(
          // 「接听」必须直接打开界面：安卓 12 起不许通知先进服务、再从服务里开界面。
          NotificationCompat.CallStyle.forIncomingCall(person, hangUpIntent(context), screen(13, answer = true))
            .setIsVideo(invite.isVideo),
        )
      if (Build.VERSION.SDK_INT < 26) {
        @Suppress("DEPRECATION")
        builder.setSound(ringtone(context), android.media.AudioManager.STREAM_RING).setVibrate(VIBRATION)
      }
      // 一直响到接、拒或 45 秒，不是响一声。
      return builder.build().apply { this.flags = this.flags or Notification.FLAG_INSISTENT }
    }

    private fun ongoing(context: Context, call: HBCallCenter.Call): Notification {
      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
      val builder = NotificationCompat.Builder(context, CHANNEL_ONGOING)
        .setSmallIcon(R.drawable.hb_call)
        .setColor(0xFF1677FF.toInt())
        .setContentTitle(call.title.ifEmpty { "HB" })
        .setContentText(
          if (call.phase == HBCallCenter.Phase.Active) {
            HBCallStore.label(context, "ongoing", "On a call")
          } else {
            HBCallStore.label(context, "connecting", "Connecting…")
          },
        )
        .setCategory(NotificationCompat.CATEGORY_CALL)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setShowWhen(true)
        .setUsesChronometer(call.phase == HBCallCenter.Phase.Active)
        .addAction(0, HBCallStore.label(context, "hangUp", "Leave"), hangUpIntent(context))
      if (launch != null) builder.setContentIntent(PendingIntent.getActivity(context, 14, launch, IMMUTABLE))
      return builder.build()
    }
  }
}

/** 来电通知上的「拒接」、通话通知上的「挂断」。 */
class HBCallHangUpReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = HBCallCenter.hangUp(context)
}

/** 来电界面和通知上的几句话，规则只写一遍。 */
internal object HBCallText {
  fun callerName(context: Context, invite: CallInvite): String =
    if (invite.test) HBCallStore.label(context, "testCaller", "Test ring") else invite.callerName.ifEmpty { "HB" }

  fun kind(context: Context, invite: CallInvite): String =
    if (invite.isVideo) HBCallStore.label(context, "video", "Video call") else HBCallStore.label(context, "voice", "Voice call")

  /** 「视频来电 · Kotara 门店群 · 还有 2 人」。 */
  fun notificationLine(context: Context, invite: CallInvite): String {
    if (invite.test) return HBCallStore.label(context, "testHint", "Your phone can ring")
    val others = invite.peopleCount - 2
    return listOfNotNull(
      if (invite.isVideo) {
        HBCallStore.label(context, "incomingVideo", "Incoming video call")
      } else {
        HBCallStore.label(context, "incomingVoice", "Incoming voice call")
      },
      invite.conversationName.takeIf { it.isNotEmpty() },
      if (others > 0) {
        HBCallStore.label(context, "others", "{count} more").replace("{count}", others.toString())
      } else {
        null
      },
    ).joinToString(" · ")
  }

  /** 「还叫了 Noah、Ava」；推送里最多带三个名字，更多的写人数。 */
  fun alsoCalled(context: Context, invite: CallInvite): String? {
    if (invite.otherNames.isEmpty()) return null
    val names = invite.otherNames.joinToString(HBCallStore.label(context, "nameSeparator", ", "))
    val hidden = invite.peopleCount - 2 - invite.otherNames.size
    return if (hidden > 0) {
      HBCallStore.label(context, "alsoCalledMore", "Also calling {names} and {count} more")
        .replace("{names}", names).replace("{count}", hidden.toString())
    } else {
      HBCallStore.label(context, "alsoCalled", "Also calling {names}").replace("{names}", names)
    }
  }
}
