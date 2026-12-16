// 什么时候去翻译、晚到的结果要不要。看消息和打字各一个；网络、缓存由外面传进来，方便单测。
import type { ChatApi } from "./api";
import type { ChatCache } from "./cache";
import { isTranslateClosed, isTranslateSourceGone, translateErrorKey } from "./errors";
import {
  draftKindOf,
  emptyDraft,
  MAX_TRANSLATE_LENGTH,
  NOTICE_SEQ,
  TRANSLATE_DELAY_MS,
  translateDelay,
  type DraftState,
  type MessageTranslation,
  type TranslationTarget,
} from "./translation";

/** 服务端最多等 6 秒。信号差、迟迟没有回答时也别让人一直等着。 */
export const DRAFT_TIMEOUT_MS = 8_000;

let lastRequestId = 0;

/** 点了翻译的消息和群公告。译文写进缓存，聊天页照着显示。 */
export function createMessageTranslator({ api, cache, onProblem }: {
  api: Pick<ChatApi, "translateMessage" | "translateNotice">;
  cache: Pick<ChatCache, "getTranslation" | "setTranslation">;
  /** 原文已经不在了，或者翻译没开放：译文那一行收掉，由页面提示。别的失败写在消息下面。 */
  onProblem: (error: unknown) => void;
}) {
  return {
    async translate(conversationId: string, seq: number, source: string, target: TranslationTarget): Promise<void> {
      const current = cache.getTranslation(conversationId, seq);
      if (current?.source === source && current.target === target) {
        if (current.status === "loading") return;
        if (current.status === "done") return cache.setTranslation(conversationId, seq, { ...current, hidden: false });
      }
      const asked: MessageTranslation = {
        requestId: (lastRequestId += 1),
        status: "loading",
        target,
        source,
        text: "",
        hidden: false,
        errorKey: null,
      };
      cache.setTranslation(conversationId, seq, asked);
      // 等结果时消息可能被撤回、记录可能被删掉：已经不是刚才那一次了，结果就不要。
      const settle = (next: MessageTranslation | null): boolean => {
        if (cache.getTranslation(conversationId, seq)?.requestId !== asked.requestId) return false;
        cache.setTranslation(conversationId, seq, next);
        return true;
      };
      try {
        const text =
          seq === NOTICE_SEQ
            ? await api.translateNotice(conversationId, target)
            : await api.translateMessage(conversationId, seq, target);
        settle({ ...asked, status: "done", text });
      } catch (error) {
        const closed = isTranslateSourceGone(error) || isTranslateClosed(error);
        const shown = settle(closed ? null : { ...asked, status: "failed", errorKey: translateErrorKey(error) });
        if (closed && shown) onProblem(error);
      }
    },

    hide(conversationId: string, seq: number) {
      const current = cache.getTranslation(conversationId, seq);
      if (current) cache.setTranslation(conversationId, seq, { ...current, hidden: true });
    },
  };
}

/** 聊天和邮件不一样的几个数。 */
export interface DraftRules<English> {
  /** 还没翻出来时，英文那一格是什么。 */
  empty: English;
  maxLength: number;
  delayMs: number;
  timeoutMs: number;
  errorKeyOf: (error: unknown) => string;
}

export const CHAT_DRAFT_RULES: DraftRules<string> = {
  empty: "",
  maxLength: MAX_TRANSLATE_LENGTH,
  delayMs: TRANSLATE_DELAY_MS,
  timeoutMs: DRAFT_TIMEOUT_MS,
  errorKeyOf: translateErrorKey,
};

/**
 * 边打边翻。停下来就翻；又接着打，上一次就作废：取消请求，晚到的结果也不要。
 * 自己改过英文以后不自动重翻，等人点「重新翻译」。
 */
export function createDraftTranslator<English>({ rules, translate, onProblem }: {
  rules: DraftRules<English>;
  translate: (text: string, mentionNames: readonly string[], signal: AbortSignal) => Promise<English>;
  onProblem: (error: unknown) => void;
}) {
  const blank = emptyDraft(rules.empty);
  let state = blank;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | null = null;
  const listeners = new Set<() => void>();
  const show = (next: DraftState<English>) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const change = (next: Partial<DraftState<English>>) => show({ ...state, ...next });
  /** 正在等的和正在翻的都停下。 */
  const stop = () => {
    clearTimeout(timer);
    const current = request;
    request = null;
    current?.abort();
  };

  async function ask() {
    stop();
    const { text, mentionNames } = state;
    const current = new AbortController();
    request = current;
    const fail = (error: unknown) => {
      if (request !== current) return;
      stop();
      change({ requesting: false, errorKey: rules.errorKeyOf(error) });
      onProblem(error);
    };
    timer = setTimeout(() => fail(null), rules.timeoutMs);
    change({ settled: true, requesting: true, errorKey: null });
    try {
      const english = await translate(text, mentionNames, current.signal);
      if (request !== current) return;
      stop();
      change({ english, source: text, edited: false, requesting: false });
    } catch (error) {
      fail(error);
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** 上面那一格的字变了。 */
    setText(raw: string, mentionNames: readonly string[]) {
      const text = raw.trim();
      if (text === state.text) return;
      stop();
      if (!text) return show(blank);
      const delay = translateDelay(state.text, text, rules.delayMs);
      change({ text, mentionNames, settled: false, requesting: false, errorKey: null });
      timer = setTimeout(() => {
        const needed = draftKindOf(text, mentionNames, rules.maxLength) === "chinese" && state.source !== text && !state.edited;
        if (needed) void ask();
        else change({ settled: true });
      }, delay);
    },

    /** 自己改了英文。 */
    edit: (english: English) => change({ english, edited: true, errorKey: null }),

    /** 「重试」和「重新翻译」。没翻成时，自己改的那版英文还留着。 */
    again: () => void ask(),

    /** 关掉开关、离开页面。页面每次重画都会调，已经是空的就不能再通知，不然会一直重画下去。 */
    reset() {
      stop();
      if (state !== blank) show(blank);
    },
  };
}
