import { Platform } from "react-native";

import type { RemoteAssistNativePort } from "./remote-assist-service";

/**
 * 只有安卓平板原生包带 HBRemoteAssist 模块（modules/hb-remote-assist）。
 * iPad 上 RustDesk 只能当主控端、不能被远程控制，所以 iOS 一律返回 null；
 * 旧安卓原生包同样拿不到模块，界面会提示「需要更新 HB POS 安装包」。
 */
export function loadRemoteAssistNativeModule(): RemoteAssistNativePort | null {
  if (Platform.OS !== "android") return null;
  // 同步 require：Node / Jest 测试不触碰 expo 原生入口。
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireOptionalNativeModule } = require("expo") as typeof import("expo");
  return requireOptionalNativeModule<RemoteAssistNativePort>("HBRemoteAssist");
}
