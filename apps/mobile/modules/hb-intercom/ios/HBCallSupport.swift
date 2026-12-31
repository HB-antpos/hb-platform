import Foundation
import Security

/// 这台手机接电话要用的东西。锁屏时被来电推送叫醒的进程里可能没有 JS，原生层靠它去接听和拒接。
/// 里面没有登录令牌：每通电话的令牌（ticket）随推送一起来，只管那一通。
enum HBCallStore {
  private static let defaults = UserDefaults.standard
  private static let prefix = "hbCall."

  /// 群聊接口前缀，到 /chat-api/v1 为止，不带结尾的斜杠。没有 = 没登录或没有通话权限，来电一律不接。
  static var apiBaseUrl: String? {
    defaults.string(forKey: prefix + "apiBaseUrl").flatMap { $0.isEmpty ? nil : $0 }
  }

  /// 这台手机的固定编号，重装才会变。服务端靠它认「在哪台手机上接的」。
  static let deviceId: String = {
    let key = prefix + "deviceId"
    if let stored = defaults.string(forKey: key), !stored.isEmpty { return stored }
    let created = UUID().uuidString.lowercased()
    defaults.set(created, forKey: key)
    return created
  }()

  static func configure(apiBaseUrl: String, labels: [String: String]) {
    defaults.set(apiBaseUrl, forKey: prefix + "apiBaseUrl")
    defaults.set(labels, forKey: prefix + "labels")
  }

  static func clear() {
    defaults.removeObject(forKey: prefix + "apiBaseUrl")
    defaults.removeObject(forKey: prefix + "labels")
  }

  /// 来电界面上的字由 JS 按当时的语言存下来（原生层没有 App 的翻译表）；没存过的用英文兜底。
  static func label(_ key: String, _ fallback: String) -> String {
    let labels = defaults.dictionary(forKey: prefix + "labels") as? [String: String]
    return labels?[key].flatMap { $0.isEmpty ? nil : $0 } ?? fallback
  }
}

/// 原生层用这一通的令牌调的那几个接口。回调在 URLSession 的后台队列上。
struct HBCallApi {
  private static let urlSession = URLSession(configuration: .ephemeral)
  let apiBaseUrl: String
  let ticket: String

  func send(
    _ method: String, _ path: String, json: [String: Any]? = nil,
    completion: @escaping (Result<[String: Any]?, Error>) -> Void
  ) {
    guard let url = URL(string: "\(apiBaseUrl)/calls/rt/\(path)") else {
      completion(.failure(URLError(.badURL)))
      return
    }
    var request = URLRequest(url: url)
    request.httpMethod = method
    request.timeoutInterval = 10
    request.setValue("Call \(ticket)", forHTTPHeaderField: "Authorization")
    if let json {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try? JSONSerialization.data(withJSONObject: json)
    }
    HBCallApi.urlSession.dataTask(with: request) { data, response, error in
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
}
