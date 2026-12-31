import assert from "node:assert/strict";
import test from "node:test";

import {
  createInitialScreenMessageState,
  reduceScreenMessages,
  SCREEN_MESSAGE_IDLE_REBOUND_MS,
  SCREEN_MESSAGE_MAX_MINIMIZE_COUNT,
  SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS,
  screenMessageAgeMinutes,
  selectScreenMessageView,
  type ScreenMessage,
  type ScreenMessageEffect,
  type ScreenMessageEvent,
  type ScreenMessageState,
} from "./screen-message-state";

const T0 = Date.UTC(2026, 11, 9, 4, 5, 0);

function message(id: string, overrides: Partial<ScreenMessage> = {}): ScreenMessage {
  return {
    id,
    body: `正文 ${id}`,
    isUrgent: false,
    senderName: "Sean（总部）",
    targetAllDevices: true,
    createdAtMs: T0,
    expiresAtMs: T0 + 3_600_000,
    images: [],
    ...overrides,
  };
}

/** 依次喂事件，返回最终状态和每一步的副作用。 */
function run(
  events: readonly ScreenMessageEvent[],
  from: ScreenMessageState = createInitialScreenMessageState(),
): { state: ScreenMessageState; effects: ScreenMessageEffect[][] } {
  let state = from;
  const effects: ScreenMessageEffect[][] = [];
  for (const event of events) {
    const transition = reduceScreenMessages(state, event);
    state = transition.state;
    effects.push([...transition.effects]);
  }
  return { state, effects };
}

function sync(
  nowMs: number,
  messages: readonly ScreenMessage[] | null,
  options: Partial<{
    idle: boolean;
    cardBusy: boolean;
    selling: boolean;
    hash: string;
    changed: boolean;
    serverTimeMs: number | null;
  }> = {},
): ScreenMessageEvent {
  return {
    type: "sync-received",
    nowMs,
    changed: options.changed ?? messages !== null,
    hash: options.hash ?? `hash-${messages?.map((item) => item.id).join(",")}`,
    messages,
    serverTimeMs: options.serverTimeMs ?? nowMs,
    idle: options.idle ?? true,
    cardBusy: options.cardBusy ?? false,
    selling: options.selling ?? !(options.idle ?? true),
  };
}

/** 默认「不空闲」就是在收银；后台写库那种不空闲用 BACKGROUND_BUSY。 */
function environment(
  nowMs: number,
  idle: boolean,
  cardBusy = false,
  selling = !idle,
): ScreenMessageEvent {
  return { type: "environment-sampled", nowMs, idle, cardBusy, selling };
}

test("启动后指纹是空串，拿到列表后记下服务端给的指纹", () => {
  const initial = createInitialScreenMessageState();
  assert.equal(initial.hash, "");
  assert.equal(selectScreenMessageView(initial), null);

  const { state } = run([sync(T0, [message("a")], { hash: "abc" })]);
  assert.equal(state.hash, "abc");
});

test("新消息到达：空闲 → 大卡片并响一声；不空闲 → 消息条并响一声", () => {
  const idle = run([sync(T0, [message("a")], { idle: true })]);
  assert.equal(selectScreenMessageView(idle.state)?.form, "card");
  assert.deepEqual(idle.effects, [["chime"]]);

  const busy = run([sync(T0, [message("a")], { idle: false })]);
  assert.equal(selectScreenMessageView(busy.state)?.form, "strip");
  assert.deepEqual(busy.effects, [["chime"]]);
});

test("同一条消息再次出现在列表里不算新消息，不再响", () => {
  const { effects, state } = run([
    sync(T0, [message("a")], { hash: "h1" }),
    sync(T0 + 30_000, [message("a")], { hash: "h2" }),
    sync(T0 + 60_000, null, { hash: "h2" }),
  ]);
  assert.deepEqual(effects, [["chime"], [], []]);
  assert.equal(state.messages.length, 1);
});

test("显示列表里最早的一条，多于一条时给出「1 / N」", () => {
  const { state } = run([sync(T0, [message("a"), message("b"), message("c")])]);
  const view = selectScreenMessageView(state);
  assert.equal(view?.message.id, "a");
  assert.equal(view?.position, 1);
  assert.equal(view?.total, 3);
});

test("指纹没变（changed=false）时屏幕上的消息原样保留", () => {
  const first = run([sync(T0, [message("a")], { hash: "h1" })]);
  const second = run(
    [sync(T0 + 30_000, null, { changed: false, hash: "h1" })],
    first.state,
  );
  assert.equal(second.state.messages, first.state.messages);
  assert.equal(second.state.hash, "h1");
  assert.deepEqual(second.effects, [[]]);
});

