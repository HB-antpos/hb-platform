// 邮件翻译的纯逻辑：找最新一段、分份、正文拆开再合回去、发出去的是什么。信的内容全是编的。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { describeDraft, emptyDraft, type DraftState } from "@/modules/chat/translation";
import { normalizeMailAccounts } from "./api";
import { isMailTranslateClosed, mailTranslateErrorKey } from "./errors";
import { buildQuotedBody, formatQuoteTime } from "./logic";
import {
  describeTranslation,
  draftKeyOf,
  MAX_DRAFT_LENGTH,
  MAX_ORIGINAL_LENGTH,
  MAX_SUBJECT_LENGTH,
  newTranslation,
  nextParts,
  NO_LETTER,
  numberProblems,
  originalOf,
  outgoingMail,
  PART_LENGTH,
  quoteOf,
  splitContent,
  splitParts,
  splitThread,
  targetOfMail,
  type EnglishLetter,
  type MailTranslation,
} from "./translation";

const LATEST = "Hi Mia,\n\n22 of the 24 cartons left this morning.\n\nSophie";

test("只认最新一段：各种邮箱写的「以前的来往邮件」", () => {
  for (const earlier of [
    "On Tue, 15 Dec 2026 at 4:10 pm, Hot Bargain Kotara wrote:\n> Where are they?",
    "On Tue, 15 Dec 2026 at 4:10 pm, Hot Bargain Kotara\n<kotara@example.com> wrote:\n> Where are they?",
    "-----Original Message-----\nFrom: Kotara\nWhere are they?",
    "---------- Forwarded message ----------\nFrom: a@example.com\n\nWhere are they?",
    "From: Kotara <kotara@example.com>\nSent: Tuesday, 15 December 2026 4:10 PM\nTo: Sophie\nSubject: Cartons\n\nWhere are they?",
    "发件人：总部\n发送时间：2026年12月15日 16:10\n收件人：Kotara\n主题：到货\n\n到了吗？",
    "在 2026年12月15日 16:10，总部 写道：\n> 到了吗？",
    "2026年12月15日 16:10，总部 <a@example.com> 写道：\n到了吗？",
    "> Where are they?\n>\n> Mia",
  ]) {
    assert.deepEqual(splitThread(`${LATEST}\n\n${earlier}\n`), { latest: LATEST, earlier }, earlier);
  }
  // Outlook 在「From:」上面画的线归到以前的邮件里。
  const ruled = splitThread(`${LATEST}\n\n________________________________\nFrom: Kotara\nSent: Tuesday\nTo: Sophie\n\nWhere?`);
  assert.equal(ruled.latest, LATEST);
  assert.ok(ruled.earlier.startsWith("____"));
  assert.equal(splitThread(LATEST.replace(/\n/g, "\r\n")).latest, LATEST);
});

test("认不出来、逐条答、整封都是转发的：都当正文，不漏内容", () => {
  const inline = "> Can you open at 8?\nYes\n\n> And the back door?\nAlso yes";
  for (const text of [LATEST, inline, "From: 9 am\nTo: 5 pm we are closed", "On Monday we are closed.\nSee you", "He wrote:\nhello"]) {
    assert.deepEqual(splitThread(text), { latest: text, earlier: "" });
  }
  const forwarded = "---------- Forwarded message ----------\nFrom: a@example.com\n\nThe invoice is attached.";
  assert.deepEqual(splitThread(forwarded), { latest: forwarded, earlier: "" });
});

test("自己回信时写的引用行，对方再回过来也认得出", () => {
  const quoted = buildQuotedBody(
    { from: { name: "Sophie Lane", address: "s@example.com" }, to: [], dateUtc: "2026-12-15T22:32:00Z", subject: "S", text: "Where?" }, "reply", null);
  assert.equal(splitThread(`OK${quoted}`).latest, "OK");
});

test("该翻成哪种看最新一段；没有文字可翻就没有翻译", () => {
  assert.equal(targetOfMail(LATEST), "zh");
  assert.equal(targetOfMail("周五盘点，请提前整理货架。\n\nOn Tue, 15 Dec 2026, Head Office wrote:\n> Please confirm the stocktake date with every store manager"), "en");
  assert.equal(targetOfMail("AC144418 24"), null);
  assert.equal(targetOfMail(""), null);
});

