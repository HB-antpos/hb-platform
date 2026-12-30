import EXUpdates
import UIKit
internal import Expo

/// 没有界面也把 JS 跑起来。
///
/// 平时 JS 由界面（UIScene）连上时启动。锁着屏被来电推送叫醒时界面不一定会连上，而连通话、
/// 收发声音的代码在 JS 里，不先跑起来，锁屏上按了接听就没有声音。
/// 这里只启动 JS 引擎、不建界面；之后用户解锁打开 App，界面照常启动，用的是同一个引擎。
enum HBCallHeadless {
  private static var starter: UpdatesStarter?

  /// 只能在主线程调。已经在跑就什么都不做。
  static func startIfNeeded() {
    guard let factory = reactNativeFactory, !isRunning(factory) else { return }
    AppController.initializeWithoutStarting()
    let controller = AppController.sharedInstance
    if !controller.isActiveController || controller.launchAssetUrl() != nil {
      boot(factory)
      return
    }
    // 热更新已经在选包了：是界面那边启动的，它自己会把 JS 带起来。
    if controller.isStarted { return }
    let starter = UpdatesStarter()
    self.starter = starter
    controller.delegate = starter
    controller.start()
  }

  private static var reactNativeFactory: RCTReactNativeFactory? {
    (UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider)?.reactNativeFactory
  }

  /// 这个属性的类型没有对 Swift 公开，只能按名字取（expo-dev-launcher 也是这么取的）。
  private static func isRunning(_ factory: RCTReactNativeFactory) -> Bool {
    factory.rootViewFactory.value(forKey: "reactHost") != nil
  }

  private static func boot(_ factory: RCTReactNativeFactory) {
    factory.rootViewFactory.initializeReactHost(
      launchOptions: nil,
      bundleConfiguration: factory.bundleConfiguration,
      devMenuConfiguration: factory.devMenuConfiguration ?? .default()
    )
  }

  /// 等热更新选好用哪个包（只读本机，不联网），再启动 JS。
  private final class UpdatesStarter: NSObject, AppControllerDelegate {
    func appController(_ appController: AppControllerInterface, didStartWithSuccess success: Bool) {
      DispatchQueue.main.async {
        guard let factory = HBCallHeadless.reactNativeFactory else { return }
        let waiting = Self.windowsWaitingForUpdates()
        if waiting.isEmpty {
          if !HBCallHeadless.isRunning(factory) { HBCallHeadless.boot(factory) }
        } else {
          // 选包的这一小会儿界面正好连上了：它在等自己的「选好了」通知，而通知被这里收走了，得替它重新启动一次。
          for window in waiting { factory.startReactNative(withModuleName: "main", in: window, launchOptions: nil) }
        }
        HBCallHeadless.starter = nil
      }
    }

    private static func windowsWaitingForUpdates() -> [UIWindow] {
      UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .flatMap(\.windows)
        .filter { window in
          guard let root = window.rootViewController?.viewIfLoaded else { return false }
          return ([root] + root.subviews).contains { String(describing: type(of: $0)).contains("DeferredRCTRootView") }
        }
    }
  }
}
