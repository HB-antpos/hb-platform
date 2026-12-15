import Foundation
import Security

/// 两端约定的声音格式：AAC-LC、16 kHz、单声道，每一帧前面带 7 字节 ADTS 头。
/// 带头的好处是每一段都能单独解码，声音流在任何位置断开也能重新对齐。安卓那边是同一套（HBIntercomAdts.kt）。
enum HBIntercomAdts {
  static let sampleRate = 16_000.0
  static let headerSize = 7
  static let framesPerPacket = 1_024
  /// 一帧 64 毫秒，攒 4 帧（约 256 毫秒）上传一次。
  static let framesPerChunk = 4

  static func header(payloadSize: Int) -> Data {
    let length = payloadSize + headerSize
    let profileLC = 2, frequencyIndex16k = 8, channels = 1
    return Data([
      0xFF,
      0xF1, // MPEG-4、无 CRC
      UInt8(((profileLC - 1) << 6) | (frequencyIndex16k << 2) | (channels >> 2)),
      UInt8(((channels & 3) << 6) | (length >> 11)),
      UInt8((length >> 3) & 0xFF),
      UInt8(((length & 7) << 5) | 0x1F),
      0xFC,
    ])
  }

  /// 把网络上陆续到的字节切回一帧一帧的 AAC（去掉 ADTS 头）。
  struct Parser {
    private var pending = [UInt8]()

    mutating func push(_ data: Data) -> [Data] {
      pending.append(contentsOf: data)
      var frames = [Data]()
      var position = 0
      while pending.count - position >= HBIntercomAdts.headerSize {
        let second = Int(pending[position + 1])
        // 同步字 12 位全 1、layer 两位是 0；对不上就往后挪一个字节重新找。
        if pending[position] != 0xFF || (second & 0xF6) != 0xF0 {
          position += 1
          continue
        }
        let headerSize = (second & 1) == 1 ? HBIntercomAdts.headerSize : HBIntercomAdts.headerSize + 2
        let frameLength = ((Int(pending[position + 3]) & 3) << 11)
          | (Int(pending[position + 4]) << 3)
          | ((Int(pending[position + 5]) & 0xE0) >> 5)
        if frameLength <= headerSize {
          position += 1
          continue
        }
        if pending.count - position < frameLength { break }
        frames.append(Data(pending[(position + headerSize)..<(position + frameLength)]))
        position += frameLength
      }
      pending.removeFirst(position)
      return frames
    }
  }
}

/// 这一次对讲的信息。锁屏时被推送叫醒的进程里没有 JS，原生层只靠它去取声音。
struct HBIntercomSession {
  /// 群聊接口前缀，到 /chat-api/v1 为止，不带结尾的斜杠。
  var apiBaseUrl: String
  /// 对讲令牌：只能调 intercom/rt 下面的接口，对讲一关就作废。
  var token: String
  var sessionId: String
  var conversationId: String
  var channelName: String
  var userGuid: String
  /// 有人点名只对我说时，锁屏上显示的名字，{name} 换成说话人。按 App 当时的语言存下来。
  var directedLabel: String

  func displayName(_ speakerName: String, directed: Bool) -> String {
    if speakerName.isEmpty { return channelName }
    return directed && directedLabel.contains("{name}")
      ? directedLabel.replacingOccurrences(of: "{name}", with: speakerName) : speakerName
  }

  /// 频道编号直接用群的编号：同一个门店群重开对讲还是同一个频道，不用先退再进。
  var channelUUID: UUID {
    UUID(uuidString: conversationId) ?? UUID(uuidString: "6F1A3C2E-0000-4000-8000-00000000A001")!
  }
}

