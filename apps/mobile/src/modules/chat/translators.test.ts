// 什么时候去翻译、晚到的结果要不要。时间用假时钟，接口用手动放行的假接口。
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { createChatCache } from "./cache";
import { NO_HISTORY } from "./local-history";
import { ChatError } from "./errors";
import { ME, ROOM_ID } from "./test-data";
import { describeDraft, NOTICE_SEQ, outgoingOf, PINYIN_DELAY_MS, TRANSLATE_DELAY_MS } from "./translation";
import { CHAT_DRAFT_RULES, createDraftTranslator, createMessageTranslator, DRAFT_TIMEOUT_MS } from "./translators";

const flush = async () => {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
};

/** 每次调用都停住，等测试放行；参数留着核对。 */
function heldCalls<Args extends unknown[]>() {
  const calls: { args: Args; resolve: (text: string) => void; reject: (error: unknown) => void }[] = [];
  return { calls, call: (...args: Args) => new Promise<string>((resolve, reject) => calls.push({ args, resolve, reject })) };
}

function setupDraft(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const held = heldCalls<[string, readonly string[], AbortSignal]>();
  const problems: unknown[] = [];
  const translator = createDraftTranslator({ rules: CHAT_DRAFT_RULES, translate: held.call, onProblem: (error) => problems.push(error) });
  return {
    translator,
    problems,
    calls: held.calls,
    type: (text: string) => translator.setText(text, []),
    wait: (ms: number) => t.mock.timers.tick(ms),
    view: () => describeDraft(translator.getState()),
    outgoing: () => outgoingOf(translator.getState()),
  };
}

test("边打边翻：停够 0.6 秒才翻一次，翻好才能发", async (t) => {
  const run = setupDraft(t);
  run.type("明天");
  run.wait(TRANSLATE_DELAY_MS - 1);
  run.type("明天补货");
  run.wait(TRANSLATE_DELAY_MS - 1);
  assert.equal(run.calls.length, 0);
  run.wait(1);
  assert.deepEqual(run.calls.map((call) => call.args[0]), ["明天补货"]);
  assert.equal(run.outgoing(), null);
  run.calls[0].resolve("Restock tomorrow");
  await flush();
  assert.deepEqual(run.view(), { type: "ready", english: "Restock tomorrow", edited: false });
  assert.equal(run.outgoing(), "Restock tomorrow");
  // 超时的钟已经停了，之后不会再变成「没翻译成」。
  run.wait(DRAFT_TIMEOUT_MS);
  assert.equal(run.view().type, "ready");
});

test("拼音还没选成字：等 1.5 秒；选成汉字以后按平时的来", (t) => {
  const run = setupDraft(t);
  run.type("明天bu");
  run.wait(TRANSLATE_DELAY_MS);
  assert.equal(run.calls.length, 0);
  run.type("明天补");
  run.wait(TRANSLATE_DELAY_MS);
  assert.deepEqual(run.calls.map((call) => call.args[0]), ["明天补"]);
  run.type("明天补huo");
  run.wait(PINYIN_DELAY_MS);
  assert.equal(run.calls.length, 2);
});

test("翻到一半又接着打：取消上一次，晚到的结果不要", async (t) => {
  const run = setupDraft(t);
  run.type("明天");
  run.wait(TRANSLATE_DELAY_MS);
  run.type("明天不补货");
  assert.equal(run.calls[0].args[2].aborted, true);
  run.calls[0].resolve("Tomorrow");
  await flush();
  assert.deepEqual(run.view(), { type: "waiting", english: "", requesting: false });
  run.wait(TRANSLATE_DELAY_MS);
  run.calls[1].resolve("No restock tomorrow");
  await flush();
  assert.equal(run.outgoing(), "No restock tomorrow");
  // 被取消的那次报错，也不能算在新的这次头上。
  run.type("后天");
  run.wait(TRANSLATE_DELAY_MS);
  run.type("后天补");
  run.calls[2].reject(new ChatError("CHAT_NETWORK"));
  await flush();
  assert.equal(run.view().type, "waiting");
  assert.deepEqual(run.problems, []);
});

test("自己改过英文：再改中文不自动盖掉，点「重新翻译」才换；没翻成时改过的还在", async (t) => {
  const run = setupDraft(t);
  run.type("明天补货");
  run.wait(TRANSLATE_DELAY_MS);
  run.calls[0].resolve("Restock tomorrow");
  await flush();
  run.translator.edit("Please restock tomorrow");
  run.type("后天补货");
  run.wait(PINYIN_DELAY_MS);
  assert.equal(run.calls.length, 1);
  assert.deepEqual(run.view(), { type: "stale", english: "Please restock tomorrow", errorKey: null });
  assert.equal(run.outgoing(), "Please restock tomorrow");
  run.translator.again();
  assert.equal(run.outgoing(), null);
  run.calls[1].reject(new Error("boom"));
  await flush();
  const failed = run.view();
  assert.ok(failed.type === "stale" && failed.errorKey && failed.english === "Please restock tomorrow");
  run.translator.again();
  run.calls[2].resolve("Restock the day after tomorrow");
  await flush();
  assert.equal(run.outgoing(), "Restock the day after tomorrow");
});

