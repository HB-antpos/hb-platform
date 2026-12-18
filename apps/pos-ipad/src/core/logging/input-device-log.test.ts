import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import type {
  InputDevicesNativeModule,
  NativeInputDevice,
  NativeInputDeviceEvent,
  NativeScanKeyStats,
  NativeUsbDevice,
} from "../peripherals/scanner/native-input-devices";

import { sanitizeProperties, type ApplicationLogDraft } from "./application-log";
import {
  FOCUS_SETTLE_MS,
  INPUT_DEVICE_LOG_WINDOW_LIMIT,
  INPUT_DEVICE_LOG_WINDOW_MS,
  SCAN_KEY_STATS_INTERVAL_MS,
  startInputDeviceLogging,
  toInputDeviceEventLogDraft,
  toInputDeviceSnapshotLogDraft,
  toScanKeyStatsLogDraft,
} from "./input-device-log";

const scanner: NativeInputDevice = {
  deviceId: 5,
  name: "USBScn",
  vendorId: 0x1a86,
  productId: 0x5720,
  descriptor: "1a2b3c4d5e6f77889900aabbccddeeff00112233",
  sources: 0x101,
  keyboard: true,
  isExternal: true,
};

const printer: NativeUsbDevice = {
  name: "USB Printer Port",
  vendorId: 0x0483,
  productId: 0x5743,
  deviceName: "/dev/bus/usb/001/004",
  deviceClass: 0,
  interfaceClasses: [7],
};

const stats: NativeScanKeyStats = {
  windowStartedAtMs: 0,
  windowEndedAtMs: 60_000,
  scans: 2,
  interceptedKeys: 30,
  lastKeyAtMs: 59_000,
  passed: { "text-field-focused": 4 },
  dropped: { "empty-terminator": 1 },
};

const idle: NativeScanKeyStats = {
  windowStartedAtMs: 0,
  windowEndedAtMs: 1,
  scans: 0,
  interceptedKeys: 0,
  passed: {},
  dropped: {},
};

/** 焦点是异步回主线程取的，让已排队的回调跑完。 */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function harness(
  input: Readonly<{
    native?: InputDevicesNativeModule | null;
    pending?: (NativeScanKeyStats | null)[];
    focus?: () => Promise<{ windowFocused: boolean; focusedView: string | null }>;
    now?: () => number;
  }> = {},
) {
  const listeners = new Set<(event: NativeInputDeviceEvent) => void>();
  const native: InputDevicesNativeModule | null =
    input.native === undefined
      ? {
          getInputDevices: () => [scanner],
          getUsbDevices: () => [printer],
          addListener: (_eventName, listener) => {
            listeners.add(listener);
            return { remove: () => void listeners.delete(listener) };
          },
        }
      : input.native;
  const pending = input.pending ?? [];
  const records: ApplicationLogDraft[] = [];
  const foreground = new Set<() => void>();
  const timers = new Map<number, { callback: () => void; ms: number }>();
  /** 一次性定时器：等窗口拿回焦点后再取值。 */
  const delays = new Map<number, { callback: () => void; ms: number }>();
  let delayId = 0;
  const stop = startInputDeviceLogging({
    native,
    keyStats: input.pending
      ? {
          drain: () => pending.shift() ?? null,
          getWindowFocus:
            input.focus ??
            (() => Promise.resolve({ windowFocused: true, focusedView: "ReactViewGroup" })),
        }
      : null,
    record: (draft) => records.push(draft),
    subscribeForeground: (listener) => {
      foreground.add(listener);
      return () => void foreground.delete(listener);
    },
    now: input.now ?? (() => 0),
    setRepeatingTimer: (callback, ms) => {
      timers.set(1, { callback, ms });
      return 1;
    },
    clearRepeatingTimer: (handle) => void timers.delete(handle as number),
    setTimer: (callback, ms) => {
      delayId += 1;
      delays.set(delayId, { callback, ms });
      return delayId;
    },
    clearTimer: (handle) => void delays.delete(handle as number),
  });
  return {
    records,
    stop,
    listeners,
    foreground,
    timers,
    delays,
    /** 让等待中的取焦点动作到点并写完。 */
    flush: async () => {
      for (const [id, delay] of [...delays]) {
        delays.delete(id);
        delay.callback();
      }
      await settle();
    },
    emit: (event: NativeInputDeviceEvent) => listeners.forEach((listener) => listener(event)),
    resume: () => foreground.forEach((listener) => listener()),
    tick: () => timers.forEach((timer) => timer.callback()),
    messages: () => records.map((record) => record.message),
    keyTriggers: () =>
      records
        .filter((record) => record.category === "peripherals.scan-keys")
        .map((record) => record.properties?.trigger),
  };
}

