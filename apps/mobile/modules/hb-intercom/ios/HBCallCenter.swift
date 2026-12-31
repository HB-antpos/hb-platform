import AVFoundation
import CallKit
import PushKit
import UIKit

/// 这台手机上的电话：来电推送、系统来电界面、接听拒接挂断、声音交给谁。整个 App 只有一个，一次只有一通。
/// 连上通话服务器、收发声音和画面是 JS 的事，这里只告诉它「接了」「声音可以开了」「挂了」。
/// 所有状态都在主线程上读写：PushKit 和 CallKit 的回调也都排在主线程。
final class HBCallCenter: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
  static let shared = HBCallCenter()

  /// 给 JS 发事件。JS 没在跑时是 nil，事件丢掉；JS 起来以后先读一次 snapshot。
  var emit: ((String, [String: Any?]) -> Void)?

  private enum Phase: String {
    case ringing
    /// 已经按了接听，正在向群聊服务要进房令牌。
    case answering
    case active
  }

  private struct Call {
    let id: UUID
    let ticket: String
    let kind: String
    let outgoing: Bool
    /// 「试响一次」：走的是同一套来电界面，接或拒都只是收掉。
    let test: Bool
    var phase: Phase
    /// 接听成功后群聊服务回的 CallJoined 原文（JSON）。打出去的电话由 JS 自己拿着，这里是 nil。
    var joined: String?
    var muted = false
    /// 系统来电界面管着这一通。模拟器上用不了时是 false，声音就自己开关。
    var systemManaged = true
  }

  private let registry = PKPushRegistry(queue: .main)
  private let callController = CXCallController(queue: .main)
  private var provider: CXProvider?
  private var pushToken: String?
  private var call: Call?
  private var audioActive = false
  private var speaker = false
  private var ringTimer: Timer?
  /// 刚结束的几通：推送可能晚到、重复到，不能再响一遍。
  private var finished = [UUID]()

  // ───────── 启动 ─────────

  /// App 启动时调一次。来电推送会把没在跑的 App 拉起来，登记要赶在推送送到之前。
  func setup() {
    let configuration = CXProviderConfiguration()
    configuration.supportsVideo = true
    configuration.maximumCallGroups = 1
    configuration.maximumCallsPerCallGroup = 1
    configuration.supportedHandleTypes = [.generic]
    // 通话记录在群聊里有一份；系统「电话」里的回拨没有群，拨不了，所以不往那里记。
    configuration.includesCallsInRecents = false
    let provider = CXProvider(configuration: configuration)
    provider.setDelegate(self, queue: nil)
    self.provider = provider
    registry.delegate = self
    registry.desiredPushTypes = [.voIP]
  }

  func configure(apiBaseUrl: String, labels: [String: String]) -> [String: Any?] {
    HBCallStore.configure(apiBaseUrl: apiBaseUrl, labels: labels)
    return device
  }

  /// 退出登录：正在打的挂掉，以后的来电不接。
  func clear() {
    if let call { end(call.id, reason: "hangup") }
    HBCallStore.clear()
  }

  private var device: [String: Any?] {
    [
      "deviceId": HBCallStore.deviceId,
      "pushKind": pushToken == nil ? nil : "apns-voip",
      "pushToken": pushToken,
      "sandbox": HBIntercomStore.usesSandboxPush,
      "waitToken": nil,
    ]
  }

  // ───────── 给 JS 的状态 ─────────

  private(set) var snapshot: [String: Any?] {
    get { snapshotLock.withLock { storedSnapshot } }
    set { snapshotLock.withLock { storedSnapshot = newValue } }
  }
  private let snapshotLock = NSLock()
  private var storedSnapshot: [String: Any?] = ["call": nil, "audioActive": false]

  private func publish() {
    // 「试响一次」不用告诉 JS；响着还没接的，苹果这边界面全由系统画，JS 也用不上，但进程里要看得到。
    let visible = call.flatMap { $0.test ? nil : $0 }
    let body: [String: Any?]? = visible.map {
      [
        "callId": $0.id.uuidString.lowercased(), "ticket": $0.ticket, "kind": $0.kind, "phase": $0.phase.rawValue,
        "outgoing": $0.outgoing, "joined": $0.joined, "muted": $0.muted,
      ]
    }
    snapshot = ["call": body as Any?, "audioActive": audioActive]
    emit?("onCallChanged", snapshot)
    HBIntercomEngine.shared.setCallActive(call != nil && call?.phase != .ringing)
  }

  // ───────── 来电 ─────────

  /// 实时连接比推送先到时由 JS 转过来；和推送按通话编号去重。
  func handleInvite(_ data: [String: String]) {
    guard call == nil, let id = data["callId"].flatMap(UUID.init(uuidString:)), !finished.contains(id) else { return }
    report(data) {}
  }

  func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
    pushToken = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
    emit?("onDeviceChanged", device)
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    pushToken = nil
  }

  /// 苹果的规矩：每收到一条来电推送都必须马上报一个来电，不报的话系统会结束 App，几次以后不再送推送。
  /// 所以过期的、重复的、已经退出登录的，也先报再立刻收掉。
  func pushRegistry(
    _ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    report(payload.dictionaryPayload.reduce(into: [:]) { result, entry in
      if let key = entry.key as? String, let value = entry.value as? String { result[key] = value }
    }, completion: completion)
  }

  private func report(_ data: [String: String], completion: @escaping () -> Void) {
    guard let provider else {
      completion()
      return
    }
    let test = data["hbCall"] == "test"
    let id = data["callId"].flatMap(UUID.init(uuidString:)) ?? UUID()
    let ringUntil = data["ringUntil"].flatMap(Double.init).map { Date(timeIntervalSince1970: $0 / 1000) } ?? Date()
    let kind = data["kind"] ?? "voice"

    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: data["callerGuid"] ?? "HB")
    update.localizedCallerName = test ? HBCallStore.label("testCaller", "Test ring") : Self.title(data)
    update.hasVideo = kind == "video"
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false

    // 已经在响、在打的就是这一通：再报一次系统会说「已经有了」，正好不会重复响。
    let duplicate = call?.id == id
    let usable = !duplicate && call == nil && ringUntil > Date() && HBCallStore.apiBaseUrl != nil && !finished.contains(id)
      && (test || data["ticket"]?.isEmpty == false)
    if usable {
      call = Call(
        id: id, ticket: data["ticket"] ?? "", kind: kind, outgoing: false, test: test, phase: .ringing
      )
    }
    provider.reportNewIncomingCall(with: id, update: update) { error in
      DispatchQueue.main.async {
        defer { completion() }
        if duplicate { return }
        guard usable else {
          provider.reportCall(with: id, endedAt: nil, reason: .unanswered)
          return
        }
        if error != nil {
          // 勿扰模式、被用户拉黑等：这台手机不响，不代表拒接，别告诉服务端。
          if self.call?.id == id, self.call?.phase == .ringing { self.finish(id, reason: "blocked") }
          return
        }
        self.publish()
        self.watchRinging(id, until: ringUntil)
        // 趁响铃把 JS 先跑起来，接听以后马上就能连。
        if !test { HBCallHeadless.startIfNeeded() }
      }
    }
  }

  /// 苹果的来电界面只有一行字：一个人写名字，多人写「Mia 等 4 人」。
  private static func title(_ data: [String: String]) -> String {
    let name = data["callerName"].flatMap { $0.isEmpty ? nil : $0 } ?? "HB"
    let count = data["peopleCount"].flatMap(Int.init) ?? 2
    if count <= 2 { return name }
    return HBCallStore.label("callerWithOthers", "{name} ({count} people)")
      .replacingOccurrences(of: "{name}", with: name)
      .replacingOccurrences(of: "{count}", with: String(count))
  }

  /// 没有「停止响铃」的推送（每条推送都得再报一个来电），所以响着的时候每两秒去问一次还要不要响。
  private func watchRinging(_ id: UUID, until: Date) {
    ringTimer?.invalidate()
    ringTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] timer in
      guard let self, let call = self.call, call.id == id, call.phase == .ringing else {
        timer.invalidate()
        return
      }
      if Date() >= until {
        self.finish(id, reason: "missed", system: .unanswered)
        return
      }
      if call.test { return }
      self.api(call)?.send("GET", "current") { result in
        DispatchQueue.main.async { self.ringingChecked(call, result) }
      }
    }
  }

  private func ringingChecked(_ asked: Call, _ result: Result<[String: Any]?, Error>) {
    guard let call, call.id == asked.id, call.phase == .ringing else { return }
    switch result {
    case .failure(let error):
      // 网络不通就接着响；服务端明确说没有这通了才停。
      if (error as? HBIntercomHttpError)?.status == 401 { finish(call.id, reason: "remote", system: .remoteEnded) }
    case .success(let current):
      let mine = Self.state(of: Self.userGuid(inTicket: call.ticket), in: current)
      if mine == "joined" {
        finish(call.id, reason: "answeredElsewhere", system: .answeredElsewhere)
      } else if current?["endedAt"] is String || mine != "ringing" {
        finish(call.id, reason: "remote", system: mine == "declined" ? .declinedElsewhere : .remoteEnded)
      }
    }
  }

  private static func state(of userGuid: String?, in call: [String: Any]?) -> String? {
    (call?["participants"] as? [[String: Any]])?.first { person in
      (person["userGuid"] as? String)?.caseInsensitiveCompare(userGuid ?? "") == .orderedSame
    }?["state"] as? String
  }

  /// 令牌的第二段就是我的账号编号。
  private static func userGuid(inTicket ticket: String) -> String? {
    let parts = ticket.split(separator: ".")
    guard parts.count == 3 else { return nil }
    var text = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    text += String(repeating: "=", count: (4 - text.count % 4) % 4)
    return Data(base64Encoded: text).flatMap { String(data: $0, encoding: .utf8) }
  }

  // ───────── JS 打出去、挂断 ─────────

  /// 群聊服务已经把电话打出去了（或者中途加入成功了），这里报给系统，声音由系统来开。
  func startCall(id: UUID, ticket: String, kind: String, title: String) {
    if let call, call.id != id { end(call.id, reason: "hangup") }
    if call?.id == id { return }
    call = Call(id: id, ticket: ticket, kind: kind, outgoing: true, test: false, phase: .active)
    publish()
    let action = CXStartCallAction(call: id, handle: CXHandle(type: .generic, value: title))
    action.isVideo = kind == "video"
    action.contactIdentifier = nil
    callController.request(CXTransaction(action: action)) { error in
      DispatchQueue.main.async {
        guard self.call?.id == id else { return }
        if error != nil {
          // 系统的来电界面用不了（模拟器、个别地区）：电话照打，声音自己开。
          self.call?.systemManaged = false
          self.activateAudioOurselves()
          return
        }
        let update = CXCallUpdate()
        update.localizedCallerName = title
        update.hasVideo = kind == "video"
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        self.provider?.reportCall(with: id, updated: update)
        #if targetEnvironment(simulator)
        // 模拟器接受这通电话，但从来不开声音。
        self.activateAudioOurselves()
        #endif
      }
    }
  }

  /// 打出去的电话有人接了：系统从这一刻开始计时。
  func setConnected(id: UUID) {
    guard let call, call.id == id, call.outgoing, call.systemManaged else { return }
    provider?.reportOutgoingCall(with: id, connectedAt: nil)
  }

  /// hangup = 我自己挂的，要告诉服务端；其它都是服务端或对方先结束的，只收本机。
  func end(_ id: UUID, reason: String) {
    guard let call, call.id == id else { return }
    if reason == "hangup" {
      if !call.systemManaged {
        leave(call)
        finish(id, reason: "hangup")
        return
      }
      callController.request(CXTransaction(action: CXEndCallAction(call: id))) { error in
        guard error != nil else { return }
        DispatchQueue.main.async {
          guard let call = self.call, call.id == id else { return }
          self.leave(call)
          self.finish(id, reason: "hangup", system: .remoteEnded)
        }
      }
      return
    }
    finish(id, reason: reason, system: reason == "failed" ? .failed : .remoteEnded)
  }

  /// 收掉本机的这一通。system 不为空时要告诉系统（用户在系统界面上自己点的挂断不用再报）。
  private func finish(_ id: UUID, reason: String, system: CXCallEndedReason? = nil) {
    guard let call, call.id == id else { return }
    if let system, call.systemManaged { provider?.reportCall(with: id, endedAt: nil, reason: system) }
    ringTimer?.invalidate()
    ringTimer = nil
    self.call = nil
    finished.append(id)
    if finished.count > 20 { finished.removeFirst() }
    if !call.systemManaged { deactivateAudioOurselves() }
    publish()
    if !call.test {
      emit?("onCallEnded", ["callId": id.uuidString.lowercased(), "reason": reason])
    }
  }

  private func api(_ call: Call) -> HBCallApi? {
    HBCallStore.apiBaseUrl.map { HBCallApi(apiBaseUrl: $0, ticket: call.ticket) }
  }

  /// 告诉服务端我挂了 / 不接。锁着屏时 App 随时会被挂起，向系统多要几秒把它发完；发不出去就再试两次。
  private func leave(_ call: Call, attempt: Int = 0) {
    guard !call.test, let api = api(call) else { return }
    var task = UIBackgroundTaskIdentifier.invalid
    task = UIApplication.shared.beginBackgroundTask(withName: "hb-call-leave") {
      UIApplication.shared.endBackgroundTask(task)
    }
    api.send("POST", "leave") { result in
      DispatchQueue.main.async {
        if case .failure(let error) = result, !(error is HBIntercomHttpError), attempt < 2 {
          DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.leave(call, attempt: attempt + 1) }
        }
        UIApplication.shared.endBackgroundTask(task)
      }
    }
  }

  // ───────── 静音、免提 ─────────

  func setMuted(id: UUID, muted: Bool) {
    guard let call, call.id == id, call.muted != muted else { return }
    if call.systemManaged {
      callController.request(CXTransaction(action: CXSetMutedCallAction(call: id, muted: muted))) { error in
        if error != nil { DispatchQueue.main.async { self.applyMuted(id, muted) } }
      }
    } else {
      applyMuted(id, muted)
    }
  }

  private func applyMuted(_ id: UUID, _ muted: Bool) {
    guard call?.id == id else { return }
    call?.muted = muted
    publish()
  }

  func setSpeaker(_ on: Bool) {
    speaker = on
    if audioActive { applyRoute() }
  }

  /// 只在「免提」和「跟着系统走」之间切：接了蓝牙耳机时关掉免提就回到耳机。
  private func applyRoute() {
    try? AVAudioSession.sharedInstance().overrideOutputAudioPort(speaker ? .speaker : .none)
  }

  // ───────── 声音 ─────────

  /// 类别要在系统开声音之前设好；开和关都由系统来（CallKit 的规矩），自己不激活。
  private func configureAudio(_ call: Call) {
    speaker = call.kind == "video"
    try? AVAudioSession.sharedInstance().setCategory(
      .playAndRecord, mode: call.kind == "video" ? .videoChat : .voiceChat, options: [.allowBluetoothHFP]
    )
  }

  private func activateAudioOurselves() {
    guard let call, !audioActive else { return }
    configureAudio(call)
    try? AVAudioSession.sharedInstance().setActive(true)
    audioActivated()
  }

  private func deactivateAudioOurselves() {
    audioActive = false
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  private func audioActivated() {
    audioActive = true
    // 视频默认免提。接着蓝牙或有线耳机就不抢，声音留在耳机里。
    let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
    if speaker && outputs.contains(where: { $0.portType != .builtInReceiver && $0.portType != .builtInSpeaker }) {
      speaker = false
    }
    applyRoute()
    publish()
  }

  // ───────── 系统来电界面的回调 ─────────

  func providerDidReset(_ provider: CXProvider) {
    guard let call else { return }
    leave(call)
    finish(call.id, reason: "hangup")
  }

  func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
    guard let call, call.id == action.callUUID else {
      action.fail()
      return
    }
    configureAudio(call)
    action.fulfill()
    provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: nil)
  }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard var call, call.id == action.callUUID else {
      action.fail()
      return
    }
    if call.test {
      action.fulfill()
      finish(call.id, reason: "hangup", system: .remoteEnded)
      return
    }
    guard let api = api(call) else {
      action.fail()
      finish(call.id, reason: "failed", system: .failed)
      return
    }
    ringTimer?.invalidate()
    call.phase = .answering
    self.call = call
    publish()
    configureAudio(call)
    HBCallHeadless.startIfNeeded()
    api.send("POST", "answer", json: ["deviceId": HBCallStore.deviceId]) { result in
      DispatchQueue.main.async {
        guard self.call?.id == call.id else {
          action.fail()
          return
        }
        switch result {
        case .success(let joined?):
          self.call?.phase = .active
          self.call?.joined = (try? JSONSerialization.data(withJSONObject: joined))
            .flatMap { String(data: $0, encoding: .utf8) }
          action.fulfill()
          self.publish()
        case .success(nil), .failure:
          action.fail()
          let elsewhere: Bool
          if case .failure(let error) = result {
            elsewhere = (error as? HBIntercomHttpError)?.errorCode == "CHAT_CALL_ANSWERED_ELSEWHERE"
          } else {
            elsewhere = false
          }
          self.finish(
            call.id, reason: elsewhere ? "answeredElsewhere" : "failed", system: elsewhere ? .answeredElsewhere : .failed
          )
        }
      }
    }
  }

  /// 锁屏、来电界面上点的拒接或挂断，和 App 里点的挂断，都到这里。
  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    if let call, call.id == action.callUUID {
      leave(call)
      finish(call.id, reason: call.phase == .ringing ? "declined" : "hangup")
    }
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    applyMuted(action.callUUID, action.isMuted)
    action.fulfill()
  }

  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    audioActivated()
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    audioActive = false
    publish()
  }
}
