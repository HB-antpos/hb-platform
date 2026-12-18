import type {
  InputDevicesNativeModule,
  NativeInputDevice,
  NativeInputDeviceEvent,
  NativeScanKeyStats,
  NativeUsbDevice,
  NativeWindowFocus,
  ScanKeyStatsSource,
} from "../peripherals/scanner/native-input-devices";

import type { ApplicationLogDraft } from "./application-log";

/**
 * 扫码枪链路诊断的中心日志：判断「扫码枪失效、要重新插拔」是链路自己掉了，还是码进来了但 App 没收。
 *
 * 背景（2026-12-03 门店反馈）：现金成交开钱箱后下一单整单扫不进，没有任何扫码审计 / 指标样本。
 * - peripherals.input-device：输入设备与 USB 设备的插拔（发生当下就报，与是否在扫码无关），
 *   启动和回到前台时各记一次在场清单——没有清单，「没有移除事件」就不能当证据；
 * - peripherals.scan-keys：扫码拦截的按键计数（放行 / 丢弃的原因和次数、最后一次收到按键的时刻），
 *   以及主窗口当时有没有焦点——焦点在弹窗时按键到不了应用，计数为 0 并不代表扫码枪断了。
 *
 * 安全约束：只记事件类型、时间、设备标识与次数，不记任何字符、按键编号或条码内容。
 * 属性名避开中心日志脱敏按子串整项抹掉的词（pin / pan / card 等；"discarded" 含 card，故用 dropped）。
 */
const DEVICE_CATEGORY = "peripherals.input-device";
const KEY_STATS_CATEGORY = "peripherals.scan-keys";

const EVENT_MESSAGES: Readonly<Record<string, string>> = {
  added: "Input device added.",
  removed: "Input device removed.",
  changed: "Input device changed.",
  "usb-attached": "USB device attached.",
  "usb-detached": "USB device detached.",
};

/** 设备消失类事件：发生时顺带取走按键计数，留住拔插之前那一段的情况。 */
const REMOVAL_EVENTS: ReadonlySet<string> = new Set(["removed", "usb-detached"]);

/** 链路反复抖动时每个时间窗最多记这么多条，多出的只计数，避免挤占日志队列。 */
export const INPUT_DEVICE_LOG_WINDOW_MS = 5 * 60_000;
export const INPUT_DEVICE_LOG_WINDOW_LIMIT = 40;
/** 按键计数的定时汇总间隔。 */
export const SCAN_KEY_STATS_INTERVAL_MS = 5 * 60_000;
/**
 * 回到前台的瞬间主窗口可能还没拿回焦点，当场读会记成「无焦点」；稍等再读。
 * 定时汇总同样等待：它在后台暂停，回前台时会立刻补跑一次。
 */
export const FOCUS_SETTLE_MS = 1_500;
/** 复合设备拔一次会连报几个移除事件，这段时间内只取一次计数。 */
const REMOVAL_FLUSH_DEDUPE_MS = 2_000;
/** 中心日志单个属性值上限 1000 字符，设备清单按这个长度截断。 */
const DEVICE_LIST_MAX_LENGTH = 1_000;
const NAME_MAX_LENGTH = 120;
const REASON_PATTERN = /^[a-z-]{1,40}$/u;

export type InputDeviceListReason = "startup" | "foreground";
export type ScanKeyStatsTrigger =
  | "startup"
  | "interval"
  | "device-removed"
  | "foreground"
  | "shutdown";

type Properties = Record<string, string | number | boolean>;

export function toInputDeviceEventLogDraft(
  event: NativeInputDeviceEvent,
  skippedSinceLastLog = 0,
): ApplicationLogDraft | null {
  const type = typeof event.type === "string" ? event.type : "";
  const message = Object.hasOwn(EVENT_MESSAGES, type) ? EVENT_MESSAGES[type] : undefined;
  if (!message) return null;

  const properties: Properties = { event: type, name: deviceName(event.name) };
  assignTime(properties, "occurredAtUtc", event.occurredAtMs);
  assignInteger(properties, "deviceId", event.deviceId);
  assignHexId(properties, "vendorId", event.vendorId);
  assignHexId(properties, "productId", event.productId);
  assignText(properties, "descriptor", event.descriptor);
  if (isNonNegativeInteger(event.sources)) {
    properties.sources = `0x${event.sources.toString(16)}`;
  }
  if (typeof event.keyboard === "boolean") properties.keyboard = event.keyboard;
  if (typeof event.isExternal === "boolean") properties.isExternal = event.isExternal;
  assignText(properties, "deviceName", event.deviceName);
  assignInteger(properties, "deviceClass", event.deviceClass);
  if (Array.isArray(event.interfaceClasses)) {
    properties.interfaceClasses = integerList(event.interfaceClasses);
  }
  if (skippedSinceLastLog > 0) properties.skippedSinceLastLog = skippedSinceLastLog;

  return { level: "Information", message, category: DEVICE_CATEGORY, properties };
}