test("a removed scanner is logged with its identity and time, and nothing else", () => {
  const draft = toInputDeviceEventLogDraft({
    ...scanner,
    type: "removed",
    occurredAtMs: Date.UTC(2026, 11, 3, 1, 2, 3, 4),
    // 原生不会传按键内容；即使多传了字段也不能带进日志。
    ...({ value: "9300000000001" } as object),
  });

  assert.deepEqual(draft, {
    level: "Information",
    message: "Input device removed.",
    category: "peripherals.input-device",
    properties: {
      event: "removed",
      name: "USBScn",
      occurredAtUtc: "2026-12-03T01:02:03.004Z",
      deviceId: 5,
      vendorId: "1a86",
      productId: "5720",
      descriptor: "1a2b3c4d5e6f77889900aabbccddeeff00112233",
      sources: "0x101",
      keyboard: true,
      isExternal: true,
    },
  });
});

test("a USB detach carries the bus path, device class and interface classes", () => {
  const draft = toInputDeviceEventLogDraft({ ...printer, type: "usb-detached" });

  assert.equal(draft?.message, "USB device detached.");
  assert.equal(draft?.properties?.deviceName, "/dev/bus/usb/001/004");
  assert.equal(draft?.properties?.deviceClass, 0);
  assert.equal(draft?.properties?.interfaceClasses, "7");
  assert.equal(draft?.properties?.deviceId, undefined);
});

test("unknown event types are ignored", () => {
  assert.equal(toInputDeviceEventLogDraft({ type: "toString" }), null);
  assert.equal(toInputDeviceEventLogDraft({}), null);
});

test("the snapshot lists both input devices and USB devices", () => {
  const draft = toInputDeviceSnapshotLogDraft({
    inputDevices: [scanner, { deviceId: 9, name: " " }],
    usbDevices: [printer],
    reason: "startup",
    occurredAtMs: 0,
  });

  assert.equal(draft.properties?.event, "snapshot");
  assert.equal(
    draft.properties?.devices,
    "#5 1a86:5720 kbd ext @1a2b3c4d USBScn | #9 ????:???? (unnamed)",
  );
  assert.equal(draft.properties?.usbDevices, "001/004 0483:5743 c0 i7 USB Printer Port");
  assert.equal(draft.properties?.occurredAtUtc, "1970-01-01T00:00:00.000Z");
});

test("key statistics keep one property per reason and no key content", () => {
  const draft = toScanKeyStatsLogDraft(
    { ...stats, passed: { "text-field-focused": 4, "BAD KEY": 1 }, ...({ chars: "930" } as object) },
    "interval",
  );

  assert.equal(draft.category, "peripherals.scan-keys");
  assert.deepEqual(draft.properties, {
    event: "key-stats",
    trigger: "interval",
    windowStartedAtUtc: "1970-01-01T00:00:00.000Z",
    occurredAtUtc: "1970-01-01T00:01:00.000Z",
    lastKeyAtUtc: "1970-01-01T00:00:59.000Z",
    scans: 2,
    interceptedKeys: 30,
    "passed.text-field-focused": 4,
    "dropped.empty-terminator": 1,
  });
});

