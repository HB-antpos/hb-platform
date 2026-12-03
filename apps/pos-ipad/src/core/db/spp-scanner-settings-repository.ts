import type { SqliteConnectionPort } from "@hb/pos-db/core/db/types";

import type { BleScannerStorage } from "../peripherals/scanner/ble/ble-scanner-controller";
import type { SavedBleScanner } from "../peripherals/scanner/ble/ble-scanner-core";
import { SPP_SERVICE_UUID } from "../peripherals/scanner/spp/spp-scanner-controller";

/** 本机保存的经典蓝牙串口扫码枪（一台平板只存一把）。 */
const SPP_SCANNER_KEY = "spp_scanner_v1";
const ADDRESS = /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/u;
const TEXT_MAX_LENGTH = 120;

type SettingsRow = Readonly<{ setting_value: unknown }>;

/**
 * 只读写 app_settings 的 spp_scanner_v1 固定键（不加迁移）。只存蓝牙地址、设备名与备注名；
 * 读出时逐字段校验，损坏或被篡改的内容一律当「未配对」。
 */
export class SppScannerSettingsRepository implements BleScannerStorage {
  public constructor(
    private readonly db: SqliteConnectionPort,
    private readonly nowIso: () => string,
  ) {}

  public async load(): Promise<SavedBleScanner | null> {
    const row = await this.db.getFirst<SettingsRow>(
      "SELECT setting_value FROM app_settings WHERE setting_key = ?",
      [SPP_SCANNER_KEY],
    );
    if (!row || typeof row.setting_value !== "string") return null;
    return parse(row.setting_value);
  }

  /** 传 null =「忘记扫码枪」。 */
  public async save(value: SavedBleScanner | null): Promise<void> {
    if (value === null) {
      await this.db.withExclusiveTransaction(async (transaction) => {
        await transaction.run("DELETE FROM app_settings WHERE setting_key = ?", [SPP_SCANNER_KEY]);
      });
      return;
    }
    const payload = JSON.stringify({
      version: 1,
      address: value.peripheralId,
      name: value.name,
      alias: value.alias,
      savedAt: value.savedAt,
    });
    // 落盘前按读取规则再校验一遍，避免存下下次读不出来的配置。
    if (!parse(payload)) throw new Error("Invalid SPP scanner settings.");
    await this.db.withExclusiveTransaction(async (transaction) => {
      await transaction.run(
        `INSERT INTO app_settings (setting_key, setting_value, updated_at_iso) VALUES (?, ?, ?)
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value,
         updated_at_iso = excluded.updated_at_iso`,
        [SPP_SCANNER_KEY, payload, this.nowIso()],
      );
    });
  }
}

function parse(raw: string): SavedBleScanner | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const { address, name, alias, savedAt } = record;
  if (record.version !== 1 || typeof address !== "string" || !ADDRESS.test(address)) return null;
  if (typeof name !== "string" || name.length > TEXT_MAX_LENGTH) return null;
  if (alias !== null && (typeof alias !== "string" || alias.length > TEXT_MAX_LENGTH)) return null;
  if (typeof savedAt !== "string" || savedAt.length > TEXT_MAX_LENGTH) return null;
  return Object.freeze({
    version: 1,
    peripheralId: address,
    name,
    alias,
    profileId: null,
    serviceUuid: SPP_SERVICE_UUID,
    notifyUuid: SPP_SERVICE_UUID,
    autoReconnect: true,
    savedAt,
  });
}