export function toInputDeviceSnapshotLogDraft(
  input: Readonly<{
    inputDevices: readonly NativeInputDevice[];
    usbDevices: readonly NativeUsbDevice[];
    reason: InputDeviceListReason;
    occurredAtMs: number;
    skippedEventCount?: number;
  }>,
): ApplicationLogDraft {
  const properties: Properties = {
    event: "snapshot",
    reason: input.reason,
    deviceCount: input.inputDevices.length,
    devices: joinList(input.inputDevices.map(describeInputDevice)),
    usbDeviceCount: input.usbDevices.length,
    usbDevices: joinList(input.usbDevices.map(describeUsbDevice)),
  };
  assignTime(properties, "occurredAtUtc", input.occurredAtMs);
  if (input.skippedEventCount) properties.skippedEventCount = input.skippedEventCount;
  return {
    level: "Information",
    message: "Input device list.",
    category: DEVICE_CATEGORY,
    properties,
  };
}

export function toScanKeyStatsLogDraft(
  stats: NativeScanKeyStats,
  trigger: ScanKeyStatsTrigger,
  focus: NativeWindowFocus | null = null,
): ApplicationLogDraft {
  const properties: Properties = { event: "key-stats", trigger };
  if (typeof focus?.windowFocused === "boolean") properties.windowFocused = focus.windowFocused;
  assignText(properties, "focusedView", focus?.focusedView);
  assignTime(properties, "windowStartedAtUtc", stats.windowStartedAtMs);
  assignTime(properties, "occurredAtUtc", stats.windowEndedAtMs);
  assignTime(properties, "lastKeyAtUtc", stats.lastKeyAtMs);
  assignInteger(properties, "scans", stats.scans);
  assignInteger(properties, "interceptedKeys", stats.interceptedKeys);
  assignReasonCounts(properties, "passed", stats.passed);
  assignReasonCounts(properties, "dropped", stats.dropped);
  // 扫码锚点发现没有控件拿焦点、重新取焦点的次数；大于 0 说明这段时间出现过「点返回后扫码没反应」的状态。
  if (isNonNegativeInteger(stats.imeFocusRecoveries) && stats.imeFocusRecoveries > 0) {
    properties.imeFocusRecoveries = stats.imeFocusRecoveries;
  }
  return {
    level: "Information",
    message: "Scanner key handling summary.",
    category: KEY_STATS_CATEGORY,
    properties,
  };
}

export type InputDeviceLoggingOptions = Readonly<{
  /** 没有原生模块（iPad、旧安卓原生包）时为 null。 */
  native: InputDevicesNativeModule | null;
  keyStats: ScanKeyStatsSource | null;
  record(draft: ApplicationLogDraft): void;
  subscribeForeground(listener: () => void): () => void;
  now?: () => number;
  setRepeatingTimer?: (callback: () => void, ms: number) => unknown;
  clearRepeatingTimer?: (handle: unknown) => void;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}>;

/**
 * 开始记录插拔与按键计数，立即记一次当前清单。返回停止函数。
 * 这是诊断旁路：任何一步抛错都吞掉，不能影响收银启动与关闭。
 */