test("迟迟没有回答：8 秒算没翻成，晚到的不要，重试能翻好", async (t) => {
  const run = setupDraft(t);
  run.type("明天补货");
  run.wait(TRANSLATE_DELAY_MS);
  run.wait(DRAFT_TIMEOUT_MS);
  assert.equal(run.view().type, "failed");
  assert.equal(run.calls[0].args[2].aborted, true);
  run.calls[0].resolve("Too late");
  await flush();
  assert.equal(run.view().type, "failed");
  run.translator.again();
  run.calls[1].resolve("Restock tomorrow");
  await flush();
  assert.equal(run.outgoing(), "Restock tomorrow");
});

test("英文、表情、太长的不去翻；关掉开关或删空以后什么都不留，也不再翻", async (t) => {
  const run = setupDraft(t);
  for (const text of ["See you tomorrow", "👍", "货".repeat(501)]) {
    run.type(text);
    run.wait(PINYIN_DELAY_MS);
  }
  assert.equal(run.calls.length, 0);
  run.type("明天");
  run.translator.reset();
  run.wait(PINYIN_DELAY_MS);
  assert.equal(run.calls.length, 0);
  run.type("明天");
  run.wait(TRANSLATE_DELAY_MS);
  run.type("  ");
  run.calls[0].resolve("Tomorrow");
  await flush();
  assert.deepEqual(run.view(), { type: "none" });
});

test("已经是空的还接着关：不再通知，不然聊天页每画一次就关一次，会一直重画到崩掉", (t) => {
  const run = setupDraft(t);
  let redraws = 0;
  run.translator.subscribe(() => (redraws += 1));
  run.translator.reset();
  assert.equal(redraws, 0);
  for (const clear of [run.translator.reset, () => run.type("")]) {
    run.type("明天");
    clear();
    redraws = 0;
    run.translator.reset();
    run.translator.reset();
    assert.equal(redraws, 0);
  }
});

// ------------------------------------------------------------------ 看别人的消息

const CLOSED = new ChatError("CHAT_TRANSLATE_NOT_ALLOWED", 403);

function setupMessages() {
  const client = new QueryClient();
  const cache = createChatCache(client, ME.userGuid, NO_HISTORY);
  const message = heldCalls<[string, number, string]>();
  const notice = heldCalls<[string, string]>();
  const problems: unknown[] = [];
  const translator = createMessageTranslator({
    api: { translateMessage: message.call, translateNotice: notice.call },
    cache,
    onProblem: (error) => problems.push(error),
  });
  return {
    cache,
    problems,
    messageCalls: message.calls,
    noticeCalls: notice.calls,
    translator,
    entry: (seq = 4) => cache.getTranslation(ROOM_ID, seq),
    done: () => client.clear(),
  };
}

test("看消息：连点两下只翻一次；收起再点马上出来，不再请求", async () => {
  const run = setupMessages();
  void run.translator.translate(ROOM_ID, 4, "Restock", "zh");
  void run.translator.translate(ROOM_ID, 4, "Restock", "zh");
  assert.equal(run.messageCalls.length, 1);
  assert.equal(run.entry()?.status, "loading");
  run.messageCalls[0].resolve("补货");
  await flush();
  assert.equal(run.entry()?.text, "补货");
  run.translator.hide(ROOM_ID, 4);
  assert.equal(run.entry()?.hidden, true);
  await run.translator.translate(ROOM_ID, 4, "Restock", "zh");
  assert.equal(run.entry()?.hidden, false);
  assert.equal(run.messageCalls.length, 1);
  run.done();
});

test("等结果时消息被撤回、私聊记录被删：晚到的译文不写回去", async () => {
  const run = setupMessages();
  void run.translator.translate(ROOM_ID, 4, "Restock", "zh");
  run.cache.markRecalled({ conversationId: ROOM_ID, seq: 4, recalledAt: "2026-12-16T01:00:00Z", recalledBy: null });
  run.messageCalls[0].resolve("补货");
  await flush();
  assert.equal(run.entry(), undefined);
  void run.translator.translate(ROOM_ID, 5, "Hello", "zh");
  run.cache.forgetMessages(ROOM_ID);
  run.messageCalls[1].resolve("你好");
  await flush();
  assert.equal(run.entry(5), undefined);
  run.done();
});

test("没翻成：写在消息下面，能重试；翻译被关掉或原文不在了，那一行收掉并提示", async () => {
  const run = setupMessages();
  void run.translator.translate(ROOM_ID, 4, "Restock", "zh");
  run.messageCalls[0].reject(new Error("boom"));
  await flush();
  assert.equal(run.entry()?.status, "failed");
  assert.ok(run.entry()?.errorKey);
  assert.deepEqual(run.problems, []);
  void run.translator.translate(ROOM_ID, 4, "Restock", "zh");
  run.messageCalls[1].reject(CLOSED);
  await flush();
  assert.equal(run.entry(), undefined);
  assert.deepEqual(run.problems, [CLOSED]);
  run.done();
});

test("群公告改过以后，旧译文不算数，重新翻", async () => {
  const run = setupMessages();
  void run.translator.translate(ROOM_ID, NOTICE_SEQ, "Closed Monday", "zh");
  run.noticeCalls[0].resolve("周一休息");
  await flush();
  void run.translator.translate(ROOM_ID, NOTICE_SEQ, "Closed Tuesday", "zh");
  assert.equal(run.noticeCalls.length, 2);
  assert.equal(run.messageCalls.length, 0);
  assert.equal(run.entry(NOTICE_SEQ)?.status, "loading");
  run.done();
});
