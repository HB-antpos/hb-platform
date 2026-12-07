import assert from "node:assert/strict";
import test from "node:test";
import { createTemporaryAccessRefresher } from "./refresher";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test("先刷新账号再刷新菜单：页面消失时已经知道是下班还是闭店", async () => {
  const order: string[] = [];
  const refresher = createTemporaryAccessRefresher({
    refreshCurrentUser: async () => { order.push("user"); },
    refreshMenu: async () => { order.push("menu"); },
  });
  await refresher.refresh();
  assert.deepEqual(order, ["user", "menu"]);
});

test("同时触发多次只跑一次；未到最短间隔跳过，不传间隔则照跑", async () => {
  let runs = 0;
  let nowMs = 0;
  const refresher = createTemporaryAccessRefresher({
    refreshCurrentUser: async () => { runs += 1; },
    refreshMenu: async () => undefined,
    now: () => nowMs,
  });
  await Promise.all([refresher.refresh({ minIntervalMs: 10_000 }), refresher.refresh({ minIntervalMs: 10_000 }), refresher.refresh()]);
  assert.equal(runs, 1);
  nowMs = 9_999;
  await refresher.refresh({ minIntervalMs: 10_000 });
  assert.equal(runs, 1);
  nowMs = 10_000;
  await refresher.refresh({ minIntervalMs: 10_000 });
  assert.equal(runs, 2);
  await refresher.refresh();
  assert.equal(runs, 3);
});

test("打卡后强制刷新：在途那次可能读到打卡前的状态，等它结束再完整跑一次", async () => {
  const first = deferred();
  let runs = 0;
  const refresher = createTemporaryAccessRefresher({
    refreshCurrentUser: async () => {
      runs += 1;
      if (runs === 1) await first.promise;
    },
    refreshMenu: async () => undefined,
  });
  const running = refresher.refresh();
  const forced = refresher.refresh({ force: true });
  const forcedAgain = refresher.refresh({ force: true });
  assert.equal(runs, 1);
  first.resolve();
  await Promise.all([running, forced, forcedAgain]);
  // 两次强制合并成一次，不会排成长队。
  assert.equal(runs, 2);
  // 强制刷新不受最短间隔限制。
  await refresher.refresh({ force: true, minIntervalMs: 60_000 });
  assert.equal(runs, 3);
});

test("账号刷新失败仍刷新菜单，且不抛给调用方", async () => {
  const originalWarn = console.warn;
  console.warn = () => undefined;
  try {
    let menuRuns = 0;
    const refresher = createTemporaryAccessRefresher({
      refreshCurrentUser: async () => { throw new Error("offline"); },
      refreshMenu: async () => {
        menuRuns += 1;
        throw new Error("offline");
      },
    });
    await refresher.refresh();
    await refresher.refresh();
    assert.equal(menuRuns, 2, "失败后下一次仍能正常触发");
  } finally {
    console.warn = originalWarn;
  }
});
