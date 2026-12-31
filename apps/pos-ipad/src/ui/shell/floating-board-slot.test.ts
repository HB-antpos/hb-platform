import assert from "node:assert/strict";
import test from "node:test";

import { createFloatingBoardSlots } from "./floating-board-slot";

function shown(slots: ReturnType<typeof createFloatingBoardSlots>) {
  return (["message", "balloon"] as const).filter((owner) => slots.isVisible(owner));
}

test("同一时间只显示一块：先弹的卡片占着，处理完才轮到另一块", () => {
  const slots = createFloatingBoardSlots();
  let notified = 0;
  slots.subscribe(() => { notified += 1; });
  assert.deepEqual(shown(slots), []);
  slots.request("balloon", "card");
  assert.deepEqual(shown(slots), ["balloon"]);
  slots.request("message", "card");
  assert.deepEqual(shown(slots), ["balloon"]);
  slots.request("balloon", "strip");
  assert.deepEqual(shown(slots), ["message"]);
  slots.request("balloon", "card");
  assert.deepEqual(shown(slots), ["message"]);
  slots.request("message", "none");
  assert.deepEqual(shown(slots), ["balloon"]);
  assert.equal(notified, 5);
  slots.request("message", "none");
  assert.equal(notified, 5);
});

test("都是提示条时先显示消息那条；一块要卡片时只显示卡片", () => {
  const slots = createFloatingBoardSlots();
  slots.request("balloon", "strip");
  assert.deepEqual(shown(slots), ["balloon"]);
  slots.request("message", "strip");
  assert.deepEqual(shown(slots), ["message"]);
  slots.request("balloon", "card");
  assert.deepEqual(shown(slots), ["balloon"]);
});
