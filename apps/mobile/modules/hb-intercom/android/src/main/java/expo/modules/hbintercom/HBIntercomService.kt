package expo.modules.hbintercom

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.io.IOException
import java.net.HttpURLConnection
import java.util.concurrent.LinkedBlockingQueue
import kotlin.concurrent.thread
import org.json.JSONObject

/**
 * 只在真正放声音或录音的那一小段时间里是前台服务，放完 / 说完就退回普通的常驻通知。
 * 锁屏时由高优先级 FCM 消息拉起来（系统允许这种情况下从后台起前台服务）。
 */
class HBIntercomService : Service() {
  private class TalkRun {
    @Volatile var cancelled = false
    val queue = LinkedBlockingQueue<ByteArray>()
    val recorder = HBIntercomRecorder { queue.put(it) }
    /** 点名说时对方的名字，抢到以后才知道；通知上要写明只对谁说。 */
    @Volatile var recipientName = ""
  }

  private val lock = Any()
  private var playing = false
  private var playingState = State.Listening("", false)
  private var talk: TalkRun? = null
  @Volatile private var destroyed = false
  @Volatile private var playConnection: HttpURLConnection? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action
    val session = HBIntercomStore.load(this)
    val speakerName = intent?.getStringExtra(EXTRA_SPEAKER_NAME).orEmpty()
    val directed = intent?.getBooleanExtra(EXTRA_DIRECTED, false) == true
    // 通知和前台类型按「现在实际在干什么」来定，不能被后到的指令盖掉：自己正在说话时，
    // 上一句迟到的推送如果把类型换成 mediaPlayback，安卓 14 以上录音会被静音，通知上也没了「说完」按钮。
    val (talkNow, listeningNow) = synchronized(lock) { talk to (if (playing) playingState else null) }
    // 正在打电话：麦克风归电话用，不能按对讲说话。正说着的「说完」照样要处理。
    if (action == ACTION_TALK_START && talkNow == null && HBCallCenter.inCall) {
      rejected("CHAT_INTERCOM_IN_CALL", "")
      enterForeground(buildNotification(this, session, listeningNow ?: State.Idle), false)
      finishIfIdle()
      return START_NOT_STICKY
    }
    val talkingNow = talkNow != null
    val playingNow = listeningNow != null
    val wantsMicrophone = if (talkingNow) action != ACTION_TALK_STOP else action == ACTION_TALK_START && !playingNow
    val state = when {
      wantsMicrophone -> State.Talking(talkNow?.recipientName.orEmpty())
      listeningNow != null -> listeningNow
      action == ACTION_PLAY -> State.Listening(speakerName, directed)
      else -> State.Idle
    }
    val entered = enterForeground(buildNotification(this, session, state), wantsMicrophone)
    if (entered == null) {
      finishIfIdle()
      return START_NOT_STICKY
    }
    if (session != null) {
      when (action) {
        ACTION_PLAY -> startPlaying(
          session,
          intent?.getStringExtra(EXTRA_TALK_ID).orEmpty(),
          intent?.getStringExtra(EXTRA_SPEAKER_GUID).orEmpty(),
          speakerName,
          directed,
        )
        // 没有录音权限（通知上的「说话」不经过 JS 的权限检查）：告诉界面被拒，不录。
        ACTION_TALK_START ->
          if (wantsMicrophone && !entered) {
            rejected("CHAT_INTERCOM_NATIVE_BLOCKED", "")
          } else {
            startTalking(session, talkTarget(intent))
          }
        ACTION_TALK_STOP -> stopTalking()
      }
    }
    finishIfIdle()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    // 对讲被关掉时服务会被停：正在录的停下，正在放的那一句也马上断开，不再往下放。
    destroyed = true
    stopTalking()
    playConnection?.let { connection -> thread(name = "hb-intercom-abort") { runCatching { connection.disconnect() } } }
    super.onDestroy()
  }

  /**
   * 用 startForegroundService 起来的服务必须成功进一次前台，否则系统会直接结束 App，
   * 所以不管这次要不要干活都先进，没活再退；录音类型进不了（没给麦克风权限，
   * 或系统不让从后台起）就退成播放类型。
   * 返回：true = 按要的类型进了；false = 要录音但退成了播放类型；null = 怎样都进不了。
   */
  private fun enterForeground(notification: Notification, microphone: Boolean): Boolean? {
    val permitted = !microphone ||
      ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    if (permitted) {
      try {
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, foregroundType(microphone))
        return true
      } catch (_: Exception) {
        if (!microphone) return null
      }
    }
    return try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, foregroundType(false))
      false
    } catch (_: Exception) {
      null
    }
  }

  // ───────── 听 ─────────

  private fun startPlaying(
    session: IntercomSession, talkId: String, speakerGuid: String, speakerName: String, directed: Boolean,
  ) {
    val state = State.Listening(speakerName, directed)
    synchronized(lock) {
      if (destroyed || talkId.isEmpty() || playing || talk != null || !HBIntercomRuntime.claimTalk(talkId)) return
      playing = true
      playingState = state
    }
    // 接着放下一句时服务已经在前台了，只要把通知上的名字换掉。
    updateNotification(session, state)
    thread(name = "hb-intercom-play") {
      HBIntercomRuntime.emit(
        "onTalk",
        mapOf(
          "talkId" to talkId, "speakerGuid" to speakerGuid, "speakerName" to speakerName, "mine" to false,
          "directed" to directed, "recipientName" to "",
        ),
      )
      try {
        val player = HBIntercomPlayer(this)
        try {
          receive(HBIntercomApi(session), talkId) { bytes, length -> if (!destroyed) player.feed(bytes, length) }
        } finally {
          player.close(drain = !destroyed)
        }
      } catch (error: IntercomHttpException) {
        handleRejection(session, error)
      } catch (_: Exception) {
        // 网络断了或解码出错：这一句放到哪算哪。
      } finally {
        synchronized(lock) { playing = false }
        HBIntercomRuntime.emit("onTalkEnded", mapOf("talkId" to talkId, "mine" to false))
        resumeCurrent(session)
        finishIfIdle()
      }
    }
  }

  /**
   * 正在放 / 正在抢话的时候来的新一句会被跳过（一次只能处理一句）。
   * 忙完以后问一下服务端现在有没有人在说，有就接着放，免得紧跟着的回话整句丢掉。
   */
  private fun resumeCurrent(session: IntercomSession) {
    if (destroyed || HBIntercomStore.load(this)?.sessionId != session.sessionId) return
    val current = runCatching { HBIntercomApi(session).json("GET", "current")?.optJSONObject("talk") }.getOrNull()
      ?: return
    val speaker = current.optJSONObject("speaker")
    val speakerGuid = speaker?.optString("userGuid").orEmpty()
    if (speakerGuid.equals(session.userGuid, ignoreCase = true)) return
    startPlaying(
      session, current.optString("talkId"), speakerGuid, speaker?.optString("displayName").orEmpty(),
      directed = current.optJSONObject("recipient") != null,
    )
  }

  private fun updateNotification(session: IntercomSession, state: State) {
    runCatching {
      getSystemService(NotificationManager::class.java)
        .notify(NOTIFICATION_ID, buildNotification(this, session, state))
    }
  }

  /** 先用长响应取；一个字节都没拿到就断了，说明中间有东西把长响应攒着不放，改成分次取。 */
  private fun receive(api: HBIntercomApi, talkId: String, sink: (ByteArray, Int) -> Unit) {
    var received = false
    try {
      val connection = api.openStream(talkId)
      playConnection = connection
      try {
        connection.inputStream.use { input ->
          val buffer = ByteArray(4_096)
          while (!destroyed) {
            val read = input.read(buffer)
            if (read < 0) break
            if (read > 0) {
              received = true
              sink(buffer, read)
            }
          }
        }
      } finally {
        playConnection = null
        connection.disconnect()
      }
    } catch (error: IntercomHttpException) {
      throw error
    } catch (error: IOException) {
      if (received || destroyed) return
      var from = 0
      // 一句话最长 30 秒，留点余量；到点不管怎样都收。
      val deadline = System.currentTimeMillis() + 40_000
      while (!destroyed && System.currentTimeMillis() < deadline) {
        val result = api.poll(talkId, from)
        if (result.bytes.isNotEmpty()) sink(result.bytes, result.bytes.size)
        from = result.nextSeq
        if (result.ended) break
      }
    }
  }

  // ───────── 说 ─────────

  /** App 里按的写明说给谁；通知上的「说话」选不了人，什么都不写，由服务端决定（刚被点名过就只回给对方）。 */
  private fun talkTarget(intent: Intent?): JSONObject {
    val body = JSONObject()
    if (intent?.getBooleanExtra(EXTRA_FROM_APP, false) != true) return body
    val target = intent.getStringExtra(EXTRA_TO_USER)
    return if (target.isNullOrEmpty()) body.put("toEveryone", true) else body.put("toUserGuid", target)
  }

  private fun startTalking(session: IntercomSession, target: JSONObject) {
    val run = TalkRun()
    synchronized(lock) {
      if (talk != null) return
      if (playing) {
        // 别人的声音还在放：半双工，这时候不能说。
        rejected("CHAT_INTERCOM_BUSY", "")
        return
      }
      talk = run
    }
    thread(name = "hb-intercom-talk") {
      val api = HBIntercomApi(session)
      var talkId = ""
      try {
        // 先向服务端抢话语权；有人在说会被拒（409，消息里带对方名字）。
        val started = api.json("POST", "talk/start", target)
        talkId = started?.optString("talkId").orEmpty()
        if (talkId.isEmpty()) throw IOException("talk/start returned no talkId")
        HBIntercomRuntime.claimTalk(talkId) // 自己这句的推送 / 实时通知不要再放一遍
        val recipient = started?.optJSONObject("recipient")
        run.recipientName = recipient?.optString("displayName").orEmpty()
        if (run.recipientName.isNotEmpty() && !destroyed) updateNotification(session, State.Talking(run.recipientName))
        HBIntercomRuntime.emit(
          "onTalk",
          mapOf(
            "talkId" to talkId, "speakerGuid" to session.userGuid, "speakerName" to "", "mine" to true,
            "directed" to (recipient != null), "recipientName" to run.recipientName,
          ),
        )
        // 上传单独一个线程：网络慢的时候不能卡住录音，否则录音缓冲会溢出丢声音。
        var failure: Exception? = null
        val uploader = thread(name = "hb-intercom-upload") {
          var seq = 0
          while (true) {
            val chunk = run.queue.take()
            if (chunk.isEmpty()) break
            try {
              uploadWithRetry(api, talkId, seq, chunk)
              seq++
            } catch (error: Exception) {
              failure = error
              run.recorder.stop()
              break
            }
          }
        }
        // 服务端一次最多 30 秒，本机也按 30 秒收，免得多录的传上去被拒。
        if (!run.cancelled) run.recorder.run(System.currentTimeMillis() + MAX_TALK_MS)
        run.queue.put(ByteArray(0))
        uploader.join(5_000)
        (failure as? IntercomHttpException)?.let { throw it }
      } catch (error: IntercomHttpException) {
        // 被收回话语权（说满 30 秒、对讲被关）时上传会被拒，这不算出错；只有一开始就没抢到才提示。
        if (talkId.isEmpty()) rejected(error.errorCode, error.message.orEmpty())
        handleRejection(session, error)
      } catch (error: Exception) {
        if (talkId.isEmpty()) rejected("CHAT_INTERCOM_NATIVE_FAILED", error.message.orEmpty())
      } finally {
        if (talkId.isNotEmpty()) {
          runCatching { api.json("POST", "talk/$talkId/stop") }
          HBIntercomRuntime.emit("onTalkEnded", mapOf("talkId" to talkId, "mine" to true))
        }
        synchronized(lock) { talk = null }
        // 没抢到多半是别人先说了，而对方那句的通知在我们等结果时被跳过了：补取一下。
        if (talkId.isEmpty()) resumeCurrent(session)
        finishIfIdle()
      }
    }
  }

  private fun uploadWithRetry(api: HBIntercomApi, talkId: String, seq: Int, chunk: ByteArray) {
    try {
      api.upload(talkId, seq, chunk)
    } catch (error: IntercomHttpException) {
      throw error
    } catch (_: IOException) {
      // 网络抖了一下：同一段再传一次，服务端对重复的段是幂等的。
      api.upload(talkId, seq, chunk)
    }
  }

  private fun stopTalking() {
    val run = synchronized(lock) { talk } ?: return
    run.cancelled = true
    run.recorder.stop()
  }

  private fun rejected(code: String, message: String) {
    HBIntercomRuntime.emit("onTalkRejected", mapOf("errorCode" to code, "message" to message))
  }

  /** 令牌作废说明这一次对讲已经被关了（下班、被顶掉、被管理员关）：本机也跟着退出。 */
  private fun handleRejection(session: IntercomSession, error: IntercomHttpException) {
    if (error.status == 401 || error.errorCode == "CHAT_INTERCOM_SESSION_ENDED") {
      HBIntercomPush.endSession(applicationContext, session.sessionId, "sessionEnded")
    }
  }

  private fun finishIfIdle() {
    synchronized(lock) {
      if (playing || talk != null) return
    }
    // 退出前台但把通知留下，再换回「对讲已开启」的样子；对讲已经关了就整个撤掉。
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
    val session = HBIntercomStore.load(this)
    if (session != null) showStatus(this, session) else cancelStatus(this)
    stopSelf()
  }

  private fun foregroundType(recording: Boolean): Int = when {
    Build.VERSION.SDK_INT >= 30 && recording -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    Build.VERSION.SDK_INT >= 29 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
    else -> 0
  }

  internal sealed class State {
    object Idle : State()
    class Talking(val recipientName: String) : State()
    class Listening(val speakerName: String, val directed: Boolean) : State()
  }

  companion object {
    private const val ACTION_PLAY = "expo.modules.hbintercom.PLAY"
    private const val ACTION_TALK_START = "expo.modules.hbintercom.TALK_START"
    private const val ACTION_TALK_STOP = "expo.modules.hbintercom.TALK_STOP"
    private const val EXTRA_TALK_ID = "talkId"
    private const val EXTRA_SPEAKER_GUID = "speakerGuid"
    private const val EXTRA_SPEAKER_NAME = "speakerName"
    private const val EXTRA_DIRECTED = "directed"
    private const val EXTRA_FROM_APP = "fromApp"
    private const val EXTRA_TO_USER = "toUserGuid"
    private const val CHANNEL_ID = "hb_intercom"
    private const val NOTIFICATION_ID = 0x4842_0001
    private const val MAX_TALK_MS = 30_000L

    private fun start(context: Context, intent: Intent) {
      // 后台不让起（没有豁免）时会抛异常，吞掉：这一句听不到，但 App 不能崩。
      runCatching { ContextCompat.startForegroundService(context, intent) }
    }

    private fun intent(context: Context, action: String) =
      Intent(context, HBIntercomService::class.java).setAction(action)

    internal fun play(context: Context, talkId: String, speakerGuid: String, speakerName: String, directed: Boolean) = start(
      context,
      intent(context, ACTION_PLAY)
        .putExtra(EXTRA_TALK_ID, talkId)
        .putExtra(EXTRA_SPEAKER_GUID, speakerGuid)
        .putExtra(EXTRA_SPEAKER_NAME, speakerName)
        .putExtra(EXTRA_DIRECTED, directed),
    )

    internal fun beginTalk(context: Context, target: String?) = start(
      context,
      intent(context, ACTION_TALK_START).putExtra(EXTRA_FROM_APP, true).putExtra(EXTRA_TO_USER, target),
    )

    /** 电话接通了：正在放、正在说的马上停，把声音让出来。 */
    internal fun yieldToCall(context: Context) {
      context.stopService(Intent(context, HBIntercomService::class.java))
      HBIntercomStore.load(context)?.let { showStatus(context, it) }
    }

    internal fun endTalk(context: Context) = start(context, intent(context, ACTION_TALK_STOP))

    /** 对讲开着的时候一直挂着的通知：点开回到 App，按钮可以说话 / 说完 / 关闭对讲。 */
    internal fun showStatus(context: Context, session: IntercomSession) {
      runCatching {
        context.getSystemService(NotificationManager::class.java)
          .notify(NOTIFICATION_ID, buildNotification(context, session, State.Idle))
      }
    }

    internal fun cancelStatus(context: Context) {
      runCatching { context.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION_ID) }
    }

    internal fun buildNotification(context: Context, session: IntercomSession?, state: State): Notification {
      val manager = context.getSystemService(NotificationManager::class.java)
      if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL_ID) == null) {
        // 低重要度：不响、不弹出，只在通知栏里待着。
        manager.createNotificationChannel(
          NotificationChannel(
            CHANNEL_ID,
            session?.label("channel", "Intercom") ?: "Intercom",
            NotificationManager.IMPORTANCE_LOW,
          ),
        )
      }
      val immutable = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      val builder = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(android.R.drawable.stat_sys_speakerphone)
        .setColor(0xFF1677FF.toInt())
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setCategory(NotificationCompat.CATEGORY_CALL)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
        builder.setContentIntent(PendingIntent.getActivity(context, 0, it, immutable))
      }
      if (session == null) return builder.build()

      builder.setSubText(session.channelName)
      fun serviceAction(requestCode: Int, action: String, label: String) = builder.addAction(
        0, label,
        if (Build.VERSION.SDK_INT >= 26) {
          PendingIntent.getForegroundService(context, requestCode, intent(context, action), immutable)
        } else {
          PendingIntent.getService(context, requestCode, intent(context, action), immutable)
        },
      )
      when (state) {
        is State.Listening -> {
          val name = if (state.directed) {
            session.label("directed", "{name} (only to you)").replace("{name}", state.speakerName)
          } else {
            state.speakerName
          }
          builder.setContentTitle(session.label("speaking", "{name} is talking").replace("{name}", name))
        }
        is State.Talking -> {
          builder.setContentTitle(
            if (state.recipientName.isEmpty()) {
              session.label("talking", "You are talking")
            } else {
              session.label("talkingTo", "Talking only to {name}").replace("{name}", state.recipientName)
            },
          )
          serviceAction(2, ACTION_TALK_STOP, session.label("finish", "Done"))
        }
        State.Idle -> {
          builder.setContentTitle(session.label("status", "Intercom is on"))
          // 通知上的按钮只能点一下，没法按住，所以是「点一下开始说、再点一下说完」。
          serviceAction(1, ACTION_TALK_START, session.label("talk", "Talk"))
        }
      }
      builder.addAction(
        0, session.label("close", "Turn off"),
        PendingIntent.getBroadcast(
          context, 3, Intent(context, HBIntercomCloseReceiver::class.java), immutable,
        ),
      )
      return builder.build()
    }
  }
}
