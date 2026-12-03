import { AppState } from "react-native";

import type { BleScannerStorage } from "../ble/ble-scanner-controller";
import { BleScannerService, type BleScannerServiceOptions } from "../ble/ble-scanner-service";
import type { HidScannerRouter } from "../hid-scanner";

import { SppScannerController } from "./spp-scanner-controller";
import { createSppScannerTransport } from "./spp-scanner-transport";

/**
 * 组装安卓平板的经典蓝牙串口扫码枪服务。投递与提示逻辑复用 BleScannerService：
 * 串口扫码枪和 BLE 扫码枪一样不经过键盘，按「数据模式」投给持有扫码场景的页面。
 * iPad 与没带 hb-spp-scanner 的旧安卓原生包返回 null。
 */
export function createSppScannerService(
  input: Readonly<{
    router: HidScannerRouter;
    storage: BleScannerStorage;
    loadExcludedPeripheralIds?: BleScannerServiceOptions["loadExcludedPeripheralIds"];
    log?: BleScannerServiceOptions["log"];
  }>,
): BleScannerService | null {
  const transport = createSppScannerTransport();
  if (!transport) return null;
  return new BleScannerService({
    controller: new SppScannerController({ transport, storage: input.storage }),
    router: input.router,
    ...(input.loadExcludedPeripheralIds
      ? { loadExcludedPeripheralIds: input.loadExcludedPeripheralIds }
      : {}),
    ...(input.log ? { log: input.log } : {}),
    // 回到前台立即重试；进后台停止重试。
    subscribeForeground: (listener) => {
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") listener();
      });
      return () => subscription.remove();
    },
    subscribeBackground: (listener) => {
      const subscription = AppState.addEventListener("change", (state) => {
        if (state !== "active") listener();
      });
      return () => subscription.remove();
    },
  });
}
