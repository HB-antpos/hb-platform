import type {
  CatalogSetCode,
  CatalogSetCodeKey,
  CatalogSetCodeList,
} from "@hb/pos-domain/core/contracts/catalog-set-codes";

import type { SqliteConnectionPort, SqlValue } from "./types";

/**
 * 大屏（M67）和手持（M59）的迁移引用同一份。
 *
 * lookup_code、product_code、reference_code 存的都是去空格、转大写后的值，查的时候同样处理；
 * reference_code 平时是空字符串。和目录快照各管各的，目录换代、清理都不碰这两张表。
 */
export const CATALOG_SET_CODES_MIGRATION_SQL = `
CREATE TABLE catalog_set_codes (
  store_code TEXT NOT NULL CHECK (TRIM(store_code) <> ''),
  lookup_code TEXT NOT NULL CHECK (TRIM(lookup_code) <> ''),
  product_code TEXT NOT NULL CHECK (TRIM(product_code) <> ''),
  reference_code TEXT NOT NULL,
  set_code_id TEXT NULL,
  set_item_number TEXT NULL,
  set_child_count INTEGER NULL,
  list_version TEXT NOT NULL,
  PRIMARY KEY (store_code, lookup_code, product_code, reference_code)
);
-- 整份写完才有这一行；没有就是还没拉过，或者上次只写了一半。
CREATE TABLE catalog_set_code_versions (
  store_code TEXT PRIMARY KEY CHECK (TRIM(store_code) <> ''),
  list_version TEXT NOT NULL
);
`;

// 每行 8 个绑定参数，100 行一批，低于 Android 11 SQLite 的 999 个参数上限。
const ROWS_PER_BATCH = 100;
const ROW_PLACEHOLDER = "(?, ?, ?, ?, ?, ?, ?, ?)";

type SetCodeRow = Readonly<{
  set_code_id: string | null;
  set_item_number: string | null;
  set_child_count: number | null;
}>;

/** 套装码清单的本机存放：只留当前门店那一份，只用来显示和提示（见 CatalogSetCode）。 */
export class SqliteCatalogSetCodeRepository {
  public constructor(private readonly connection: SqliteConnectionPort) {}

  /** 本机那份的版本；null = 要整份重拉。 */
  public async getVersion(storeCode: string): Promise<string | null> {
    const row = await this.connection.getFirst<{ list_version: string }>(
      "SELECT list_version FROM catalog_set_code_versions WHERE store_code = ?",
      [storeCode],
    );
    return row?.list_version ?? null;
  }

  /**
   * 换成新的一份。一店近万行，不放在一个大事务里：那样收银要写库时得等它全部写完。
   * 改成一小批一小批覆盖，最后才删掉新清单里没有的。中途断了是新旧各一部分，每一行仍然能用；
   * 版本先抹掉、写完再记，所以下次会整份重拉。
   */
  public async replace(
    list: CatalogSetCodeList,
    beforeWrite: () => Promise<void> = () => Promise.resolve(),
  ): Promise<void> {
    const write = async (sql: string, parameters: readonly SqlValue[]) => {
      await beforeWrite();
      await this.connection.run(sql, parameters);
    };
    // 设备换过店的话，旧店那份也在这里一起清掉。
    await write("DELETE FROM catalog_set_code_versions", []);
    for (let start = 0; start < list.items.length; start += ROWS_PER_BATCH) {
      const batch = list.items.slice(start, start + ROWS_PER_BATCH);
      await write(
        `INSERT INTO catalog_set_codes (
           store_code, lookup_code, product_code, reference_code,
           set_code_id, set_item_number, set_child_count, list_version
         ) VALUES ${batch.map(() => ROW_PLACEHOLDER).join(", ")}
         ON CONFLICT (store_code, lookup_code, product_code, reference_code)
         DO UPDATE SET
           set_code_id = excluded.set_code_id,
           set_item_number = excluded.set_item_number,
           set_child_count = excluded.set_child_count,
           list_version = excluded.list_version`,
        batch.flatMap((item) => [
          list.storeCode,
          normalized(item.lookupCode),
          normalized(item.productCode),
          normalized(item.referenceCode),
          item.setCodeId,
          item.setItemNumber,
          item.setChildCount,
          list.version,
        ]),
      );
    }
    await write(
      "DELETE FROM catalog_set_codes WHERE store_code <> ? OR list_version <> ?",
      [list.storeCode, list.version],
    );
    await write(
      "INSERT INTO catalog_set_code_versions (store_code, list_version) VALUES (?, ?)",
      [list.storeCode, list.version],
    );
  }

  /**
   * 先找引用号和这一行一样的，没有再用不带引用号的那条。
   * 改过价的不看引用号（它指的是按原价选中的那一种卖法），查到的也得是子项才算数。
   */
  public async find(
    storeCode: string,
    key: CatalogSetCodeKey,
  ): Promise<CatalogSetCode | null> {
    const row = await this.connection.getFirst<SetCodeRow>(
      `SELECT set_code_id, set_item_number, set_child_count
       FROM catalog_set_codes
       WHERE store_code = ?
         AND lookup_code = ?
         AND product_code = ?
         AND reference_code IN ('', ?)
       ORDER BY reference_code DESC
       LIMIT 1`,
      [
        storeCode,
        normalized(key.lookupCode),
        normalized(key.productCode),
        key.manualPrice ? "" : normalized(key.referenceCode),
      ],
    );
    return row === null || (key.manualPrice && row.set_code_id === null)
      ? null
      : {
          lookupCode: key.lookupCode,
          productCode: key.productCode,
          referenceCode: key.referenceCode,
          setCodeId: row.set_code_id,
          setItemNumber: row.set_item_number,
          setChildCount: row.set_child_count,
        };
  }
}

function normalized(value: string | null): string {
  return (value ?? "").trim().toUpperCase();
}
