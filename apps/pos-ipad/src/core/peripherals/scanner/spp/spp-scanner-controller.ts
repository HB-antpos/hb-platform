/**
 * 经典蓝牙串口（SPP）扫码枪连接控制器（纯 TS，原生能力经 SppScannerTransport 注入）。
 *
 * 实现与 BLE 控制器同一套对外接口（BleScannerControllerPort），因此投递页面、「当前页面不接收扫码」提示、
 * 测试订阅都直接复用 BleScannerService。拼帧复用 BLE 实测过的 BleScanFrameAssembler。
 *
 * 连接方向是平板主动连扫码枪（扫码枪作为串口从机）：断开或扫码枪休眠后按间隔一直重试，
 * 扫码枪唤醒后要等下一轮尝试才连得上。
 * 配对在系统蓝牙设置里完成，这里只连已配对设备。
 */
import type {
  BleDiscoveredDevice,
  BleScannerConnectionState,
  BleScannerScan,
  BleScannerStatus,
  BleScannerStorage,
} from "../ble/ble-scanner-controller";
import {
  BleScanFrameAssembler,
  type BleScanFrame,
  classifyBleScanValue,
  type SavedBleScanner,
} from "../ble/ble-scanner-core";

export const SPP_SERVICE_UUID = "00001101-0000-1000-8000-00805f9b34fb";
/**
 * 重连间隔：之后一直按最后一档重试。扫码枪睡着时每次尝试本身还要约 6.5 秒才超时，
 * 唤醒后最长要等「间隔 + 超时」，所以间隔取得短。
 */
export const SPP_RECONNECT_DELAYS_MS = [1_000, 2_000, 3_000] as const;
/** 这么久都没连上多半是扫码枪收起来了：放慢重试，少占蓝牙；回到前台重新按快节奏找。 */
export const SPP_IDLE_RETRY_AFTER_MS = 30 * 60_000;
export const SPP_IDLE_RETRY_DELAY_MS = 15_000;
/** 连续这么久没连上才标「需处理」；扫码枪正常休眠唤醒不应打扰收银员。 */
export const SPP_ATTENTION_AFTER_MS = 60_000;

export type SppPairedDevice = Readonly<{ address: string; name: string }>;

export interface SppScannerTransport {
  /** 需要时弹出系统授权框；返回是否已授权。 */
  ensurePermission(): Promise<boolean>;
  listPairedDevices(): Promise<readonly SppPairedDevice[]>;
  connect(address: string): Promise<void>;
  /** 断开当前连接；连接中的尝试也会被打断。 */
  disconnect(): Promise<void>;
  onData(
    listener: (address: string, bytes: readonly number[], receivedAtMs: number) => void,
  ): () => void;
  onDisconnected(listener: (address: string) => void): () => void;
}

export type SppScannerControllerOptions = Readonly<{
  transport: SppScannerTransport;
  storage: BleScannerStorage;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}>;

