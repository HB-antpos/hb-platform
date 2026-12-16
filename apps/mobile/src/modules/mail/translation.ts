// 邮件翻译里不碰界面和网络的部分：找出最新一段、长信分份、写信时正文拆成几块再合回去。
// 认语言、等多久再翻、英文那一格显示什么，和聊天用同一套（chat/translation.ts）。
import { draftKindOf, guessTarget, type DraftView, type TranslationTarget } from "@/modules/chat/translation";
import type { MailComposeMode } from "./types";

/** 写信时中文最多这么多字。服务端 MailTranslationService.MaxDraftLength 是同一个数，要一起改。 */
export const MAX_DRAFT_LENGTH = 2_000;
/** 服务端 MailTranslationService.MaxSubjectLength 是同一个数。 */
export const MAX_SUBJECT_LENGTH = 300;
/** 回信时带给 Claude 参考的原信最多这么长。服务端 MailTranslationService.MaxOriginalLength 是同一个数。 */
export const MAX_ORIGINAL_LENGTH = 3_000;
/** 看信时每份最多这么长。服务端上限是 3000，这里留一点余地。 */
export const PART_LENGTH = 2_000;
/** 点一次最多翻这么多份，约 2 万字符；更长的再点「接着翻译」。 */
export const PARTS_PER_TAP = 10;

// ------------------------------------------------------------------ 找出最新一段

/** 「-----Original Message-----」「原始邮件」这种整行的分隔线。 */
const DIVIDER = /^\s*-{2,}\s*(original message|original appointment|forwarded message|原始邮件|原邮件|转发的?邮件)\s*-{2,}\s*$/i;
/** 「On … wrote:」「在 … 写道：」。常常折成两三行，所以连着几行一起认。 */
const WROTE = /^\s*(on\b.{5,300}\bwrote|.{5,300}写道)\s*[:：]\s*$/i;
/** Outlook 不加分隔线，直接写「From: … Sent: … To: …」。只有一行像的不算，正文里也会写 From: 9 am。 */
const FROM = /^\s*\*?(from|发件人|寄件者)\s*\*?\s*[:：]/i;
const HEADER = /^\s*\*?(sent|date|to|cc|subject|发送时间|日期|时间|收件人|抄送|主题)\s*\*?\s*[:：]/i;

const isQuote = (line: string) => /^\s*>/.test(line);

function startsEarlier(lines: readonly string[], index: number): boolean {
  const line = lines[index];
  if (DIVIDER.test(line)) return true;
  if (FROM.test(line)) return lines.slice(index + 1, index + 6).filter((next) => HEADER.test(next)).length >= 2;
  if (/^\s*(on\b|在|于|\d{4})/i.test(line) && [1, 2, 3].some((count) => WROTE.test(lines.slice(index, index + count).join(" ")))) return true;
  // 从这里到最后都是「>」开头的。中间夹着回复的（逐条答）不算，那些是正文。
  return isQuote(line) && lines.slice(index).every((next) => !next.trim() || isQuote(next));
}

/** 最新的一段，和它后面以前的来往邮件。认不出来就都算最新的，不会漏掉内容。 */
export function splitThread(text: string): { latest: string; earlier: string } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let start = lines.findIndex((_, index) => startsEarlier(lines, index));
  // Outlook 在「From:」上面画一条下划线，归到以前的邮件里。
  while (start > 0 && /^\s*(_{5,}|-{5,})?\s*$/.test(lines[start - 1])) start -= 1;
  const latest = lines.slice(0, start).join("\n").trim();
  // 整封都是转发的内容：那它就是要看的正文。
  return start < 0 || !latest ? { latest: lines.join("\n").trim(), earlier: "" } : { latest, earlier: lines.slice(start).join("\n").trim() };
}

// ------------------------------------------------------------------ 长信分份

/** 一段就太长的（有的信整封没有空行）：先找换行，再找句子末尾和空格，都没有才硬切。 */
function splitParagraph(paragraph: string): string[] {
  const pieces: string[] = [];
  let rest = paragraph;
  while (rest.length > PART_LENGTH) {
    const head = rest.slice(0, PART_LENGTH);
    const cut = [head.lastIndexOf("\n"), Math.max(head.lastIndexOf(". "), head.lastIndexOf("。")), head.lastIndexOf(" ")]
      .find((at) => at > PART_LENGTH / 2);
    const length = cut === undefined ? PART_LENGTH : cut + 1;
    pieces.push(rest.slice(0, length).trim());
    rest = rest.slice(length).trim();
  }
  return rest ? [...pieces, rest] : pieces;
}

/** 按段落切成一份一份，不从一段话中间断开。 */
export function splitParts(text: string): string[] {
  const parts: string[] = [];
  for (const paragraph of text.trim().split(/\n\s*\n/).flatMap(splitParagraph)) {
    const last = parts.at(-1);
    if (last && last.length + paragraph.length + 2 <= PART_LENGTH) parts[parts.length - 1] = `${last}\n\n${paragraph}`;
    else parts.push(paragraph);
  }
  return parts;
}

// ------------------------------------------------------------------ 看信

export interface MailPart {
  source: string;
  /** idle：还没要翻（以前的来往邮件，或者一次翻不完的后半截）。 */
  status: "idle" | "loading" | "done" | "failed";
  text: string;
  /** 原文里有、译文里找不到的数字和货号。 */
  missing: readonly string[];
  errorKey: string | null;
}

/** 一封信的译文。只在内存里，关掉 App 就没有了。 */
export interface MailTranslation {
  target: TranslationTarget;
  subject: string;
  parts: readonly MailPart[];
  /** 前面这么多份是最新一段，后面的是以前的来往邮件。 */
  latestCount: number;
}