// 原因清单直接从 Kotlin 读：以后新增原因，名字撞上脱敏词时这里会失败。
test("every property, including every native reason, survives the central log sanitiser", async () => {
  const kotlin = await readFile(
    join(
      process.cwd(),
      "modules/hb-hid-keys/android/src/main/java/expo/modules/hbhidkeys/HBHidKeyStats.kt",
    ),
    "utf8",
  );
  const reasons = (enumName: string) => {
    const body = new RegExp(`enum class ${enumName}\\(val wireName: String\\) \\{([\\s\\S]*?)\\n\\}`, "u")
      .exec(kotlin)?.[1];
    return [...(body ?? "").matchAll(/\("([a-z-]+)"\)/gu)].map((match) => match[1]!);
  };
  const passed = reasons("HidKeyPassReason");
  const dropped = reasons("HidScanDropReason");
  assert.ok(passed.length >= 7 && dropped.length >= 5);
  const counts = (names: readonly string[]) =>
    Object.fromEntries(names.map((name) => [name, 1]));

  const drafts = [
    toInputDeviceEventLogDraft({ ...scanner, type: "added", occurredAtMs: 0 }, 2)!,
    toInputDeviceEventLogDraft({ ...printer, type: "usb-attached", occurredAtMs: 0 })!,
    toInputDeviceSnapshotLogDraft({
      inputDevices: [scanner],
      usbDevices: [printer],
      reason: "foreground",
      occurredAtMs: 0,
      skippedEventCount: 3,
    }),
    toScanKeyStatsLogDraft(
      { ...stats, passed: counts(passed), dropped: counts(dropped), imeFocusRecoveries: 1 },
      "device-removed",
      { windowFocused: false, focusedView: "ReactEditText" },
    ),
  ];

  for (const draft of drafts) {
    // 键名撞上脱敏词（pin / pan / card …）会整项变成 [REDACTED_KEY]。
    assert.deepEqual(
      sanitizeProperties(draft.properties),
      Object.fromEntries(
        Object.entries(draft.properties!).map(([key, value]) => [key, String(value)]),
      ),
    );
  }
});

test("startup and every return to the foreground record the device list", () => {
  const log = harness();

  log.resume();

  assert.deepEqual(
    log.records.map((record) => [record.message, record.properties?.reason]),
    [
      ["Input device list.", "startup"],
      ["Input device list.", "foreground"],
    ],
  );
  assert.equal(log.records[0]!.properties?.deviceCount, 1);
  assert.equal(log.records[0]!.properties?.usbDeviceCount, 1);
});

test("plug events are recorded as they arrive, without waiting for a scan", () => {
  const log = harness();

  log.emit({ ...scanner, type: "removed" });
  log.emit({ ...scanner, type: "added", deviceId: 6 });

  assert.deepEqual(log.messages().slice(1), ["Input device removed.", "Input device added."]);
});

test("a flapping link is capped per window and the skipped count is not lost", () => {
  let at = 1_000;
  const log = harness({ now: () => at });

  for (let index = 0; index < INPUT_DEVICE_LOG_WINDOW_LIMIT + 3; index += 1) {
    log.emit({ ...scanner, type: "removed" });
  }
  assert.equal(log.records.length, 1 + INPUT_DEVICE_LOG_WINDOW_LIMIT);

  at += INPUT_DEVICE_LOG_WINDOW_MS;
  log.emit({ ...scanner, type: "added" });

  assert.equal(log.records.at(-1)?.properties?.skippedSinceLastLog, 3);
});

test("a storm of change events does not crowd out removals", () => {
  const log = harness();

  for (let index = 0; index < INPUT_DEVICE_LOG_WINDOW_LIMIT + 5; index += 1) {
    log.emit({ ...scanner, type: "changed" });
  }
  log.emit({ ...scanner, type: "removed" });

  assert.equal(log.records.at(-1)?.message, "Input device removed.");
  log.resume();
  assert.equal(log.records.at(-1)?.properties?.skippedEventCount, 5);
});

test("key statistics are summarised at startup, on a timer, on removal, on foreground and at shutdown", async () => {
  const log = harness({ pending: [stats, stats, stats, stats, stats] });
  assert.equal(log.timers.get(1)?.ms, SCAN_KEY_STATS_INTERVAL_MS);
  await log.flush();

  log.tick();
  await log.flush();
  log.emit({ ...scanner, type: "removed" });
  await log.flush();
  log.resume();
  await log.flush();
  log.stop();

  assert.deepEqual(log.keyTriggers(), [
    "startup",
    "interval",
    "device-removed",
    "foreground",
    "shutdown",
  ]);
  const summary = log.records.find((record) => record.properties?.trigger === "interval");
  assert.equal(summary?.properties?.windowFocused, true);
  assert.equal(summary?.properties?.focusedView, "ReactViewGroup");
});

test("a quiet interval and non-removal events add no key statistics", async () => {
  const log = harness({ pending: [idle, idle] });

  log.tick();
  log.emit({ ...scanner, type: "added" });
  await log.flush();

  assert.deepEqual(log.keyTriggers(), ["startup"]);
});

