// 中英翻译里不碰界面和网络的部分：认是中文还是英文、等多久再翻、输入框下面那一格该显示什么。
// 邮件写信（mail/translation.ts）也用这里的规则，只是等多久、最多多少字、翻出来的东西不一样。
import { MAX_BODY_LENGTH } from "./sender";
import type { ChatMessage } from "./types";

export type TranslationTarget = "zh" | "en";

/** 开着翻译时中文最多打这么多字，翻成英文会变长。服务端 TranslationService.MaxDraftLength 是同一个数。 */
export const MAX_TRANSLATE_LENGTH = 500;
/** 停下来这么久就翻。 */
export const TRANSLATE_DELAY_MS = 600;
/** 刚打的是小写字母，多半是拼音还没选成字，多等一会儿。 */
export const PINYIN_DELAY_MS = 1_500;

// ------------------------------------------------------------------ 认语言

const HAN = /[\u3400-\u9fff\uf900-\ufaff]/g;
const WORD = /[A-Za-z\u00c0-\u024f]+(?:['\u2019-][A-Za-z\u00c0-\u024f]+)*/g;
/** 这几样两种语言里都一样，不算进去。规则和服务端 ProtectedText 的一致：网址、邮箱、货号和条码。 */
const URL_TEXT = /(?:https?:\/\/|www\.)[^\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const CODE = /(^|[^A-Za-z0-9])(?:[A-Za-z]{1,6}-?\d{2,}|\d{5,})[A-Za-z0-9]*(?:-[A-Za-z0-9]+)*/g;

function countWords(text: string, mentionNames: readonly string[]): { han: number; words: number } {
  // 名字长的先去掉：有 Li 和 Liam 时，先去 @Li 会剩下 am。
  const names = [...mentionNames].sort((left, right) => right.length - left.length);
  const plain = names
    .reduce((rest, name) => (name ? rest.split(`@${name}`).join(" ") : rest), text)
    .replace(URL_TEXT, " ")
    .replace(EMAIL, " ")
    .replace(CODE, "$1 ");
  return { han: plain.match(HAN)?.length ?? 0, words: plain.match(WORD)?.length ?? 0 };
}

/** 该翻成哪种：汉字多的翻成英文，英文单词多的翻成中文，一样多翻成英文。只有数字、表情、货号、网址时没东西可翻，返回空。 */
export function guessTarget(text: string, mentionNames: readonly string[] = []): TranslationTarget | null {
  const { han, words } = countWords(text, mentionNames);
  if (han === 0 && words === 0) return null;
  return han >= words ? "en" : "zh";
}

/** 这条消息能翻成哪种。图片、语音、商品、打卡卡片和撤回了的都不能翻。 */
export const targetOfMessage = (message: ChatMessage): TranslationTarget | null =>
  message.kind === "text" && !message.recalledAt && message.body
    ? guessTarget(message.body, message.mentions.map((person) => person.displayName))
    : null;

// ------------------------------------------------------------------ 看别人的消息

/** 群公告的译文和消息的放在一起，用 0 当编号（消息从 1 开始）。 */
export const NOTICE_SEQ = 0;

/** 一条消息（或群公告）的译文。只在内存里，关掉 App 就没有了。 */
export interface MessageTranslation {
  /** 第几次请求。等结果时消息被撤回、又点了一次，就认不上了，晚到的结果不要。 */
  requestId: number;
  status: "loading" | "done" | "failed";
  target: TranslationTarget;
  /** 按哪段原文翻的。群公告会改，改了以后旧译文就不算数。 */
  source: string;
  text: string;
  /** 点了「收起」。译文留着，再点翻译马上出来。 */
  hidden: boolean;
  errorKey: string | null;
}

export type RoomTranslations = Readonly<Record<number, MessageTranslation>>;

/** 长按菜单里给哪几项：译文正显示着是 shown；正在翻、没东西可翻时都没有。 */
export function translationMenuOf(message: ChatMessage, entry: MessageTranslation | undefined): TranslationTarget | "shown" | null {
  if (entry?.status === "loading") return null;
  return entry?.status === "done" && !entry.hidden ? "shown" : targetOfMessage(message);
}

// ------------------------------------------------------------------ 翻译自己正在打的字

/** English：翻出来的东西。聊天是一段英文，邮件是一封完整的信。 */
export interface DraftState<English = string> {
  /** 上面那一格打的字，去掉了头尾空白。 */
  text: string;
  mentionNames: readonly string[];
  /** 下面那一格的英文，和它是按哪段中文翻出来的。 */
  english: English;
  source: string;
  /** 自己改过英文：之后再改中文，不自动盖掉。 */
  edited: boolean;
  /** 停下来够久了。 */
  settled: boolean;
  requesting: boolean;
  errorKey: string | null;
}

export const emptyDraft = <English>(english: English): DraftState<English> => ({
  text: "",
  mentionNames: [],
  english,
  source: "",
  edited: false,
  settled: false,
  requesting: false,
  errorKey: null,
});

export const EMPTY_DRAFT: DraftState = emptyDraft("");

/** 打的是什么：没字可翻（表情、货号）、全是英文、要翻的中文、太长的中文。有一个汉字就算要翻。 */
export function draftKindOf(
  text: string,
  mentionNames: readonly string[],
  maxLength = MAX_TRANSLATE_LENGTH,
): "plain" | "english" | "chinese" | "tooLong" {
  const { han, words } = countWords(text, mentionNames);
  if (han === 0) return words === 0 ? "plain" : "english";
  return text.length > maxLength ? "tooLong" : "chinese";
}

/** 输入框下面那一格显示什么。none：不显示，照平时的样子发。 */
export type DraftView<English = string> =
  | { type: "none" }
  /** 还没翻完。english 是上一次的英文，灰着。 */
  | { type: "waiting"; english: English; requesting: boolean }
  | { type: "ready"; english: English; edited: boolean }
  /** 改过英文以后又改了中文。errorKey：点了「重新翻译」但没翻成。 */
  | { type: "stale"; english: English; errorKey: string | null }
  | { type: "failed"; errorKey: string }
  | { type: "english" }
  | { type: "tooLong" };

export function describeDraft<English>(state: DraftState<English>, maxLength = MAX_TRANSLATE_LENGTH): DraftView<English> {
  const { text, english, source, edited, settled, requesting, errorKey } = state;
  if (!text) return { type: "none" };
  const waiting: DraftView<English> = { type: "waiting", english, requesting };
  switch (draftKindOf(text, state.mentionNames, maxLength)) {
    case "plain":
      return { type: "none" };
    case "tooLong":
      return { type: "tooLong" };
    case "english":
      // 一个汉字都没有，也可能是拼音刚打了个头：停下来才说「已经是英文」，免得一打字就闪。
      return settled ? { type: "english" } : source ? waiting : { type: "none" };
    case "chinese":
      if (requesting) return waiting;
      if (edited) return source === text && !errorKey ? { type: "ready", english, edited } : { type: "stale", english, errorKey };
      if (errorKey) return { type: "failed", errorKey };
      return source === text ? { type: "ready", english, edited } : waiting;
  }
}

/** 中文没超，翻成英文却超过一条消息的上限。 */
export const isTooLongToSend = (english: string) => english.trim().length > MAX_BODY_LENGTH;

/** 现在点发送会发出去什么；返回空时发送键是灰的。没翻完、没翻成都不会悄悄把中文发出去。 */
export function outgoingOf(state: DraftState): string | null {
  const view = describeDraft(state);
  switch (view.type) {
    case "none":
    case "english":
      return state.text || null;
    case "ready":
    case "stale": {
      const english = view.english.trim();
      return isTooLongToSend(english) ? null : english || null;
    }
    default:
      return null;
  }
}

/**
 * 这次改完字以后等多久再翻。手机不告诉 App「拼音正在选字」，只能看光标前面：
 * 刚打完的是小写字母就多等一会儿，选成汉字以后按平时的来。
 */
export function translateDelay(previous: string, next: string, delay = TRANSLATE_DELAY_MS): number {
  const shorter = Math.min(previous.length, next.length);
  let same = 0;
  while (same < shorter && previous[previous.length - 1 - same] === next[next.length - 1 - same]) same += 1;
  return /[a-z]['\s]*$/.test(next.slice(0, next.length - same)) ? PINYIN_DELAY_MS : delay;
}

// ------------------------------------------------------------------ 本机记的设置

/** 只记哪几个聊天开着翻译、第一次的说明看过没有，没有内容。 */
export interface TranslatePrefs {
  on: readonly string[];
  introduced: boolean;
}

export const NO_TRANSLATE_PREFS: TranslatePrefs = { on: [], introduced: false };

/** 手机里存的东西读坏了，就当没设过。 */
export function parseTranslatePrefs(stored: string | null): TranslatePrefs {
  try {
    const raw = JSON.parse(stored ?? "") as { on?: unknown; introduced?: unknown } | null;
    return {
      on: Array.isArray(raw?.on) ? raw.on.filter((id): id is string => typeof id === "string") : [],
      introduced: raw?.introduced === true,
    };
  } catch {
    return NO_TRANSLATE_PREFS;
  }
}
