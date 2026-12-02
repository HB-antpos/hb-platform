import assert from "node:assert/strict";
import test from "node:test";

import type {
  SqliteConnectionPort,
  SqlRunResult,
  SqlValue,
} from "@hb/pos-db/core/db/types";

import { ScanRepeatWindowRepository } from "./scan-repeat-window-repository";

/** 只模拟 app_settings 单表的键值读写，验证 SQL 只碰 scanner_repeat_window_ms_v1 一个键。 */
class FakeAppSettings implements SqliteConnectionPort {
  public readonly rows = new Map<string, { value: unknown; updatedAt: string }>();
  public readonly keysRead: string[] = [];

  public async exec(): Promise<void> {}

  public async run(sql: string, parameters: readonly SqlValue[] = []): Promise<SqlRunResult> {
    if (sql.includes("INSERT INTO app_settings")) {
      const [key, value, updatedAt] = parameters as string[];
      this.rows.set(key as string, { value, updatedAt: updatedAt as string });
      return { changes: 1, lastInsertRowId: 0 };
    }
    throw new Error(`unexpected sql: ${sql}`);
  }

  public async getFirst<T extends object>(
    _sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<T | null> {
    this.keysRead.push(parameters[0] as string);
    const row = this.rows.get(parameters[0] as string);
    return row ? ({ setting_value: row.value } as T) : null;
  }

  public async getAll<T extends object>(): Promise<readonly T[]> {
    return [];
  }

  public async withExclusiveTransaction<T>(
    operation: (transaction: SqliteConnectionPort) => Promise<T>,
  ): Promise<T> {
    return operation(this);
  }

  public async close(): Promise<void> {}
}

test("没存过返回 null；保存后读回同一个值，只写一个固定键", async () => {
  const db = new FakeAppSettings();
  const repository = new ScanRepeatWindowRepository(db, () => "2026-12-02T01:00:00.000Z");
  assert.equal(await repository.load(), null);

  await repository.save(800);
  assert.deepEqual([...db.rows.keys()], ["scanner_repeat_window_ms_v1"]);
  assert.deepEqual(db.rows.get("scanner_repeat_window_ms_v1"), {
    value: "800",
    updatedAt: "2026-12-02T01:00:00.000Z",
  });
  assert.equal(await repository.load(), 800);
  assert.deepEqual(new Set(db.keysRead), new Set(["scanner_repeat_window_ms_v1"]));
});

test("存的值损坏或超范围时按未设置处理", async () => {
  const db = new FakeAppSettings();
  const repository = new ScanRepeatWindowRepository(db, () => "x");
  for (const value of ["abc", "5000", "650", "", null]) {
    db.rows.set("scanner_repeat_window_ms_v1", { value, updatedAt: "x" });
    assert.equal(await repository.load(), null, `应拒绝 ${String(value)}`);
  }
});

test("拒绝保存非法值，不落库", async () => {
  const db = new FakeAppSettings();
  const repository = new ScanRepeatWindowRepository(db, () => "x");
  for (const value of [50, 1100, 650, Number.NaN]) {
    await assert.rejects(repository.save(value));
  }
  assert.equal(db.rows.size, 0);
});
