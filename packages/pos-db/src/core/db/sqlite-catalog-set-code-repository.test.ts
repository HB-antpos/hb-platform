import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import type {
  CatalogSetCode,
  CatalogSetCodeList,
} from "@hb/pos-domain/core/contracts/catalog-set-codes";

import {
  CATALOG_SET_CODES_MIGRATION_SQL,
  SqliteCatalogSetCodeRepository,
} from "./sqlite-catalog-set-code-repository";
import type { SqliteConnectionPort } from "./types";

test("按「店、码、商品编码」查，大小写和前后空格不影响；查不到、别的店都是 null", async () => {
  const repository = repositoryOn(database());
  await repository.replace(
    list([child("930001", "P-SET", "C1", "KI-01"), whole("930000", "P-SET", 3)]),
  );

  assert.deepEqual(await repository.find("1042", key(" 930001 ", "p-set")), {
    lookupCode: " 930001 ",
    productCode: "p-set",
    referenceCode: null,
    setCodeId: "C1",
    setItemNumber: "KI-01",
    setChildCount: null,
  });
  assert.equal(
    (await repository.find("1042", key("930000", "P-SET", "whatever")))
      ?.setChildCount,
    3,
  );
  assert.equal(await repository.find("1042", key("930002", "P-SET")), null);
  assert.equal(await repository.find("1042", key("930001", "P-OTHER")), null);
  assert.equal(await repository.find("1013", key("930001", "P-SET")), null);
});

test("同一个码有两种卖法：引用号对得上用那条，对不上用不带引用号的", async () => {
  const repository = repositoryOn(database());
  await repository.replace(
    list([
      whole("930000", "P-SET", 3),
      { ...child("930000", "P-SET", "C1", "KI-01"), referenceCode: "ref-1" },
      // 分不出是哪个子项的也在清单里，三项为空：不能拿整套那条顶上。
      { ...whole("930000", "P-SET", 0), referenceCode: "REF-2", setChildCount: null },
    ]),
  );
  const find = (reference: string | null) =>
    repository.find("1042", key("930000", "P-SET", reference));

  assert.equal((await find("REF-1"))?.setCodeId, "C1");
  assert.equal((await find(null))?.setChildCount, 3);
  assert.equal((await find("REF-9"))?.setChildCount, 3);
  const unresolved = await find("ref-2");
  assert.equal(unresolved?.setCodeId, null);
  assert.equal(unresolved?.setChildCount, null);
});

test("收银员改过价：码只属于一个子项的照样认，有几种卖法的、卖整套的都不认", async () => {
  const repository = repositoryOn(database());
  await repository.replace(
    list([
      whole("930000", "P-SET", 3),
      { ...child("930000", "P-SET", "C1", "KI-01"), referenceCode: "REF-1" },
      child("930002", "P-SET", "C2", "KI-02"),
    ]),
  );
  const find = (lookupCode: string, reference: string | null) =>
    repository.find("1042", { ...key(lookupCode, "P-SET", reference), manualPrice: true });

  // 扫主条码取到的是 C1 的价，改成整套价就是卖整套：不能还说是 C1。
  assert.equal(await find("930000", "REF-1"), null);
  assert.equal(await find("930000", null), null);
  assert.equal((await find("930002", "REF-2"))?.setCodeId, "C2");
});

test("换成新的一份：改了的更新、没有了的删掉；超过一批也写得全", async () => {
  const repository = repositoryOn(database());
  await repository.replace(
    list([child("930001", "P-SET", "C1", "KI-01"), child("930002", "P-SET", "C2", "KI-02")]),
  );
  const many = Array.from({ length: 250 }, (_, index) =>
    child(`94${index}`, "P-BIG", `B${index}`, `BIG-${index}`),
  );
  await repository.replace(
    list([child("930001", "P-SET", "C1", "KI-01A"), ...many], "v2"),
  );

  assert.equal(await repository.getVersion("1042"), "v2");
  assert.equal(
    (await repository.find("1042", key("930001", "P-SET")))?.setItemNumber,
    "KI-01A",
  );
  assert.equal(await repository.find("1042", key("930002", "P-SET")), null);
  for (const index of [0, 99, 100, 249]) {
    assert.equal(
      (await repository.find("1042", key(`94${index}`, "P-BIG")))?.setCodeId,
      `B${index}`,
    );
  }
});

