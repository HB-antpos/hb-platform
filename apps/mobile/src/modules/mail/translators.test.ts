// 看信的翻译：同时翻几份、先好先显示、只重试没成的、离开就停。接口用手动放行的假接口。
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { describeDraft } from "@/modules/chat/translation";
import { createDraftTranslator } from "@/modules/chat/translators";
import { describeTranslation, MAX_DRAFT_LENGTH, type EnglishLetter, type MailTranslation } from "./translation";
import { createLetterTranslator, MAIL_DRAFT_RULES, PARTS_AT_ONCE } from "./translators";

const flush = async () => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
};
const PAGE = "word ".repeat(390).trim();
const FIVE_PAGES = Array.from({ length: 5 }, (_, index) => `${index} ${PAGE}`).join("\n\n");

function setup() {
  let current: MailTranslation | null = null;
  const problems: unknown[] = [];
  const calls: { text: string; signal: AbortSignal; done: (text: string, missing?: string[]) => void; fail: (error: unknown) => void }[] = [];
  const translator = createLetterTranslator({
    translate: (text, target, signal) =>
      new Promise((resolve, reject) =>
        calls.push({ text, signal, done: (answer, missing = []) => resolve({ subject: `主题 ${target}`, text: answer, missing }), fail: reject })),
    read: () => current,
    write: (next) => (current = next),
    onProblem: (error) => problems.push(error),
  });
  return { translator, calls, problems, get: () => current, view: () => current && describeTranslation(current) };
}
const statuses = (translation: MailTranslation | null) => translation?.parts.map((part) => part.status);

test("长信同时最多翻 3 份；先翻好的先显示；主题只认第一次给的", async () => {
  const run = setup();
  run.translator.start(FIVE_PAGES, "zh");
  assert.equal(run.calls.length, PARTS_AT_ONCE);
  assert.equal(run.view()?.status, "loading");
  run.calls[1].done("第二份", ["$190.80"]);
  await flush();
  assert.deepEqual(statuses(run.get()), ["loading", "done", "loading", "loading", "loading"]);
  assert.deepEqual([run.view()?.status, run.view()?.busy, run.get()?.subject], ["ready", true, "主题 zh"]);
  assert.equal(run.calls.length, 4);
  for (const call of run.calls) call.done("好");
  await flush();
  run.calls[4].done("好");
  await flush();
  assert.deepEqual(run.view(), { status: "ready", busy: false, errorKey: null, missing: ["$190.80"], more: null });
});

test("没翻成的只重试那一份", async () => {
  const run = setup();
  run.translator.start(`${PAGE}\n\n1 ${PAGE}`, "zh");
  run.calls[0].done("好");
  run.calls[1].fail(new Error("offline"));
  await flush();
  assert.deepEqual(statuses(run.get()), ["done", "failed"]);
  run.translator.retry();
  assert.deepEqual(run.calls.slice(2).map((call) => call.text.slice(0, 2)), ["1 "]);
  run.calls[2].done("好");
  await flush();
  assert.deepEqual(statuses(run.get()), ["done", "done"]);
});

test("以前的来往邮件点了才翻", async () => {
  const run = setup();
  run.translator.start("Hello Mia\n\n-----Original Message-----\nWhere are they?", "zh");
  run.calls[0].done("你好");
  await flush();
  assert.deepEqual([run.calls.length, run.view()?.more], [1, "earlier"]);
  run.translator.more();
  assert.match(run.calls[1].text, /^-----Original Message-----\nWhere/);
});

test("翻译中离开：请求取消、晚到的结果不要；翻好的留着，回来能接着翻", async () => {
  const run = setup();
  run.translator.start(FIVE_PAGES, "zh");
  run.translator.stop();
  assert.equal(run.get(), null);
  assert.ok(run.calls.every((call) => call.signal.aborted));
  run.calls[0].done("晚了");
  await flush();
  assert.equal(run.get(), null);

  run.translator.start(FIVE_PAGES, "zh");
  run.calls[3].done("第一份");
  await flush();
  run.translator.stop();
  assert.deepEqual(statuses(run.get()), ["done", "idle", "idle", "idle", "idle"]);
  const before = run.calls.length;
  run.translator.more();
  assert.equal(run.calls.length - before, PARTS_AT_ONCE);
});

test("翻译刚被关掉：译文收掉，交给页面收起入口，别的份也不再翻", async () => {
  const run = setup();
  run.translator.start(FIVE_PAGES, "zh");
  run.calls[0].fail({ response: { data: { errorCode: "MAIL_TRANSLATE_NOT_ALLOWED" } } });
  await flush();
  assert.deepEqual([run.get(), run.problems.length, run.calls.length], [null, 1, PARTS_AT_ONCE]);
});

test("写信：停 1 秒才翻，最多等 15 秒；改过的英文不会被盖掉", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answers: ((letter: EnglishLetter) => void)[] = [];
  const translator = createDraftTranslator({
    rules: MAIL_DRAFT_RULES,
    translate: () => new Promise<EnglishLetter>((resolve) => answers.push(resolve)),
    onProblem: () => undefined,
  });
  const view = () => describeDraft(translator.getState(), MAX_DRAFT_LENGTH);
  const letter = { subject: "", text: "Hi Sophie,", missing: [], extra: [] };
  translator.setText("取消", []);
  t.mock.timers.tick(999);
  assert.equal(answers.length, 0);
  t.mock.timers.tick(1);
  answers[0](letter);
  await flush();
  assert.deepEqual(view(), { type: "ready", english: letter, edited: false });
  translator.edit({ ...letter, text: "Hi Soph," });
  translator.setText("取消两箱", []);
  t.mock.timers.tick(5_000);
  assert.equal(answers.length, 1);
  assert.equal(view().type, "stale");
  translator.again();
  t.mock.timers.tick(15_000);
  assert.deepEqual(view(), { type: "stale", english: { ...letter, text: "Hi Soph," }, errorKey: "translate.failed" });
});
