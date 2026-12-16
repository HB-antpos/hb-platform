import AVFoundation
import PushToTalk
import UIKit

enum HBIntercomEngineError: LocalizedError {
  case unavailable

  var errorDescription: String? { "Push to Talk is not available on this device" }
}

/// 这台手机上的对讲：系统的对讲频道、收听、说话。整个 App 只有一个。
/// 所有状态都在 queue 这一条队列上读写；系统回调和 JS 调用进来都先切到这条队列。
final class HBIntercomEngine: NSObject, PTChannelManagerDelegate, PTChannelRestorationDelegate {
  static let shared = HBIntercomEngine()

  /// 给 JS 发事件。JS 没在跑（锁屏被叫醒）时是 nil，事件直接丢掉。
  var emit: ((String, [String: Any?]) -> Void)?

  private struct Talk {
    let talkId: String
    let speakerGuid: String
    let speakerName: String
    let directed: Bool
  }

  private let queue = DispatchQueue(label: "hb.intercom.engine")
  private var manager: PTChannelManager?
  private var session: HBIntercomSession?
  private var joined = false
  private var pendingJoin: ((Error?) -> Void)?
  private var ownLeaves = 0
  private var pushToken: Data?
  private var audioActive = false
  /// 正在打电话：声音归电话用，别人的对讲不放，也不能说。挂断后照旧。
  private var callActive = false
  private var handledTalks = [String]()

  // 听
  private var incoming: Talk?
  private var playingTalkId: String?
  private var player: HBIntercomPlayer?
  private var receiver: HBIntercomReceiver?

  // 说
  private var transmitting = false
  /// App 里的按钮现在是不是还按着。松手可能比系统的「开始说话」回调先到，靠它知道该不该马上停。
  private var talkRequested = false
  /// App 里这一次按住是说给谁听，nil 是全店。
  private var talkTarget: String?
  private var transmitRun = 0
  private var outgoingTalkId: String?
  private var recorder: HBIntercomRecorder?
  private var uploader: HBIntercomUploader?

  // ───────── 启动与频道 ─────────

  /// App 启动时调一次。系统会在这里把上次还在的频道恢复回来。
  func setup() {
    queue.async {
      if self.manager != nil { return }
      self.session = HBIntercomStore.load()
      if self.session != nil { self.configureAudio() }
      PTChannelManager.channelManager(delegate: self, restorationDelegate: self) { manager, _ in
        // 模拟器或不支持的设备拿不到：以后 start 会回「不可用」
        guard let manager else { return }
        self.queue.async {
          self.manager = manager
          guard let active = manager.activeChannelUUID else { return }
          if self.session?.channelUUID == active {
            self.joined = true
          } else {
            // 系统还记着一个频道，本机却没有它的信息（比如重装过）：退出，免得锁屏上挂着一个用不了的对讲。
            self.leaveOwn(manager, active)
          }
        }
      }
    }
  }

  func start(_ session: HBIntercomSession, completion: @escaping (Error?) -> Void) {
    queue.async {
      guard let manager = self.manager else {
        completion(HBIntercomEngineError.unavailable)
        return
      }
      self.configureAudio()
      HBIntercomStore.save(session)
      self.session = session
      let descriptor = PTChannelDescriptor(name: session.channelName, image: nil)
      if let active = manager.activeChannelUUID {
        if active == session.channelUUID, self.pushToken != nil {
          // 同一个门店群重开：频道还在，只要用新的对讲令牌把推送令牌重新报一次。
          self.joined = true
          manager.setChannelDescriptor(descriptor, channelUUID: active) { _ in }
          self.uploadPushToken()
          completion(nil)
          return
        }
        // 换了群，或者拿不到推送令牌：先退出，退出回调里再加入。
        self.pendingJoin?(nil)
        self.pendingJoin = completion
        self.leaveOwn(manager, active)
        return
      }
      // 连着调了两次：前一次的回调先回掉，免得 JS 那边一直等。
      self.pendingJoin?(nil)
      self.pendingJoin = completion
      manager.requestJoinChannel(channelUUID: session.channelUUID, descriptor: descriptor)
    }
  }

