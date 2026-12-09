// 页面开着时让手机不自动锁屏（开通页的二维码要对着平板扫，店员同时在平板上连 Wi-Fi，常要一两分钟）。
// SDK 54 的线：expo-keep-awake 只装在 expo 包内部（App 代码 require 不到），但它的原生模块 ExpoKeepAwake 随 expo 一起链接进安装包。
// 这里直接按名取原生模块，调用 activate / deactivate（与 expo-keep-awake 自己的 JS 做法相同）；取不到就不常亮，页面照常可用。
import { useEffect } from "react";
import { requireOptionalNativeModule } from "expo";

interface KeepAwakeNative {
  activate?: (tag: string) => Promise<unknown>;
  deactivate?: (tag: string) => Promise<unknown>;
}

const TAG = "device-agent-enroll";

function loadKeepAwake(): KeepAwakeNative | null {
  try {
    return requireOptionalNativeModule<KeepAwakeNative>("ExpoKeepAwake");
  } catch {
    return null;
  }
}

/** active 为 true 时保持常亮；变 false 或页面卸载时恢复系统自动锁屏。 */
export function useDeviceAgentScreenAwake(active: boolean) {
  useEffect(() => {
    if (!active) return undefined;
    const keepAwake = loadKeepAwake();
    if (!keepAwake?.activate) return undefined;
    keepAwake.activate(TAG).catch(() => undefined);
    return () => {
      keepAwake.deactivate?.(TAG).catch(() => undefined);
    };
  }, [active]);
}
