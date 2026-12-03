import { useEffect } from "react";

import {
  isSameBleScannerIndicator,
  toBleScannerIndicatorSnapshot,
} from "./ble-scanner-indicator";
import { usePosShellStore } from "./pos-shell-store";

import { usePosRuntime } from "@/core/runtime/pos-runtime-context";

/**
 * 把「数据模式」蓝牙扫码枪的连接状态投影到 UI 壳，供顶栏图标显示。
 * 安卓平板保存了经典蓝牙串口枪时显示它，否则显示 BLE 枪；两种服务都没有（旧原生包）时不显示图标。
 */
export function BleScannerStatusBridge() {
  const runtime = usePosRuntime();
  const ble = runtime.services?.scanner.ble ?? null;
  const spp = runtime.services?.scanner.spp ?? null;
  const setBleScanner = usePosShellStore((state) => state.setBleScanner);
  const setBleScannerReconnect = usePosShellStore((state) => state.setBleScannerReconnect);

  useEffect(() => {
    // 串口枪服务总是排在前面判断：保存了串口枪就以它为准。
    const shown = () => (spp?.getStatus().saved ? spp : (ble ?? spp));
    if (!shown()) {
      setBleScanner(null);
      setBleScannerReconnect(null);
      return undefined;
    }

    // 顶栏点按重连：控制器会先取消旧的挂起请求再直连，并立即推送「连接中」作为反馈；
    // 失败只体现在状态上（回到休眠 / 重连中），这里吞掉 rejection 避免未处理的 Promise。
    setBleScannerReconnect(() => {
      void shown()?.reconnect().catch(() => undefined);
    });

    // 控制器状态频繁推送（RSSI、最近扫码时间），只在顶栏关心的字段变化时才写入 store。
    const publish = (status: Parameters<typeof toBleScannerIndicatorSnapshot>[0]) => {
      // 连接方式跟着「正在显示的服务」走：显示串口枪就是经典蓝牙，否则是低功耗蓝牙。
      const next = toBleScannerIndicatorSnapshot(status, shown() === spp ? "spp" : "ble");
      const current = usePosShellStore.getState().bleScanner;
      if (!isSameBleScannerIndicator(current, next)) setBleScanner(next);
    };

    // subscribeStatus 注册后不会立即回调：先取一次初值，否则启动时已连上的枪会一直不显示。
    publish(shown()!.getStatus());
    const unsubscribes = [ble, spp].map((source) =>
      source?.subscribeStatus((status) => {
        // 推送来自正在显示的服务就用推送值；来自另一个服务时（例如刚忘记串口枪）改读该显示的那个。
        const service = shown();
        if (service) publish(service === source ? status : service.getStatus());
      }),
    );
    return () => {
      unsubscribes.forEach((unsubscribe) => unsubscribe?.());
      setBleScanner(null);
      setBleScannerReconnect(null);
    };
  }, [ble, spp, setBleScanner, setBleScannerReconnect]);

  return null;
}
