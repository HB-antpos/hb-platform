package expo.modules.hbintercom

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlin.concurrent.thread
import org.json.JSONObject

/**
 * 没有谷歌服务的 PDA 收不到推送：在后台一直挂着一条连接等来电，服务端有来电就马上回，没有的话 50 秒回一次。
 * 息屏后处理器和 Wi-Fi 会睡，睡着了连接断没断都不知道，所以占着两把锁不让睡。代价是多用一些电。
 */
class HBCallWaitService : Service() {
  @Volatile private var running: Thread? = null
  private var locks: List<() -> Unit> = emptyList()

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val entered = runCatching {
      ServiceCompat.startForeground(
        this, NOTIFICATION_ID, notification(this),
        if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0,
      )
    }.isSuccess
    if (!entered || !HBCallStore.isWaiting(this)) {
      stopSelf()
      return START_NOT_STICKY
    }
    if (running == null) {
      holdLocks()
      running = thread(name = "hb-call-wait") { waitLoop() }
    }
    // 内存不够被系统收走以后，有空了让系统再拉起来。
    return START_STICKY
  }

  override fun onDestroy() {
    val waiting = running
    running = null
    waiting?.interrupt()
    locks.forEach { release -> runCatching(release) }
    locks = emptyList()
    super.onDestroy()
  }

  private fun waitLoop() {
    val me = Thread.currentThread()
    var skip = ""
    var retryMs = FIRST_RETRY_MS
    while (running === me) {
      try {
        val path = if (skip.isEmpty()) "wait" else "wait?skip=$skip"
        // 服务端最多挂 50 秒，读超时要比它长。
        val result = HBCallApi.send(this, "GET", path, "CallDevice ${HBCallStore.waitToken(this)}", readTimeoutMs = 65_000)
        retryMs = FIRST_RETRY_MS
        if (running !== me) return
        result?.optJSONObject("invite")?.let { json ->
          val invite = inviteOf(json)
          // 下一次带上它：已经响过的这一通不要马上又回来。
          skip = invite.callId
          HBCallCenter.ring(this, invite)
        }
        if (result?.optBoolean("test") == true) HBCallCenter.ring(this, CallInvite.testRing())
      } catch (error: IntercomHttpException) {
        if (error.status == 401) {
          // 退出登录了，或者这台设备换人登录了：不再等。下次打开 App 会重新登记。
          stop(applicationContext)
          return
        }
        pause(retryMs)
        retryMs = (retryMs * 2).coerceAtMost(MAX_RETRY_MS)
      } catch (_: Exception) {
        pause(retryMs)
        retryMs = (retryMs * 2).coerceAtMost(MAX_RETRY_MS)
      }
    }
  }

  private fun pause(milliseconds: Long) {
    runCatching { Thread.sleep(milliseconds) }
  }

  @SuppressLint("WakelockTimeout")
  private fun holdLocks() {
    val held = mutableListOf<() -> Unit>()
    runCatching {
      val lock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hb:call-wait")
      lock.acquire()
      held += { lock.release() }
    }
    runCatching {
      val wifi = applicationContext.getSystemService(WifiManager::class.java)
      @Suppress("DEPRECATION")
      val lock = wifi.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "hb:call-wait")
      lock.acquire()
      held += { lock.release() }
    }
    locks = held
  }

  companion object {
    private const val CHANNEL_ID = "hb_call_wait"
    private const val NOTIFICATION_ID = 0x4842_0013
    private const val FIRST_RETRY_MS = 3_000L
    private const val MAX_RETRY_MS = 60_000L

    internal fun start(context: Context) {
      if (!HBCallStore.isWaiting(context) || HBCallStore.apiBaseUrl(context) == null) return
      runCatching { ContextCompat.startForegroundService(context, Intent(context, HBCallWaitService::class.java)) }
    }

    internal fun stop(context: Context) {
      HBCallStore.setWaiting(context, false)
      context.stopService(Intent(context, HBCallWaitService::class.java))
    }

    /** 服务端回的 CallInvite。谁打来、还叫了谁的算法和推送里的一样（群聊服务 CallService.RingAsync）。 */
    internal fun inviteOf(json: JSONObject): CallInvite {
      val call = json.getJSONObject("call")
      val ticket = json.optString("ticket")
      val mine = HBCallCenter.userGuidOf(ticket)
      val array = call.optJSONArray("participants")
      val people = (0 until (array?.length() ?: 0)).mapNotNull { array?.optJSONObject(it) }
      val caller = people.firstOrNull { it.optString("userGuid").equals(mine, ignoreCase = true) }
        ?.optJSONObject("invitedBy") ?: call.optJSONObject("startedBy") ?: JSONObject()
      val callerGuid = caller.optString("userGuid")
      val active = people.filter { it.optString("state") == "ringing" || it.optString("state") == "joined" }
      return CallInvite(
        callId = call.optString("id"),
        ticket = ticket,
        kind = call.optString("kind"),
        callerGuid = callerGuid,
        callerName = caller.optString("displayName"),
        conversationName = call.optString("conversationName"),
        otherNames = active
          .filterNot { it.optString("userGuid").let { guid -> guid.equals(mine, true) || guid.equals(callerGuid, true) } }
          .map { it.optString("displayName") }.take(3),
        peopleCount = active.size,
        // PDA 的钟常常不准，按「从现在起还能响多久」算，不直接用服务端的时刻；真正停不停由每两秒问一次决定。
        ringUntilMs = System.currentTimeMillis() + HBCallCenter.RING_MS,
      )
    }

    private fun notification(context: Context): Notification {
      if (Build.VERSION.SDK_INT >= 26) {
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(
          // 最低一档：不响、状态栏上不占地方。
          NotificationChannel(
            CHANNEL_ID, HBCallStore.label(context, "waitChannel", "Ready for calls"), NotificationManager.IMPORTANCE_MIN,
          ),
        )
      }
      val builder = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.drawable.hb_call)
        .setColor(0xFF1677FF.toInt())
        .setContentTitle(HBCallStore.label(context, "waitTitle", "Ready for calls"))
        .setContentText(HBCallStore.label(context, "waitText", "Rings with the screen off. Stops when you sign out."))
        .setPriority(NotificationCompat.PRIORITY_MIN)
        .setOngoing(true)
        .setShowWhen(false)
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
        builder.setContentIntent(
          PendingIntent.getActivity(context, 15, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE),
        )
      }
      return builder.build()
    }
  }
}

/** 开机、装完新版本以后接着等来电。没在等的设备什么都不做。 */
class HBCallBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
      HBCallWaitService.start(context.applicationContext)
    }
  }
}