/// 令牌放钥匙串，其余放 UserDefaults。钥匙串用「第一次解锁后可读」：锁屏时被叫醒也要读得到。
enum HBIntercomStore {
  private static let defaults = UserDefaults.standard
  private static let prefix = "hbIntercom."
  private static let keychainQuery: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "com.hbweb.intercom",
    kSecAttrAccount as String: "sessionToken",
  ]

  static func load() -> HBIntercomSession? {
    guard let apiBaseUrl = defaults.string(forKey: prefix + "apiBaseUrl") else { return nil }
    var query = keychainQuery
    query[kSecReturnData as String] = true
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
      let data = item as? Data, let token = String(data: data, encoding: .utf8), !token.isEmpty
    else { return nil }
    return HBIntercomSession(
      apiBaseUrl: apiBaseUrl,
      token: token,
      sessionId: defaults.string(forKey: prefix + "sessionId") ?? "",
      conversationId: defaults.string(forKey: prefix + "conversationId") ?? "",
      channelName: defaults.string(forKey: prefix + "channelName") ?? "",
      userGuid: defaults.string(forKey: prefix + "userGuid") ?? "",
      directedLabel: defaults.string(forKey: prefix + "directedLabel") ?? ""
    )
  }

  static func save(_ session: HBIntercomSession) {
    SecItemDelete(keychainQuery as CFDictionary)
    var item = keychainQuery
    item[kSecValueData as String] = Data(session.token.utf8)
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(item as CFDictionary, nil)
    defaults.set(session.apiBaseUrl, forKey: prefix + "apiBaseUrl")
    defaults.set(session.sessionId, forKey: prefix + "sessionId")
    defaults.set(session.conversationId, forKey: prefix + "conversationId")
    defaults.set(session.channelName, forKey: prefix + "channelName")
    defaults.set(session.userGuid, forKey: prefix + "userGuid")
    defaults.set(session.directedLabel, forKey: prefix + "directedLabel")
  }

  static func clear() {
    SecItemDelete(keychainQuery as CFDictionary)
    for key in ["apiBaseUrl", "sessionId", "conversationId", "channelName", "userGuid", "directedLabel"] {
      defaults.removeObject(forKey: prefix + key)
    }
  }

  /// 开发包用苹果的测试推送环境，TestFlight / App Store 包用正式环境；服务端按这个选地址。
  /// 上架的包里没有 embedded.mobileprovision，读不到就是正式环境。
  static let usesSandboxPush: Bool = {
    #if targetEnvironment(simulator)
    return true
    #else
    guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
      let data = try? Data(contentsOf: url),
      let text = String(data: data, encoding: .isoLatin1)
    else { return false }
    return text.range(
      of: "<key>aps-environment</key>\\s*<string>development</string>", options: .regularExpression
    ) != nil
    #endif
  }()
}

/// 服务端明确拒绝（有状态码和错误码）。网络不通是普通的 URLError。
struct HBIntercomHttpError: Error {
  let status: Int
  let errorCode: String
  let message: String

  /// 令牌作废说明这一次对讲已经被关了（下班、被顶掉、被管理员关）。
  var sessionEnded: Bool { status == 401 || errorCode == "CHAT_INTERCOM_SESSION_ENDED" }
}

/// 原生层用对讲令牌调的那几个接口。
final class HBIntercomApi {
  private static let urlSession = URLSession(configuration: .ephemeral)
  private let session: HBIntercomSession

  init(_ session: HBIntercomSession) {
    self.session = session
  }

  func request(_ method: String, _ path: String, body: Data? = nil, contentType: String? = nil) -> URLRequest {
    var request = URLRequest(url: URL(string: "\(session.apiBaseUrl)/intercom/rt/\(path)")!)
    request.httpMethod = method
    request.timeoutInterval = 10
    request.setValue("Intercom \(session.token)", forHTTPHeaderField: "Authorization")
    if let contentType { request.setValue(contentType, forHTTPHeaderField: "Content-Type") }
    request.httpBody = body
    return request
  }

  static func failure(_ response: HTTPURLResponse, _ data: Data?) -> HBIntercomHttpError {
    let body = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
    return HBIntercomHttpError(
      status: response.statusCode,
      errorCode: body?["errorCode"] as? String ?? "",
      message: body?["message"] as? String ?? ""
    )
  }

  /// 成功时回 data 里的对象（没有就是 nil）。回调在 URLSession 的后台队列上。
  func send(
    _ method: String, _ path: String, json: [String: Any]? = nil, raw: Data? = nil,
    completion: @escaping (Result<[String: Any]?, Error>) -> Void
  ) {
    let body = raw ?? json.flatMap { try? JSONSerialization.data(withJSONObject: $0) }
    let type = raw != nil ? "application/octet-stream" : (json != nil ? "application/json" : nil)
    HBIntercomApi.urlSession.dataTask(with: request(method, path, body: body, contentType: type)) { data, response, error in
      guard let http = response as? HTTPURLResponse else {
        completion(.failure(error ?? URLError(.badServerResponse)))
        return
      }
      guard (200..<300).contains(http.statusCode) else {
        completion(.failure(HBIntercomApi.failure(http, data)))
        return
      }
      let envelope = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
      completion(.success(envelope?["data"] as? [String: Any]))
    }.resume()
  }