test("分份：按段落切，每份都不超；一段就太长的也切得开，字不丢", () => {
  const paragraphs = Array.from({ length: 9 }, (_, index) => `${index} ${"word ".repeat(110)}`.trim());
  const parts = splitParts(paragraphs.join("\n\n"));
  assert.ok(parts.length > 1 && parts.every((part) => part.length <= PART_LENGTH));
  assert.equal(parts.join("\n\n"), paragraphs.join("\n\n"));
  for (const long of ["One sentence here. ".repeat(300), "a line without stops\n".repeat(300), "货".repeat(5_000), "x".repeat(4_001)]) {
    const pieces = splitParts(long);
    assert.ok(pieces.every((part) => part.length > 0 && part.length <= PART_LENGTH));
    assert.equal(pieces.join("").replace(/\s/g, ""), long.replace(/\s/g, ""));
  }
  assert.deepEqual(splitParts("  \n\n "), []);
});

test("先翻最新一段；一次最多 10 份；以前的来往邮件另外点", () => {
  const page = "word ".repeat(390).trim();
  const long = newTranslation(`${Array.from({ length: 12 }, () => page).join("\n\n")}\n\n-----Original Message-----\nWhere?`, "zh");
  assert.deepEqual([long.parts.length, long.latestCount], [13, 12]);
  const done = (translation: MailTranslation, count: number): MailTranslation => ({
    ...translation,
    parts: translation.parts.map((part, index) => (index < count ? { ...part, status: "done", text: "好" } : part)),
  });
  assert.equal(nextParts(long).length, 10);
  assert.equal(describeTranslation(done(long, 10)).more, "rest");
  assert.deepEqual(nextParts(done(long, 10)), [10, 11]);
  assert.equal(describeTranslation(done(long, 12)).more, "earlier");
  assert.deepEqual(nextParts(done(long, 12)), [12]);
  assert.equal(describeTranslation(done(long, 13)).more, null);
  assert.deepEqual(nextParts(done(long, 13)), []);
});

// ------------------------------------------------------------------ 写信

const QUOTE = "On Wed, 16 Dec 2026 at 9:32 am, Sophie Lane wrote:\n> Hi Mia,\n> \n> $190.80";
const letter: EnglishLetter = { ...NO_LETTER, text: "Hi Sophie,\n\nPlease cancel.\n\nKind regards,\nMia" };
const stateOf = (change: Partial<DraftState<EnglishLetter>>) => describeDraft({ ...emptyDraft(NO_LETTER), settled: true, ...change }, MAX_DRAFT_LENGTH);
const ready = stateOf({ text: "取消", source: "取消", english: letter });

test("正文拆开再合回去：一个字都不变", () => {
  const tail = `\n\n-- Sig\n\n${QUOTE}`;
  for (const body of [tail, `取消${tail}`, `\n取消\n-- Sig\n\n${QUOTE}`, `取消\n\n-- Sig\n\n${QUOTE} edited`, "都删了", ""]) {
    const content = splitContent(body, tail);
    assert.equal(content.own + content.tail, body);
  }
  assert.deepEqual(splitContent(`取消${tail}`, tail), { own: "取消", tail });
  assert.equal(splitContent(`取消\n\n-- Sig\n\n${QUOTE} edited`, tail).own, "取消\n\n");
  assert.deepEqual(splitContent("都删了", tail), { own: "都删了", tail: "" });
});

test("发出去的是英文加原信，不带中文，也不带 App 里设的签名", () => {
  const reply = { own: "取消", tail: `\n\n-- Sig\n\n${QUOTE}`, subject: "Re: PO 8841", isNew: false, signature: "-- Sig" };
  assert.deepEqual(outgoingMail(ready, reply), { subject: "Re: PO 8841", text: `${letter.text}\n\n${QUOTE}` });
  assert.equal(quoteOf("\n\n-- Sig", "-- Sig"), "");
  assert.equal(quoteOf(`\n\n${QUOTE}`, null), QUOTE);
  // 打的就是英文：照原样发，签名也照旧。
  assert.deepEqual(outgoingMail(stateOf({ text: "OK thanks" }), { ...reply, own: "OK thanks" }), { subject: "Re: PO 8841", text: `OK thanks${reply.tail}` });
});

test("没翻完、没翻成、太长、英文删空了都不能发，不会悄悄把中文发出去", () => {
  const reply = { own: "取消", tail: "", subject: "Re: PO", isNew: false, signature: null };
  for (const view of [
    stateOf({ text: "取消", settled: false }),
    stateOf({ text: "取消", requesting: true }),
    stateOf({ text: "取消", errorKey: "translate.failed" }),
    stateOf({ text: "货".repeat(MAX_DRAFT_LENGTH + 1) }),
    stateOf({ text: "取消", source: "取消", english: { ...letter, text: " " }, edited: true }),
  ]) assert.equal(outgoingMail(view, reply), null, view.type);
  // 邮件比聊天长得多，500 字以上照样能翻。
  assert.equal(stateOf({ text: "货".repeat(MAX_DRAFT_LENGTH), settled: false }).type, "waiting");
});