  /// 音频类别要在系统激活音频之前设好，之后不自己激活、等系统来激活（PushToTalk 的规矩）。
  /// 不能只在开启时设一次：expo-audio 放扫码提示音 / 语音消息时会把类别改掉，
  /// 进程被推送重新拉起来时也是系统默认值，所以每次要听、要说之前都重设一遍。
  private func configureAudio() {
    try? AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
  }

  /// 我们自己发起的退出频道要记数：退出回调里靠它区分「自己退的」和「用户在系统界面点了离开」。
  private func leaveOwn(_ manager: PTChannelManager, _ channelUUID: UUID) {
    ownLeaves += 1
    manager.leaveChannel(channelUUID: channelUUID)
  }

  /// 只清本机并退出频道，不通知服务端。
  func stop() {
    queue.async {
      self.clearLocal()
      if let manager = self.manager, let active = manager.activeChannelUUID {
        self.leaveOwn(manager, active)
      }
    }
  }

  func status(_ completion: @escaping ([String: Any?]) -> Void) {
    queue.async {
      completion([
        "available": self.manager != nil,
        "joined": self.joined && self.session != nil,
        "sessionId": self.session?.sessionId,
      ])
    }
  }

  private func clearLocal() {
    HBIntercomStore.clear()
    session = nil
    joined = false
    incoming = nil
    stopPlaying(notifySystem: false)
    stopRecording()
  }

  private func endSession(reason: String) {
    guard let ended = session else { return }
    clearLocal()
    emit?("onSessionEnded", ["sessionId": ended.sessionId, "reason": reason])
  }

  /// 没报上去的话这台手机整个班次锁屏都叫不醒，而界面上看不出来，所以网络失败要重试几次。
  private func uploadPushToken(attempt: Int = 0) {
    guard let session, let pushToken else { return }
    let hex = pushToken.map { String(format: "%02x", $0) }.joined()
    HBIntercomApi(session).send(
      "PUT", "push-token",
      json: ["kind": "apns-ptt", "token": hex, "sandbox": HBIntercomStore.usesSandboxPush]
    ) { [weak self] result in
      guard case .failure(let error) = result else { return }
      self?.queue.async {
        guard let self else { return }
        if error is HBIntercomHttpError {
          self.handleFailure(error)
        } else if attempt < 3 {
          self.queue.asyncAfter(deadline: .now() + (attempt == 0 ? 3 : 15)) { self.uploadPushToken(attempt: attempt + 1) }
        }
      }
    }
  }

  private func handleFailure(_ error: Error) {
    if let http = error as? HBIntercomHttpError, http.sessionEnded { leaveBecauseEnded() }
  }

  /// 服务端说这一次已经关了：本机清掉并退出频道。
  private func leaveBecauseEnded() {
    guard session != nil else { return }
    endSession(reason: "sessionEnded")
    if let manager, let active = manager.activeChannelUUID { leaveOwn(manager, active) }
  }

  private func claim(_ talkId: String) -> Bool {
    if talkId.isEmpty || handledTalks.contains(talkId) { return false }
    handledTalks.append(talkId)
    if handledTalks.count > 50 { handledTalks.removeFirst() }
    return true
  }

  // ───────── 听 ─────────

  /// 有人开始说话。推送和 JS（实时连接）两条路都会来，同一句只认第一次。
  /// 返回值：这一句是不是要放（推送那条路要据此决定报不报发言人）。
  @discardableResult
  private func accept(talkId: String, conversationId: String, speakerGuid: String, speakerName: String, directed: Bool) -> Bool {
    guard let session, session.conversationId.caseInsensitiveCompare(conversationId) == .orderedSame,
      session.userGuid.caseInsensitiveCompare(speakerGuid) != .orderedSame,
      !callActive, !transmitting, playingTalkId == nil, claim(talkId)
    else { return false }
    let talk = Talk(talkId: talkId, speakerGuid: speakerGuid, speakerName: speakerName, directed: directed)
    configureAudio()
    incoming = talk
    // 系统迟迟不激活音频（真机见过）：4 秒后放弃这一句并清掉发言人，否则「对话」按钮一直是灰的。
    queue.asyncAfter(deadline: .now() + 4) {
      guard self.incoming?.talkId == talkId else { return }
      self.incoming = nil
      self.clearRemoteParticipant()
    }
    if audioActive { startPlaying(talk) }
    return true
  }

