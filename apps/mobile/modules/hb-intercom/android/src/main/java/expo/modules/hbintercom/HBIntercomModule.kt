package expo.modules.hbintercom

import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

internal class StartOptionsRecord : Record {
  @Field var apiBaseUrl: String = ""
  @Field var sessionToken: String = ""
  @Field var sessionId: String = ""
  @Field var conversationId: String = ""
  @Field var channelName: String = ""
  @Field var userGuid: String = ""
  @Field var labels: Map<String, String> = emptyMap()
}

internal class TalkNoticeRecord : Record {
  @Field var talkId: String = ""
  @Field var conversationId: String = ""
  @Field var speakerGuid: String = ""
  @Field var speakerName: String = ""
  @Field var directed: Boolean = false
}

/** JS 这边的入口。对讲开没开、谁能说话都由群聊服务定，这里只管这台手机的声音和通知。 */
class HBIntercomModule : Module() {
  private val context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("HBIntercom")

    Events("onTalk", "onTalkEnded", "onTalkRejected", "onSessionEnded")

    OnCreate {
      HBIntercomRuntime.sink = { name, body -> sendEvent(name, body) }
    }

    OnDestroy {
      HBIntercomRuntime.sink = null
    }

    // 服务端 open 成功后调：记下这一次的令牌、挂常驻通知、上报推送令牌。
    AsyncFunction("start") { options: StartOptionsRecord ->
      val base = options.apiBaseUrl.trimEnd('/')
      if (!base.startsWith("https://") && !base.startsWith("http://")) {
        throw IllegalArgumentException("apiBaseUrl must be an http(s) URL")
      }
      if (options.sessionToken.isBlank() || options.sessionId.isBlank()) {
        throw IllegalArgumentException("sessionToken and sessionId are required")
      }
      val session = IntercomSession(
        apiBaseUrl = base,
        token = options.sessionToken,
        sessionId = options.sessionId,
        conversationId = options.conversationId,
        channelName = options.channelName,
        userGuid = options.userGuid,
        labels = options.labels,
      )
      HBIntercomStore.save(context, session)
      HBIntercomService.showStatus(context, session)
      HBIntercomPush.registerToken(context)
    }

    // 只清本机（JS 自己已经调过服务端的 close，或者服务端通知说已经关了）。
    AsyncFunction("stop") {
      HBIntercomPush.endSession(context, null, "local")
    }

    AsyncFunction("getStatus") {
      val session = HBIntercomStore.load(context)
      mapOf("joined" to (session != null), "sessionId" to session?.sessionId)
    }

    // App 开着时实时连接比推送先到：JS 收到「有人开始说话」就转过来，和推送按 talkId 去重。
    AsyncFunction("handleTalk") { talk: TalkNoticeRecord ->
      HBIntercomPush.handleTalk(
        context, talk.talkId, talk.conversationId, talk.speakerGuid, talk.speakerName, talk.directed,
        endsAtMs = null,
      )
    }

    // 调用前 JS 要先拿到录音权限。结果从 onTalk / onTalkRejected 事件回来。
    // target 是说给谁听，null 是全店。
    AsyncFunction("beginTalk") { target: String? ->
      if (HBIntercomStore.load(context) == null) throw IllegalStateException("Intercom is not started")
      HBIntercomService.beginTalk(context, target)
    }

    AsyncFunction("endTalk") {
      if (HBIntercomStore.load(context) != null) HBIntercomService.endTalk(context)
    }
  }
}
