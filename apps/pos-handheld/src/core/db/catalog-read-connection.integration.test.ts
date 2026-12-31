import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import {
  SerializedSqliteConnection,
  type NativeSqliteOperations,
} from "@hb/pos-db/core/db/serialized-sqlite-connection";
import type {
  SqliteConnectionPort,
  SqlValue,
} from "@hb/pos-db/core/db/types";

import {
  CatalogReadConnectionError,
  CatalogReadRouter,
  ReadOnlySqliteConnection,
  type CatalogReadRouterDiagnostic,
} from "./catalog-read-connection";
import type { LocalCatalogMatch } from "./catalog-repository";
import { PosDatabase, type ReadConnectionCapableDriver } from "./pos-database";

const T0 = "2026-11-30T00:00:00.000Z";
const KEY = "ab".repeat(32);

/** Node 内置 SQLite（非 SQLCipher）上的原生操作；只为 cipher_version 探针返回假版本。 */
function nodeNative(
  database: DatabaseSync,
  label: string,
  events: string[],
): NativeSqliteOperations {
  return {
    exec: async (sql) => {
      events.push(`${label}:exec:${sql.split(/\s+/u).slice(0, 3).join(" ")}`);
      database.exec(sql);
    },
    run: async (sql, parameters) => {
      const result = database
        .prepare(sql)
        .run(...(parameters as readonly SQLInputValue[]));
      return {
        changes: Number(result.changes),
        lastInsertRowId: Number(result.lastInsertRowid),
      };
    },
    getFirst: async <T extends object>(
      sql: string,
      parameters: readonly SqlValue[],
    ): Promise<T | null> => {
      if (sql === "PRAGMA cipher_version;") {
        return { cipher_version: "4.6.1" } as unknown as T;
      }
      return (
        (database
          .prepare(sql)
          .get(...(parameters as readonly SQLInputValue[])) as T | undefined) ??
        null
      );
    },
    getAll: async <T extends object>(
      sql: string,
      parameters: readonly SqlValue[],
    ): Promise<readonly T[]> =>
      database
        .prepare(sql)
        .all(...(parameters as readonly SQLInputValue[])) as unknown as readonly T[],
    close: async () => {
      events.push(`${label}:close`);
      database.close();
    },
  };
}

/** 同一个文件库开两条真实连接：主连接走串行写队列，第二条是只读连接。 */
class FileDualDriver implements ReadConnectionCapableDriver {
  public readonly events: string[] = [];
  public primary: SerializedSqliteConnection | null = null;
  public reader: ReadOnlySqliteConnection | null = null;

  public constructor(
    private readonly path: string,
    private readonly readerMode: "ok" | "open-fails" = "ok",
  ) {}

  public async open(): Promise<SqliteConnectionPort> {
    this.primary = new SerializedSqliteConnection(
      nodeNative(new DatabaseSync(this.path), "primary", this.events),
    );
    return this.primary;
  }

  public async openReadConnection(): Promise<ReadOnlySqliteConnection> {
    if (this.readerMode === "open-fails") {
      throw new Error("native open failed");
    }
    this.reader = new ReadOnlySqliteConnection(
      nodeNative(new DatabaseSync(this.path), "reader", this.events),
    );
    return this.reader;
  }
}

