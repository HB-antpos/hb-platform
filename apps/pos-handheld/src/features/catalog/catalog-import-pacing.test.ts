import assert from "node:assert/strict";
import test from "node:test";

import {
  SerializedSqliteConnection,
  type NativeSqliteOperations,
} from "@hb/pos-db/core/db/serialized-sqlite-connection";
import type { SqlValue } from "@hb/pos-db/core/db/types";

import {
  CatalogSnapshotService,
  type CatalogImportBatchPacer,
  type CatalogSnapshotStoragePort,
  type CatalogStagedItem,
  type CatalogSyncRemotePort,
} from "./catalog-snapshot-service";
import type {
  CatalogLookupItem,
  VerifiedCatalogSyncPage,
} from "./hbpos-catalog-remote";

import {
  BACKGROUND_BUSY_BATCH_SIZE,
  BACKGROUND_IDLE_BATCH_SIZE,
  FOREGROUND_QUIET_WINDOW_MS,
  ForegroundActivityPacer,
} from "@/core/performance/foreground-activity-pacer";

/** 虚拟时钟：所有微任务跑完后才推进到下一个定时点，耗时断言与机器快慢无关。 */
class VirtualClock {
  private current = 0;
  private sequence = 0;
  private timers: { at: number; sequence: number; resolve: () => void }[] = [];

  public readonly now = (): number => this.current;

  public readonly sleep = (
    milliseconds: number,
    signal?: AbortSignal,
  ): Promise<void> =>
    new Promise((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const timer = {
        at: this.current + Math.max(0, milliseconds),
        sequence: this.sequence++,
        resolve,
      };
      this.timers.push(timer);
      signal?.addEventListener(
        "abort",
        () => {
          this.timers = this.timers.filter((candidate) => candidate !== timer);
          resolve();
        },
        { once: true },
      );
    });