  func handleTalk(talkId: String, conversationId: String, speakerGuid: String, speakerName: String, directed: Bool, fromPush: Bool) {
    queue.async {
      guard let manager = self.manager, self.joined, let session = self.session,
        self.accept(
          talkId: talkId, conversationId: conversationId, speakerGuid: speakerGuid, speakerName: speakerName, directed: directed
        )
      else { return }
      // App 在前台时可以自己报发言人，系统随后激活音频（didActivate），和推送那条路汇到一处。
      let participant = PTParticipant(name: session.displayName(speakerName, directed: directed), image: nil)
      manager.setActiveRemoteParticipant(participant, channelUUID: session.channelUUID) { error in
        guard error != nil else { return }
        self.queue.async {
          if self.incoming?.talkId == talkId { self.incoming = nil }
        }
      }
    }
  }

  /// 电话接通时让出声音：正在放、正在说的马上停。
  func setCallActive(_ active: Bool) {
    queue.async {
      if self.callActive == active { return }
      self.callActive = active
      guard active else { return }
      self.incoming = nil
      self.stopPlaying(notifySystem: true)
      self.endTalkLocally()
    }
  }

  private func startPlaying(_ talk: Talk) {
    guard let session, incoming?.talkId == talk.talkId else { return }
    incoming = nil
    guard let player = try? HBIntercomPlayer() else {
      clearRemoteParticipant()
      return
    }
    self.player = player
    playingTalkId = talk.talkId
    let talkId = talk.talkId
    player.onDrained = { [weak self] in
      self?.queue.async {
        guard let self, self.playingTalkId == talkId else { return }
        self.stopPlaying(notifySystem: true)
        self.resumeCurrent()
      }
    }
    emit?("onTalk", [
      "talkId": talkId, "speakerGuid": talk.speakerGuid, "speakerName": talk.speakerName, "mine": false,
      "directed": talk.directed, "recipientName": "",
    ])
    let receiver = HBIntercomReceiver(
      api: HBIntercomApi(session), talkId: talkId,
      onData: { [weak self] data in
        self?.queue.async {
          if self?.playingTalkId == talkId { self?.player?.feed(data) }
        }
      },
      onEnd: { [weak self] error in
        self?.queue.async {
          guard let self, self.playingTalkId == talkId else { return }
          // 声音收完了：等已经排上的放完（onDrained）再收尾。
          self.player?.finish()
          if let error { self.handleFailure(error) }
        }
      }
    )
    self.receiver = receiver
    receiver.start()
    // 兜底：一句最长 30 秒，45 秒还没结束就强行收掉。
    queue.asyncAfter(deadline: .now() + 45) {
      if self.playingTalkId == talkId { self.stopPlaying(notifySystem: true) }
    }
  }

  private func stopPlaying(notifySystem: Bool) {
    receiver?.cancel()
    receiver = nil
    player?.stop()
    player = nil
    guard let talkId = playingTalkId else { return }
    playingTalkId = nil
    emit?("onTalkEnded", ["talkId": talkId, "mine": false])
    if notifySystem { clearRemoteParticipant() }
  }

  /// 正在放 / 正在抢话的时候来的新一句会被跳过（一次只能处理一句）。
  /// 忙完以后问一下服务端现在有没有人在说，有就接着放，免得紧跟着的回话整句丢掉。
  private func resumeCurrent() {
    guard let session, joined else { return }
    HBIntercomApi(session).send("GET", "current") { [weak self] result in
      guard let talk = (try? result.get())?["talk"] as? [String: Any], let talkId = talk["talkId"] as? String
      else { return }
      let speaker = talk["speaker"] as? [String: Any]
      self?.handleTalk(
        talkId: talkId, conversationId: talk["conversationId"] as? String ?? "",
        speakerGuid: speaker?["userGuid"] as? String ?? "", speakerName: speaker?["displayName"] as? String ?? "",
        directed: talk["recipient"] is [String: Any], fromPush: false
      )
    }
  }

  /// 放完必须告诉系统「没人在说了」，否则锁屏上的「对话」按钮一直按不了。
  private func clearRemoteParticipant() {
    guard let manager, let active = manager.activeChannelUUID else { return }
    manager.setActiveRemoteParticipant(nil, channelUUID: active) { _ in }
  }

  // ───────── 说 ─────────