test("大卡片显示中变成不空闲：自动变消息条，不计入「先收银」次数", () => {
  const { state, effects } = run([
    sync(T0, [message("a")], { idle: true }),
    environment(T0 + 5_000, false),
  ]);
  const view = selectScreenMessageView(state);
  assert.equal(view?.form, "strip");
  assert.equal(view?.minimizeCount, 0);
  assert.deepEqual(effects[1], []);
});

test("点「先收银」：变消息条，次数加一；次数有上限", () => {
  const first = run([
    sync(T0, [message("a")], { idle: true }),
    { type: "minimize-pressed", nowMs: T0 + 1_000 },
  ]);
  const view = selectScreenMessageView(first.state);
  assert.equal(view?.form, "strip");
  assert.equal(view?.minimizeCount, 1);
  assert.deepEqual(first.effects[1], []);

  // 已经是消息条时再点不重复计数。
  const again = run(
    [{ type: "minimize-pressed", nowMs: T0 + 2_000 }],
    first.state,
  );
  assert.equal(selectScreenMessageView(again.state)?.minimizeCount, 1);

  const capped = run(
    [{ type: "minimize-pressed", nowMs: T0 + 3_000 }],
    {
      ...first.state,
      form: "card",
      minimizeCounts: { a: SCREEN_MESSAGE_MAX_MINIMIZE_COUNT },
    },
  );
  assert.equal(
    selectScreenMessageView(capped.state)?.minimizeCount,
    SCREEN_MESSAGE_MAX_MINIMIZE_COUNT,
  );
});

test("点消息条：展开成大卡片，不响、不计次数；不空闲时也能展开并保持", () => {
  const { state, effects } = run([
    sync(T0, [message("a")], { idle: false }),
    { type: "strip-pressed", nowMs: T0 + 1_000 },
    // 仍然不空闲的后续采样不会把店员自己展开的卡片收回去。
    environment(T0 + 2_000, false),
  ]);
  const view = selectScreenMessageView(state);
  assert.equal(view?.form, "card");
  assert.equal(view?.minimizeCount, 0);
  assert.deepEqual(effects.slice(1), [[], []]);
});

test("收银中到的消息：这一单一收完马上变大卡片，普通消息不再响", () => {
  const { state, effects } = run([
    sync(T0, [message("a")], { idle: false }),
    environment(T0 + 3_000, false),
    environment(T0 + 6_000, true),
  ]);
  const view = selectScreenMessageView(state);
  assert.equal(view?.form, "card");
  assert.equal(view?.minimizeCount, 0);
  assert.deepEqual(effects, [["chime"], [], []]);
});

test("没确认前每收完一单弹一次：扫商品让开，收完再回来", () => {
  let current = run([sync(T0, [message("a")], { idle: true })]).state;
  for (let sale = 1; sale <= 3; sale += 1) {
    const at = T0 + sale * 60_000;
    current = run([environment(at, false)], current).state;
    assert.equal(selectScreenMessageView(current)?.form, "strip");
    current = run([environment(at + 20_000, true)], current).state;
    assert.equal(selectScreenMessageView(current)?.form, "card");
  }
  assert.equal(selectScreenMessageView(current)?.minimizeCount, 0);
});

test("点「先收银」后收完下一单马上弹；还没开始下一单、只是后台在写库时不弹", () => {
  const minimized = run([
    sync(T0, [message("a")], { idle: true }),
    { type: "minimize-pressed", nowMs: T0 + 1_000 },
    // 后台写库造成的一次短暂「不空闲」：不是收银，不能让卡片马上又弹回来。
    environment(T0 + 2_000, false, false, false),
    environment(T0 + 3_000, true),
  ]);
  assert.equal(selectScreenMessageView(minimized.state)?.form, "strip");

  const sold = run(
    [environment(T0 + 6_000, false), environment(T0 + 15_000, true)],
    minimized.state,
  );
  assert.equal(selectScreenMessageView(sold.state)?.form, "card");
  assert.equal(selectScreenMessageView(sold.state)?.minimizeCount, 1);
});

test("刷卡进行中绝不弹大卡片，刷完才弹", () => {
  const paying = run([
    sync(T0, [message("a")], { idle: false, cardBusy: true }),
    environment(T0 + 40_000, true, true, true),
    { type: "tick", nowMs: T0 + 90_000 },
  ]);
  assert.equal(selectScreenMessageView(paying.state)?.form, "strip");
  const done = run([environment(T0 + 91_000, true)], paying.state);
  assert.equal(selectScreenMessageView(done.state)?.form, "card");
});

