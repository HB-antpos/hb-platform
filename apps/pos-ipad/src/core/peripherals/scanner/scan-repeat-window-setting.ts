import {
  normalizeScanRepeatWindowMs,
  SCAN_REPEAT_WINDOW_DEFAULT_MS,
} from "./scan-repeat-guard";

/** 本机持久化端口：读出非法值时返回 null。 */
export type ScanRepeatWindowStorage = Readonly<{
  load(): Promise<number | null>;
  save(windowMs: number): Promise<void>;
}>;

/**
 * 扫码枪「重复读码过滤」窗口的设备级设置（对齐 WPF IScannerSettingsStore）。
 *
 * 中文注释：
 * 1. 值缓存在内存里，扫码热路径（HidScannerRouter.emit）只读 currentMs，不碰数据库。
 * 2. 启动加载完成前、读失败或存的值非法时一律按默认 600ms。
 * 3. 保存先落库、成功后才更新缓存并通知订阅者，界面显示的值始终等于已保存的值。
 */
export class ScanRepeatWindowSetting {
  private current = SCAN_REPEAT_WINDOW_DEFAULT_MS;
  private readonly listeners = new Set<() => void>();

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
    const normalized = normalizeScanRepeatWindowMs(windowMs);
    await this.storage.save(normalized);
    this.update(normalized);
    return normalized;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private update(next: number): void {
    if (next === this.current) return;
    this.current = next;
    this.listeners.forEach((listener) => listener());
  }
}