  /// App 里按住说话。锁屏上的「对话」按钮不经过这里，直接到 didBeginTransmittingFrom。
  func beginTalk(to target: String?) {
    queue.async {
      guard let manager = self.manager, let session = self.session, self.joined else {
        self.emit?("onTalkRejected", ["errorCode": "CHAT_INTERCOM_NOT_AVAILABLE", "message": ""])
        return
      }
      guard !self.callActive else {
        self.emit?("onTalkRejected", ["errorCode": "CHAT_INTERCOM_IN_CALL", "message": ""])
        return
      }
      guard HBIntercomEngine.microphoneGranted else {
        self.emit?("onTalkRejected", ["errorCode": "CHAT_INTERCOM_NATIVE_BLOCKED", "message": ""])
        return
      }
      self.configureAudio()
      self.talkRequested = true
      self.talkTarget = target
      manager.requestBeginTransmitting(channelUUID: session.channelUUID)
    }
  }

  func endTalk() {
    queue.async {
      self.talkRequested = false
      guard let manager = self.manager, let active = manager.activeChannelUUID, self.transmitting else { return }
      manager.stopTransmitting(channelUUID: active)
    }
  }

  private func startRecordingIfReady() {
    guard transmitting, audioActive, recorder == nil, let session, let talkId = outgoingTalkId else { return }
    let run = transmitRun
    let uploader = HBIntercomUploader(api: HBIntercomApi(session), talkId: talkId) { [weak self] error in
      // 被收回话语权（说满 30 秒、对讲被关）时上传会被拒：停下来就行，不用提示。
      self?.queue.async {
        guard let self, self.transmitRun == run else { return }
        self.endTalkLocally()
        self.handleFailure(error)
      }
    }
    guard let recorder = try? HBIntercomRecorder(onChunk: { uploader.enqueue($0) }), (try? recorder.start()) != nil else {
      emit?("onTalkRejected", ["errorCode": "CHAT_INTERCOM_NATIVE_BLOCKED", "message": ""])
      endTalkLocally()
      return
    }
    self.uploader = uploader
    self.recorder = recorder
    // 服务端一次最多 30 秒，本机也按 30 秒收。
    queue.asyncAfter(deadline: .now() + 30) {
      if self.transmitRun == run, self.transmitting { self.endTalkLocally() }
    }
  }

  private func endTalkLocally() {
    guard let manager, let active = manager.activeChannelUUID, transmitting else { return }
    manager.stopTransmitting(channelUUID: active)
  }

  private func stopRecording() {
    transmitting = false
    transmitRun += 1
    recorder?.stop()
    recorder = nil
    let finishedUploader = uploader
    uploader = nil
    guard let talkId = outgoingTalkId else { return }
    outgoingTalkId = nil
    emit?("onTalkEnded", ["talkId": talkId, "mine": true])
    guard let session else { return }
    let api = HBIntercomApi(session)
    let stop = { api.send("POST", "talk/\(talkId)/stop") { _ in } }
    // 等排着的最后几段传完再告诉服务端说完了，不然尾巴会被丢掉。
    if let finishedUploader { finishedUploader.finish(stop) } else { stop() }
  }

  // ───────── 系统回调：频道 ─────────

  func channelManager(_ channelManager: PTChannelManager, didJoinChannel channelUUID: UUID, reason: PTChannelJoinReason) {
    queue.async {
      self.joined = self.session?.channelUUID == channelUUID
      self.pendingJoin?(nil)
      self.pendingJoin = nil
    }
  }

  func channelManager(_ channelManager: PTChannelManager, failedToJoinChannel channelUUID: UUID, error: Error) {
    queue.async {
      self.clearLocal()
      self.pendingJoin?(error)
      self.pendingJoin = nil
    }
  }

  func channelManager(_ channelManager: PTChannelManager, didLeaveChannel channelUUID: UUID, reason: PTChannelLeaveReason) {
    queue.async {
      self.joined = false
      self.pushToken = nil
      self.audioActive = false
      if self.ownLeaves > 0 {
        // 我们自己退的。这期间如果又开了对讲（换群，或 stop 之后马上 start），频道已经没了，重新加入。
        self.ownLeaves -= 1
        if let session = self.session {
          channelManager.requestJoinChannel(
            channelUUID: session.channelUUID, descriptor: PTChannelDescriptor(name: session.channelName, image: nil)
          )
        }
        return
      }
      // 不是我们自己退的。本机信息已经清了 = 关闭推送让系统退的；还在 = 用户在系统界面上点了「离开」，告诉服务端并清本机。
      guard let session = self.session else { return }
      HBIntercomApi(session).send("POST", "leave") { _ in }
      self.endSession(reason: "user")
    }
  }