  /// 分次取：有新声音立刻回，没有最多等 2 秒。
  func poll(talkId: String, from: Int, completion: @escaping (Result<(Data, Int, Bool), Error>) -> Void) {
    HBIntercomApi.urlSession.dataTask(with: request("GET", "talk/\(talkId)/audio?from=\(from)&poll=true")) { data, response, error in
      guard let http = response as? HTTPURLResponse else {
        completion(.failure(error ?? URLError(.badServerResponse)))
        return
      }
      guard (200..<300).contains(http.statusCode) else {
        completion(.failure(HBIntercomApi.failure(http, data)))
        return
      }
      let next = http.value(forHTTPHeaderField: "X-Intercom-Next-Seq").flatMap(Int.init) ?? from
      completion(.success((data ?? Data(), next, http.value(forHTTPHeaderField: "X-Intercom-Ended") == "true")))
    }.resume()
  }
}

/// 取一句话的声音：先用长响应（服务端有声音就往下写，说完才关）；
/// 一个字节都没拿到就断了，说明中间有东西把长响应攒着不放，改成分次取。
final class HBIntercomReceiver: NSObject, URLSessionDataDelegate {
  private let api: HBIntercomApi
  private let talkId: String
  private let onData: (Data) -> Void
  private let onEnd: (Error?) -> Void
  private var urlSession: URLSession?
  private var received = false
  private var rejected: HTTPURLResponse?
  private var errorBody = Data()
  private var cancelled = false
  // 一句话最长 30 秒，留点余量；到点不管怎样都收。
  private let deadline = Date().addingTimeInterval(40)

  init(api: HBIntercomApi, talkId: String, onData: @escaping (Data) -> Void, onEnd: @escaping (Error?) -> Void) {
    self.api = api
    self.talkId = talkId
    self.onData = onData
    self.onEnd = onEnd
  }

  func start() {
    var request = api.request("GET", "talk/\(talkId)/audio?from=0")
    // 服务端 3 秒没声音就收回话语权，8 秒收不到东西可以认为连接坏了。
    request.timeoutInterval = 8
    let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
    urlSession = session
    session.dataTask(with: request).resume()
  }

  func cancel() {
    cancelled = true
    urlSession?.invalidateAndCancel()
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) { rejected = http }
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    if rejected != nil {
      errorBody.append(data)
    } else if !data.isEmpty {
      received = true
      onData(data)
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    session.finishTasksAndInvalidate()
    if cancelled { return }
    if let rejected {
      onEnd(HBIntercomApi.failure(rejected, errorBody))
    } else if error != nil && !received {
      poll(from: 0)
    } else {
      onEnd(nil)
    }
  }

  private func poll(from: Int) {
    if cancelled { return }
    if Date() > deadline {
      onEnd(nil)
      return
    }
    api.poll(talkId: talkId, from: from) { [weak self] result in
      guard let self, !self.cancelled else { return }
      switch result {
      case .failure(let error):
        self.onEnd(error)
      case .success(let (data, next, ended)):
        if !data.isEmpty { self.onData(data) }
        if ended { self.onEnd(nil) } else { self.poll(from: next) }
      }
    }
  }
}

/// 一段一段按顺序上传。网络抖了同一段再传一次（服务端对重复的段是幂等的）；被服务端拒绝就整句停下。
final class HBIntercomUploader {
  private let api: HBIntercomApi
  private let talkId: String
  private let onFailure: (Error) -> Void
  private let queue = DispatchQueue(label: "hb.intercom.upload")
  private var seq = 0
  private var failed = false

  init(api: HBIntercomApi, talkId: String, onFailure: @escaping (Error) -> Void) {
    self.api = api
    self.talkId = talkId
    self.onFailure = onFailure
  }

  func enqueue(_ chunk: Data) {
    queue.async {
      if self.failed { return }
      var error = self.upload(chunk)
      if let first = error, !(first is HBIntercomHttpError) { error = self.upload(chunk) }
      if let error {
        self.failed = true
        self.onFailure(error)
      } else {
        self.seq += 1
      }
    }
  }

  /// 排在所有还没传完的段后面执行。
  func finish(_ completion: @escaping () -> Void) {
    queue.async(execute: completion)
  }

  private func upload(_ chunk: Data) -> Error? {
    let done = DispatchSemaphore(value: 0)
    var failure: Error?
    api.send("POST", "talk/\(talkId)/audio?seq=\(seq)", raw: chunk) { result in
      if case .failure(let error) = result { failure = error }
      done.signal()
    }
    done.wait()
    return failure
  }
}
