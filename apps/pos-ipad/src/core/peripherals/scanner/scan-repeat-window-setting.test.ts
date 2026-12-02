import assert from "node:assert/strict";
import test from "node:test";

import {
  ScanRepeatWindowSetting,
  type ScanRepeatWindowSaveEvent,
  type ScanRepeatWindowStorage,
} from "./scan-repeat-window-setting";

function memoryStorage(initial: number | null = null) {
  let stored = initial;
  let failSave = false;
  const saves: number[] = [];
  const storage: ScanRepeatWindowStorage = {
    load: async () => stored,
    save: async (value) => {
      if (failSave) throw new Error("disk full");
      saves.push(value);
      stored = value;
    },
  };
  return {
    storage,
    saves,
    failNextSaves() {
      failSave = true;
    },
  };
}

test("加载前与没存过时按默认 600ms", async () => {
  const { storage } = memoryStorage();
  const setting = new ScanRepeatWindowSetting(storage);
  assert.equal(setting.currentMs, 600);
  assert.equal(await setting.load(), 600);
});

test("读到已保存的值后通知订阅者；取消订阅后不再通知", async () => {
  const { storage } = memoryStorage(300);
  const setting = new ScanRepeatWindowSetting(storage);
  let notified = 0;
  const unsubscribe = setting.subscribe(() => {
    notified += 1;
  });
  await setting.load();
  assert.equal(setting.currentMs, 300);
  assert.equal(notified, 1);
  unsubscribe();
  await setting.set(900);
  assert.equal(notified, 1);
});

test("保存时规整到步长与范围，落库成功后才生效", async () => {
  const harness = memoryStorage();
  const setting = new ScanRepeatWindowSetting(harness.storage);
  assert.equal(await setting.set(650), 700);
  assert.equal(await setting.set(5000), 1000);
  assert.deepEqual(harness.saves, [700, 1000]);
  assert.equal(setting.currentMs, 1000);

  harness.failNextSaves();
  await assert.rejects(setting.set(200));
  assert.equal(setting.currentMs, 1000, "保存失败保持原值");
});

test("保存观察者：值变化时在 set 返回前收到成功 / 失败结果；没变化不通知；注销后不再收到", async () => {
  const harness = memoryStorage();
  const setting = new ScanRepeatWindowSetting(harness.storage);
  const events: ScanRepeatWindowSaveEvent[] = [];
  const unobserve = setting.observeSaves(async (event) => {
    await Promise.resolve();
    events.push(event);
  });

  await setting.set(800);
  assert.deepEqual(events, [{ previousMs: 600, nextMs: 800, outcome: "Succeeded" }]);

  await setting.set(790);
  assert.equal(events.length, 1, "规整后仍是 800，不落库也不通知");
  assert.deepEqual(harness.saves, [800]);

  harness.failNextSaves();
  await assert.rejects(setting.set(300), /disk full/);
  assert.equal(events.length, 2);
  assert.equal(events[1]?.outcome, "Failed");
  assert.equal(events[1]?.previousMs, 800);
  assert.equal(events[1]?.nextMs, 300);
  assert.equal(setting.currentMs, 800);

  unobserve();
  await assert.rejects(setting.set(300));
  assert.equal(events.length, 2);
});

test("保存观察者抛错不改变保存结果，后面的观察者照常收到", async () => {
  const harness = memoryStorage();
  const setting = new ScanRepeatWindowSetting(harness.storage);
  const received: number[] = [];
  setting.observeSaves(() => {
    throw new Error("audit offline");
  });
  setting.observeSaves((event) => {
    received.push(event.nextMs);
  });
  assert.equal(await setting.set(900), 900);
  assert.equal(setting.currentMs, 900);
  assert.deepEqual(received, [900]);
});
