/**
 * hb-spp-scanner 原生模块 → SppScannerTransport 适配层。
 *
 * 只有带该模块的安卓平板原生包返回实例；iPad 与旧安卓原生包（新 JS 经 OTA 发过去）返回 null，
 * 设置页据此不显示「经典蓝牙扫码枪」卡片。
 */
import { PermissionsAndroid, Platform } from "react-native";

import type { SppPairedDevice, SppScannerTransport } from "./spp-scanner-controller";

export const SPP_SCANNER_NATIVE_MODULE_NAME = "HBSppScanner";
const DATA_EVENT = "onSppData";
const DISCONNECTED_EVENT = "onSppDisconnected";
/** Android 12 起连接已配对设备需要「附近的设备」运行时权限。 */
const NEARBY_DEVICES_MIN_API = 31;

type SppDataEvent = Readonly<{ address?: unknown; bytes?: unknown; receivedAtMs?: unknown }>;

type SppNativeModule = Readonly<{
  listPairedDevices(): Promise<readonly SppPairedDevice[]>;
  connect(address: string): Promise<void>;
  disconnect(): Promise<void>;
  addListener(eventName: string, listener: (event: SppDataEvent) => void): { remove(): void };
}>;

export function createSppScannerTransport(): SppScannerTransport | null {
  if (Platform.OS !== "android") return null;
  // 同步 require：Node / Jest 测试不触碰 expo 原生入口。
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireOptionalNativeModule } = require("expo") as typeof import("expo");
  const native = requireOptionalNativeModule<SppNativeModule>(SPP_SCANNER_NATIVE_MODULE_NAME);
  if (!native) return null;

  const subscribe = (eventName: string, listener: (event: SppDataEvent) => void) => {
    const subscription = native.addListener(eventName, listener);
    return () => subscription.remove();
  };

  return {
    ensurePermission: ensureConnectPermission,
    listPairedDevices: () => native.listPairedDevices(),
    connect: (address) => native.connect(address),
    disconnect: () => native.disconnect(),
    onData: (listener) =>
      subscribe(DATA_EVENT, (event) => {
        if (typeof event.address !== "string" || !Array.isArray(event.bytes)) return;
        listener(
          event.address,
          event.bytes as readonly number[],
          typeof event.receivedAtMs === "number" ? event.receivedAtMs : Date.now(),
        );
      }),
    onDisconnected: (listener) =>
      subscribe(DISCONNECTED_EVENT, (event) => {
        if (typeof event.address === "string") listener(event.address);
      }),
  };
}

async function ensureConnectPermission(): Promise<boolean> {
  const apiLevel =
    typeof Platform.Version === "number" ? Platform.Version : Number(Platform.Version);
  if (apiLevel < NEARBY_DEVICES_MIN_API) return true;
  const permission = PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT;
  if (!permission) return true;
  // 已授权时不再弹框：启动时的自动重连不打扰收银员。
  if (await PermissionsAndroid.check(permission)) return true;
  return (await PermissionsAndroid.request(permission)) === PermissionsAndroid.RESULTS.GRANTED;
}
