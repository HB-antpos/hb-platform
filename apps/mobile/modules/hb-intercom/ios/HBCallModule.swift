import ExpoModulesCore
import Network

struct HBCallInviteRecord: Record {
  @Field var callId: String = ""
  @Field var ticket: String = ""
  @Field var kind: String = "voice"
  @Field var callerGuid: String = ""
  @Field var callerName: String = ""
  @Field var conversationName: String = ""
  @Field var otherNames: [String] = []
  @Field var peopleCount: Int = 2
  /// 响到什么时候，毫秒。
  @Field var ringUntil: Double = 0
}

struct HBCallStartRecord: Record {
  @Field var callId: String = ""
  @Field var ticket: String = ""
  @Field var kind: String = "voice"
  @Field var title: String = ""
}

/// JS 这边的入口。打给谁、谁能打由群聊服务定，声音画面由 JS 里的 LiveKit 收发，这里只管系统来电界面和声音开关。
public class HBCallModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HBCall")

    // onCallChanged 每次都带完整的现状；onCallEnded 说明怎么结束的；onDeviceChanged 是推送令牌换了，要重新登记。
    Events("onCallChanged", "onCallEnded", "onDeviceChanged")

    OnCreate { [weak self] in
      HBCallCenter.shared.emit = { name, body in self?.sendEvent(name, body) }
    }

    OnDestroy {
      HBCallCenter.shared.emit = nil
    }

    // 登录后调。回来的是要登记到群聊服务的这台手机。
    AsyncFunction("configure") { (apiBaseUrl: String, labels: [String: String]) -> [String: Any?] in
      HBCallCenter.shared.configure(
        apiBaseUrl: apiBaseUrl.hasSuffix("/") ? String(apiBaseUrl.dropLast()) : apiBaseUrl, labels: labels
      )
    }.runOnQueue(.main)

    AsyncFunction("clear") {
      HBCallCenter.shared.clear()
    }.runOnQueue(.main)

    // 同步：JS 刚起来时第一帧就要知道有没有正在打的电话。
    Function("getState") { () -> [String: Any?] in
      HBCallCenter.shared.snapshot
    }

    AsyncFunction("handleInvite") { (invite: HBCallInviteRecord) in
      HBCallCenter.shared.handleInvite([
        "hbCall": "incoming", "callId": invite.callId, "ticket": invite.ticket, "kind": invite.kind,
        "callerGuid": invite.callerGuid, "callerName": invite.callerName, "conversationName": invite.conversationName,
        "peopleCount": String(invite.peopleCount), "ringUntil": String(Int64(invite.ringUntil)),
      ])
    }.runOnQueue(.main)

    AsyncFunction("startCall") { (options: HBCallStartRecord) in
      guard let id = UUID(uuidString: options.callId) else { return }
      HBCallCenter.shared.startCall(id: id, ticket: options.ticket, kind: options.kind, title: options.title)
    }.runOnQueue(.main)

    AsyncFunction("setConnected") { (callId: String) in
      if let id = UUID(uuidString: callId) { HBCallCenter.shared.setConnected(id: id) }
    }.runOnQueue(.main)

    AsyncFunction("endCall") { (callId: String, reason: String) in
      if let id = UUID(uuidString: callId) { HBCallCenter.shared.end(id, reason: reason) }
    }.runOnQueue(.main)

    AsyncFunction("setMuted") { (callId: String, muted: Bool) in
      if let id = UUID(uuidString: callId) { HBCallCenter.shared.setMuted(id: id, muted: muted) }
    }.runOnQueue(.main)

    AsyncFunction("setSpeaker") { (on: Bool) in
      HBCallCenter.shared.setSpeaker(on)
    }.runOnQueue(.main)

    // 视频时不息屏；用听筒时贴着耳朵自动黑屏。挂断后两项都传 false。
    AsyncFunction("setScreen") { (keepOn: Bool, nearEar: Bool) in
      UIApplication.shared.isIdleTimerDisabled = keepOn
      UIDevice.current.isProximityMonitoringEnabled = nearEar
    }.runOnQueue(.main)

    AsyncFunction("isCellular") { (promise: Promise) in
      let monitor = NWPathMonitor()
      monitor.pathUpdateHandler = { path in
        // 只要第一次的结果。清掉回调，后面的变化不会再回答一遍。
        monitor.pathUpdateHandler = nil
        monitor.cancel()
        promise.resolve(path.usesInterfaceType(.cellular))
      }
      monitor.start(queue: DispatchQueue(label: "hb.call.network"))
    }
  }
}
