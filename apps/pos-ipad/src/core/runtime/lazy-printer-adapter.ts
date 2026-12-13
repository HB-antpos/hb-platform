import type { CashDrawerPort } from "@hb/pos-domain/core/contracts/drawer";
import type {
  PrinterPort,
  PrinterStatus,
} from "@hb/pos-domain/core/contracts/printer";

import {
  createDefaultHbPrinterAdapter,
  type HbPrinterNativeAdapter,
} from "../peripherals/printer/native";

export type RuntimePrinterAdapter = PrinterPort &
  Pick<CashDrawerPort, "open">;

/**
 * 只观察、不加载：供顶栏打印机状态使用。原生模块要等别处真正用到打印机才解析
 * （iOS 加载即创建蓝牙管理器，会弹系统蓝牙授权框），解析后补推一次当前状态，
 * 再跟随原生 printerStatus 事件。
 */
export type PrinterStatusObserver = Readonly<{
  observeStatus(listener: (status: PrinterStatus) => void): () => void;
}>;

export type LazyRuntimePrinterAdapter = RuntimePrinterAdapter &
  PrinterStatusObserver &
  Readonly<{
    /** 可指定连接超时；不传则用原生适配器的默认值。 */
    connect(peripheralId: string, timeoutMs?: number): Promise<void>;
  }>;

export type HbPrinterModuleLoader = (moduleName: "HbPrinter") => unknown;

/**
 * 将 Expo Modules 的解析延后至真正的连接、打印或开钱箱动作；运行时构造不触碰硬件。
 * beforeScan 在每次扫描前执行（Android 用于弹出系统蓝牙/定位授权框）。
 */
export function createLazyHbPrinterAdapter(
  loadNativeModule: HbPrinterModuleLoader,
  beforeScan?: () => Promise<void>,
): LazyRuntimePrinterAdapter {
  let adapter: HbPrinterNativeAdapter | undefined;
  // 观察者 → 挂到真实适配器后的退订函数；模块还没解析时为 null（只登记、不加载）。
  const observers = new Map<(status: PrinterStatus) => void, (() => void) | null>();

  const attach = (
    target: HbPrinterNativeAdapter,
    listener: (status: PrinterStatus) => void,
  ): (() => void) => {
    let sawEvent = false;
    const unsubscribe = target.subscribeConnection((status) => {
      sawEvent = true;
      listener(status);
    });
    // 订阅不会立即回调，先补读一次当前状态；若期间已收到事件，以事件为准，避免旧值覆盖新值。
    void target.getStatus().then(
      (status) => {
        if (!sawEvent && observers.has(listener)) listener(status);
      },
      () => undefined,
    );
    return unsubscribe;
  };

  const resolveAdapter = (): HbPrinterNativeAdapter => {
    if (!adapter) {
      const created = createDefaultHbPrinterAdapter(
        () => loadNativeModule("HbPrinter") as never,
      );
      adapter = created;
      // 首次解析时，把此前只登记未挂接的观察者接上。
      for (const listener of observers.keys()) {
        observers.set(listener, attach(created, listener));
      }
    }
    return adapter;
  };

  return {
    getStatus: () => resolveAdapter().getStatus(),
    scan: async (timeoutMs) => {
      await beforeScan?.();
      return resolveAdapter().scan(timeoutMs);
    },
    connect: (peripheralId, timeoutMs?: number) =>
      resolveAdapter().connect(peripheralId, timeoutMs),
    disconnect: () => resolveAdapter().disconnect(),
    print: (operationId, bytes) => resolveAdapter().print(operationId, bytes),
    open: (operationId) => resolveAdapter().open(operationId),
    subscribe: (listener) => resolveAdapter().subscribe(listener),
    observeStatus: (listener) => {
      observers.set(listener, null);
      if (adapter) observers.set(listener, attach(adapter, listener));
      return () => {
        observers.get(listener)?.();
        observers.delete(listener);
      };
    },
  };
}
