import type { SqliteConnectionPort } from "@hb/pos-db/core/db/types";

import { parseScanRepeatWindowMs } from "../peripherals/scanner/scan-repeat-guard";
import type { ScanRepeatWindowStorage } from "../peripherals/scanner/scan-repeat-window-setting";

/** 扫码枪重复读码过滤窗口（毫秒），本机设备级设置。 */
const SCAN_REPEAT_WINDOW_KEY = "scanner_repeat_window_ms_v1";

type SettingsRow = Readonly<{ setting_value: unknown }>;

/**
 * 重复读码过滤窗口的窄 facade：只读写 app_settings 的 scanner_repeat_window_ms_v1 一个固定键（不加迁移）。
 * 读出时按范围与步长校验，损坏或超范围的值返回 null，由调用方按默认值处理。
 */
export class ScanRepeatWindowRepository implements ScanRepeatWindowStorage {
  public constructor(
    private readonly db: SqliteConnectionPort,
    private readonly nowIso: () => string,
  ) {}

  public async load(): Promise<number | null> {
    const row = await this.db.getFirst<SettingsRow>(
      "SELECT setting_value FROM app_settings WHERE setting_key = ?",
      [SCAN_REPEAT_WINDOW_KEY],
    );
    if (!row) return null;
    return parseScanRepeatWindowMs(row.setting_value);
  }

  public async save(windowMs: number): Promise<void> {
    // 落盘前按读取规则再校验一遍，不合规直接抛错，避免存下下次读不出来的值。
    const normalized = parseScanRepeatWindowMs(windowMs);
    if (normalized === null) throw new Error("Invalid scan repeat window.");
    await this.db.withExclusiveTransaction(async (transaction) => {
      await transaction.run(
        `INSERT INTO app_settings (setting_key, setting_value, updated_at_iso)
         VALUES (?, ?, ?)
         ON CONFLICT(setting_key) DO UPDATE SET
           setting_value = excluded.setting_value,
           updated_at_iso = excluded.updated_at_iso`,
        [SCAN_REPEAT_WINDOW_KEY, String(normalized), this.nowIso()],
      );
    });
  }
}