test("设备换了店：新店那份拉下来，旧店的全部清掉", async () => {
  const source = database();
  const repository = repositoryOn(source);
  await repository.replace(list([child("930001", "P-SET", "C1", "KI-01")]));
  // 两家店的清单内容一样时版本也一样，不能只按版本删。
  await repository.replace({
    ...list([child("930002", "P-SET", "C2", "KI-02")]),
    storeCode: "1013",
  });

  assert.equal(await repository.getVersion("1042"), null);
  assert.equal(await repository.getVersion("1013"), "v1");
  assert.deepEqual(
    source.prepare("SELECT store_code, lookup_code FROM catalog_set_codes").all().map((row) => ({ ...row })),
    [{ store_code: "1013", lookup_code: "930002" }],
  );
});

test("只写了一半就断了：版本是空的，下次会整份重拉；写进去的和原来的都还能用", async () => {
  const repository = repositoryOn(database());
  const items = Array.from({ length: 150 }, (_, index) =>
    child(`94${index}`, "P-BIG", `B${index}`, `BIG-${index}`),
  );
  // 第一次拉就断：不能让本机以为手上已经是完整的一份。
  await assert.rejects(repository.replace(list(items), stopAtWrite(3)));
  assert.equal(await repository.getVersion("1042"), null);
  assert.ok(await repository.find("1042", key("940", "P-BIG")));
  assert.equal(await repository.find("1042", key("94149", "P-BIG")), null);

  await repository.replace(list(items));
  assert.equal(await repository.getVersion("1042"), "v1");
  await assert.rejects(
    repository.replace(list([items[0]!], "v2"), stopAtWrite(3)),
  );
  assert.equal(await repository.getVersion("1042"), null);
  assert.ok(await repository.find("1042", key("94149", "P-BIG")));

  // 还没开始写就取消：原来那份连版本都不动。
  await repository.replace(list(items));
  await assert.rejects(repository.replace(list([], "v3"), stopAtWrite(1)));
  assert.equal(await repository.getVersion("1042"), "v1");
});

test("新的一份是空的：全部删掉，版本照记", async () => {
  const repository = repositoryOn(database());
  await repository.replace(list([child("930001", "P-SET", "C1", "KI-01")]));
  await repository.replace(list([], "empty"));

  assert.equal(await repository.find("1042", key("930001", "P-SET")), null);
  assert.equal(await repository.getVersion("1042"), "empty");
});

function stopAtWrite(number: number): () => Promise<void> {
  let writes = 0;
  return async () => {
    writes += 1;
    if (writes === number) throw new Error("stopped");
  };
}

function list(items: readonly CatalogSetCode[], version = "v1"): CatalogSetCodeList {
  return { storeCode: "1042", version, changed: true, items };
}

function key(lookupCode: string, productCode: string, referenceCode: string | null = null) {
  return { lookupCode, productCode, referenceCode, manualPrice: false };
}

function child(
  lookupCode: string,
  productCode: string,
  setCodeId: string,
  setItemNumber: string,
): CatalogSetCode {
  return {
    lookupCode,
    productCode,
    referenceCode: null,
    setCodeId,
    setItemNumber,
    setChildCount: null,
  };
}

function whole(lookupCode: string, productCode: string, setChildCount: number): CatalogSetCode {
  return {
    lookupCode,
    productCode,
    referenceCode: null,
    setCodeId: null,
    setItemNumber: null,
    setChildCount,
  };
}

function database(): DatabaseSync {
  const result = new DatabaseSync(":memory:");
  result.exec(CATALOG_SET_CODES_MIGRATION_SQL);
  return result;
}

function repositoryOn(source: DatabaseSync): SqliteCatalogSetCodeRepository {
  const unsupported = () => Promise.reject(new Error("unsupported"));
  const connection: SqliteConnectionPort = {
    exec: unsupported,
    getAll: unsupported,
    withExclusiveTransaction: unsupported,
    close: async () => undefined,
    async run(sql, parameters = []) {
      const result = source.prepare(sql).run(...(parameters as SQLInputValue[]));
      return {
        changes: Number(result.changes),
        lastInsertRowId: Number(result.lastInsertRowid),
      };
    },
    async getFirst<T extends object>(sql: string, parameters: readonly unknown[] = []) {
      return (source.prepare(sql).get(...(parameters as SQLInputValue[])) ?? null) as T | null;
    },
  };
  return new SqliteCatalogSetCodeRepository(connection);
}