test("点「先收银」后一直没有下一单：连续空闲满 30 秒自动变回大卡片，普通消息不再响", () => {
  const start = run([
    sync(T0, [message("a")], { idle: true }),
    { type: "minimize-pressed", nowMs: T0 + 1_000 },
  ]);
  const before = run(
    [{ type: "tick", nowMs: T0 + 1_000 + SCREEN_MESSAGE_IDLE_REBOUND_MS - 1 }],
    start.state,
  );
  assert.equal(selectScreenMessageView(before.state)?.form, "strip");

  const after = run(
    [{ type: "tick", nowMs: T0 + 1_000 + SCREEN_MESSAGE_IDLE_REBOUND_MS }],
    start.state,
  );
  assert.equal(selectScreenMessageView(after.state)?.form, "card");
  assert.deepEqual(after.effects, [[]]);
  // 自动弹回不算「先收银」。
  assert.equal(selectScreenMessageView(after.state)?.minimizeCount, 1);
});

test("没有收银、只是空闲被打断：重新计时，必须是连续的 30 秒", () => {
  const { state } = run([
    sync(T0, [message("a")], { idle: true }),
    { type: "minimize-pressed", nowMs: T0 + 1_000 },
    environment(T0 + 20_000, false, false, false),
    environment(T0 + 25_000, true),
    // 距缩起来已过 30 秒，但中间被打断过。
    { type: "tick", nowMs: T0 + 1_000 + SCREEN_MESSAGE_IDLE_REBOUND_MS },
  ]);
  assert.equal(selectScreenMessageView(state)?.form, "strip");

  const later = run(
    [{ type: "tick", nowMs: T0 + 25_000 + SCREEN_MESSAGE_IDLE_REBOUND_MS }],
    state,
  );
  assert.equal(selectScreenMessageView(later.state)?.form, "card");
});

test("紧急消息：自动弹回大卡片时再响一声", () => {
  const start = run([
    sync(T0, [message("a", { isUrgent: true })], { idle: true }),
    { type: "minimize-pressed", nowMs: T0 + 1_000 },
  ]);
  const after = run(
    [{ type: "tick", nowMs: T0 + 1_000 + SCREEN_MESSAGE_IDLE_REBOUND_MS }],
    start.state,
  );
  assert.equal(selectScreenMessageView(after.state)?.form, "card");
  assert.deepEqual(after.effects, [["chime"]]);
});

test("紧急消息：收完一单弹回大卡片时再响一声", () => {
  const { state, effects } = run([
    sync(T0, [message("a", { isUrgent: true })], { idle: false }),
    environment(T0 + 20_000, true),
  ]);
  assert.equal(selectScreenMessageView(state)?.form, "card");
  assert.deepEqual(effects, [["chime"], ["chime"]]);
});

test("紧急消息：没确认前每 60 秒响一次，普通消息不会定时响", () => {
  const urgent = run([
    sync(T0, [message("a", { isUrgent: true })], { idle: true }),
    { type: "tick", nowMs: T0 + SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS - 1 },
    { type: "tick", nowMs: T0 + SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS },
    { type: "tick", nowMs: T0 + SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS + 1_000 },
    { type: "tick", nowMs: T0 + 2 * SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS },
  ]);
  assert.deepEqual(urgent.effects, [["chime"], [], ["chime"], [], ["chime"]]);

  const normal = run([
    sync(T0, [message("a")], { idle: true }),
    { type: "tick", nowMs: T0 + 10 * SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS },
  ]);
  assert.deepEqual(normal.effects, [["chime"], []]);
});

test("紧急消息：刷卡进行中不响，刷完后补响", () => {
  const { effects } = run([
    sync(T0, [message("a", { isUrgent: true })], {
      idle: false,
      cardBusy: true,
      selling: true,
    }),
    { type: "tick", nowMs: T0 + SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS },
    { type: "tick", nowMs: T0 + 2 * SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS },
    environment(T0 + 2 * SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS + 3_000, false, false),
  ]);
  // 到达时那一声照常响（新消息都响一声）；之后刷卡期间两次到点都不响，刷完第一次采样补响。
  assert.deepEqual(effects, [["chime"], [], [], ["chime"]]);
});