export class SppScannerController {
  private readonly transport: SppScannerTransport;
  private readonly storage: BleScannerStorage;
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly statusListeners = new Set<(status: BleScannerStatus) => void>();
  private readonly scanListeners = new Set<(scan: BleScannerScan) => void>();
  private status: BleScannerStatus = {
    state: "not-paired",
    saved: null,
    batteryLevel: null,
    rssi: null,
    lastScanAt: null,
    lastScanValue: null,
    attention: false,
    lastErrorCode: null,
  };
  private started = false;
  private foreground = true;
  /** 收银员点了「断开」：本次运行不再自动重连，直到点「重新连接」。 */
  private manuallyDisconnected = false;
  /** 每次发起或作废连接都加一；过期的连接结果一律忽略。 */
  private generation = 0;
  private attempts = 0;
  private reconnectingSince: number | null = null;
  /** 本轮连续重试从何时算起，只决定要不要降频；与「需处理」的计时分开。 */
  private retryingSince: number | null = null;
  private retryTimer: unknown = null;
  private assembler: BleScanFrameAssembler | null = null;
  private unsubscribes: (() => void)[] = [];
  private discoveryCancel: (() => void) | null = null;
  /** 连接类操作排队执行，避免两次连接交错。 */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: SppScannerControllerOptions) {
    this.transport = options.transport;
    this.storage = options.storage;
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer =
      options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  getStatus(): BleScannerStatus {
    return this.status;
  }

  subscribeStatus(listener: (status: BleScannerStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  subscribeScans(listener: (scan: BleScannerScan) => void): () => void {
    this.scanListeners.add(listener);
    return () => this.scanListeners.delete(listener);
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.unsubscribes = [
      this.transport.onData((address, bytes, receivedAtMs) => {
        if (this.isSavedAddress(address)) this.assembler?.push(bytes, receivedAtMs);
      }),
      this.transport.onDisconnected((address) => this.handleLinkLost(address)),
    ];
    const saved = await this.storage.load().catch(() => null);
    // 读存储期间用户可能已经选了新扫码枪：内存里的更新，不能被启动时读到的旧值覆盖。
    if (!this.status.saved && saved) this.update({ saved, state: "connecting" });
    await this.connectSaved();
  }

  resume(): void {
    this.foreground = true;
    if (!this.started || !this.status.saved || this.manuallyDisconnected) return;
    if (this.status.state === "ready" || this.status.state === "connecting") return;
    this.attempts = 0;
    this.retryingSince = null;
    void this.connectSaved();
  }

  pause(): void {
    this.foreground = false;
    this.clearRetry();
  }

  dispose(): void {
    this.started = false;
    this.generation += 1;
    this.clearRetry();
    this.stopDiscovery();
    this.releaseAssembler();
    for (const unsubscribe of this.unsubscribes.splice(0)) unsubscribe();
    void this.transport.disconnect().catch(() => undefined);
  }

  /** 「搜索」= 列出系统里已配对的设备；返回取消函数。 */
  startDiscovery(
    onDevices: (devices: readonly BleDiscoveredDevice[]) => void,
    options: Readonly<{ excludeIds?: readonly string[] }> = {},
  ): () => void {
    this.stopDiscovery();
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
    };
    this.discoveryCancel = cancel;
    const excluded = new Set((options.excludeIds ?? []).map((id) => id.toUpperCase()));
    void (async () => {
      let devices: readonly SppPairedDevice[] = [];
      let errorCode: string | null = null;
      try {
        if (!(await this.transport.ensurePermission())) {
          errorCode = "SPP_PERMISSION_REQUIRED";
        } else {
          devices = await this.transport.listPairedDevices();
        }
      } catch (error) {
        errorCode = codeOf(error);
      }
      if (cancelled) return;
      this.update({ lastErrorCode: errorCode });
      onDevices(
        devices
          .filter((device) => !excluded.has(device.address.toUpperCase()))
          .slice()
          .sort((left, right) => left.name.localeCompare(right.name))
          .map((device) => ({
            id: device.address.toUpperCase(),
            name: device.name || null,
            rssi: null,
            serviceUuids: [SPP_SERVICE_UUID],
          })),
      );
    })();
    return cancel;
  }

  stopDiscovery(): void {
    this.discoveryCancel?.();
    this.discoveryCancel = null;
  }

  /** 连接选中的已配对设备；连上才保存。连不上时抛错，原来保存的扫码枪保持不变。 */
  pair(device: BleDiscoveredDevice): Promise<void> {
    this.stopDiscovery();
    this.clearRetry();
    const generation = ++this.generation;
    return this.enqueue(async () => {
      const previous = this.status.saved;
      const address = device.id.toUpperCase();
      this.manuallyDisconnected = false;
      this.update({ state: "connecting", lastErrorCode: null });
      try {
        if (!(await this.transport.ensurePermission())) {
          throw Object.assign(new Error("permission"), { code: "SPP_PERMISSION_REQUIRED" });
        }
        await this.transport.connect(address);
      } catch (error) {
        if (generation === this.generation) {
          this.update({
            state: previous ? "reconnecting" : "not-paired",
            lastErrorCode: codeOf(error),
          });
          if (previous) this.scheduleRetry("reconnecting");
        }
        throw error;
      }
      if (generation !== this.generation) return;
      const saved: SavedBleScanner = Object.freeze({
        version: 1,
        peripheralId: address,
        name: device.name ?? "",
        alias: previous?.peripheralId === address ? previous.alias : null,
        profileId: null,
        serviceUuid: SPP_SERVICE_UUID,
        notifyUuid: SPP_SERVICE_UUID,
        autoReconnect: true,
        savedAt: new Date(this.now()).toISOString(),
      });
      await this.storage.save(saved);
      this.update({ saved });
      this.markReady();
    });
  }

  forget(): Promise<void> {
    this.invalidate();
    return this.enqueue(async () => {
      await this.storage.save(null);
      this.manuallyDisconnected = false;
      this.update({
        saved: null,
        state: "not-paired",
        attention: false,
        lastScanAt: null,
        lastScanValue: null,
        lastErrorCode: null,
      });
    });
  }

  disconnect(): Promise<void> {
    if (!this.status.saved) return Promise.resolve();
    this.manuallyDisconnected = true;
    this.invalidate();
    return this.enqueue(async () => {
      this.update({ state: "disconnected", attention: false });
    });
  }

  reconnect(): Promise<void> {
    this.manuallyDisconnected = false;
    this.invalidate();
    return this.connectSaved();
  }

  setAlias(alias: string | null): Promise<void> {
    return this.enqueue(async () => {
      const saved = this.status.saved;
      if (!saved) return;
      const next = Object.freeze({ ...saved, alias });
      await this.storage.save(next);
      this.update({ saved: next });
    });
  }

  /** 作废当前与进行中的连接。立即打断原生连接，不排队等它超时。 */
  private invalidate(): void {
    this.generation += 1;
    this.attempts = 0;
    this.reconnectingSince = null;
    this.retryingSince = null;
    this.releaseAssembler();
    this.clearRetry();
    void this.transport.disconnect().catch(() => undefined);
  }

  private connectSaved(): Promise<void> {
    return this.enqueue(async () => {
      const saved = this.status.saved;
      if (!this.started || !saved || this.manuallyDisconnected) return;
      if (this.status.state === "ready" && this.assembler) return;
      this.clearRetry();
      const generation = ++this.generation;
      this.update({ state: this.reconnectingSince === null ? "connecting" : "reconnecting" });
      try {
        if (!(await this.transport.ensurePermission())) {
          if (generation === this.generation) this.update({ state: "unauthorized" });
          return;
        }
        await this.transport.connect(saved.peripheralId);
      } catch (error) {
        if (generation !== this.generation) return;
        const code = codeOf(error);
        this.update({ lastErrorCode: code });
        if (code === "SPP_PERMISSION_REQUIRED") {
          this.update({ state: "unauthorized" });
        } else if (code === "SPP_NOT_PAIRED") {
          // 系统里取消了配对：重试没有意义，等收银员处理。
          this.update({ state: "disconnected", attention: true });
        } else {
          this.scheduleRetry(code === "SPP_BLUETOOTH_OFF" ? "bluetooth-off" : "reconnecting");
        }
        return;
      }
      if (generation !== this.generation) return;
      this.markReady();
    });
  }

  private markReady(): void {
    this.attempts = 0;
    this.reconnectingSince = null;
    this.retryingSince = null;
    this.releaseAssembler();
    this.assembler = new BleScanFrameAssembler({
      onFrame: (frame) => this.handleFrame(frame),
      now: this.now,
      setTimer: this.setTimer,
      clearTimer: this.clearTimer,
    });
    this.update({ state: "ready", attention: false, lastErrorCode: null });
  }

  private handleLinkLost(address: string): void {
    if (!this.isSavedAddress(address) || this.status.state !== "ready") return;
    // 半段残码随链路一起丢弃：既不能和重连后的下一枪拼在一起，也不能被空闲超时当整码发出去。
    this.releaseAssembler();
    this.generation += 1;
    this.attempts = 0;
    this.reconnectingSince = this.now();
    this.scheduleRetry("reconnecting");
  }

  private scheduleRetry(state: Extract<BleScannerConnectionState, "reconnecting" | "bluetooth-off">): void {
    this.reconnectingSince ??= this.now();
    this.update({
      state,
      attention: this.now() - this.reconnectingSince >= SPP_ATTENTION_AFTER_MS,
    });
    if (!this.started || !this.foreground) return;
    this.clearRetry();
    this.retryingSince ??= this.now();
    const delay =
      this.now() - this.retryingSince >= SPP_IDLE_RETRY_AFTER_MS
        ? SPP_IDLE_RETRY_DELAY_MS
        : SPP_RECONNECT_DELAYS_MS[Math.min(this.attempts, SPP_RECONNECT_DELAYS_MS.length - 1)]!;
    this.attempts += 1;
    this.retryTimer = this.setTimer(() => {
      this.retryTimer = null;
      void this.connectSaved();
    }, delay);
  }

  /** 丢掉拼帧器时连它的定时器一起取消。 */
  private releaseAssembler(): void {
    this.assembler?.dispose();
    this.assembler = null;
  }

  private handleFrame(frame: BleScanFrame): void {
    const scan: BleScannerScan = Object.freeze({
      frame,
      kind: classifyBleScanValue(frame.value),
      characteristicUuid: SPP_SERVICE_UUID,
    });
    this.update({ lastScanAt: frame.receivedAt, lastScanValue: frame.value });
    this.scanListeners.forEach((listener) => listener(scan));
  }

  private isSavedAddress(address: string): boolean {
    return this.status.saved?.peripheralId === address.toUpperCase();
  }

  private clearRetry(): void {
    if (this.retryTimer === null) return;
    this.clearTimer(this.retryTimer);
    this.retryTimer = null;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private update(patch: Partial<BleScannerStatus>): void {
    this.status = Object.freeze({ ...this.status, ...patch });
    this.statusListeners.forEach((listener) => listener(this.status));
  }
}

function codeOf(error: unknown): string {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : "SPP_CONNECT_FAILED";
}
