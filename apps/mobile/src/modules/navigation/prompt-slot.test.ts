import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { acquirePromptSlot, getPromptSlotHolder, releasePromptSlot, subscribePromptSlot } from "./prompt-slot";

let changes = 0;
const unsubscribe = subscribePromptSlot(() => {
  changes += 1;
});
assert.equal(acquirePromptSlot("price-reminder"), true);
assert.equal(acquirePromptSlot("price-reminder"), true, "自己占着时重复占位不出错");
assert.equal(acquirePromptSlot("seasonal-card-task"), false, "价格提醒开着，贺卡提醒不能弹");
releasePromptSlot("seasonal-card-task");
assert.equal(getPromptSlotHolder(), "price-reminder", "不能放掉别人占的位置");
releasePromptSlot("price-reminder");
assert.equal(getPromptSlotHolder(), null);
assert.equal(acquirePromptSlot("seasonal-card-task"), true);
releasePromptSlot("seasonal-card-task");
assert.equal(changes, 4, "只在真正换人时通知");
unsubscribe();
acquirePromptSlot("price-reminder");
releasePromptSlot("price-reminder");
assert.equal(changes, 4);

// 接线：两个提醒都要先占位、再记「已弹」，否则被挡住的那次会被白白吞掉。
const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
for (const [file, id, record] of [
  ["modules/price-reminder/PriceReminderHost.tsx", "price-reminder", "lastShownRef.current = nowMs"],
  ["modules/seasonal-cards/TaskAlertHost.tsx", "seasonal-card-task", "recordTaskAlerts(log"],
]) {
  const source = readFileSync(resolve(srcRoot, file), "utf8");
  const acquire = source.indexOf(`acquirePromptSlot("${id}")`);
  assert.ok(acquire > 0 && acquire < source.indexOf(record), `${file} 先占位再记已弹`);
  assert.ok(source.includes(`return () => releasePromptSlot("${id}")`) || source.includes(`() => () => releasePromptSlot("${id}")`), `${file} 卸载时让出位置`);
}

console.log("prompt-slot.test.ts: ok");