  public async runUntilSettled(limitMs = 600_000): Promise<void> {
    while (true) {
      await flushMicrotasks();
      if (this.timers.length === 0) return;
      this.timers.sort(
        (left, right) => left.at - right.at || left.sequence - right.sequence,
      );
      const next = this.timers.shift()!;
      this.current = Math.max(this.current, next.at);
      if (this.current > limitMs) throw new Error("virtual clock overrun");
      next.resolve();
    }
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

const item = (index: number): CatalogLookupItem => {
  const lookupCode = `C${String(index).padStart(6, "0")}`;
  return {
    storeCode: "S1",
    productCode: `P-${lookupCode}`,
    referenceCode: null,
    displayName: `商品 ${lookupCode}`,
    lookupCode,
    lookupCodeNormalized: lookupCode,
    itemNumber: `I-${lookupCode}`,
    barcode: lookupCode,
    retailPrice: 1,
    priceSource: 0,
    priceSourceLabel: "product",
    quantityFactor: 1,
    updatedAt: "2026-11-30T00:00:00.000Z",
    rowVersion: "ROW",
    productImage: null,
    discountRate: null,
    isSpecialProduct: false,
  };
};

/** 按 pageSize 分页的远端目录；页面立即返回，只模拟本地写库耗时。 */
function pagedRemote(
  totalCount: number,
  pageSize: number,
): CatalogSyncRemotePort {
  const items = Array.from({ length: totalCount }, (_, index) => item(index));
  return {
    getPage: async ({ cursor }): Promise<VerifiedCatalogSyncPage> => {
      const start = cursor === null ? 0 : Number(cursor);
      const end = Math.min(totalCount, start + pageSize);
      const nextCursor = end < totalCount ? String(end) : null;
      return {
        storeCode: "S1",
        generatedAt: "2026-11-30T00:00:00.000Z",
        cursor,
        items: items.slice(start, end),
        deletedLookups: [],
        nextCursor,
        hasMore: nextCursor !== null,
        totalCount,
        catalogVersion: "catalog-v2",
        pageChecksum: `verified-${cursor ?? "first"}`,
      };
    },
  };
}

type AppendRecord = Readonly<{ startedAt: number; size: number }>;

/**
 * 只实现全量分页路径需要的存储能力。每批 appendPage 通过真实的
 * SerializedSqliteConnection 排队执行一个「独占事务」，耗时由 writeCost 决定。
 */
class QueuedCatalogStorage implements CatalogSnapshotStoragePort {
  public readonly appends: AppendRecord[] = [];
  public readonly staged = new Map<string, CatalogStagedItem[]>();
  public activated: Readonly<{ snapshotId: string; count: number }> | null =
    null;

  public constructor(
    private readonly connection: SerializedSqliteConnection,
    private readonly clock: VirtualClock,
  ) {}

  public async beginStaging(snapshot: Readonly<{ snapshotId: string }>): Promise<void> {
    this.staged.set(snapshot.snapshotId, []);
  }

  public async appendPage(
    snapshotId: string,
    items: readonly CatalogStagedItem[],
  ): Promise<void> {
    await this.connection.withExclusiveTransaction(async (transaction) => {
      this.appends.push({ startedAt: this.clock.now(), size: items.length });
      await transaction.run("INSERT INTO catalog_items", [items.length]);
    });
    this.staged.get(snapshotId)!.push(...items);
  }

  public async replacePromotions(): Promise<void> {}

  public async activate(snapshotId: string, expectedItemCount: number): Promise<void> {
    assert.equal(this.staged.get(snapshotId)?.length, expectedItemCount);
    this.activated = { snapshotId, count: expectedItemCount };
  }

  public async discardStaging(snapshotId: string): Promise<void> {
    this.staged.delete(snapshotId);
  }
}

/** 假原生连接：写入耗时按行数线性折算（500 行 = writeMsPer500 毫秒），每次读 5ms。 */
function createVirtualNative(
  clock: VirtualClock,
  writeMsPer500: number,
): NativeSqliteOperations {
  return {
    exec: async () => undefined,
    run: async (_sql: string, parameters: readonly SqlValue[]) => {
      const rows = Number(parameters[0] ?? 0);
      await clock.sleep((writeMsPer500 * rows) / 500);
      return { changes: rows, lastInsertRowId: 0 };
    },
    getFirst: async <T extends object>(): Promise<T | null> => {
      await clock.sleep(5);
      return null;
    },
    getAll: async <T extends object>() => {
      await clock.sleep(5);
      return [] as readonly T[];
    },
    close: async () => undefined,
  };
}

function createHarness(
  input: Readonly<{
    totalCount: number;
    pageSize: number;
    writeMsPer500: number;
    paced: boolean;
  }>,
) {
  const clock = new VirtualClock();
  const connection = new SerializedSqliteConnection(
    createVirtualNative(clock, input.writeMsPer500),
  );
  const storage = new QueuedCatalogStorage(connection, clock);
  const pacer = new ForegroundActivityPacer({
    now: clock.now,
    sleep: clock.sleep,
  });
  let snapshotSequence = 0;
  const service = new CatalogSnapshotService(
    storage,
    pagedRemote(input.totalCount, input.pageSize),
    {
      createSnapshotId: () => `snapshot-${(snapshotSequence += 1)}`,
      nowIso: () => "2026-11-30T00:00:00.000Z",
      nowMilliseconds: clock.now,
      pageSize: input.pageSize,
      yieldControl: () => clock.sleep(0),
      ...(input.paced ? { batchPacer: pacer } : {}),
    },
  );
  return { clock, connection, storage, pacer, service };
}

test("导入期间来了扫码：后续批次推后到前台安静、切成小批，导入结果与不让路时逐条一致", async () => {
  const run = async (paced: boolean) => {
    const harness = createHarness({
      totalCount: 3_000,
      pageSize: 1_000,
      writeMsPer500: 300,
      paced,
    });
    // 第 3 批（600–900ms）写入期间来了一枪。
    void harness.clock.sleep(700).then(() => {
      harness.pacer.noteForegroundActivity();
    });
    let result: Awaited<ReturnType<CatalogSnapshotService["downloadAndActivate"]>> | null = null;
    void harness.service
      .downloadAndActivate({ storeCode: "S1" })
      .then((value) => {
        result = value;
      });
    await harness.clock.runUntilSettled();
    return { ...harness, result };
  };

  const paced = await run(true);
  const baseline = await run(false);

  // 扫码前是空闲整批；扫码后的下一批推到安静窗口结束后才开始，并切成小批。
  assert.deepEqual(paced.storage.appends.slice(0, 3), [
    { startedAt: 0, size: BACKGROUND_IDLE_BATCH_SIZE },
    { startedAt: 300, size: BACKGROUND_IDLE_BATCH_SIZE },
    { startedAt: 600, size: BACKGROUND_IDLE_BATCH_SIZE },
  ]);
  assert.deepEqual(paced.storage.appends[3], {
    startedAt: 700 + FOREGROUND_QUIET_WINDOW_MS,
    size: BACKGROUND_BUSY_BATCH_SIZE,
  });
  assert.equal(
    paced.storage.appends.some(
      (append) =>
        append.startedAt > 700 &&
        append.startedAt < 700 + FOREGROUND_QUIET_WINDOW_MS,
    ),
    false,
  );
  // 未接节奏器时保持原行为：每批 500、连续写入。
  assert.ok(
    baseline.storage.appends.every(
      (append) => append.size === BACKGROUND_IDLE_BATCH_SIZE,
    ),
  );

  // 导入结果不变：同样的条目、同样的顺序、同样的激活数量。
  assert.ok(paced.result);
  assert.ok(baseline.result);
  assert.equal(paced.storage.activated?.count, 3_000);
  assert.deepEqual(
    paced.storage.staged.get(paced.storage.activated!.snapshotId)?.map(
      (entry) => entry.lookupCodeNormalized,
    ),
    baseline.storage.staged.get(baseline.storage.activated!.snapshotId)?.map(
      (entry) => entry.lookupCodeNormalized,
    ),
  );
});

test("排队模拟：每批事务 300ms，导入中连续扫码（每枪 4 次读）等待低于 0.6 秒；不让路时会叠加超过 0.6 秒", async (t) => {
  const measure = async (paced: boolean) => {
    const harness = createHarness({
      totalCount: 12_000,
      pageSize: 2_000,
      writeMsPer500: 300,
      paced,
    });
    const scanLatencies: number[] = [];
    const scanOnce = async (): Promise<void> => {
      // 真实扫码路径会在扫码入口 / 加购处通知节奏器；不让路的对照组同样通知，但服务不理会。
      harness.pacer.noteForegroundActivity();
      const startedAt = harness.clock.now();
      // 一枪：查本地目录、前导 0 变体、读购物车状态、读促销，四次读各自排队。
      for (let read = 0; read < 4; read += 1) {
        await harness.connection.getFirst("SELECT 1", []);
      }
      scanLatencies.push(harness.clock.now() - startedAt);
    };
    let imported = false;
    let importedAt = 0;
    void harness.service.downloadAndActivate({ storeCode: "S1" }).then(() => {
      imported = true;
      importedAt = harness.clock.now();
    });
    // 导入开始 1 秒后连续扫 8 枪，每枪间隔 1.2 秒（持续收银）。
    void (async () => {
      await harness.clock.sleep(1_000);
      for (let scan = 0; scan < 8; scan += 1) {
        await scanOnce();
        await harness.clock.sleep(1_200);
      }
    })();
    await harness.clock.runUntilSettled();
    return {
      imported,
      activatedCount: harness.storage.activated?.count ?? 0,
      maxScanMs: Math.max(...scanLatencies),
      scans: scanLatencies.length,
      importedAt,
    };
  };

  const paced = await measure(true);
  const baseline = await measure(false);
  t.diagnostic(
    `最长一枪：让路 ${paced.maxScanMs}ms / 不让路 ${baseline.maxScanMs}ms；` +
      `导入耗时（虚拟时间）：让路 ${paced.importedAt}ms / 不让路 ${baseline.importedAt}ms`,
  );

  assert.equal(paced.scans, 8);
  assert.equal(baseline.scans, 8);
  // 对照组复现问题：每次读都排到新的一批 300ms 事务后面，一枪累计超过 0.6 秒。
  assert.ok(
    baseline.maxScanMs > 600,
    `baseline max scan ${baseline.maxScanMs}ms should exceed 600ms`,
  );
  // 让路后：最多等一个在途批次（首枪 ≤300ms，之后小批 ≤60ms），远低于 0.6 秒目标。
  assert.ok(
    paced.maxScanMs <= 400,
    `paced max scan ${paced.maxScanMs}ms should stay under 400ms`,
  );
  // 防饿死：持续扫码期间导入仍然完成，且条目数完整。
  assert.equal(paced.imported, true);
  assert.equal(paced.activatedCount, 12_000);
  assert.equal(baseline.activatedCount, 12_000);
});

test("节奏器返回异常批大小或抛错时，导入按原批大小继续", async () => {
  const appended: number[] = [];
  const storage: CatalogSnapshotStoragePort = {
    beginStaging: async () => undefined,
    appendPage: async (_snapshotId, items) => {
      appended.push(items.length);
    },
    replacePromotions: async () => undefined,
    activate: async () => undefined,
    discardStaging: async () => undefined,
  };
  const sizes: unknown[] = [0, Number.NaN, 10_000, 250];
  const pacer: CatalogImportBatchPacer = {
    beforeBatch: async () => {
      if (sizes.length === 0) throw new Error("pacer broken");
      return sizes.shift() as number;
    },
  };
  const service = new CatalogSnapshotService(
    storage,
    pagedRemote(2_400, 2_400),
    {
      createSnapshotId: () => "snapshot-1",
      pageSize: 2_400,
      yieldControl: async () => undefined,
      batchPacer: pacer,
    },
  );

  const result = await service.downloadAndActivate({ storeCode: "S1" });

  assert.equal(result.itemCount, 2_400);
  // 0 / NaN / 超上限 → 500；250 照用；抛错 → 500。
  assert.deepEqual(appended, [500, 500, 500, 250, 500, 150]);
});
