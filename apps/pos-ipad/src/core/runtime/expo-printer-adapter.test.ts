import assert from "node:assert/strict";
import test from "node:test";

import { PrinterNativeUnavailableError } from "../peripherals/printer/native";

import { createLazyHbPrinterAdapter } from "./lazy-printer-adapter";

test("Expo 打印加载器延迟解析 HbPrinter，缺少原生模块不会使启动崩溃", async () => {
  let loaderCalls = 0;
  let moduleName: string | undefined;
  const adapter = createLazyHbPrinterAdapter((name) => {
    loaderCalls += 1;
    moduleName = name;
    throw new Error("HbPrinter is unavailable on this build.");
  });

  assert.equal(loaderCalls, 0, "创建运行时适配器不得加载或操作硬件");
  assert.equal(await adapter.getStatus(), "unavailable");
  assert.equal(loaderCalls, 1);
  await assert.rejects(
    () => adapter.scan(5_000),
    PrinterNativeUnavailableError,
  );
  await assert.rejects(
    () => adapter.connect("printer-1"),
    PrinterNativeUnavailableError,
  );
  assert.equal(loaderCalls, 1);
  assert.equal(moduleName, "HbPrinter");
});

test("每次扫描前先执行 beforeScan（Android 授权框），再调用原生扫描", async () => {
  const events: string[] = [];
  const adapter = createLazyHbPrinterAdapter(
    () => {
      events.push("load-native");
      throw new Error("HbPrinter is unavailable on this build.");
    },
    async () => {
      events.push("before-scan");
    },
  );

  await assert.rejects(() => adapter.scan(5_000), PrinterNativeUnavailableError);
  await assert.rejects(() => adapter.connect("printer-1"), PrinterNativeUnavailableError);
  await assert.rejects(() => adapter.scan(5_000), PrinterNativeUnavailableError);

  // 连接不触发授权框，只有用户主动扫描时才请求。
  assert.deepEqual(events, ["before-scan", "load-native", "before-scan"]);
});

/** 假原生模块：getStatus 返回给定连接状态，addListener 记录监听器供测试手动推送事件。 */
function fakeNativePrinterModule(connection: "disconnected" | "ready") {
  const listeners = new Map<string, (event: unknown) => void>();
  let removed = 0;
  return {
    module: {
      getStatus: async () => ({
        supported: true,
        enabled: true,
        connection,
        peripheralId: connection === "ready" ? "AA:BB" : null,
        writeMode: null,
      }),
      addListener: (name: string, listener: (event: unknown) => void) => {
        listeners.set(name, listener);
        return {
          remove: () => {
            removed += 1;
            listeners.delete(name);
          },
        };
      },
    },
    emit: (name: string, event: unknown) => listeners.get(name)?.(event),
    listenerCount: () => listeners.size,
    removedCount: () => removed,
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("顶栏观察打印机状态时不加载原生模块，等别处用到打印机后才补推当前状态并跟随事件", async () => {
  const native = fakeNativePrinterModule("ready");
  let loaderCalls = 0;
  const adapter = createLazyHbPrinterAdapter(() => {
    loaderCalls += 1;
    return native.module;
  });
  const seen: string[] = [];

  const unsubscribe = adapter.observeStatus((status) => seen.push(status));
  await flush();
  assert.equal(loaderCalls, 0, "只观察不得加载原生模块（iOS 加载即弹蓝牙授权框）");
  assert.deepEqual(seen, []);

  // 设置页 / 打印第一次用到打印机：模块解析后补推一次当前状态。
  assert.equal(await adapter.getStatus(), "ready");
  await flush();
  assert.equal(loaderCalls, 1);
  assert.deepEqual(seen, ["ready"]);

  // 之后跟随原生连接状态事件；printerError 不折算成「故障」。
  native.emit("printerStatus", {
    reason: "disconnected",
    supported: true,
    enabled: true,
    connection: "disconnected",
    peripheralId: null,
    writeMode: null,
  });
  native.emit("printerError", { code: "PRINTER_SCAN_FAILED", message: "x" });
  assert.deepEqual(seen, ["ready", "disconnected"]);

  unsubscribe();
  assert.equal(native.listenerCount(), 0, "退订后应移除原生监听");
  native.emit("printerStatus", {
    reason: "connected",
    supported: true,
    enabled: true,
    connection: "ready",
    peripheralId: "AA:BB",
    writeMode: null,
  });
  assert.deepEqual(seen, ["ready", "disconnected"]);
});

test("模块已解析后再观察：立即补读一次当前状态", async () => {
  const native = fakeNativePrinterModule("disconnected");
  const adapter = createLazyHbPrinterAdapter(() => native.module);
  await adapter.getStatus();

  const seen: string[] = [];
  const unsubscribe = adapter.observeStatus((status) => seen.push(status));
  await flush();
  assert.deepEqual(seen, ["disconnected"]);
  unsubscribe();
});

test("补读的旧状态晚于连接事件到达时，以事件为准", async () => {
  const native = fakeNativePrinterModule("disconnected");
  const adapter = createLazyHbPrinterAdapter(() => native.module);
  const seen: string[] = [];
  adapter.observeStatus((status) => seen.push(status));

  // 触发解析（挂接 + 补读），补读结果尚未回来时先到一条「就绪」事件。
  const pending = adapter.getStatus();
  native.emit("printerStatus", {
    reason: "connected",
    supported: true,
    enabled: true,
    connection: "ready",
    peripheralId: "AA:BB",
    writeMode: null,
  });
  await pending;
  await flush();
  assert.deepEqual(seen, ["ready"]);
});
