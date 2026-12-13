import assert from "node:assert/strict";
import test from "node:test";

import type { PrinterStatus } from "@hb/pos-domain/core/contracts/printer";

import { sanitizeProperties, type ApplicationLogDraft } from "../logging/application-log";

import { createLazyHbPrinterAdapter, type LazyRuntimePrinterAdapter } from "./lazy-printer-adapter";
import {
  PRINTER_CONNECT_BUDGET_MS,
  PRINTER_CONNECT_TIMEOUT_MS,
  PRINTER_RECONNECT_DELAYS_MS,
  PRINTER_RECONNECT_IDLE_AFTER_MS,
  PRINTER_RECONNECT_IDLE_DELAY_MS,
  PRINTER_RECONNECT_LOG_WINDOW_LIMIT,
  PRINTER_RECONNECT_START_DELAY_MS,
  PrinterAutoReconnect,
} from "./printer-auto-reconnect";

const SPP = "spp:DC:0D:30:F6:13:19";
const OTHER = "spp:28:D4:1E:51:50:C5";
const FIRST_DELAY = PRINTER_RECONNECT_DELAYS_MS[0];

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const coded = (code: string) => Object.assign(new Error(code), { code });

/** 手动推进的时钟与定时器。 */
class FakeClock {
  now = 1_000_000;
  private nextId = 1;
  readonly timers = new Map<number, { at: number; callback: () => void }>();

  setTimer = (callback: () => void, ms: number) => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.now + ms, callback });
    return id;
  };
  clearTimer = (handle: unknown) => {
    this.timers.delete(handle as number);
  };
  /** 距离下一次定时器还有多久；没有则为 null。 */
  get pendingMs(): number | null {
    const times = [...this.timers.values()].map((timer) => timer.at);
    return times.length ? Math.min(...times) - this.now : null;
  }
  async advance(ms: number): Promise<void> {
    const target = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort(([, left], [, right]) => left.at - right.at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.now = due[1].at;
      due[1].callback();
      await flush();
    }
    this.now = target;
    await flush();
  }
}

/**
 * 按原生层规则工作的假打印机：同一时刻只许一次连接、断开会取消进行中的连接、
 * 连接会先断开旧连接并把进行中的打印作废。
 */
class FakePrinter implements LazyRuntimePrinterAdapter {
  status: PrinterStatus = "disconnected";
  connectedId: string | null = null;
  connects: { id: string; timeoutMs: number | undefined }[] = [];
  /** 同步结束连接用；留空则连接一直挂起，由测试手动收尾。 */
  autoResult: "ok" | Error | null = "ok";
  interruptedPrints = 0;
  disconnects = 0;
  scans = 0;
  private pending: { id: string; resolve: () => void; reject: (error: Error) => void } | null = null;
  private printing: ((result: { status: "printed"; errorCode: null }) => void) | null = null;
  private readonly listeners = new Set<(status: PrinterStatus) => void>();

