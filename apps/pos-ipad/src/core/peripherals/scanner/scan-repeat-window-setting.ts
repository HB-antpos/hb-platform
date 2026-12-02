import {
  normalizeScanRepeatWindowMs,
  SCAN_REPEAT_WINDOW_DEFAULT_MS,
} from "./scan-repeat-guard";

/** 本机持久化端口：读出非法值时返回 null。 */
export type ScanRepeatWindowStorage = Readonly<{
  load(): Promise<number | null>;
  save(windowMs: number): Promise<void>;
}>;

/** 一次有变化的保存结果，交给观察者（例如员工审计）。 */
export type ScanRepeatWindowSaveEvent =
  | Readonly<{ previousMs: number; nextMs: number; outcome: "Succeeded" }>
  | Readonly<{
      previousMs: number;
      nextMs: number;
      outcome: "Failed";
      error: unknown;
    }>;

export type ScanRepeatWindowSaveObserver = (
  event: ScanRepeatWindowSaveEvent,
) => Promise<void> | void;

/**
 * 扫码枪「重复读码过滤」窗口的设备级设置（对齐 WPF IScannerSettingsStore）。
 *
 * 中文注释：
 * 1. 值缓存在内存里，扫码热路径（HidScannerRouter.emit）只读 currentMs，不碰数据库。
 * 2. 启动加载完成前、读失败或存的值非法时一律按默认 600ms。
 * 3. 保存先落库、成功后才更新缓存并通知订阅者，界面显示的值始终等于已保存的值。
 * 4. 保存观察者（员工审计）在 set 返回前依次执行完；观察者抛错一律吞掉，不能改变保存结果。
 *    值没变化时不落库、不通知，避免刷出空审计。
 */
export class ScanRepeatWindowSetting {
  private current = SCAN_REPEAT_WINDOW_DEFAULT_MS;
  private readonly listeners = new Set<() => void>();
  private readonly saveObservers = new Set<ScanRepeatWindowSaveObserver>();

  constructor(private readonly storage: ScanRepeatWindowStorage) {}

  get currentMs(): number {
    return this.current;
  }

  async load(): Promise<number> {
    const stored = await this.storage.load();
    this.update(stored ?? SCAN_REPEAT_WINDOW_DEFAULT_MS);
    return this.current;
  }

  /** 超出范围或不在步长上的值会被规整后再保存；返回实际生效的值。 */
  async set(windowMs: number): Promise<number> {
    const previousMs = this.current;
    const nextMs = normalizeScanRepeatWindowMs(windowMs);
    if (nextMs === previousMs) return nextMs;
    try {
      await this.storage.save(nextMs);
    } catch (error: unknown) {
      await this.notifySaved({ previousMs, nextMs, outcome: "Failed", error });
      throw error;
    }
    this.update(nextMs);
    await this.notifySaved({ previousMs, nextMs, outcome: "Succeeded" });
    return nextMs;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 登记保存观察者；返回注销函数。 */
  observeSaves(observer: ScanRepeatWindowSaveObserver): () => void {
    this.saveObservers.add(observer);
    return () => {
      this.saveObservers.delete(observer);
    };
  }

  private update(next: number): void {
    if (next === this.current) return;
    this.current = next;
    this.listeners.forEach((listener) => listener());
  }

  private async notifySaved(event: ScanRepeatWindowSaveEvent): Promise<void> {
    for (const observer of [...this.saveObservers]) {
      try {
        await observer(event);
      } catch {
        // 观察者是旁路（审计）：失败不能改变保存结果。
      }
    }
  }
}
