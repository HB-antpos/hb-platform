package expo.modules.hbintercom

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import kotlin.concurrent.thread
import org.json.JSONObject

/** 推送和 JS 两条路进来的通知都走这里，规则只写一遍。 */
internal object HBIntercomPush {
  /** 有人开始说话。speakerGuid 是自己、不是这个群、已经过期或已经处理过的都不放。 */
  fun handleTalk(
    context: Context,
    talkId: String,
    conversationId: String,
    speakerGuid: String,
    speakerName: String,
    directed: Boolean,
    endsAtMs: Long?,
  ) {
    val session = HBIntercomStore.load(context) ?: return
    if (talkId.isEmpty() || !conversationId.equals(session.conversationId, ignoreCase = true)) return
    if (speakerGuid.equals(session.userGuid, ignoreCase = true)) return
    if (endsAtMs != null && endsAtMs < System.currentTimeMillis()) return
    // 正在打电话：声音归电话用，对讲不放，挂断后照旧。
    if (HBCallCenter.inCall) return
    HBIntercomService.play(context, talkId, speakerGuid, speakerName, directed)
  }

  /** 这一次对讲结束了：清掉本机记的东西、撤常驻通知、停掉正在放 / 录的。 */
  fun endSession(context: Context, sessionId: String?, reason: String) {
    val session = HBIntercomStore.load(context) ?: return
    // 推送可能晚到：被关的不是本机现在这一次就不理。
    if (sessionId != null && !sessionId.equals(session.sessionId, ignoreCase = true)) return
    HBIntercomStore.clear(context)
    context.stopService(Intent(context, HBIntercomService::class.java))
    HBIntercomService.cancelStatus(context)
    HBIntercomRuntime.emit("onSessionEnded", mapOf("sessionId" to session.sessionId, "reason" to reason))
  }

  /** 把这台手机的 FCM 令牌报给群聊服务，锁屏时靠它叫醒。没有谷歌服务的设备（PDA）取不到，直接跳过。 */
  fun registerToken(context: Context, known: String? = null) {
    val session = HBIntercomStore.load(context) ?: return
    // 没报上去的话这台手机整个班次锁屏都叫不醒，而界面上看不出来，所以网络失败要重试几次。
    fun upload(token: String) = thread(name = "hb-intercom-token") {
      for (delay in longArrayOf(0, 3_000, 15_000, 15_000)) {
        runCatching { Thread.sleep(delay) }
        // 等的这段时间里对讲已经关了或换了一次：不报了。
        if (HBIntercomStore.load(context)?.sessionId != session.sessionId) return@thread
        try {
          HBIntercomApi(session).json(
            "PUT", "push-token",
            JSONObject().put("kind", "fcm").put("token", token).put("sandbox", false),
          )
          return@thread
        } catch (_: IntercomHttpException) {
          return@thread // 服务端明确拒绝，重试也没用
        } catch (_: Exception) {
          // 网络不通：等一会儿再试
        }
      }
    }
    if (known != null) {
      upload(known)
      return
    }
    runCatching {
      FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
        if (task.isSuccessful && !task.result.isNullOrEmpty()) upload(task.result)
      }
    }
  }
}

/**
 * FCM 消息先到这里：带 hbIntercom 的是对讲、带 hbCall 的是来电（都只带 data，不显示通知），
 * 其它的原样交回 expo-notifications，原有的通知一点不变。
 */
class HBIntercomMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = remoteMessage.data
    if (data["hbCall"] != null) {
      // 来电和「试响一次」。以后新加的类型旧包不认识，不理。
      if (data["hbCall"] == "incoming" || data["hbCall"] == "test") {
        runCatching { HBCallCenter.ring(applicationContext, CallInvite.fromPush(data)) }
      }
      return
    }
    when (data["hbIntercom"]) {
      null -> super.onMessageReceived(remoteMessage)
      "talk" -> runCatching {
        HBIntercomPush.handleTalk(
          applicationContext,
          talkId = data["talkId"].orEmpty(),
          conversationId = data["conversationId"].orEmpty(),
          speakerGuid = data["speakerGuid"].orEmpty(),
          speakerName = data["speakerName"].orEmpty(),
          directed = data["directed"] == "true",
          endsAtMs = data["endsAt"]?.toLongOrNull(),
        )
      }
      "closed" -> runCatching {
        HBIntercomPush.endSession(applicationContext, data["sessionId"], data["reason"] ?: "closed")
      }
      else -> Unit // 以后新加的类型，旧包不认识就不理
    }
  }

  override fun onNewToken(token: String) {
    super.onNewToken(token)
    HBIntercomPush.registerToken(applicationContext, token)
    // 来电用的也是这个令牌。登记要登录令牌，只有 JS 有；App 没开着时等下次打开再登记。
    runCatching { HBCallCenter.sink?.invoke("onDeviceChanged", emptyMap()) }
  }
}

/** 常驻通知上的「关闭对讲」：告诉服务端这台手机退出，再清本机。 */
class HBIntercomCloseReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val appContext = context.applicationContext
    val session = HBIntercomStore.load(appContext) ?: return
    val pending = goAsync()
    thread(name = "hb-intercom-leave") {
      try {
        runCatching { HBIntercomApi(session).json("POST", "leave") }
        // 服务端没通知到也照样在本机关掉；令牌留在服务端最迟到下班时作废。
        HBIntercomPush.endSession(appContext, session.sessionId, "user")
      } finally {
        pending.finish()
      }
    }
  }
}