export function startInputDeviceLogging(options: InputDeviceLoggingOptions): () => void {
  const { native, keyStats } = options;
  if (!native && !keyStats) return () => undefined;
  const now = options.now ?? Date.now;
  const setRepeatingTimer =
    options.setRepeatingTimer ?? ((callback: () => void, ms: number) => setInterval(callback, ms));
  const clearRepeatingTimer =
    options.clearRepeatingTimer ??
    ((handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>));
  const setTimer =
    options.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clearTimer =
    options.clearTimer ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  /** 计数已取走、还在等焦点落定的汇总；关闭运行时要不带焦点立即写出。 */
  const waiting = new Set<{ handle: unknown; writeWithoutFocus(): void }>();
  // 「changed」事件系统偶尔会成串发（例如接上外屏），单独计数，不能挤掉增删记录。
  const plugLimiter = new WindowLimiter();
  const changeLimiter = new WindowLimiter();

  let lastRemovalFlushAt: number | null = null;

  const flushKeyStats = (trigger: ScanKeyStatsTrigger): void => {
    swallow(() => {
      const stats = keyStats?.drain();
      if (!stats) return;
      const write = (focus: NativeWindowFocus | null): void =>
        swallow(() => {
          if (!shouldRecordKeyStats(stats, trigger, focus)) return;
          options.record(toScanKeyStatsLogDraft(stats, trigger, focus));
        });
      // 取焦点要回主线程，是异步的；关闭运行时那次日志器马上要关，等不了，直接记计数。
      if (trigger === "shutdown" || !keyStats?.getWindowFocus) {
        write(null);
        return;
      }
      const readFocus = (): void =>
        swallow(() => {
          void keyStats.getWindowFocus?.().then(write, () => write(null));
        });
      if (trigger !== "foreground" && trigger !== "interval") {
        readFocus();
        return;
      }
      // 计数当场取走（时间段才准），只把读焦点推后。
      const pending = { handle: null as unknown, writeWithoutFocus: () => write(null) };
      waiting.add(pending);
      pending.handle = setTimer(() => {
        waiting.delete(pending);
        readFocus();
      }, FOCUS_SETTLE_MS);
    });
  };
  const recordSnapshot = (reason: InputDeviceListReason): void => {
    if (!native) return;
    swallow(() => {
      options.record(
        toInputDeviceSnapshotLogDraft({
          inputDevices: native.getInputDevices(),
          usbDevices: native.getUsbDevices(),
          reason,
          occurredAtMs: now(),
          skippedEventCount: plugLimiter.drainSkipped() + changeLimiter.drainSkipped(),
        }),
      );
    });
  };

  const cleanups: (() => void)[] = [];
  swallow(() => {
    const subscription = native?.addListener("onInputDeviceEvent", (event) => {
      swallow(() => {
        const limiter = event.type === "changed" ? changeLimiter : plugLimiter;
        const taken = limiter.take(now());
        if (!taken) return;
        const draft = toInputDeviceEventLogDraft(event, taken.skippedSinceLast);
        if (!draft) return;
        options.record(draft);
        if (!REMOVAL_EVENTS.has(String(event.type))) return;
        const at = now();
        if (lastRemovalFlushAt !== null && at - lastRemovalFlushAt < REMOVAL_FLUSH_DEDUPE_MS) {
          return;
        }
        lastRemovalFlushAt = at;
        flushKeyStats("device-removed");
      });
    });
    if (subscription) cleanups.push(() => subscription.remove());
  });
  swallow(() => {
    cleanups.push(
      options.subscribeForeground(() => {
        recordSnapshot("foreground");
        flushKeyStats("foreground");
      }),
    );
  });
  if (keyStats) {
    swallow(() => {
      const timer = setRepeatingTimer(() => flushKeyStats("interval"), SCAN_KEY_STATS_INTERVAL_MS);
      cleanups.push(() => clearRepeatingTimer(timer));
    });
  }
  recordSnapshot("startup");
  flushKeyStats("startup");

  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    // 还在等焦点的汇总按时间顺序先写出，计数不能丢。
    for (const pending of waiting) {
      swallow(() => clearTimer(pending.handle));
      pending.writeWithoutFocus();
    }
    waiting.clear();
    flushKeyStats("shutdown");
    for (const cleanup of cleanups.splice(0)) swallow(cleanup);
  };
}

/**
 * 有按键活动一定记。没有活动时只在这几个时点留一条：启动、回到前台、设备刚被拔掉，
 * 以及定时汇总发现主窗口失焦（按键到不了应用，「0 次」不能当成扫码枪没发码）。
 */
function shouldRecordKeyStats(
  stats: NativeScanKeyStats,
  trigger: ScanKeyStatsTrigger,
  focus: NativeWindowFocus | null,
): boolean {
  const active =
    (isNonNegativeInteger(stats.scans) && stats.scans > 0) ||
    (isNonNegativeInteger(stats.interceptedKeys) && stats.interceptedKeys > 0) ||
    hasEntries(stats.passed) ||
    hasEntries(stats.dropped) ||
    (isNonNegativeInteger(stats.imeFocusRecoveries) && stats.imeFocusRecoveries > 0);
  return (
    active ||
    trigger === "startup" ||
    trigger === "foreground" ||
    trigger === "device-removed" ||
    focus?.windowFocused === false
  );
}

function hasEntries(value: unknown): boolean {
  return typeof value === "object" && value !== null && Object.keys(value).length > 0;
}

