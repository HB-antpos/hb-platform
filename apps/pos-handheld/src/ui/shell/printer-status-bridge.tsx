import { useEffect } from "react";

import { usePosShellStore } from "./pos-shell-store";

import { usePosRuntime } from "@/core/runtime/pos-runtime-context";

/**
 * 把小票打印机的蓝牙连接状态投影到 UI 壳，供顶栏「打印机」胶囊显示。
 * 只观察不加载：打印、设置页等真正用到打印机之前保持「未连接」，不为顶栏提前触碰蓝牙。
 */
export function PrinterStatusBridge() {
  const runtime = usePosRuntime();
  const observer = runtime.services?.printerStatus ?? null;
  const setPrinter = usePosShellStore((state) => state.setPrinter);

  useEffect(() => {
    if (!observer) {
      setPrinter("disconnected");
      return undefined;
    }
    const unsubscribe = observer.observeStatus(setPrinter);
    return () => {
      unsubscribe();
      setPrinter("disconnected");
    };
  }, [observer, setPrinter]);

  return null;
}