  emit(status: PrinterStatus) {
    this.status = status;
    if (status !== "ready") this.connectedId = null;
    for (const listener of this.listeners) listener(status);
  }
  getStatus = async () => this.status;
  connect = (id: string, timeoutMs?: number) => {
    if (this.status === "ready" && this.connectedId === id) return Promise.resolve();
    this.connects.push({ id, timeoutMs });
    if (this.pending) return Promise.reject(coded("PRINTER_CONNECT_IN_PROGRESS"));
    if (this.printing) this.interruptedPrints += 1;
    if (this.status === "ready") this.emit("disconnected");
    const promise = new Promise<void>((resolve, reject) => {
      this.pending = { id, resolve, reject };
    });
    this.emit("connecting");
    if (this.autoResult === "ok") this.succeed();
    else if (this.autoResult) this.fail(this.autoResult);
    return promise;
  };
  succeed() {
    const pending = this.pending!;
    this.pending = null;
    this.connectedId = pending.id;
    this.emit("ready");
    pending.resolve();
  }
  fail(error: Error) {
    const pending = this.pending!;
    this.pending = null;
    this.emit("failed");
    pending.reject(error);
  }
  disconnect = async () => {
    this.disconnects += 1;
    const pending = this.pending;
    this.pending = null;
    this.emit("disconnected");
    pending?.reject(coded("PRINTER_CONNECT_CANCELLED"));
  };
  scan = async () => {
    this.scans += 1;
    return [];
  };
  print = () =>
    new Promise<{ status: "printed"; errorCode: null }>((resolve) => {
      this.printing = resolve;
    });
  finishPrint() {
    this.printing!({ status: "printed", errorCode: null });
    this.printing = null;
  }
  open = async () => ({ status: "completed" as const, errorCode: null });
  subscribe = () => () => undefined;
  observeStatus = (listener: (status: PrinterStatus) => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  get observerCount() {
    return this.listeners.size;
  }
}

function setup(savedId: string | null = SPP) {
  const clock = new FakeClock();
  const native = new FakePrinter();
  const logs: ApplicationLogDraft[] = [];
  const saved = { id: savedId, error: null as Error | null, loads: 0 };
  let appActive: (active: boolean) => void = () => undefined;
  let settingsSaved: () => void = () => undefined;
  const controller = new PrinterAutoReconnect({
    printer: native,
    record: (draft) => logs.push(draft),
    now: () => clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return {
    clock,
    native,
    logs,
    saved,
    controller,
    printer: controller.printer,
    messages: () => logs.map((draft) => draft.message),
    setActive: (active: boolean) => appActive(active),
    saveSettings: () => settingsSaved(),
    start: () =>
      controller.start({
        loadPrinterId: async () => {
          saved.loads += 1;
          if (saved.error) throw saved.error;
          return saved.id;
        },
        subscribeAppActive: (listener) => {
          appActive = listener;
          return () => undefined;
        },
        subscribeSettingsSaved: (listener) => {
          settingsSaved = listener;
          return () => undefined;
        },
      }),
  };
}

/** 启动并等后台连上。 */
async function connected() {
  const env = setup();
  env.start();
  await env.clock.advance(PRINTER_RECONNECT_START_DELAY_MS);
  assert.equal(env.native.status, "ready");
  env.native.connects = [];
  env.logs.length = 0;
  return env;
}

test("启动后自动连上已保存的打印机，连上就不再重试", async () => {
  const env = setup();
  env.start();
  assert.equal(env.native.connects.length, 0, "启动当下不抢蓝牙");

  await env.clock.advance(PRINTER_RECONNECT_START_DELAY_MS);
  assert.deepEqual(env.native.connects, [{ id: SPP, timeoutMs: PRINTER_CONNECT_TIMEOUT_MS }]);
  assert.equal(env.clock.pendingMs, null);

  await env.clock.advance(60 * 60_000);
  assert.equal(env.native.connects.length, 1);
});

test("断开后自动重连：按间隔重试，打印机恢复后连上并停止", async () => {
  const env = await connected();
  env.native.autoResult = coded("PRINTER_CONNECT_FAILED");
  env.native.emit("disconnected");
  assert.equal(env.clock.pendingMs, FIRST_DELAY);

  for (const [index, delay] of PRINTER_RECONNECT_DELAYS_MS.entries()) {
    assert.equal(env.clock.pendingMs, delay);
    await env.clock.advance(delay);
    assert.equal(env.native.connects.length, index + 1);
  }
  // 之后一直按最后一档。
  assert.equal(env.clock.pendingMs, PRINTER_RECONNECT_DELAYS_MS.at(-1));

  env.native.autoResult = "ok";
  await env.clock.advance(PRINTER_RECONNECT_DELAYS_MS.at(-1)!);
  assert.equal(env.native.status, "ready");
  assert.equal(env.clock.pendingMs, null);

  // 一段断线只记「断开、第一次失败、恢复」三条，不刷日志。
  assert.deepEqual(env.messages(), [
    "Printer link lost.",
    "Printer automatic reconnect failed; retrying.",
    "Printer link restored.",
  ]);
  const restored = env.logs.at(-1)!.properties!;
  assert.equal(restored.trigger, "automatic");
  assert.equal(restored.failures, PRINTER_RECONNECT_DELAYS_MS.length);
  assert.equal(restored.printerId, SPP);
  assert.equal(restored.transport, "spp");
});

test("长时间连不上后放慢；回到前台重新快速找", async () => {
  const env = await connected();
  env.native.autoResult = coded("PRINTER_CONNECT_TIMEOUT");
  env.native.emit("disconnected");
  await env.clock.advance(PRINTER_RECONNECT_IDLE_AFTER_MS + 60_000);
  await env.clock.advance(env.clock.pendingMs!);
  assert.equal(env.clock.pendingMs, PRINTER_RECONNECT_IDLE_DELAY_MS);

  env.setActive(false);
  assert.equal(env.clock.pendingMs, null, "进后台不重试");
  env.native.connects = [];
  await env.clock.advance(60 * 60_000);
  assert.equal(env.native.connects.length, 0);

  env.setActive(true);
  assert.equal(env.clock.pendingMs, PRINTER_RECONNECT_START_DELAY_MS);
  env.native.autoResult = "ok";
  await env.clock.advance(PRINTER_RECONNECT_START_DELAY_MS);
  assert.equal(env.native.status, "ready");
});

test("没有保存打印机、或保存的是 USB 打印机时，后台不连接", async () => {
  for (const id of [null, "", "usb:1FC9-2016"]) {
    const env = setup(id);
    env.start();
    await env.clock.advance(10 * 60_000);
    assert.equal(env.native.connects.length, 0);
    assert.equal(env.clock.pendingMs, null);
    assert.equal(env.saved.loads, 1);

    // 保存了蓝牙打印机后开始连接。
    env.saved.id = SPP;
    env.saveSettings();
    await env.clock.advance(PRINTER_RECONNECT_START_DELAY_MS);
    assert.deepEqual(env.native.connects.map((call) => call.id), [SPP]);
  }
});

test("读不到打印设置时稍后再读，不会停住", async () => {
  const env = setup();
  env.saved.error = new Error("db busy");
  env.start();
  await env.clock.advance(PRINTER_RECONNECT_START_DELAY_MS);
  assert.equal(env.native.connects.length, 0);
  env.saved.error = null;
  await env.clock.advance(env.clock.pendingMs!);
  assert.equal(env.native.status, "ready");
});

test("安装包没有打印原生模块时不反复重试", async () => {
  const env = setup();
  env.native.autoResult = coded("PRINTER_NATIVE_UNAVAILABLE");
  env.start();
  await env.clock.advance(60 * 60_000);
  assert.equal(env.native.connects.length, 1);
  assert.deepEqual(env.logs, []);
});

test("打印进行中链路断开：后台等打印结束才重连，不打断它", async () => {
  const env = await connected();
  const printing = env.printer.print("job-1", new Uint8Array([1]));
  env.native.emit("disconnected");
  await env.clock.advance(5 * 60_000);
  assert.equal(env.native.connects.length, 0);

  env.native.finishPrint();
  await printing;
  assert.equal(env.clock.pendingMs, FIRST_DELAY);
  await env.clock.advance(FIRST_DELAY);
  assert.equal(env.native.status, "ready");
  assert.equal(env.native.interruptedPrints, 0);
});

test("后台正在连同一台时点打印：接着等这次结果，不会撞上「正在连接」", async () => {
  const env = await connected();
  env.native.autoResult = null;
  env.native.emit("disconnected");
  await env.clock.advance(FIRST_DELAY);
  assert.equal(env.native.connects.length, 1);

  const connecting = env.printer.connect(SPP);
  await flush();
  env.native.succeed();
  await connecting;
  assert.equal(env.native.connects.length, 1);
  assert.equal(env.native.disconnects, 0);
});

test("接着等的后台连接失败后，操作自己再连一次，合计不超过上限", async () => {
  const env = await connected();
  env.native.autoResult = null;
  env.native.emit("disconnected");
  await env.clock.advance(FIRST_DELAY);

  const connecting = env.printer.connect(SPP);
  await flush();
  env.clock.now += 11_000;
  env.native.fail(coded("PRINTER_CONNECT_TIMEOUT"));
  await flush();
  assert.equal(env.native.connects.length, 2);
  assert.equal(env.native.connects[1]!.timeoutMs, PRINTER_CONNECT_BUDGET_MS - 11_000);
  env.native.succeed();
  await connecting;
  assert.equal(env.native.status, "ready");
});

test("操作前连接偶发失败会再试一次；已知离线时只试一次", async () => {
  const env = setup();
  env.native.autoResult = null;
  // 没有启动后台重连也要生效。
  const first = env.printer.connect(SPP);
  await flush();
  env.clock.now += 7_700;
  env.native.fail(coded("PRINTER_CONNECT_FAILED"));
  await flush();
  assert.equal(env.native.connects.length, 2);
  assert.equal(env.native.connects[1]!.timeoutMs, PRINTER_CONNECT_BUDGET_MS - 7_700);
  env.native.fail(coded("PRINTER_CONNECT_FAILED"));
  await assert.rejects(first, { code: "PRINTER_CONNECT_FAILED" });

  const second = env.printer.connect(SPP);
  await flush();
  env.native.fail(coded("PRINTER_CONNECT_FAILED"));
  await assert.rejects(second, { code: "PRINTER_CONNECT_FAILED" });
  assert.equal(env.native.connects.length, 3, "刚确认连不上，不让收银员多等一轮");
});

test("剩余时间不够、重试没用的错误、USB 打印机：都不再试", async () => {
  const cases = [
    { id: SPP, code: "PRINTER_CONNECT_TIMEOUT", elapsed: 12_500 },
    { id: SPP, code: "PRINTER_SPP_PAIRING_REQUIRED", elapsed: 0 },
    { id: SPP, code: "PRINTER_BLUETOOTH_POWERED_OFF", elapsed: 0 },
    { id: "usb:1FC9-2016", code: "PRINTER_CONNECT_FAILED", elapsed: 0 },
  ];
  for (const { id, code, elapsed } of cases) {
    const env = setup();
    env.native.autoResult = null;
    const connecting = env.printer.connect(id);
    await flush();
    env.clock.now += elapsed;
    env.native.fail(coded(code));
    await assert.rejects(connecting, { code });
    assert.equal(env.native.connects.length, 1, code);
  }
});

test("两个操作同时连接：共用一次连接，失败后的补连也只发起一次", async () => {
  const env = setup();
  env.native.autoResult = null;
  const both = [env.printer.connect(SPP), env.printer.connect(SPP)];
  await flush();
  assert.equal(env.native.connects.length, 1);
  env.native.fail(coded("PRINTER_CONNECT_FAILED"));
  await flush();
  assert.equal(env.native.connects.length, 2);
  env.native.succeed();
  await Promise.all(both);
});

test("后台正在连旧打印机时，设置页连别的打印机或搜索：先取消后台那次", async () => {
  const env = await connected();
  env.native.autoResult = null;
  env.native.emit("disconnected");
  await env.clock.advance(FIRST_DELAY);

  env.native.autoResult = "ok";
  await env.printer.connect(OTHER);
  assert.equal(env.native.disconnects, 1);
  assert.equal(env.native.connectedId, OTHER);
  await env.clock.advance(10 * 60_000);
  assert.equal(env.native.connectedId, OTHER, "刚连上的新打印机不会被后台换回旧的");

  env.native.autoResult = null;
  env.native.emit("disconnected");
  await env.clock.advance(FIRST_DELAY);
  await env.printer.scan(5_000);
  assert.equal(env.native.scans, 1);
  assert.equal(env.native.disconnects, 2);
  assert.equal(env.clock.pendingMs, FIRST_DELAY, "取消不算失败，搜索完继续重连");
});

test("关闭运行时：取消后台连接与定时器，退订状态，之后不再连接", async () => {
  const env = await connected();
  env.native.autoResult = null;
  env.native.emit("disconnected");
  await env.clock.advance(FIRST_DELAY);
  env.controller.dispose();
  await flush();
  assert.equal(env.native.disconnects, 1);
  assert.equal(env.native.observerCount, 0);
  await env.clock.advance(60 * 60_000);
  assert.equal(env.native.connects.length, 1);
});

test("链路反复抖动时限制日志条数；属性不会被中心日志脱敏抹掉", async () => {
  const env = await connected();
  for (let index = 0; index < 30; index += 1) {
    env.native.emit("disconnected");
    await env.clock.advance(FIRST_DELAY);
    assert.equal(env.native.status, "ready");
  }
  // 启动时连上已经占了一条。
  assert.equal(env.logs.length, PRINTER_RECONNECT_LOG_WINDOW_LIMIT - 1);
  for (const draft of env.logs) {
    const sanitized = sanitizeProperties(draft.properties);
    assert.deepEqual(Object.keys(sanitized ?? {}).sort(), Object.keys(draft.properties!).sort());
    assert.equal(sanitized?.printerId, SPP);
  }
});

test("接真实适配器：原生报告串口链路断开后自动连回，顶栏同步看到状态", async () => {
  // 顶栏和自动重连各自监听同一个原生事件。
  const statusListeners = new Set<(event: unknown) => void>();
  let state = { connection: "disconnected", peripheralId: null as string | null };
  const payload = () => ({ supported: true, enabled: true, writeMode: null, ...state });
  const change = (reason: string, connection: string, peripheralId: string | null) => {
    state = { connection, peripheralId };
    statusListeners.forEach((listener) => listener({ reason, ...payload() }));
  };
  const connects: unknown[][] = [];
  const clock = new FakeClock();
  const controller = new PrinterAutoReconnect({
    printer: createLazyHbPrinterAdapter(() => ({
      getStatus: async () => payload(),
      connect: async (...args: unknown[]) => {
        connects.push(args);
        change("connecting", "connecting", null);
        await flush();
        change("ready", "ready", SPP);
        return payload();
      },
      disconnect: async () => payload(),
      addListener: (name: string, listener: (event: unknown) => void) => {
        if (name === "printerStatus") statusListeners.add(listener);
        return { remove: () => statusListeners.delete(listener) };
      },
    })),
    now: () => clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  const seen: PrinterStatus[] = [];
  controller.printer.observeStatus((status) => seen.push(status));
  controller.start({
    loadPrinterId: async () => SPP,
    subscribeAppActive: () => () => undefined,
  });

  await clock.advance(PRINTER_RECONNECT_START_DELAY_MS);
  await flush();
  assert.deepEqual(connects, [[SPP, PRINTER_CONNECT_TIMEOUT_MS]]);
  assert.equal(clock.pendingMs, null);

  change("spp-link-lost", "disconnected", null);
  assert.equal(clock.pendingMs, FIRST_DELAY);
  await clock.advance(FIRST_DELAY);
  await flush();
  assert.equal(connects.length, 2);
  assert.equal(clock.pendingMs, null);
  assert.deepEqual(seen.slice(-3), ["disconnected", "connecting", "ready"]);
});