/** 该翻成哪种，看最新一段。没有文字可翻时返回空，页面上就没有翻译那一行。 */
export const targetOfMail = (text: string): TranslationTarget | null => guessTarget(splitThread(text).latest);

export function newTranslation(text: string, target: TranslationTarget): MailTranslation {
  const { latest, earlier } = splitThread(text);
  const latestParts = splitParts(latest);
  return {
    target,
    subject: "",
    parts: [...latestParts, ...(earlier ? splitParts(earlier) : [])].map((source) => ({
      source, status: "idle", text: "", missing: [], errorKey: null,
    })),
    latestCount: latestParts.length,
  };
}

/** 再点一下该翻哪几份。先翻完最新一段，以前的来往邮件要另外点。 */
export function nextParts({ parts, latestCount }: MailTranslation): number[] {
  const start = parts.findIndex((part) => part.status === "idle");
  if (start < 0) return [];
  const end = Math.min(start < latestCount ? latestCount : parts.length, start + PARTS_PER_TAP);
  return Array.from({ length: end - start }, (_, index) => start + index);
}

export interface MailTranslationView {
  /** ready：至少翻好了一份，可以看译文了。 */
  status: "loading" | "failed" | "ready";
  busy: boolean;
  errorKey: string | null;
  missing: readonly string[];
  /** 下面还有没翻的：rest 是这封信的后半截，earlier 是以前的来往邮件。 */
  more: "rest" | "earlier" | null;
}

export function describeTranslation(translation: MailTranslation): MailTranslationView {
  const { parts, latestCount } = translation;
  const busy = parts.some((part) => part.status === "loading");
  const next = parts.findIndex((part) => part.status === "idle");
  return {
    status: parts.some((part) => part.status === "done") ? "ready" : busy ? "loading" : "failed",
    busy,
    errorKey: parts.find((part) => part.status === "failed")?.errorKey ?? null,
    missing: [...new Set(parts.flatMap((part) => part.missing))],
    more: busy || next < 0 ? null : next < latestCount ? "rest" : "earlier",
  };
}

// ------------------------------------------------------------------ 写信

/** 翻出来的一封完整的英文信。新写的信才有主题，回复和转发的主题不翻。 */
export interface EnglishLetter {
  subject: string;
  text: string;
  /** 中文里有、英文里找不到的数字和货号。 */
  missing: readonly string[];
  /** 英文里多出来、中文没写的数字。 */
  extra: readonly string[];
}

export const NO_LETTER: EnglishLetter = { subject: "", text: "", missing: [], extra: [] };

/** 对不上的数字。自己在英文里补上或删掉以后就不再提醒。 */
export function numberProblems({ subject, text, missing, extra }: EnglishLetter): { missing: string[]; extra: string[] } {
  const letter = `${subject}\n${text}`;
  return { missing: missing.filter((item) => !letter.includes(item)), extra: extra.filter((item) => letter.includes(item)) };
}

/** 交给「边打边翻」的那一段：新写的信把主题放在最前面，主题改了也会重翻。只写了主题、正文空着时先不翻。 */
export const draftKeyOf = (subject: string | null, notes: string): string =>
  !notes.trim() ? "" : subject?.trim() ? `${subject.trim()}\n${notes.trim()}` : notes.trim();

/** 回信时带给 Claude 参考的原信：只要最新一段。新写的和转发的不带。 */
export const originalOf = (mode: MailComposeMode, text: string | undefined): string | undefined =>
  (mode === "reply" || mode === "replyAll") && text ? splitThread(text).latest.slice(0, MAX_ORIGINAL_LENGTH) : undefined;

/** 正文里自己写的，和带在后面的（App 里设的签名、引用的原信）。两块接起来就是没开翻译时的输入框。 */
export interface MailContent {
  own: string;
  tail: string;
}

/** 没开翻译时两块在同一个输入框里，改了字以后重新分开：找带在后面那一块的第一行。 */
export function splitContent(body: string, tail: string): MailContent {
  if (body.endsWith(tail)) return { own: body.slice(0, body.length - tail.length), tail };
  const mark = tail.split("\n").find((line) => line.trim());
  const at = mark ? body.indexOf(mark) : -1;
  return at < 0 ? { own: body, tail: "" } : { own: body.slice(0, at), tail: body.slice(at) };
}

/** 带在后面的原信。英文信自己有落款，App 里设的签名就不再带。 */
export function quoteOf(tail: string, signature: string | null): string {
  const rest = tail.trimStart();
  const own = signature?.trim();
  return own && rest.startsWith(own) ? rest.slice(own.length).trimStart() : rest;
}

/** 现在点发送会发出去什么；返回空时发送键是灰的。没翻完、没翻成都不会悄悄把中文发出去。 */
export function outgoingMail(
  view: DraftView<EnglishLetter>,
  draft: MailContent & { subject: string; isNew: boolean; signature: string | null },
): { subject: string; text: string } | null {
  switch (view.type) {
    case "none":
      // 只写了中文主题、正文还空着。
      return draft.isNew && draftKindOf(draft.subject, [], Infinity) === "chinese"
        ? null
        : { subject: draft.subject, text: draft.own + draft.tail };
    case "english":
      return { subject: draft.subject, text: draft.own + draft.tail };
    case "ready":
    case "stale": {
      const letter = view.english.text.trim();
      const quote = quoteOf(draft.tail, draft.signature);
      if (!letter) return null;
      return { subject: draft.isNew ? view.english.subject.trim() : draft.subject, text: quote ? `${letter}\n\n${quote}` : letter };
    }
    default:
      return null;
  }
}
