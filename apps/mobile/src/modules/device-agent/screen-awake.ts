// 页面开着时让手机不自动锁屏（开通页的二维码要对着平板扫，店员同时在平板上连 Wi-Fi，常要一两分钟）。
// expo-keep-awake 是 expo 自带的依赖：两端 autolinking 都会把它的原生模块打进安装包，用它不需要重建原生包。
// 仍按需加载并吞掉异常：万一哪个旧安装包里没有这个原生模块，只是不常亮，页面照常可用。
import { useEffect } from "react";

type KeepAwakeModule = Pick<typeof import("expo-keep-awake"), "activateKeepAwakeAsync" | "deactivateKeepAwake">;

const TAG = "device-agent-enroll";

function loadKeepAwake(): KeepAwakeModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- 按需加载，原生模块缺失时 require 会抛错，要能接住
    return require("expo-keep-awake") as KeepAwakeModule;
  } catch {
    return null;
  }
}

/** active 为 true 时保持常亮；变 false 或页面卸载时恢复系统自动锁屏。 */
export function useDeviceAgentScreenAwake(active: boolean) {
  useEffect(() => {
    if (!active) return undefined;
    const keepAwake = loadKeepAwake();
    if (!keepAwake) return undefined;
    keepAwake.activateKeepAwakeAsync(TAG).catch(() => undefined);
    return () => {
      keepAwake.deactivateKeepAwake(TAG).catch(() => undefined);
    };
  }, [active]);
}
