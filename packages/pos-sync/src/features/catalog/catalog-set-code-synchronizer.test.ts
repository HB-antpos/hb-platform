import assert from "node:assert/strict";
import test from "node:test";

import { HbposApiError } from "@hb/pos-api-client/transport";
import type {
  CatalogSetCodeList,
  CatalogSetCodeRemotePort,
} from "@hb/pos-domain/core/contracts/catalog-set-codes";

import {
  CatalogSetCodeSynchronizer,
  type CatalogSetCodeSyncFailure,
} from "./catalog-set-code-synchronizer";

const list: CatalogSetCodeList = {
  storeCode: "1042",
  version: "v2",
  changed: true,
  items: [],
};
type Input = Parameters<CatalogSetCodeRemotePort["getSetCodes"]>[0];
const MINUTE = 60_000;

test("带着本机的版本去问：变了就换成新的，写之前先给收银让路", async () => {
  const { synchronizer, requests, replaced, failures, waits } = harness(
    async () => list,
  );

  await synchronizer.requestSync();

  assert.equal(requests[0]?.storeCode, "1042");
  assert.equal(requests[0]?.knownVersion, "v1");
  assert.deepEqual(replaced, [list]);
  assert.equal(waits(), 1);
  assert.deepEqual(failures, []);
});

test("没变：什么都不写", async () => {
  const { synchronizer, replaced, failures } = harness(async () => ({
    ...list,
    changed: false,
  }));

  await synchronizer.requestSync();

  assert.deepEqual(replaced, []);
  assert.deepEqual(failures, []);
});

test("旧服务端 404、断网、写库失败：留着原来的，只记一条，不抛错", async () => {
  const notFound = new HbposApiError("missing", { kind: "http", status: 404 });
  const cases = [
    [harness(async () => Promise.reject(notFound)), { httpStatus: 404 }],
    [harness(async () => Promise.reject(new Error("offline"))), {}],
    [harness(async () => list, { replaceError: new Error("disk full") }), {}],
  ] as const;
  for (const [{ synchronizer, replaced, failures }, detail] of cases) {
    await synchronizer.requestSync();
    assert.deepEqual(replaced, []);
    assert.deepEqual(failures, [{ storeCode: "1042", ...detail }]);
  }
});

test("每分钟都来叫，成功后隔 30 分钟才真去问，没拉成隔 5 分钟再试", async () => {
  let online = true;
  const { synchronizer, requests, clock } = harness(async () => {
    if (!online) throw new Error("offline");
    return { ...list, changed: false };
  });
  const requestAfter = async (milliseconds: number) => {
    clock.now += milliseconds;
    await synchronizer.requestSync();
    return requests.length;
  };

  assert.equal(await requestAfter(0), 1);
  assert.equal(await requestAfter(30 * MINUTE - 1), 1);
  online = false;
  assert.equal(await requestAfter(1), 2);
  assert.equal(await requestAfter(5 * MINUTE - 1), 2);
  online = true;
  assert.equal(await requestAfter(1), 3);
  // 本机时钟被往回拨过：不能一直等到追上。
  assert.equal(await requestAfter(-24 * 60 * MINUTE), 4);
});

test("正在拉的时候又来叫：等同一份，不再起一份", async () => {
  let respond: (value: CatalogSetCodeList) => void = () => undefined;
  const { synchronizer, requests, replaced } = harness(
    () => new Promise((resolve) => (respond = resolve)),
  );

  const first = synchronizer.requestSync();
  const second = synchronizer.requestSync();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 1);
  respond(list);
  await Promise.all([first, second]);

  assert.equal(replaced.length, 1);
});

test("runtime 关闭：写到一半也停，不算失败；之后再叫也不拉", async () => {
  const { synchronizer, requests, replaced, failures, clock } = harness(
    async () => list,
    { beforeBatch: () => synchronizer.dispose() },
  );

  await synchronizer.requestSync();
  clock.now += 30 * MINUTE;
  await synchronizer.requestSync();

  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.signal?.aborted, true);
  assert.deepEqual(replaced, []);
  assert.deepEqual(failures, []);
});

test("记日志抛错也不往外抛", async () => {
  const { synchronizer } = harness(() => Promise.reject(new Error("offline")), {
    onFailure: () => {
      throw new Error("log failed");
    },
  });

  await assert.doesNotReject(synchronizer.requestSync());
});

function harness(
  getSetCodes: (input: Input) => Promise<CatalogSetCodeList>,
  options: Readonly<{
    replaceError?: Error;
    beforeBatch?: () => void;
    onFailure?: () => void;
  }> = {},
) {
  const requests: Input[] = [];
  const replaced: CatalogSetCodeList[] = [];
  const failures: CatalogSetCodeSyncFailure[] = [];
  const clock = { now: 1_000_000 };
  let waits = 0;
  const synchronizer = new CatalogSetCodeSynchronizer({
    storeCode: "1042",
    remote: {
      getSetCodes: (input) => {
        requests.push(input);
        return getSetCodes(input);
      },
    },
    storage: {
      getVersion: async () => "v1",
      replace: async (next, beforeWrite) => {
        await beforeWrite();
        if (options.replaceError) throw options.replaceError;
        replaced.push(next);
      },
    },
    batchPacer: {
      beforeBatch: async () => {
        waits += 1;
        options.beforeBatch?.();
      },
    },
    now: () => clock.now,
    onFailure: options.onFailure ?? ((failure) => failures.push(failure)),
  });
  return { synchronizer, requests, replaced, failures, clock, waits: () => waits };
}