test("确认成功：撤掉这条，自动显示下一条", () => {
  const { state, effects } = run([
    sync(T0, [message("a"), message("b")], { idle: true }),
    { type: "ack-started", id: "a" },
    { type: "ack-finished", nowMs: T0 + 3_000, id: "a", outcome: "acked" },
  ]);
  const view = selectScreenMessageView(state);
  assert.equal(view?.message.id, "b");
  assert.equal(view?.form, "card");
  assert.equal(view?.total, 1);
  assert.equal(view?.ackStatus, "idle");
  // 下一条在到达时已经响过，这里不再响。
  assert.deepEqual(effects.slice(1), [[], []]);
});

test("确认成功后没有下一条：屏幕上什么都不显示", () => {
  const { state } = run([
    sync(T0, [message("a")], { idle: true }),
    { type: "ack-started", id: "a" },
    { type: "ack-finished", nowMs: T0 + 3_000, id: "a", outcome: "acked" },
  ]);
  assert.equal(selectScreenMessageView(state), null);
});

test("确认时不空闲（收银中展开确认）：下一条以消息条显示", () => {
  const { state } = run([
    sync(T0, [message("a"), message("b")], { idle: false }),
    { type: "strip-pressed", nowMs: T0 + 1_000 },
    { type: "ack-started", id: "a" },
    { type: "ack-finished", nowMs: T0 + 3_000, id: "a", outcome: "acked" },
  ]);
  const view = selectScreenMessageView(state);
  assert.equal(view?.message.id, "b");
  assert.equal(view?.form, "strip");
});

test("确认返回 404（已撤回 / 已过期）：同样撤掉", () => {
  const { state } = run([
    sync(T0, [message("a")], { idle: true }),
    { type: "ack-started", id: "a" },
    { type: "ack-finished", nowMs: T0 + 3_000, id: "a", outcome: "gone" },
  ]);
  assert.equal(selectScreenMessageView(state), null);
});

test("确认时网络不通：卡片留着并标记网络错误；再按一次重新进入发送中", () => {
  const failed = run([
    sync(T0, [message("a")], { idle: true }),
    { type: "ack-started", id: "a" },
    {
      type: "ack-finished",
      nowMs: T0 + 3_000,
      id: "a",
      outcome: "network-error",
    },
  ]);
  const view = selectScreenMessageView(failed.state);
  assert.equal(view?.message.id, "a");
  assert.equal(view?.form, "card");
  assert.equal(view?.ackStatus, "network-error");

  const retry = run([{ type: "ack-started", id: "a" }], failed.state);
  assert.equal(selectScreenMessageView(retry.state)?.ackStatus, "sending");
});

test("确认发送中的状态只属于当前这一条", () => {
  const { state } = run([
    sync(T0, [message("a"), message("b")], { idle: true }),
    // 不是当前显示的那条：忽略。
    { type: "ack-started", id: "b" },
  ]);
  assert.equal(selectScreenMessageView(state)?.ackStatus, "idle");
});

test("下一次列表里没有了（撤回、过期、别的设备已确认）：直接撤掉，不提示", () => {
  const { state, effects } = run([
    sync(T0, [message("a")], { idle: true }),
    sync(T0 + 30_000, [], { hash: "empty" }),
  ]);
  assert.equal(selectScreenMessageView(state), null);
  assert.deepEqual(effects[1], []);
  assert.equal(state.hash, "empty");
});

test("当前这条被撤掉后换成已经见过的下一条：按空闲与否决定形态，不响", () => {
  const idle = run([
    sync(T0, [message("a"), message("b")], { idle: true }),
    { type: "minimize-pressed", nowMs: T0 + 1_000 },
    sync(T0 + 30_000, [message("b")], { idle: true }),
  ]);
  assert.equal(selectScreenMessageView(idle.state)?.message.id, "b");
  assert.equal(selectScreenMessageView(idle.state)?.form, "card");
  assert.equal(selectScreenMessageView(idle.state)?.minimizeCount, 0);
  assert.deepEqual(idle.effects[2], []);

  const busy = run([
    sync(T0, [message("a"), message("b")], { idle: true }),
    sync(T0 + 30_000, [message("b")], { idle: false }),
  ]);
  assert.equal(selectScreenMessageView(busy.state)?.form, "strip");
});