// 焦点在弹窗时按键到不了应用，计数是 0；这时更要留一条，否则和扫码枪断链分不开。
test("a quiet interval is still recorded while the main window has lost focus", async () => {
  const log = harness({
    pending: [idle, idle],
    focus: () => Promise.resolve({ windowFocused: false, focusedView: null }),
  });
  log.tick();
  await log.flush();

  assert.deepEqual(log.keyTriggers(), ["startup", "interval"]);
  assert.equal(log.records.at(-1)?.properties?.windowFocused, false);
});

// 扫码锚点补过焦点（点「返回」后扫码没反应的那种状态）：没有按键也要留一条，热更新后才能在后台确认。
test("an otherwise quiet interval is recorded when the scan anchor had to retake focus", async () => {
  const log = harness({ pending: [idle, { ...idle, imeFocusRecoveries: 2 }] });
  log.tick();
  await log.flush();

  assert.deepEqual(log.keyTriggers(), ["startup", "interval"]);
  assert.equal(log.records.at(-1)?.properties?.imeFocusRecoveries, 2);
});

test("zero or malformed focus recoveries add no property", () => {
  for (const imeFocusRecoveries of [0, -1, 1.5, "3", undefined]) {
    const draft = toScanKeyStatsLogDraft({ ...stats, imeFocusRecoveries }, "interval");
    assert.equal(Object.hasOwn(draft.properties ?? {}, "imeFocusRecoveries"), false);
  }
});

test("a composite device removal takes key statistics once", async () => {
  const log = harness({ pending: [idle, idle, idle, idle] });
  await log.flush();

  log.emit({ ...scanner, type: "removed" });
  log.emit({ ...scanner, type: "removed", deviceId: 6 });
  log.emit({ ...printer, type: "usb-detached" });
  await log.flush();

  assert.deepEqual(log.keyTriggers(), ["startup", "device-removed"]);
});

test("counts are kept even when the window focus cannot be read", async () => {
  const log = harness({ pending: [stats], focus: () => Promise.reject(new Error("no activity")) });
  await log.flush();

  assert.deepEqual(log.keyTriggers(), ["startup"]);
  assert.equal(log.records.at(-1)?.properties?.windowFocused, undefined);
});

// 回前台的瞬间窗口还没拿回焦点，当场取值会一律记成「无焦点」，把排查带偏。
test("window focus is read only after the app has had time to regain it", async () => {
  let focused = false;
  const log = harness({
    pending: [idle, stats],
    focus: () => Promise.resolve({ windowFocused: focused, focusedView: null }),
  });
  await log.flush();

  log.resume();
  await settle();
  assert.deepEqual(log.keyTriggers(), ["startup"]);
  assert.deepEqual([...log.delays.values()].map((delay) => delay.ms), [FOCUS_SETTLE_MS]);

  focused = true;
  await log.flush();
  assert.equal(log.records.at(-1)?.properties?.trigger, "foreground");
  assert.equal(log.records.at(-1)?.properties?.windowFocused, true);
});

test("counts waiting for the focus read are still written when the runtime closes", async () => {
  const log = harness({ pending: [idle, stats, idle] });
  await log.flush();

  log.resume();
  log.stop();

  assert.ok(log.records.some((record) => record.properties?.trigger === "foreground"));
  assert.equal(log.delays.size, 0);
});

test("stopping releases every subscription and timer once", () => {
  const log = harness({ pending: [] });

  log.stop();
  log.stop();

  assert.equal(log.listeners.size, 0);
  assert.equal(log.foreground.size, 0);
  assert.equal(log.timers.size, 0);
});

test("without the native capabilities (iPad, older Android builds) nothing happens", () => {
  const log = harness({ native: null });

  log.stop();

  assert.deepEqual(log.records, []);
  assert.equal(log.foreground.size, 0);
  assert.equal(log.timers.size, 0);
});

test("a failing native module never throws into the runtime", () => {
  const fail = (): never => {
    throw new Error("boom");
  };
  const log = harness({
    native: { getInputDevices: fail, getUsbDevices: fail, addListener: fail },
  });

  assert.doesNotThrow(() => log.resume());
  assert.doesNotThrow(() => log.stop());
  assert.deepEqual(log.records, []);
});
