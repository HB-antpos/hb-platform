import ExpoModulesCore

struct HBIntercomStartOptions: Record {
  @Field var apiBaseUrl: String = ""
  @Field var sessionToken: String = ""
  @Field var sessionId: String = ""
  @Field var conversationId: String = ""
  @Field var channelName: String = ""
  @Field var userGuid: String = ""
  // 安卓常驻通知上的字；iOS 的锁屏界面是系统画的，只用得到 directed。
  @Field var labels: [String: String] = [:]
}

struct HBIntercomTalkNotice: Record {
  @Field var talkId: String = ""
  @Field var conversationId: String = ""
  @Field var speakerGuid: String = ""
  @Field var speakerName: String = ""
  @Field var directed: Bool = false
}

/// JS 这边的入口。对讲开没开、谁能说话都由群聊服务定，这里只管这台手机的频道和声音。
public class HBIntercomModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HBIntercom")

    Events("onTalk", "onTalkEnded", "onTalkRejected", "onSessionEnded")

    OnCreate { [weak self] in
      HBIntercomEngine.shared.emit = { name, body in self?.sendEvent(name, body) }
    }

    OnDestroy {
      HBIntercomEngine.shared.emit = nil
    }

    // 服务端 open 成功后调：记下这一次的令牌、加入系统的对讲频道、上报推送令牌。
    AsyncFunction("start") { (options: HBIntercomStartOptions, promise: Promise) in
      let base = options.apiBaseUrl.hasSuffix("/") ? String(options.apiBaseUrl.dropLast()) : options.apiBaseUrl
      guard let url = URL(string: base), url.scheme == "https" || url.scheme == "http",
        !options.sessionToken.isEmpty, !options.sessionId.isEmpty
      else {
        promise.reject("ERR_HB_INTERCOM_OPTIONS", "apiBaseUrl, sessionToken and sessionId are required")
        return
      }
      let session = HBIntercomSession(
        apiBaseUrl: base,
        token: options.sessionToken,
        sessionId: options.sessionId,
        conversationId: options.conversationId,
        channelName: options.channelName,
        userGuid: options.userGuid,
        directedLabel: options.labels["directed"] ?? ""
      )
      HBIntercomEngine.shared.start(session) { error in
        if let error {
          promise.reject("ERR_HB_INTERCOM_JOIN", error.localizedDescription)
        } else {
          promise.resolve(nil)
        }
      }
    }

    // 只清本机并退出频道（JS 自己已经调过服务端的 close，或者服务端通知说已经关了）。
    AsyncFunction("stop") {
      HBIntercomEngine.shared.stop()
    }

    AsyncFunction("getStatus") { (promise: Promise) in
      HBIntercomEngine.shared.status { promise.resolve($0) }
    }

    // App 开着时实时连接比推送先到：JS 收到「有人开始说话」就转过来，和推送按 talkId 去重。
    AsyncFunction("handleTalk") { (talk: HBIntercomTalkNotice) in
      HBIntercomEngine.shared.handleTalk(
        talkId: talk.talkId, conversationId: talk.conversationId,
        speakerGuid: talk.speakerGuid, speakerName: talk.speakerName,
        directed: talk.directed, fromPush: false
      )
    }

    // 调用前 JS 要先拿到麦克风权限。结果从 onTalk / onTalkRejected 事件回来。
    // target 是说给谁听，nil 是全店。
    AsyncFunction("beginTalk") { (target: String?) in
      HBIntercomEngine.shared.beginTalk(to: target)
    }

    AsyncFunction("endTalk") {
      HBIntercomEngine.shared.endTalk()
    }
  }
}

/// 对讲频道管理器和来电推送都必须在 App 启动那一刻就登记好：锁屏时系统把 App 从后台拉起来处理推送，
/// 这时候可能没有界面、JS 也没跑，等模块被 JS 加载就来不及了。
public class HBIntercomAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    HBIntercomEngine.shared.setup()
    HBCallCenter.shared.setup()
    return true
  }
}
