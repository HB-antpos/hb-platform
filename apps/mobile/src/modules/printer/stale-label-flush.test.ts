import assert from "node:assert/strict";
import Module from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { installPrinterLinkRecorder, type PrinterLinkLogItem } from "./link-diagnostics";
import type { PrinterStatus, SavedPrinter } from "./types";

// iOS「写入超时后，下一张之前先把打印机里的半张标签冲掉」。
// 本文件单独一个进程，api.ts 里「有没有待冲刷的残留」从干净状态开始；用例按顺序执行。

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
  let rawCommands: string[];
  let labelError: Error | null;
  let rawError: Error | null;
  const platform = { OS: "ios" };

  const printLabel = async () => {
    events.push("label");
    if (labelError) throw labelError;
    return true;
  };
  const timeout = (userInfo?: Record<string, unknown>) =>
    Object.assign(new Error("Bluetooth printer write timed out."), { code: "PRINT_TIMEOUT", ...(userInfo ? { userInfo } : {}) });

  mockModule("react-native", { Platform: platform });
  mockModule("./native", {
    getPrinterStatus: async () => ({ ...nativeStatus }),
    connectPrinter: async (address: string) => {
      events.push(`connect:${address}`);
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
    printNativeProductLabel: printLabel,
    printNativeDiscountLabel: printLabel,
    printNativeClearanceLabel: printLabel,
    printNativeBigDiscountLabel: printLabel,
    printNativeWarehouseProductLabel: printLabel,
    printNativeWarehouseLocationLabel: printLabel,
    printRawCommand: async (command: string) => {
      events.push("raw");
      rawCommands.push(command);
      if (rawError) throw rawError;
      return true;
    },
  });
  mockModule("./storage", {
    PrinterStorage: {
      getPrinter: async () => saved,
      setPrinter: async () => undefined,
      clearPrinter: async () => undefined,
      getReceiptPrinter: async () => null,
      setReceiptPrinter: async () => undefined,
      getIdleReconnectArmedAtMs: async () => null,
      setIdleReconnectArmedAtMs: async () => undefined,
    },
  });
  mockModule("../ios-review/session", { isIosReviewSessionActive: () => false });
  const api = await import("./api");
  const { usePrinterStore } = await import("./state");
  const payload = { productName: "Test label", barcode: "1234567890128" };

  /** 把一段填充拆开核对：一行标签开头 + 若干行「64 个 0」，返回填充的 0 的总数。 */
  const zerosInFlush = (command: string) => {
    const lines = command.split("\r\n");
    assert.equal(lines.pop(), "", "填充以换行结尾");
    assert.match(lines.shift() ?? "", /^! 0 200 200 \d+ 1$/, "填充以一行标签开头行起头");
    for (const line of lines) assert.equal(line, "0".repeat(64));
    return lines.length * 64;
  };

  beforeEach(() => {
    nativeStatus = { supported: true, enabled: true, connected: true, address: "label" };
    events = [];
    rawCommands = [];
    labelError = null;
    rawError = null;
    platform.OS = "ios";
    usePrinterStore.setState({ savedPrinter: saved, status: "connected", autoReconnectPaused: false, lastError: null, hydrated: true });
  });
  afterEach(() => {
    installPrinterLinkRecorder(null);
  });

  test("没出过超时：直接打印，不发填充", async () => {
    await api.printProductLabelPayload(payload);
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["label", "label"]);
  });

  test("安卓写入超时：下一张照常打印，不发填充", async () => {
    platform.OS = "android";
    labelError = timeout();
    await assert.rejects(api.printProductLabelPayload(payload), /timed out/);
    labelError = null;
    events = [];
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["connect:label", "label"]);
  });

  test("iOS 写入超时（旧原生包，不知道上一张多大）：下一张之前先发 32KB 填充，只发一次，诊断里记一条", async () => {
    const emitted: PrinterLinkLogItem[] = [];
    let clock = 1_000_000;
    let ids = 0;
    installPrinterLinkRecorder({
      now: () => (clock += 1_000),
      newId: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, "0")}`,
      emit: (item) => emitted.push(item),
      context: () => ({ environment: "test", appVersion: "1.0.15+70" }),
    });
    labelError = timeout();
    await assert.rejects(api.printProductLabelPayload(payload), /timed out/);
    labelError = null;
    events = [];

    const before = api.getPrintedLabelCount();
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["connect:label", "raw", "label"], "重连后先发填充，再发标签");
    assert.equal(zerosInFlush(rawCommands[0]), 32 * 1024);
    assert.equal(api.getPrintedLabelCount(), before + 1, "填充不算一张标签");

    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["connect:label", "raw", "label", "label"], "冲过一次就不再发");

    // 再让一张失败，借失败日志里的事件序列确认「发过填充」留了痕迹。
    // 打印失败日志有最小间隔，把时钟拨到间隔之后，第二次失败才会单独出一条。
    clock += 60 * 60_000;
    labelError = timeout();
    await assert.rejects(api.printProductLabelPayload(payload), /timed out/);
    const logged = emitted[emitted.length - 1].properties.events as { kind: string; bytes?: number }[];
    assert.ok(logged.some((event) => event.kind === "print.flush" && event.bytes === 32 * 1024));
  });

  test("iOS 新原生包带回上一张的总字节数：填充不少于那张的大小", async () => {
    // 上一条用例以超时收尾：先打一张把那次的残留冲掉。
    await api.printProductLabelPayload(payload);
    labelError = timeout({ waiting: "ack", totalBytes: 17_000, sentBytes: 2_048 });
    await assert.rejects(api.printProductLabelPayload(payload), /timed out/);
    labelError = null;
    rawCommands = [];
    await api.printProductLabelPayload(payload);
    assert.equal(rawCommands.length, 1);
    const zeros = zerosInFlush(rawCommands[0]);
    assert.ok(zeros >= 17_000 && zeros < 17_000 + 64, `填充 ${zeros} 字节`);
  });

  test("iOS 新原生包说一个字节都没发出去：打印机里没有残留，不发填充", async () => {
    labelError = timeout({ waiting: "ready", totalBytes: 17_000, sentBytes: 0 });
    await assert.rejects(api.printProductLabelPayload(payload), /timed out/);
    labelError = null;
    events = [];
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["connect:label", "label"]);
  });

  test("iOS 填充本身发送失败：这次不出标签，下次仍先发填充", async () => {
    labelError = timeout();
    await assert.rejects(api.printProductLabelPayload(payload), /timed out/);
    labelError = null;
    events = [];

    rawError = Object.assign(new Error("No Bluetooth printer is connected."), { code: "PRINT_ERROR" });
    await assert.rejects(api.printProductLabelPayload(payload), /No Bluetooth printer/);
    assert.deepEqual(events, ["connect:label", "raw", "disconnect"], "填充没发出去就不发标签");

    rawError = null;
    events = [];
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["connect:label", "raw", "label"]);
  });

  test("iOS 超时后换了打印机：不向新打印机发填充", async () => {
    labelError = timeout();
    await assert.rejects(api.printProductLabelPayload(payload), /timed out/);
    labelError = null;
    events = [];
    usePrinterStore.setState({ savedPrinter: { name: "Other", address: "other" } });
    await api.printProductLabelPayload(payload);
    assert.deepEqual(events, ["connect:other", "label"]);

    // 换回原来那台也不再补发：标记已经清掉。
    usePrinterStore.setState({ savedPrinter: saved, status: "disconnected" });
    events = [];
    await api.printProductLabelPayload(payload);
    assert.ok(!events.includes("raw"));
  });
}

void run();
