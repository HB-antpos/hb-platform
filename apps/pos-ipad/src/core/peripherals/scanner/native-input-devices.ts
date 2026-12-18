import { Platform } from "react-native";

import { drainImeFocusRecoveries, HID_KEYS_NATIVE_MODULE_NAME } from "./native-hid-keys";

/** 原生模块名与事件名，和 modules/hb-hid-keys 的 HBInputDevicesModule.kt 保持一致（有源码契约测试核对）。 */
export const INPUT_DEVICES_NATIVE_MODULE_NAME = "HBInputDevices";
export const INPUT_DEVICES_EVENT = "onInputDeviceEvent";

/** 原生传来的字段一律按 unknown 收，由日志层逐个校验。 */
export type NativeInputDevice = Readonly<{
  deviceId?: unknown;
  name?: unknown;
  vendorId?: unknown;
  productId?: unknown;
  descriptor?: unknown;
  sources?: unknown;
  keyboard?: unknown;
  isExternal?: unknown;
}>;

export type NativeUsbDevice = Readonly<{
  name?: unknown;
  vendorId?: unknown;
  productId?: unknown;
  /** 总线路径，如 /dev/bus/usb/001/004。 */
  deviceName?: unknown;
  deviceClass?: unknown;
  interfaceClasses?: unknown;
}>;

export type NativeInputDeviceEvent = NativeInputDevice &
  NativeUsbDevice &
  Readonly<{ type?: unknown; occurredAtMs?: unknown }>;

export type InputDevicesNativeModule = Readonly<{
  getInputDevices(): readonly NativeInputDevice[];
  getUsbDevices(): readonly NativeUsbDevice[];
  addListener(
    eventName: typeof INPUT_DEVICES_EVENT,
    listener: (event: NativeInputDeviceEvent) => void,
  ): Readonly<{ remove(): void }>;
}>;

/** 扫码拦截的按键处理计数（HBHidKeyStats.kt）：只有次数、原因和时间。 */
export type NativeScanKeyStats = Readonly<{
  windowStartedAtMs?: unknown;
  windowEndedAtMs?: unknown;
  scans?: unknown;
  interceptedKeys?: unknown;
  lastKeyAtMs?: unknown;
  passed?: unknown;
  dropped?: unknown;
  /** JS 侧补的：扫码锚点发现「没有控件拿焦点」后重新取焦点的次数（见 ImeResetAnchor）。 */
  imeFocusRecoveries?: unknown;
}>;

/** 主窗口当时有没有焦点、焦点在哪类控件上（只有类名）。 */
export type NativeWindowFocus = Readonly<{
  windowFocused?: unknown;
  focusedView?: unknown;
}>;

export type ScanKeyStatsSource = Readonly<{
  /** 取走自上次以来的计数；没有按键活动时各项为 0。 */
  drain(): NativeScanKeyStats | null | undefined;
  getWindowFocus?(): Promise<NativeWindowFocus>;
}>;

/**
 * 只有带 HBInputDevices 的安卓平板原生包返回模块。iPad 与旧安卓原生包（新 JS 经 OTA 发到旧包上）返回 null，
 * 调用方什么都不做。
 */
export function loadInputDevicesNativeModule(): InputDevicesNativeModule | null {
  return optionalAndroidModule<InputDevicesNativeModule>(INPUT_DEVICES_NATIVE_MODULE_NAME);
}

/** 旧安卓原生包有 HBHidKeys 但没有 drainKeyStats，一样返回 null。 */
export function loadScanKeyStatsSource(): ScanKeyStatsSource | null {
  const module = optionalAndroidModule<{
    drainKeyStats?: () => NativeScanKeyStats | null;
    getWindowFocus?: () => Promise<NativeWindowFocus>;
  }>(HID_KEYS_NATIVE_MODULE_NAME);
  if (typeof module?.drainKeyStats !== "function") return null;
  const drainNative = module.drainKeyStats.bind(module);
  // 补焦点次数和原生计数同一时刻取走，落在同一条汇总里，时间段才对得上。
  const drain = (): NativeScanKeyStats | null => {
    const stats = drainNative();
    const recoveries = drainImeFocusRecoveries();
    if (!stats || recoveries === 0) return stats;
    return { ...stats, imeFocusRecoveries: recoveries };
  };
  const getWindowFocus = module.getWindowFocus?.bind(module);
  return { drain, ...(getWindowFocus ? { getWindowFocus } : {}) };
}

function optionalAndroidModule<T>(name: string): T | null {
  if (Platform.OS !== "android") return null;
  // 同步 require：Node / Jest 测试不触碰 expo 原生入口。
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireOptionalNativeModule } = require("expo") as typeof import("expo");
  return requireOptionalNativeModule<T>(name);
}
