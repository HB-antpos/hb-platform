import assert from "node:assert/strict";
import Module from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { installPrinterLinkRecorder, type PrinterLinkLogItem } from "./link-diagnostics";
import type { PrinterStatus, SavedPrinter } from "./types";

// iOS「空闲后先重连再打」：只对出过标签打印写入超时的手机启用。
// 本文件单独一个进程，api.ts 里「这台手机是否出过超时」的缓存从干净状态开始；
// 用例按顺序执行，前几条特意不触发本地存储读取，后面才读到「出过」。

function mockModule(name: string, exports: object) {
  const filename = require.resolve(name);
  const module = new Module(filename);
  module.filename = filename;
  module.loaded = true;
  module.exports = exports;
  require.cache[filename] = module;
}

async function run() {
  const saved: SavedPrinter = { name: "XP label", address: "label" };
  let nativeStatus: PrinterStatus;
  let events: string[];
  let connectErrors: Error[];
  let writeError: Error | null;
  let armedAtMs: number | null = 1_733_888_000_000;
  let armedReads = 0;
  const platform = { OS: "ios" };

  const print = async () => {
    events.push("print");
    if (writeError) throw writeError;
    return true;
  };

  mockModule("react-native", { Platform: platform });
  mockModule("./native", {
    getPrinterStatus: async () => ({ ...nativeStatus }),
    connectPrinter: async (address: string) => {
      events.push(`connect:${address}`);
      const error = connectErrors.shift();
      if (error) throw error;
      nativeStatus = { ...nativeStatus, connected: true, address };
      return true;
    },
    drainNativeLinkDiagnostics: async () => [],
    isBlePrintingSupported: () => true,
    disconnectPrinter: async () => {
      events.push("disconnect");
      nativeStatus = { ...nativeStatus, connected: false, address: null };
      return true;
    },
    printNativeProductLabel: print,
    printNativeDiscountLabel: print,
    printNativeClearanceLabel: print,
    printNativeBigDiscountLabel: print,
    printNativeWarehouseProductLabel: print,
    printNativeWarehouseLocationLabel: print,
    printRawCommand: print,
  });
  mockModule("./storage", {
    PrinterStorage: {
      getPrinter: async () => saved,
      setPrinter: async () => undefined,
      clearPrinter: async () => undefined,
      getReceiptPrinter: async () => null,
      setReceiptPrinter: async () => undefined,
      getIdleReconnectArmedAtMs: async () => { armedReads += 1; return armedAtMs; },
      setIdleReconnectArmedAtMs: async (value: number) => { armedAtMs = value; },
    },
  });
  mockModule("../ios-review/session", { isIosReviewSessionActive: () => false });
  const api = await import("./api");
  const { usePrinterStore } = await import("./state");
  const payload = { productName: "Test label", barcode: "1234567890128" };

  // 用假时钟推进「空闲了多久」；等待断开完成用的是真实定时器，不受影响。
  const realNow = Date.now;
  let now = 5_000_000;
  const stillDisconnecting = () =>
    Object.assign(new Error("Previous Bluetooth printer connection is still disconnecting. Please retry."), { code: "CONNECT_ERROR" });

  beforeEach(() => {
    Date.now = () => now;
    nativeStatus = { supported: true, enabled: true, connected: true, address: "label" };
    events = [];
    connectErrors = [];
    writeError = null;
    platform.OS = "ios";
    usePrinterStore.setState({ savedPrinter: saved, status: "connected", autoReconnectPaused: false, lastError: null, hydrated: true });
  });
  afterEach(() => {
    Date.now = realNow;
    installPrinterLinkRecorder(null);
  });

  test("安卓不受影响：空闲多久都直接写入", async () => {
    platform.OS = "android";
    await api.printProductLabelPayload(payload);
    now += 10 * 60_000;
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["print", "print"]);
    assert.equal(armedReads, 0, "安卓不读「是否出过超时」");
  });

  test("iOS 连接刚用过（不到 30 秒）：直接写入，不重连", async () => {
    now += 29_000;
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["print"]);
    assert.equal(armedReads, 0, "没到空闲阈值就不必读本地存储");
  });

  test("iOS 出过超时的手机：空闲满 30 秒后先断开重连再写入，诊断里记为 idle-refresh", async () => {
    const emitted: PrinterLinkLogItem[] = [];
    let clock = 1_000_000;
    let ids = 0;
    installPrinterLinkRecorder({
      now: () => (clock += 1_000),
      newId: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, "0")}`,
      emit: (item) => emitted.push(item),
      context: () => ({ environment: "test", appVersion: "1.0.15+70" }),
    });
    now += 30_000;
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["disconnect", "connect:label", "print"]);
    assert.equal(armedReads, 1);
    assert.equal(usePrinterStore.getState().status, "connected");

    // 刚打过：紧接着的下一张直接写入。
    now += 5_000;
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["disconnect", "connect:label", "print", "print"]);
    assert.equal(armedReads, 1, "是否出过超时只读一次本地存储");

    // 让这次打印失败，借失败日志里的事件序列确认重连的发起方。
    now += 5_000;
    writeError = Object.assign(new Error("Bluetooth printer write timed out."), { code: "PRINT_TIMEOUT" });
    await assert.rejects(api.printProductLabelPayload(payload), /timed out/);
    const logged = emitted[0].properties.events as { kind: string; trigger?: string }[];
    assert.ok(
      logged.some((event) => event.kind === "connect.ok" && event.trigger === "idle-refresh"),
      "重连在诊断里要能和普通补连接区分开",
    );
  });

  test("iOS 撞上「上一个连接还在断开中」：等一下重试，成功后照常写入", async () => {
    // 上一条用例以写入失败收尾，连接已作废：先正常补连一次，回到热连接。
    await api.printProductLabelPayload(payload);
    events = [];
    now += 45_000;
    connectErrors = [stillDisconnecting(), stillDisconnecting()];
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["disconnect", "connect:label", "connect:label", "connect:label", "print"]);
    assert.equal(usePrinterStore.getState().status, "connected");
  });

  test("iOS 重连失败：不写入，错误标记为「还没发出任何数据」，恢复后可再打", async () => {
    now += 45_000;
    connectErrors = [Object.assign(new Error("Bluetooth printer connection timed out."), { code: "CONNECT_TIMEOUT" })];
    const before = api.getPrintedLabelCount();
    let caught: unknown;
    await api.printProductLabelPayload(payload).catch((error: unknown) => { caught = error; });
    assert.match(String((caught as Error)?.message), /connection timed out/);
    assert.equal(api.isPrinterConnectFailureBeforeSend(caught), true);
    assert.deepEqual(events, ["disconnect", "connect:label"]);
    assert.equal(api.getPrintedLabelCount(), before, "没有标签被发出");

    events = [];
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["connect:label", "print"]);
  });

  test("iOS 用户已暂停自动重连：不主动重连，沿用原有的拦截提示", async () => {
    now += 45_000;
    usePrinterStore.setState({ autoReconnectPaused: true, status: "paused" });
    await assert.rejects(api.printProductLabelPayload(payload), /auto-connect is paused/);
    assert.deepEqual(events, []);
  });
}

void run();