  func channelManager(_ channelManager: PTChannelManager, failedToLeaveChannel channelUUID: UUID, error: Error) {
    queue.async {
      if self.ownLeaves > 0 { self.ownLeaves -= 1 }
      self.pendingJoin?(error)
      self.pendingJoin = nil
    }
  }

  /// 加入频道后系统给的临时推送令牌（每次加入都不一样）：报给群聊服务，锁屏时靠它叫醒。
  func channelManager(_ channelManager: PTChannelManager, receivedEphemeralPushToken pushToken: Data) {
    queue.async {
      self.pushToken = pushToken
      self.uploadPushToken()
    }
  }

  func channelDescriptor(restoredChannelUUID channelUUID: UUID) -> PTChannelDescriptor {
    // 系统要求马上回，不能在这里等网络或等别的队列。
    PTChannelDescriptor(name: HBIntercomStore.load()?.channelName ?? "HB", image: nil)
  }

  // ───────── 系统回调：推送 ─────────

  /// 锁屏 / 后台收到对讲推送，系统叫醒 App 调这里，必须立刻返回。
  /// 只有两种回答：「这个人在说话」或「退出频道」，没有「什么都不做」。
  func incomingPushResult(
    channelManager: PTChannelManager, channelUUID: UUID, pushPayload: [String: Any]
  ) -> PTPushResult {
    queue.sync { () -> PTPushResult in
      guard let session = self.session, session.channelUUID == channelUUID else { return .leaveChannel }
      let kind = pushPayload["hbIntercom"] as? String
      if kind == "closed" {
        let closedId = pushPayload["sessionId"] as? String
        // 推送可能晚到：被关的不是本机现在这一次就不退。
        if closedId == nil || closedId?.caseInsensitiveCompare(session.sessionId) == .orderedSame {
          self.endSession(reason: pushPayload["reason"] as? String ?? "closed")
          return .leaveChannel
        }
      }
      let speakerName = pushPayload["speakerName"] as? String ?? ""
      let directed = pushPayload["directed"] as? String == "true"
      var accepted = false
      if kind == "talk" {
        let endsAt = (pushPayload["endsAt"] as? String).flatMap(Double.init) ?? .greatestFiniteMagnitude
        accepted = endsAt > Date().timeIntervalSince1970 * 1000 && self.accept(
          talkId: pushPayload["talkId"] as? String ?? "",
          conversationId: pushPayload["conversationId"] as? String ?? "",
          speakerGuid: pushPayload["speakerGuid"] as? String ?? "",
          speakerName: speakerName,
          directed: directed
        )
      }
      if !accepted && self.incoming == nil && self.playingTalkId == nil {
        // 这一句不放（过期、重复、不认识的类型）：只能先报一个发言人，随后马上清掉。
        self.queue.asyncAfter(deadline: .now() + 0.5) {
          if self.incoming == nil && self.playingTalkId == nil { self.clearRemoteParticipant() }
        }
      }
      return .activeRemoteParticipant(
        PTParticipant(name: session.displayName(speakerName, directed: directed), image: nil)
      )
    }
  }

  // ───────── 系统回调：音频 ─────────

  func channelManager(_ channelManager: PTChannelManager, didActivate audioSession: AVAudioSession) {
    queue.async {
      self.audioActive = true
      if let talk = self.incoming { self.startPlaying(talk) }
      self.startRecordingIfReady()
    }
  }

  func channelManager(_ channelManager: PTChannelManager, didDeactivate audioSession: AVAudioSession) {
    queue.async {
      self.audioActive = false
      // 正常放完时这里已经没有在放的了。还在放 / 在录就被停掉，说明音频被别的东西打断了
      //（来电、扫码提示音放完后 expo-audio 关掉了音频）：马上收尾，不然「对话」按钮要灰到兜底的 45 秒，
      // 说话那边服务端 3 秒就收回了、本机还以为在说。
      if self.playingTalkId != nil { self.stopPlaying(notifySystem: true) }
      if self.recorder != nil { self.endTalkLocally() }
    }
  }

