import * as Application from "expo-application";
import { type Href, useRouter } from "expo-router";
import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";

import { useZellerHideSdkUiControl } from "./zeller-hide-sdk-ui";
import { ZellerTerminalBoundary, useZellerTerminalBoundary } from "./zeller-terminal-boundary";

import { zellerTerminalRegistry } from "@/features/payments/zeller/zeller-terminal-registry";
import type { ZellerSdkVendor } from "@/features/zeller-probe/zeller-sdk-host";

/**
 * 设置页的 Zeller 页签（配对、启用）在所有构建里都开放，正式版（production）也一样，iPad 与安卓平板一致。
 *
 * 中文注释：
 * 1. 以前正式版要靠构建变量 `EXPO_PUBLIC_HBPOS_ENABLE_ZELLER=1`（EAS 档位 `production-zeller`）才显示页签，
 *    这个开关跟着 JS 包走：普通 production 包、不带开关的 OTA 都会把页签藏起来（安卓平板就是这样丢的）。
 *    现在改为一律开放，不再依赖任何构建变量，也就不会因为出包、发 OTA 时漏带变量而消失。
 * 2. 页签能不能操作仍由登录员工的「设置支付终端」权限决定（见设置页 PaymentsPane），这里不放宽权限。
 * 3. 不加载 SDK 的约定不变：只有打开 Zeller 页签或设置里启用了 Zeller 才加载，没用 Zeller 的门店不受影响。
 * 4. Zeller 验证页（zeller-probe，会不建订单直接扣款）仍只在非 production 构建里开放，与这里无关。
 */
const ZELLER_SETTINGS_AVAILABLE = true;

/**
 * 包在整个 App 的根上：全 App 只有这一处 Zeller SDK。
 *
 * 中文注释：
 * 1. 必须在根上。SDK 的登录窗口和刷卡窗口是它自己渲染的全屏弹层，设置页配对和收银页刷卡都要用；
 *    而且全 App 只能有一个 SDK 实例，两个实例会各开一个 WebView，互相抢同一台刷卡机。
 * 2. 默认不加载。SDK 只在两种情况下加载：有人打开了设置里的 Zeller 页签，或运行时提出需要 Zeller 终端
 *    （设置里启用了 Zeller、或有 Zeller 的付款要核实）。没用到 Zeller 的门店完全不受影响。
 * 3. SDK 就绪后把终端登记给运行时，收款适配器才发得出请求；卸载时注销。
 */
export function ZellerAppBoundary({ children }: Readonly<{ children: ReactNode }>) {
  const router = useRouter();
  const vendor = useMemo<ZellerSdkVendor>(
    () => ({
      vendorName: "Hot Bargain",
      vendorApplicationName: "HB POS iPad",
      vendorApplicationVersion: Application.nativeApplicationVersion ?? "0.0.0",
      vendorDeviceType: "tablet",
    }),
    [],
  );
  const openNetworkCheck = useMemo(() => () => router.push("/network-check" as Href), [router]);
  // 「收款时不弹出 Zeller 窗口」：本机设置，随根组件一起读取并同步给运行时。
  const hideSdkUi = useZellerHideSdkUiControl();
  return (
    <ZellerTerminalBoundary
      hideSdkUi={hideSdkUi}
      onOpenNetworkCheck={openNetworkCheck}
      settingsTabAvailable={ZELLER_SETTINGS_AVAILABLE}
      vendor={vendor}
    >
      <ZellerTerminalRegistrar />
      {children}
    </ZellerTerminalBoundary>
  );
}

/** 运行时提出需要终端时加载 SDK；SDK 就绪后把终端登记给运行时。不渲染任何界面。 */
export function ZellerTerminalRegistrar() {
  const boundary = useZellerTerminalBoundary();
  const wanted = useSyncExternalStore(
    zellerTerminalRegistry.subscribe,
    zellerTerminalRegistry.isWanted,
    zellerTerminalRegistry.isWanted,
  );
  const activate = boundary?.activate;
  useEffect(() => {
    if (wanted) activate?.();
  }, [activate, wanted]);

  const terminal = boundary?.state.status === "ready" ? boundary.state.terminal : null;
  useEffect(
    () => (terminal ? zellerTerminalRegistry.register(terminal) : undefined),
    [terminal],
  );
  return null;
}
