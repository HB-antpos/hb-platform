import { useEffect, useRef } from "react";
import { Platform } from "react-native";

import { printerConnectionOfPeripheralId } from "./peripheral-connection";
import { usePosShellStore } from "./pos-shell-store";

import { usePosRuntime } from "@/core/runtime/pos-runtime-context";

/**
 * 把小票打印机的蓝牙连接状态投影到 UI 壳，供顶栏「打印机」胶囊显示。
 * 只观察不加载：打印、设置页等真正用到打印机之前保持「未连接」，不为顶栏提前触碰蓝牙。
 *
 * 同时跟随已保存打印机的连接方式（USB / 低功耗蓝牙 / 经典蓝牙），顶栏据此显示连接方式图标：
 * 启动时与每次打印机状态变化时读一次小票设置，设置页保存后由订阅立即推送。
 */
export function PrinterStatusBridge() {
  const runtime = usePosRuntime();
  const observer = runtime.services?.printerStatus ?? null;
  const receiptSettings = runtime.services?.receiptSettings ?? null;
  const setPrinter = usePosShellStore((state) => state.setPrinter);
  const setPrinterConnection = usePosShellStore((state) => state.setPrinterConnection);
  const printer = usePosShellStore((state) => state.printer);
  // 每收到一次保存推送加一；补读开始后若有新推送，补读结果作废，避免旧值盖掉刚保存的新值。
  const savedVersion = useRef(0);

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

  useEffect(() => {
    if (!receiptSettings?.subscribe) return undefined;
    const unsubscribe = receiptSettings.subscribe((settings) => {
      savedVersion.current += 1;
      setPrinterConnection(
        printerConnectionOfPeripheralId(settings.peripheralId, Platform.OS === "android"),
      );
    });
    return () => {
      unsubscribe();
    };
  }, [receiptSettings, setPrinterConnection]);

  useEffect(() => {
    if (!receiptSettings) {
      setPrinterConnection(null);
      return undefined;
    }
    let active = true;
    const version = savedVersion.current;
    receiptSettings.get().then(
      (settings) => {
        if (!active || version !== savedVersion.current) return;
        setPrinterConnection(
          printerConnectionOfPeripheralId(settings.peripheralId, Platform.OS === "android"),
        );
      },
      // 本机库还没就绪等读取失败：保持原样，下次打印机状态变化再读。
      () => undefined,
    );
    return () => {
      active = false;
    };
    // printer 变化时补读一次：连上 / 断开往往伴随换了打印机。
  }, [printer, receiptSettings, setPrinterConnection]);

  useEffect(
    () => () => {
      setPrinterConnection(null);
    },
    [setPrinterConnection],
  );

  return null;
}