class WindowLimiter {
  private windowStartedAt: number | null = null;
  private taken = 0;
  private skipped = 0;

  /** 返回 null 表示这次不记；否则返回自上次记录以来被跳过的条数。 */
  take(at: number): Readonly<{ skippedSinceLast: number }> | null {
    if (
      this.windowStartedAt === null ||
      at < this.windowStartedAt ||
      at - this.windowStartedAt >= INPUT_DEVICE_LOG_WINDOW_MS
    ) {
      this.windowStartedAt = at;
      this.taken = 0;
    }
    if (this.taken >= INPUT_DEVICE_LOG_WINDOW_LIMIT) {
      this.skipped += 1;
      return null;
    }
    this.taken += 1;
    return { skippedSinceLast: this.drainSkipped() };
  }

  drainSkipped(): number {
    const skipped = this.skipped;
    this.skipped = 0;
    return skipped;
  }
}

/** 清单里一台输入设备的写法，如 `#5 1a86:5720 kbd ext @1a2b3c4d USBScn`；不用 key=value，避免被脱敏规则误伤。 */
function describeInputDevice(device: NativeInputDevice): string {
  const descriptor = typeof device.descriptor === "string" ? device.descriptor.slice(0, 8) : "";
  return [
    isNonNegativeInteger(device.deviceId) ? `#${device.deviceId}` : "#?",
    vendorProduct(device.vendorId, device.productId),
    ...(device.keyboard === true ? ["kbd"] : []),
    ...(device.isExternal === true ? ["ext"] : []),
    ...(descriptor ? [`@${descriptor}`] : []),
    deviceName(device.name),
  ].join(" ");
}

/** 清单里一台 USB 设备的写法，如 `001/004 0483:5743 c0 i7 USB Printer`。 */
function describeUsbDevice(device: NativeUsbDevice): string {
  const path = typeof device.deviceName === "string"
    ? device.deviceName.replace(/^\/dev\/bus\/usb\//u, "")
    : "?";
  return [
    path.slice(0, NAME_MAX_LENGTH),
    vendorProduct(device.vendorId, device.productId),
    isNonNegativeInteger(device.deviceClass) ? `c${device.deviceClass}` : "c?",
    `i${Array.isArray(device.interfaceClasses) ? integerList(device.interfaceClasses) : "?"}`,
    deviceName(device.name),
  ].join(" ");
}

function joinList(items: readonly string[]): string {
  return items.join(" | ").slice(0, DEVICE_LIST_MAX_LENGTH);
}

function vendorProduct(vendorId: unknown, productId: unknown): string {
  return `${hexId(vendorId) ?? "????"}:${hexId(productId) ?? "????"}`;
}

function integerList(values: readonly unknown[]): string {
  return values.filter(isNonNegativeInteger).slice(0, 32).join(",");
}

function deviceName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  return name ? name.slice(0, NAME_MAX_LENGTH) : "(unnamed)";
}

/** USB / 蓝牙厂商号与产品号统一写成 4 位十六进制，和 lsusb、打印机标识的写法一致。 */
function hexId(value: unknown): string | null {
  return isNonNegativeInteger(value) && value <= 0xffff
    ? value.toString(16).padStart(4, "0")
    : null;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function assignInteger(properties: Properties, key: string, value: unknown): void {
  if (isNonNegativeInteger(value)) properties[key] = value;
}

function assignHexId(properties: Properties, key: string, value: unknown): void {
  const hex = hexId(value);
  if (hex) properties[key] = hex;
}

function assignText(properties: Properties, key: string, value: unknown): void {
  if (typeof value === "string" && value) properties[key] = value.slice(0, NAME_MAX_LENGTH);
}

function assignTime(properties: Properties, key: string, millis: unknown): void {
  if (typeof millis !== "number" || !Number.isFinite(millis)) return;
  const date = new Date(millis);
  if (!Number.isNaN(date.getTime())) properties[key] = date.toISOString();
}

/** 每个原因一个属性，如 `passed.text-field-focused`，方便按列查。 */
function assignReasonCounts(properties: Properties, prefix: string, counts: unknown): void {
  if (!counts || typeof counts !== "object") return;
  for (const [reason, count] of Object.entries(counts)) {
    if (REASON_PATTERN.test(reason) && isNonNegativeInteger(count)) {
      properties[`${prefix}.${reason}`] = count;
    }
  }
}

function swallow(operation: () => void): void {
  try {
    operation();
  } catch {
    // 中文注释：这些记录只是诊断旁路，失败只丢这一条，不能影响扫码、收款或运行时关闭。
  }
}