test("当前这条还在、后面又来一条新的：响一声；空闲弹大卡片，收银中不动店员展开的卡片", () => {
  const idle = run([
    sync(T0, [message("a")], { idle: true }),
    { type: "minimize-pressed", nowMs: T0 + 1_000 },
    sync(T0 + 30_000, [message("a"), message("b")], { idle: true }),
  ]);
  assert.equal(selectScreenMessageView(idle.state)?.message.id, "a");
  assert.equal(selectScreenMessageView(idle.state)?.form, "card");
  assert.equal(selectScreenMessageView(idle.state)?.total, 2);
  assert.deepEqual(idle.effects[2], ["chime"]);

  const busy = run([
    sync(T0, [message("a")], { idle: false }),
    { type: "strip-pressed", nowMs: T0 + 1_000 },
    sync(T0 + 30_000, [message("a"), message("b")], { idle: false }),
  ]);
  assert.equal(selectScreenMessageView(busy.state)?.form, "card");
  assert.deepEqual(busy.effects[2], ["chime"]);

  const busyStrip = run([
    sync(T0, [message("a")], { idle: false }),
    sync(T0 + 30_000, [message("a"), message("b")], { idle: false }),
  ]);
  assert.equal(selectScreenMessageView(busyStrip.state)?.form, "strip");
});

test("确认与在途轮询交错：晚到的旧列表里还带着已确认的那条，不会再弹回来", () => {
  const { state, effects } = run([
    sync(T0, [message("a"), message("b")], { idle: true }),
    { type: "ack-started", id: "a" },
    { type: "ack-finished", nowMs: T0 + 3_000, id: "a", outcome: "acked" },
    // 这次响应是确认之前发出的请求，服务端当时还把 a 算在内。
    sync(T0 + 4_000, [message("a"), message("b")], { idle: true }),
  ]);
  assert.deepEqual(
    state.messages.map((item) => item.id),
    ["b"],
  );
  assert.deepEqual(effects[3], []);

  // 服务端不再下发 a 之后，本机也不用再记着它。
  const settled = run([sync(T0 + 34_000, [message("b")], { idle: true })], state);
  assert.equal(settled.state.dismissedIds.size, 0);
});

test("重置（换设备 / 换店）后从头开始，同一条消息重新算新消息", () => {
  const { state, effects } = run([
    sync(T0, [message("a")], { idle: true, hash: "h1" }),
    { type: "reset" },
    sync(T0 + 1_000, [message("a")], { idle: true, hash: "h1" }),
  ]);
  assert.equal(state.hash, "h1");
  assert.deepEqual(effects, [["chime"], [], ["chime"]]);
});

test("消息撤掉后它的「先收银」次数不再保留", () => {
  const { state } = run([
    sync(T0, [message("a"), message("b")], { idle: true }),
    { type: "minimize-pressed", nowMs: T0 + 1_000 },
    sync(T0 + 30_000, [message("b")], { idle: true }),
  ]);
  assert.deepEqual(state.minimizeCounts, {});
});

test("「N 分钟前」按服务器时间校正，本机时钟不准也不会算错或出现负数", () => {
  // 本机比服务器慢 10 分钟。
  const deviceNow = T0 - 7 * 60_000;
  const { state } = run([
    sync(deviceNow, [message("a")], { serverTimeMs: T0 + 3 * 60_000 }),
  ]);
  assert.equal(state.clockOffsetMs, 10 * 60_000);
  const view = selectScreenMessageView(state);
  assert.ok(view);
  assert.equal(
    screenMessageAgeMinutes(view.message, deviceNow, state.clockOffsetMs),
    3,
  );
  assert.equal(
    screenMessageAgeMinutes(view.message, deviceNow + 9 * 60_000 + 59_000, state.clockOffsetMs),
    12,
  );
  assert.equal(screenMessageAgeMinutes(view.message, T0 - 3_600_000, 0), 0);
});

test("比对提醒到期就在本机撤掉（断网也不留照片）；普通消息仍等服务端", () => {
  const faceHit = { scorePercent: 97, capturedAtMs: T0 };
  const shown = run([
    {
      type: "sync-received",
      nowMs: T0,
      changed: true,
      hash: "h",
      messages: [
        message("f1", { faceHit, expiresAtMs: T0 + 60_000 }),
        message("m1", { expiresAtMs: T0 + 60_000 }),
      ],
      serverTimeMs: T0,
      idle: true,
      cardBusy: false,
      selling: false,
    },
    { type: "tick", nowMs: T0 + 59_000 },
  ]).state;
  assert.equal(selectScreenMessageView(shown)?.message.id, "f1");

  const expired = run([{ type: "tick", nowMs: T0 + 60_000 }], shown).state;
  assert.deepEqual(
    expired.messages.map((item) => item.id),
    ["m1"],
  );
  assert.equal(expired.dismissedIds.has("f1"), true);
});