test("新写的信：主题一起翻，改了主题也重翻；只写了中文主题时不能发", () => {
  assert.equal(draftKeyOf("后门坏了", "卡住了"), "后门坏了\n卡住了");
  assert.equal(draftKeyOf(null, " 卡住了 "), "卡住了");
  assert.equal(draftKeyOf("后门坏了", "  "), "");
  const draft = { own: "卡住了", tail: "", subject: "后门坏了", isNew: true, signature: null };
  const english = stateOf({ text: "后门坏了\n卡住了", source: "后门坏了\n卡住了", english: { ...letter, subject: "Back door broken" } });
  assert.deepEqual(outgoingMail(english, draft), { subject: "Back door broken", text: letter.text });
  assert.equal(outgoingMail({ type: "none" }, { ...draft, own: "" }), null);
  assert.deepEqual(outgoingMail({ type: "none" }, { ...draft, own: "", subject: "Photos" }), { subject: "Photos", text: "" });
});

test("回信才带原信，只带最新一段，最多 3000 字符", () => {
  const thread = `${LATEST}\n\n-----Original Message-----\nWhere?`;
  assert.equal(originalOf("reply", thread), LATEST);
  assert.equal(originalOf("replyAll", "x".repeat(9_000))?.length, MAX_ORIGINAL_LENGTH);
  assert.equal(originalOf("forward", thread), undefined);
  assert.equal(originalOf("new", undefined), undefined);
});

test("对不上的数字：自己在英文里补上或删掉以后不再提醒", () => {
  const flagged = { ...letter, missing: ["$190.80"], extra: ["17"] };
  assert.deepEqual(numberProblems({ ...flagged, text: "by 17 December" }), { missing: ["$190.80"], extra: ["17"] });
  assert.deepEqual(numberProblems({ ...flagged, text: "credit of $190.80" }), { missing: [], extra: [] });
});

// ------------------------------------------------------------------ 和服务端对得上

const server = (file: string) => readFileSync(path.join(__dirname, "../../../../../services/backend/BlazorApp.Api/Features/Mail", file), "utf8");

test("字数上限、错误码和服务端一致；没开放时入口收起来", () => {
  const service = server("MailTranslationService.cs");
  const numberOf = (name: string) => Number(new RegExp(`${name} = ([\\d_]+)`).exec(service)?.[1].replace(/_/g, ""));
  assert.deepEqual(
    [numberOf("MaxDraftLength"), numberOf("MaxSubjectLength"), numberOf("MaxOriginalLength")],
    [MAX_DRAFT_LENGTH, MAX_SUBJECT_LENGTH, MAX_ORIGINAL_LENGTH],
  );
  assert.ok(numberOf("MaxTextLength") >= PART_LENGTH);
  const codes = server("MailModels.cs");
  const failure = (code: string) => {
    assert.ok(codes.includes(`"${code}"`), code);
    return { response: { data: { errorCode: code } } };
  };
  assert.equal(mailTranslateErrorKey(failure("MAIL_TRANSLATE_LIMIT")), "translate.limit");
  assert.equal(mailTranslateErrorKey(failure("MAIL_RATE_LIMITED")), "translate.tooFast");
  assert.equal(mailTranslateErrorKey(failure("MAIL_TRANSLATE_FAILED")), "translate.failed");
  assert.equal(mailTranslateErrorKey(null), "translate.failed");
  assert.equal(isMailTranslateClosed(failure("MAIL_TRANSLATE_NOT_ALLOWED")), true);
  assert.equal(isMailTranslateClosed(new Error("offline")), false);
  // 旧的服务端不带这一项，就是没开放。
  assert.deepEqual(normalizeMailAccounts([{ id: "a" }, { id: "b", canTranslate: true }]).map((item) => item.canTranslate), [false, true]);
});

test("引用行用当地时间，星期和月份是英文", () => {
  assert.equal(formatQuoteTime(new Date(2026, 11, 16, 9, 32).toISOString()), "Wed, 16 Dec 2026 at 9:32 am");
  assert.equal(formatQuoteTime(new Date(2026, 0, 4, 0, 5).toISOString()), "Sun, 4 Jan 2026 at 12:05 am");
  assert.equal(formatQuoteTime(new Date(2026, 0, 4, 12, 0).toISOString()), "Sun, 4 Jan 2026 at 12:00 pm");
  assert.equal(formatQuoteTime(null), "");
});
