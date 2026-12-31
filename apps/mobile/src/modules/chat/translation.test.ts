// 中英翻译：认语言、输入框下面那一格显示什么、点发送发出去什么、等多久再翻。
import assert from "node:assert/strict";
import test from "node:test";
import { listMessageActions } from "./mute";
import { MAX_BODY_LENGTH } from "./sender";
import { detailOf, ME, messageOf } from "./test-data";
import {
  describeDraft,
  EMPTY_DRAFT,
  guessTarget,
  MAX_TRANSLATE_LENGTH,
  outgoingOf,
  parseTranslatePrefs,
  PINYIN_DELAY_MS,
  targetOfMessage,
  TRANSLATE_DELAY_MS,
  translateDelay,
  translationMenuOf,
  type DraftState,
  type MessageTranslation,
} from "./translation";

const ZH = "明天早上先补货";
const EN = "Restock first tomorrow morning";
const draftOf = (change: Partial<DraftState>): DraftState => ({ ...EMPTY_DRAFT, text: ZH, settled: true, ...change });
const entryOf = (change: Partial<MessageTranslation> = {}): MessageTranslation => ({
  requestId: 1,
  status: "done",
  target: "zh",
  source: EN,
  text: ZH,
  hidden: false,
  errorKey: null,
  ...change,
});

test("认语言：哪种字多算哪种，只有表情、数字、货号、网址时没东西可翻", () => {
  assert.equal(guessTarget(ZH), "en");
  assert.equal(guessTarget(EN), "zh");
  assert.equal(guessTarget("这个 SKU 的 price tag 打错了"), "en");
  assert.equal(guessTarget("Please check 货架 before you leave today"), "zh");
  for (const text of ["👍👍", "12:30", "AC144418", "9312345678901", "https://hotbargain.vip/a/b", "kotara@hotbargain.com.au"]) {
    assert.equal(guessTarget(text), null, text);
  }
});

test("认语言：@ 的名字不算，名字互相包含时也不会剩半截", () => {
  assert.equal(guessTarget("@Liam Chen 好", ["Li", "Liam Chen"]), "en");
  assert.equal(guessTarget("@Liam", ["Li", "Liam"]), null);
});

test("能翻的只有文字消息；撤回了的、图片不能翻", () => {
  assert.equal(targetOfMessage(messageOf(1, { body: EN })), "zh");
  assert.equal(targetOfMessage(messageOf(1, { body: EN, recalledAt: "2026-12-16T01:00:00Z" })), null);
  assert.equal(targetOfMessage(messageOf(1, { kind: "image", body: null })), null);
});

test("长按菜单：没翻过给翻译，译文显示着给复制译文和收起，正在翻时都不给，收起以后又能翻", () => {
  const message = messageOf(1, { body: EN });
  const actions = (entry?: MessageTranslation) =>
    listMessageActions(message, detailOf(), ME.userGuid, new Date(message.createdAt), translationMenuOf(message, entry)).filter((action) =>
      /translat/i.test(action),
    );
  assert.deepEqual(actions(), ["translateToZh"]);
  assert.deepEqual(actions(entryOf()), ["copyTranslation", "hideTranslation"]);
  assert.deepEqual(actions(entryOf({ status: "loading", text: "" })), []);
  assert.deepEqual(actions(entryOf({ hidden: true })), ["translateToZh"]);
  assert.deepEqual(actions(entryOf({ status: "failed", text: "", errorKey: "x" })), ["translateToZh"]);
  // 没开放翻译时页面不传这一项，菜单和以前一样。
  assert.deepEqual(listMessageActions(message, detailOf(), ME.userGuid, new Date(message.createdAt)).filter((action) => /translat/i.test(action)), []);
});

test("自己打的字：没翻完、没翻成、太长都不能发，不会悄悄把中文发出去", () => {
  assert.deepEqual(describeDraft(draftOf({ settled: false })), { type: "waiting", english: "", requesting: false });
  assert.deepEqual(describeDraft(draftOf({ requesting: true, english: "Old", source: "旧的" })), { type: "waiting", english: "Old", requesting: true });
  assert.equal(outgoingOf(draftOf({ requesting: true, english: "Old", source: "旧的" })), null);
  assert.deepEqual(describeDraft(draftOf({ errorKey: "k" })), { type: "failed", errorKey: "k" });
  assert.equal(outgoingOf(draftOf({ errorKey: "k" })), null);
  const tooLong = draftOf({ text: "货".repeat(MAX_TRANSLATE_LENGTH + 1) });
  assert.deepEqual(describeDraft(tooLong), { type: "tooLong" });
  assert.equal(outgoingOf(tooLong), null);
});

test("翻好了发英文；改过英文又改中文，提醒英文是旧的，发的仍是改过的那版", () => {
  const ready = draftOf({ english: EN, source: ZH });
  assert.deepEqual(describeDraft(ready), { type: "ready", english: EN, edited: false });
  assert.equal(outgoingOf(ready), EN);
  const stale = draftOf({ english: " My words ", source: "旧的", edited: true });
  assert.equal(describeDraft(stale).type, "stale");
  assert.equal(outgoingOf(stale), "My words");
  // 把英文删空了，或者翻出来超过一条消息的上限，就不能发。
  assert.equal(outgoingOf(draftOf({ english: "  ", source: ZH, edited: true })), null);
  assert.equal(outgoingOf(draftOf({ english: "a".repeat(MAX_BODY_LENGTH + 1), source: ZH })), null);
});

test("打的就是英文、只有表情或货号：照原样发，不去翻译", () => {
  assert.deepEqual(describeDraft(draftOf({ text: EN })), { type: "english" });
  assert.equal(outgoingOf(draftOf({ text: EN })), EN);
  // 刚打了拼音的头几个字母，先不说「已经是英文」，免得一打字就闪。
  assert.deepEqual(describeDraft(draftOf({ text: "min", settled: false })), { type: "none" });
  assert.deepEqual(describeDraft(draftOf({ text: "👍 AC144418" })), { type: "none" });
  assert.equal(outgoingOf(draftOf({ text: "👍 AC144418" })), "👍 AC144418");
  assert.equal(outgoingOf(EMPTY_DRAFT), null);
});

test("停多久再翻：刚打的是小写字母多半在选字，多等一会儿；在中间插字也看光标前面", () => {
  assert.equal(translateDelay("", "明天"), TRANSLATE_DELAY_MS);
  assert.equal(translateDelay("明天", "明天zao"), PINYIN_DELAY_MS);
  assert.equal(translateDelay("明天zao", "明天早"), TRANSLATE_DELAY_MS);
  assert.equal(translateDelay("明天补货", "明天zao补货"), PINYIN_DELAY_MS);
  assert.equal(translateDelay("明天 ok", "明天 ok 补货"), TRANSLATE_DELAY_MS);
});

test("手机里记的开关读坏了，就当没设过", () => {
  assert.deepEqual(parseTranslatePrefs(JSON.stringify({ on: ["a", 3, "b"], introduced: true })), { on: ["a", "b"], introduced: true });
  for (const stored of [null, "", "null", "{", "[]", JSON.stringify({ on: "a", introduced: "yes" })]) {
    assert.deepEqual(parseTranslatePrefs(stored), { on: [], introduced: false }, String(stored));
  }
});