async function withFileDatabase(
  readerMode: "ok" | "open-fails",
  operation: (input: Readonly<{
    database: PosDatabase;
    driver: FileDualDriver;
  }>) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "hbpos-read-conn-"));
  const driver = new FileDualDriver(join(directory, "pos.db"), readerMode);
  const database = await PosDatabase.open({
    databaseName: "pos.db",
    driver,
    keyProvider: { getOrCreateDatabaseKey: async () => KEY },
    nowIso: () => T0,
  });
  try {
    await operation({ database, driver });
  } finally {
    await database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** 等待 promise 在 ms 内完成；超时返回 "pending"（真实时间，只用于判定「是否被阻塞」）。 */
async function settleWithin<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T | "pending"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<"pending">((resolve) => {
        timer = setTimeout(() => resolve("pending"), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function seedActiveCatalog(
  connection: SqliteConnectionPort,
  snapshotId: string,
  items: readonly LocalCatalogMatch[],
): Promise<void> {
  await connection.withExclusiveTransaction(async (tx) => {
    await tx.run(
      `INSERT INTO catalog_snapshots (
         snapshot_id, catalog_version, checksum, state,
         downloaded_at_iso, activated_at_iso
       ) VALUES (?, ?, ?, 'active', ?, ?)`,
      [snapshotId, `version-${snapshotId}`, `checksum-${snapshotId}`, T0, T0],
    );
    for (const value of items) await insertCatalogItem(tx, snapshotId, value);
  });
}

async function insertCatalogItem(
  connection: SqliteConnectionPort,
  snapshotId: string,
  value: LocalCatalogMatch,
): Promise<void> {
  await connection.run(
    `INSERT INTO catalog_items (
       snapshot_id, store_code, lookup_code_normalized, product_code,
       reference_code, item_number, barcode, lookup_code, display_name,
       retail_price_cents, price_source, price_source_label, quantity_factor,
       tax_rate_basis_points, row_version, product_image, discount_rate,
       is_special_product, is_active, updated_at_iso
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [
      snapshotId,
      value.storeCode,
      value.lookupCodeNormalized,
      value.productCode,
      value.referenceCode,
      value.itemNumber,
      value.barcode,
      value.lookupCode,
      value.displayName,
      value.retailPriceCents,
      value.priceSource,
      value.priceSourceLabel,
      String(value.quantityFactor),
      value.taxRateBasisPoints,
      value.rowVersion,
      value.productImage,
      value.discountRate === null ? null : String(value.discountRate),
      value.isSpecialProduct ? 1 : 0,
      value.updatedAtIso,
    ],
  );
}

function item(overrides: Partial<LocalCatalogMatch> = {}): LocalCatalogMatch {
  return {
    storeCode: "STORE-1",
    productCode: "P-TEA",
    referenceCode: null,
    itemNumber: "ITEM-TEA",
    displayName: "Tea",
    barcode: "012345",
    lookupCode: "TEA-1",
    lookupCodeNormalized: "TEA-1",
    retailPriceCents: 100,
    priceSource: 1,
    priceSourceLabel: "Barcode",
    quantityFactor: 1,
    taxRateBasisPoints: 1000,
    updatedAtIso: T0,
    rowVersion: "local-v1",
    productImage: null,
    discountRate: null,
    isSpecialProduct: false,
    ...overrides,
  };
}

async function insertSnapshotRow(
  connection: SqliteConnectionPort,
  snapshotId: string,
  state: "active" | "retired",
): Promise<void> {
  await connection.run(
    `INSERT INTO catalog_snapshots (
       snapshot_id, catalog_version, checksum, state,
       downloaded_at_iso, activated_at_iso
     ) VALUES (?, ?, ?, ?, ?, ?)`,
    [snapshotId, `version-${snapshotId}`, `checksum-${snapshotId}`, state, T0, T0],
  );
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("主连接写事务进行中：扫码查询走只读连接不被阻塞并读到事务前的快照，主连接上的读取要等事务结束", async () => {
  await withFileDatabase("ok", async ({ database, driver }) => {
    assert.equal(await database.catalogReaderReady(), true);
    const primary = driver.primary!;
    await seedActiveCatalog(primary, "snapshot-1", [item()]);

    const entered = deferred();
    const release = deferred();
    // 模拟目录导入的大事务：已写入未提交，并一直占着主连接的串行队列。
    const writer = primary.withExclusiveTransaction(async (transaction) => {
      await transaction.run(
        "UPDATE catalog_items SET retail_price_cents = 999 WHERE lookup_code_normalized = 'TEA-1'",
      );
      entered.resolve();
      await release.promise;
    });
    await entered.promise;

    const scan = await settleWithin(
      database.readCatalogForScan(({ overlay }) =>
        overlay.findExact("STORE-1", "TEA-1"),
      ),
      2_000,
    );
    assert.notEqual(scan, "pending", "只读连接上的扫码查询不应等待写事务");
    assert.equal((scan as LocalCatalogMatch | null)?.retailPriceCents, 100);

    // 对照：同样的读取排在主连接队列里，写事务结束前拿不到结果。
    const primaryRead = primary.getFirst<{ ok: number }>("SELECT 1 AS ok");
    assert.equal(await settleWithin(primaryRead, 100), "pending");

    release.resolve();
    await writer;
    assert.equal((await primaryRead)?.ok, 1);
    // 写事务提交后开始的新读取能看到新值（读到已提交的写入）。
    const after = await database.readCatalogForScan(({ overlay }) =>
      overlay.findExact("STORE-1", "TEA-1"),
    );
    assert.equal(after?.retailPriceCents, 999);
  });
});

test("一次扫码的多条查询在同一读事务内：中途目录切换提交也不会一条读旧目录、一条读新目录", async () => {
  await withFileDatabase("ok", async ({ database, driver }) => {
    assert.equal(await database.catalogReaderReady(), true);
    const primary = driver.primary!;
    await seedActiveCatalog(primary, "snapshot-1", [item()]);

    const seen = await database.readCatalogForScan(async ({ overlay }) => {
      const before = await overlay.findExact("STORE-1", "TEA-1");
      // 两条查询之间，主连接提交一次目录切换（旧 active 退役、新 active 售价不同）。
      await primary.withExclusiveTransaction(async (transaction) => {
        await transaction.run(
          "UPDATE catalog_snapshots SET state = 'retired' WHERE snapshot_id = 'snapshot-1'",
        );
        await insertSnapshotRow(transaction, "snapshot-2", "active");
        await insertCatalogItem(
          transaction,
          "snapshot-2",
          item({ retailPriceCents: 555 }),
        );
      });
      const after = await overlay.findExact("STORE-1", "TEA-1");
      return [before?.retailPriceCents, after?.retailPriceCents];
    });

    assert.deepEqual(seen, [100, 100]);
    const fresh = await database.readCatalogForScan(
      ({ overlay }) => overlay.findExact("STORE-1", "TEA-1"),
      { snapshot: false },
    );
    assert.equal(fresh?.retailPriceCents, 555);
  });
});

test("只读连接按主连接顺序解锁并最后设 query_only，任何写入都会被拒绝", async () => {
  await withFileDatabase("ok", async ({ database, driver }) => {
    assert.equal(await database.catalogReaderReady(), true);
    const readerExecs = driver.events.filter((event) =>
      event.startsWith("reader:exec:"),
    );
    assert.equal(readerExecs[0], "reader:exec:PRAGMA key =");
    assert.ok(readerExecs.includes("reader:exec:PRAGMA cipher_memory_security ="));
    assert.ok(readerExecs.includes("reader:exec:PRAGMA busy_timeout ="));
    assert.equal(readerExecs.at(-1), "reader:exec:PRAGMA query_only =");
    // 密钥只出现在原生调用里，诊断事件只记前三个词。
    assert.equal(
      driver.events.some((event) => event.includes(KEY)),
      false,
    );

    const reader = driver.reader!;
    await assert.rejects(
      reader.run(
        `INSERT INTO app_settings (setting_key, setting_value, updated_at_iso)
         VALUES ('read-conn-probe', '1', ?)`,
        [T0],
      ),
      (error: unknown) =>
        error instanceof CatalogReadConnectionError &&
        /readonly|read-only/iu.test(String((error.cause as Error).message)),
    );
    await assert.rejects(
      reader.withExclusiveTransaction(async () => undefined),
      /cannot start a write transaction/u,
    );
  });
});

test("只读连接打不开时扫码查询回退主连接，收银照常可用", async (t) => {
  const warn = t.mock.method(console, "warn", () => undefined);
  await withFileDatabase("open-fails", async ({ database, driver }) => {
    assert.equal(await database.catalogReaderReady(), false);
    await seedActiveCatalog(driver.primary!, "snapshot-1", [item()]);

    const match = await database.readCatalogForScan(({ overlay }) =>
      overlay.findExact("STORE-1", "TEA-1"),
    );

    assert.equal(match?.productCode, "P-TEA");
    assert.equal(
      warn.mock.calls.some((call) =>
        String(call.arguments[1]).includes("reader-open-failed"),
      ),
      true,
    );
  });
});

test("关库先关只读连接再关主连接；只读连接还在打开时关库，打开完成后立即关掉", async () => {
  const directory = mkdtempSync(join(tmpdir(), "hbpos-read-conn-"));
  try {
    const driver = new FileDualDriver(join(directory, "pos.db"));
    const database = await PosDatabase.open({
      databaseName: "pos.db",
      driver,
      keyProvider: { getOrCreateDatabaseKey: async () => KEY },
      nowIso: () => T0,
    });
    assert.equal(await database.catalogReaderReady(), true);
    await database.close();
    assert.deepEqual(
      driver.events.filter((event) => event.endsWith(":close")),
      ["reader:close", "primary:close"],
    );

    // 打开竞态：只读连接打开到一半时关库。
    const gate = deferred();
    const slowDriver = new (class extends FileDualDriver {
      public override async openReadConnection(): Promise<ReadOnlySqliteConnection> {
        await gate.promise;
        return super.openReadConnection();
      }
    })(join(directory, "pos.db"));
    const racing = await PosDatabase.open({
      databaseName: "pos.db",
      driver: slowDriver,
      keyProvider: { getOrCreateDatabaseKey: async () => KEY },
      nowIso: () => T0,
    });
    const closing = racing.close();
    gate.resolve();
    await closing;
    assert.deepEqual(
      slowDriver.events.filter((event) => event.endsWith(":close")),
      ["reader:close", "primary:close"],
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("只读连接查询出错时回退主连接；连续 3 次失败后停用只读连接；业务错误不重试", async () => {
  const primaryCalls: string[] = [];
  const primary = {
    exec: async () => undefined,
    run: async () => ({ changes: 0, lastInsertRowId: 0 }),
    getFirst: async <T extends object>(sql: string): Promise<T | null> => {
      primaryCalls.push(sql);
      return { via: "primary" } as unknown as T;
    },
    getAll: async <T extends object>(): Promise<readonly T[]> => [],
    withExclusiveTransaction: async <T>(
      operation: (transaction: SqliteConnectionPort) => Promise<T>,
    ): Promise<T> => operation(primary),
    close: async () => undefined,
  } satisfies SqliteConnectionPort;
  let readerClosed = false;
  const failingReader = new ReadOnlySqliteConnection({
    exec: async () => undefined,
    run: async () => {
      throw new Error("SQLITE_BUSY");
    },
    getFirst: async () => {
      throw new Error("SQLITE_BUSY");
    },
    getAll: async () => {
      throw new Error("SQLITE_BUSY");
    },
    close: async () => {
      readerClosed = true;
    },
  });
  const diagnostics: CatalogReadRouterDiagnostic[] = [];
  const router = new CatalogReadRouter(primary, (event) => diagnostics.push(event));
  await router.attach(async () => failingReader);
  assert.equal(router.isReaderActive(), true);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const row = await router.read((connection) =>
      connection.getFirst<{ via: string }>("SELECT probe"),
    );
    assert.deepEqual(row, { via: "primary" });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(router.isReaderActive(), false);
  assert.equal(readerClosed, true);
  assert.deepEqual(
    diagnostics.map((event) => event.kind),
    ["reader-read-failed", "reader-read-failed", "reader-read-failed", "reader-disabled"],
  );
  assert.equal(primaryCalls.length, 3);

  // 业务错误（例如目录完整性校验失败）原样抛出，不回主连接重做。
  const healthyRouter = new CatalogReadRouter(primary);
  await healthyRouter.attach(
    async () =>
      new ReadOnlySqliteConnection({
        exec: async () => undefined,
        run: async () => ({ changes: 0, lastInsertRowId: 0 }),
        getFirst: async <T extends object>(): Promise<T | null> =>
          ({ via: "reader" }) as unknown as T,
        getAll: async <T extends object>(): Promise<readonly T[]> => [],
        close: async () => undefined,
      }),
  );
  await assert.rejects(
    healthyRouter.read(async (connection) => {
      await connection.getFirst("SELECT probe");
      throw new Error("Catalog active snapshot integrity error.");
    }),
    /integrity error/u,
  );
  assert.equal(primaryCalls.length, 3);
  await healthyRouter.close();
});