  // ───────── 系统回调：说话 ─────────

  func channelManager(
    _ channelManager: PTChannelManager, channelUUID: UUID, didBeginTransmittingFrom source: PTChannelTransmitRequestSource
  ) {
    queue.async {
      guard let session = self.session else {
        channelManager.stopTransmitting(channelUUID: channelUUID)
        return
      }
      // App 里按的、但回调到的时候已经松手了（轻点一下）：不抢话，马上还给系统。
      // 锁屏上的「对话」按钮不走这个判断，它的松手由系统自己管。
      if source == .developerRequest && !self.talkRequested {
        channelManager.stopTransmitting(channelUUID: channelUUID)
        return
      }
      // 正在打电话：锁屏上的「对话」按钮不经过 beginTalk 的判断，在这里拦。
      if self.callActive {
        channelManager.stopTransmitting(channelUUID: channelUUID)
        return
      }
      self.configureAudio()
      self.transmitting = true
      self.transmitRun += 1
      let run = self.transmitRun
      let api = HBIntercomApi(session)
      // 先向服务端抢话语权；有人在说会被拒（409，消息里带对方名字）。
      // App 里按的写明说给谁；锁屏上的「对话」选不了人，什么都不写，由服务端决定（刚被点名过就只回给对方）。
      var target: [String: Any] = [:]
      if source == .developerRequest {
        target = self.talkTarget.map { ["toUserGuid": $0] } ?? ["toEveryone": true]
      }
      api.send("POST", "talk/start", json: target) { result in
        self.queue.async {
          let started = (try? result.get()) ?? nil
          let talkId = started?["talkId"] as? String ?? ""
          let recipient = started?["recipient"] as? [String: Any]
          guard self.transmitRun == run, self.transmitting else {
            // 等结果的时候已经松手了：抢到了也马上还回去。
            if !talkId.isEmpty { api.send("POST", "talk/\(talkId)/stop") { _ in } }
            return
          }
          if talkId.isEmpty {
            let error = (try? result.get()) == nil ? result.failure : nil
            let http = error as? HBIntercomHttpError
            self.emit?("onTalkRejected", [
              "errorCode": http?.errorCode ?? "CHAT_INTERCOM_NATIVE_FAILED", "message": http?.message ?? "",
            ])
            self.endTalkLocally()
            if let error { self.handleFailure(error) }
            self.resumeCurrent()
            return
          }
          _ = self.claim(talkId) // 自己这句的推送 / 实时通知不要再放一遍
          self.outgoingTalkId = talkId
          self.emit?("onTalk", [
            "talkId": talkId, "speakerGuid": session.userGuid, "speakerName": "", "mine": true,
            "directed": recipient != nil, "recipientName": recipient?["displayName"] as? String ?? "",
          ])
          self.startRecordingIfReady()
        }
      }
    }
  }

  func channelManager(
    _ channelManager: PTChannelManager, channelUUID: UUID, didEndTransmittingFrom source: PTChannelTransmitRequestSource
  ) {
    queue.async {
      self.stopRecording()
    }
  }

  func channelManager(
    _ channelManager: PTChannelManager, failedToBeginTransmittingInChannel channelUUID: UUID, error: Error
  ) {
    // 最常见的原因：别人的声音还在放（半双工），系统不让这时候说；没给麦克风权限时也会到这里（锁屏按钮那条路）。
    let code = HBIntercomEngine.microphoneGranted ? "CHAT_INTERCOM_BUSY" : "CHAT_INTERCOM_NATIVE_BLOCKED"
    emit?("onTalkRejected", ["errorCode": code, "message": ""])
    queue.async { self.talkRequested = false }
  }

  private static var microphoneGranted: Bool {
    if #available(iOS 17.0, *) {
      return AVAudioApplication.shared.recordPermission == .granted
    }
    return AVAudioSession.sharedInstance().recordPermission == .granted
  }

  func channelManager(
    _ channelManager: PTChannelManager, failedToStopTransmittingInChannel channelUUID: UUID, error: Error
  ) {
    queue.async {
      self.stopRecording()
    }
  }
}

private extension Result {
  var failure: Failure? {
    if case .failure(let error) = self { return error }
    return nil
  }
}
