import UIKit

@MainActor
public protocol HBPrimaryWindowAppDelegate: AnyObject {
  var window: UIWindow? { get set }
}

/**
 * Expo AppDelegate 拥有唯一的主 UIWindow 和 React Native root。
 * 该 delegate 只将既有主窗口接管到已连接的 application scene。
 */
@MainActor
public final class HBPrimarySceneDelegate: UIResponder, UIWindowSceneDelegate {
  public var window: UIWindow?

  /// 观察主窗口根控制器：expo-updates 异步启动完成后会整个换掉它。
  private var rootViewControllerObservation: NSKeyValueObservation?

  public func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard session.role == .windowApplication else { return }
    guard let windowScene = scene as? UIWindowScene else { return }
    guard
      let appDelegate =
        UIApplication.shared.delegate as? HBPrimaryWindowAppDelegate,
      let appWindow = appDelegate.window
    else {
      NSLog("[HBPrimarySceneDelegate] 主窗口不可用，拒绝创建第二个 root")
      return
    }
    if
      let existingWindowScene = appWindow.windowScene,
      existingWindowScene !== windowScene,
      existingWindowScene.session.role == .windowApplication,
      existingWindowScene.activationState != .unattached
    {
      NSLog("[HBPrimarySceneDelegate] 主窗口仍附着到另一主 Scene，拒绝接管")
      return
    }

    appWindow.windowScene = windowScene
    window = appWindow
    appWindow.makeKeyAndVisible()
    Self.registerExternalDisplayAccessory(on: appWindow.rootViewController)
    // expo-updates 先放占位根控制器，异步启动完成后整个换掉（iPadOS 27 真机上晚约 10 毫秒）；
    // 外屏登记挂在控制器上，只登记上面那一次会随占位控制器一起失效，外屏退回整屏镜像。
    rootViewControllerObservation = appWindow.observe(\.rootViewController) {
      observedWindow, _ in
      MainActor.assumeIsolated {
        NSLog(
          "[HBPrimarySceneDelegate] 主窗口根控制器已更换 root=%@",
          String(describing: observedWindow.rootViewController)
        )
        Self.registerExternalDisplayAccessory(
          on: observedWindow.rootViewController
        )
      }
    }

    forward(urlContexts: connectionOptions.urlContexts)
    for userActivity in connectionOptions.userActivities {
      forward(userActivity: userActivity)
    }
  }

  public func sceneDidDisconnect(_ scene: UIScene) {
    guard window?.windowScene === scene else { return }
    rootViewControllerObservation = nil
    window = nil
  }

  /// 同一时刻只保留一份外屏客显登记：记住已登记的根控制器和登记对象（iOS 27 类型，用 AnyObject 存）。
  private static weak var externalDisplayAccessoryOwner: UIViewController?
  private static var externalDisplayAccessoryRegistration: AnyObject?

  /**
   * iOS 27 SDK 编译的 App，系统不再仅凭 Info.plist 的 ExternalDisplayNonInteractive 场景清单建外屏场景：
   * 必须由界面上的 view controller 调 registerSceneAccessory 登记，否则 SpringBoard 只做整屏镜像
   * （iPadOS 27 M3 真机日志：登记了 non interactive presentation 却始终不向 App 要场景，随即 clone mirror）。
   * iPadOS 26 及以下仍按 Info.plist 自动连接，这里不做任何事。
   */
  private static func registerExternalDisplayAccessory(
    on controller: UIViewController?
  ) {
    #if compiler(>=6.4)
      if #available(iOS 27.0, *) {
        guard let controller else {
          NSLog("[HBPrimarySceneDelegate] 主窗口没有根控制器，无法登记外屏客显")
          return
        }
        // 主场景断开重连时根控制器不变，避免重复登记。
        if externalDisplayAccessoryOwner === controller,
          externalDisplayAccessoryRegistration != nil
        {
          return
        }
        // 根控制器换了：先撤掉旧控制器上的那一份（旧控制器若已释放，弱引用为空，这里跳过）。
        if let previousOwner = externalDisplayAccessoryOwner,
          let previousRegistration =
            externalDisplayAccessoryRegistration as? UISceneAccessoryRegistration
        {
          previousOwner.unregisterSceneAccessory(previousRegistration)
        }

        // 名称与 Info.plist 场景清单（plugins/with-hb-external-display.js）一致，同时显式指定代理类。
        let configuration = UISceneConfiguration(
          name: "HB External Customer Display",
          sessionRole: .windowExternalDisplayNonInteractive
        )
        configuration.delegateClass = HBExternalDisplaySceneDelegate.self

        let registration = controller.registerSceneAccessory(
          .externalNonInteractive(sceneConfiguration: configuration)
        )
        registration.isEnabled = true
        externalDisplayAccessoryOwner = controller
        externalDisplayAccessoryRegistration = registration
        NSLog(
          "[HBPrimarySceneDelegate] 已登记外屏客显 root=%@",
          String(describing: controller)
        )
      }
    #endif
  }

  public func scene(
    _ scene: UIScene,
    openURLContexts URLContexts: Set<UIOpenURLContext>
  ) {
    forward(urlContexts: URLContexts)
  }

  public func scene(
    _ scene: UIScene,
    continue userActivity: NSUserActivity
  ) {
    forward(userActivity: userActivity)
  }

  private func forward(urlContexts: Set<UIOpenURLContext>) {
    for context in urlContexts {
      _ = UIApplication.shared.delegate?.application?(
        UIApplication.shared,
        open: context.url,
        options: [:]
      )
    }
  }

  private func forward(userActivity: NSUserActivity) {
    _ = UIApplication.shared.delegate?.application?(
      UIApplication.shared,
      continue: userActivity,
      restorationHandler: { _ in }
    )
  }
}
