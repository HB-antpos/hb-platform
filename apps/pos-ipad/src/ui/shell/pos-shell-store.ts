import { create } from "zustand";

import type { BleScannerIndicatorSnapshot } from "./ble-scanner-indicator";
import type { PeripheralConnection } from "./peripheral-connection";
import type { RestartReminderSnapshot } from "./restart-reminder";

import type { DisplayStatus, PrinterStatus } from "@/core/contracts";
import type { ScannerCaptureStatus } from "@/core/peripherals/scanner";

export type ConnectivityStatus = "checking" | "online" | "offline";
export type DeviceGateStatus =
  | "unregistered"
  | "pending-approval"
  | "authorized"
  | "locked";
export type PendingSyncStatus =
  | Readonly<{ kind: "checking" }>
  | Readonly<{ kind: "ready"; count: number }>
  | Readonly<{ kind: "unavailable" }>;

export type TerminalPresentation = Readonly<{
  storeName: string | null;
  deviceCode: string;
}>;

/**
 * 顶栏「更新」胶囊（目前只有安卓平板会写入）：
 * downloading = 后台下载中（percent 为 null 表示进度未知）；ready = 已下载好，点开提示卡；
 * failed = 下载失败，点一下重试。
 */
export type AppUpdateIndicatorSnapshot =
  | Readonly<{ state: "downloading"; percent: number | null }>
  | Readonly<{ state: "ready" }>
  | Readonly<{ state: "failed" }>;

type PosShellState = {
  connectivity: ConnectivityStatus;
  deviceGate: DeviceGateStatus;
  pendingSync: PendingSyncStatus;
  printer: PrinterStatus;
  /** 已保存打印机的连接方式（USB / 低功耗蓝牙 / 经典蓝牙）；null = 没保存打印机，顶栏只显示打印机图标。 */
  printerConnection: PeripheralConnection | null;
  scanner: ScannerCaptureStatus;
  /** BLE 扫码枪连接状态；null = 本机没有 BLE 服务，顶栏不显示该图标。 */
  bleScanner: BleScannerIndicatorSnapshot | null;
  /** 顶栏点按重连 BLE 扫码枪的入口；null = 没有 BLE 服务。由 BleScannerStatusBridge 注册。 */
  bleScannerReconnect: (() => void) | null;
  /**
   * 顶栏「未配对」点按打开配对面板的入口；null = 当前页面没有配对面板，「未配对」不可点。
   * 设备注册页（新设备进不了登录页 / 设置页）和订货登录页 / 订货工作台（不用收银员登录）会登记。
   */
  bleScannerOpenPairing: (() => void) | null;
  display: DisplayStatus;
  terminalPresentation: TerminalPresentation | null;
  /** 顶栏「更新」胶囊；null = 不显示（iPad 恒为 null）。由 AppUpdateGateBridge 写入。 */
  appUpdate: AppUpdateIndicatorSnapshot | null;
  /** 点按「更新」胶囊的动作；null = 当前状态不可点（下载中）。 */
  appUpdatePress: (() => void) | null;
  /**
   * 安卓平板 APK（原生包）更新的胶囊状态，由 AndroidApkUpdateBridge 写入；
   * 与 OTA 同时存在时顶栏优先显示它（装新 APK 会连带换上新的内嵌 JS）。
   */
  apkUpdate: AppUpdateIndicatorSnapshot | null;
  apkUpdatePress: (() => void) | null;
  /** 顶栏「建议重启」胶囊；null = 不显示。由 RestartReminderBridge 写入（设备连续运行 ≥7 天）。 */
  restartReminder: RestartReminderSnapshot | null;
  /** 点按「建议重启」胶囊的动作（弹说明）；与 restartReminder 同步写入。 */
  restartReminderPress: (() => void) | null;
  setConnectivity(status: ConnectivityStatus): void;
  setDeviceGate(status: DeviceGateStatus): void;
  setPendingSync(status: PendingSyncStatus): void;
  setPrinter(status: PrinterStatus): void;
  setPrinterConnection(connection: PeripheralConnection | null): void;
  setScanner(status: ScannerCaptureStatus): void;
  setBleScanner(status: BleScannerIndicatorSnapshot | null): void;
  setBleScannerReconnect(reconnect: (() => void) | null): void;
  setBleScannerOpenPairing(openPairing: (() => void) | null): void;
  setDisplay(status: DisplayStatus): void;
  setTerminalPresentation(
    terminalPresentation: TerminalPresentation | null,
  ): void;
  setAppUpdate(
    appUpdate: AppUpdateIndicatorSnapshot | null,
    press: (() => void) | null,
  ): void;
  setApkUpdate(
    apkUpdate: AppUpdateIndicatorSnapshot | null,
    press: (() => void) | null,
  ): void;
  setRestartReminder(
    restartReminder: RestartReminderSnapshot | null,
    press: (() => void) | null,
  ): void;
  reset(): void;
};

const initialStatus = {
  connectivity: "checking",
  deviceGate: "unregistered",
  pendingSync: { kind: "checking" },
  printer: "disconnected",
  printerConnection: null,
  scanner: "inactive",
  bleScanner: null,
  bleScannerReconnect: null,
  bleScannerOpenPairing: null,
  display: "disconnected",
  terminalPresentation: null,
  appUpdate: null,
  appUpdatePress: null,
  apkUpdate: null,
  apkUpdatePress: null,
  restartReminder: null,
  restartReminderPress: null,
} as const;

export const usePosShellStore = create<PosShellState>((set) => ({
  ...initialStatus,
  setConnectivity: (connectivity) => set({ connectivity }),
  setDeviceGate: (deviceGate) => set({ deviceGate }),
  setPendingSync: (pendingSync) => {
    if (
      pendingSync.kind === "ready" &&
      (!Number.isSafeInteger(pendingSync.count) || pendingSync.count < 0)
    ) {
      throw new TypeError("pending sync count must be a non-negative safe integer");
    }
    set({ pendingSync: Object.freeze({ ...pendingSync }) });
  },
  setPrinter: (printer) => set({ printer }),
  setPrinterConnection: (printerConnection) => set({ printerConnection }),
  setScanner: (scanner) => set({ scanner }),
  setBleScanner: (bleScanner) => set({ bleScanner }),
  setBleScannerReconnect: (bleScannerReconnect) => set({ bleScannerReconnect }),
  setBleScannerOpenPairing: (bleScannerOpenPairing) => set({ bleScannerOpenPairing }),
  setDisplay: (display) => set({ display }),
  setTerminalPresentation: (terminalPresentation) =>
    set({ terminalPresentation }),
  // 状态与点按动作一起写，避免顶栏出现「新版已就绪」却点不开的中间帧。
  setAppUpdate: (appUpdate, appUpdatePress) =>
    set({ appUpdate, appUpdatePress }),
  setApkUpdate: (apkUpdate, apkUpdatePress) =>
    set({ apkUpdate, apkUpdatePress }),
  setRestartReminder: (restartReminder, restartReminderPress) =>
    set({ restartReminder, restartReminderPress }),
  reset: () => set(initialStatus),
}));
