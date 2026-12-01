# 第二个 React Native Surface 接入说明

当前版本在 UIKit external scene 中保留本地媒体与等待占位，并在 JavaScript
完成 AppRegistry 注册后，通过 Expo 的 `rootViewFactory` 挂载第二个 Fabric
root view。React root 实际完成首帧 effect 后再回报 rendered handshake；
在此之前状态保持 `connecting`，不会提前报告 `ready`。

## 当前阻塞

React Native 0.81 的 `RCTRootViewFactory` 提供
`viewWithModuleName:initialProperties:launchOptions:`。本模块使用公开的
`ExpoAppDelegate.factory.rootViewFactory` 创建 `HBExternalDisplay` root view，
并用 registration/rendered 两阶段 handshake 消除 scene 早于 JavaScript 注册的竞态。

注意：必须调用 `ExpoReactRootViewFactory.superView(withModuleName:...)`，不能调用
`view(withModuleName:...)`。后者会重新进入 Expo ReactDelegate handler 链，
expo-updates 会把它当成“主 root 启动”再次执行 `AppController.start()`，
release 包里触发 `precondition` 闪退（0.2.0 (13) 真机接外屏即崩溃的根因）。

## 后续挂载点

1. 用 iPad 真机和 USB-C/HDMI 外屏验证冷启动、热插拔、分辨率变化和断线。
2. 验证 Development Build 与 release/OTA bundle 都会导入原生客显适配器，
   从而执行 AppRegistry 注册。
3. 记录不同显示器分辨率下 UIKit 本地视频层与透明 React 广告窗口的对齐结果。

## 安卓平板（`android/`）

安卓没有 external display scene，模块自己用 `DisplayManager` 找带 `FLAG_PRESENTATION`
的屏（`DISPLAY_CATEGORY_PRESENTATION`，含热插拔与分辨率变化），每块屏一个
`Presentation`（`FLAG_NOT_FOCUSABLE | FLAG_NOT_TOUCHABLE`，不抢扫码枪按键与输入法焦点），
挂在当前 React Activity 的窗口令牌上；Activity 销毁前（`onActivityPreDestroyed`）先收起。

- 第二个 root 用 `ReactHost.createSurface(activity, "HBExternalDisplay", props)`：只在已运行的
  React 实例上新建 Fabric surface，不经过 `ReactActivityDelegate`，因此不会像 iOS 那样重新进入
  expo-updates 的主 root 启动链。实例未起来（`currentReactContext == null`）时不创建。
- surface 的 context 用主 Activity 而不是 Presentation：RN 的 `PixelUtil` / 文字测量用主屏密度，
  surface 布局约束用 surface context 的密度，二者必须一致，否则 HDMI 外屏（密度常为 1.0）上
  文字会相对方框放大。JS 按 `onLayout` 实测尺寸等比排版，与密度无关。
- 状态机 `HBExternalDisplaySession` 与 iOS 协调器同语义（producer epoch、revision 门槛、
  registration/rendered 两阶段握手），纯 Kotlin，JVM 单测覆盖。
- 原生层只画深色底和广告（图片后台按比例解码、视频 `MediaPlayer` + `TextureView` 静音循环，
  启动超时 5 秒、同一广告最多失败 2 次）；购物车与汇总全部由 React surface 画。与 iOS 的差异：
  React surface 就绪前没有 UIKit 那套交易兜底画面。
- 客显关闭时整屏纯黑而不是收起 Presentation：收起后系统会回落到镜像主屏，把收银画面投给顾客。
- Samsung 平板要关 DeX，否则外屏被 DeX 桌面占用，不出现在 presentation 屏列表里。

真机验证项（安卓）：冷启动、热插拔、分辨率变化、断线、OTA reload 后重建 surface、
广告图片 / 视频、收银主屏扫码与输入法焦点不受影响。

Expo Go 不包含本地模块，仍明确返回 `disconnected`。真机验证完成前，第二
surface 只能标记为“已实现且可编译，硬件验收未完成”，不能标记为物理外屏已通过。
