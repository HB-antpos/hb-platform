// 看信的翻译：长信分几份同时翻，先翻好的先显示，没翻成的只重试那一份。网络和存放由外面传进来，方便单测。
// 写信的边打边翻用聊天那一套（chat/translators.ts 的 createDraftTranslator），这里只写邮件的几个数。
import type { DraftRules } from "@/modules/chat/translators";
import type { TranslationTarget } from "@/modules/chat/translation";
import { isMailTranslateClosed, mailTranslateErrorKey } from "./errors";
import { MAX_DRAFT_LENGTH, newTranslation, nextParts, NO_LETTER, type EnglishLetter, type MailPart, type MailTranslation } from "./translation";

/** 服务端最多等 12 秒。信号差、迟迟没有回答时也别让人一直等着。 */
const DRAFT_TIMEOUT_MS = 15_000;
/** 同时最多翻这么多份。 */
export const PARTS_AT_ONCE = 3;

export const MAIL_DRAFT_RULES: DraftRules<EnglishLetter> = {
  empty: NO_LETTER,
  maxLength: MAX_DRAFT_LENGTH,
  // 一封信比一句聊天长，多等一下再翻。
  delayMs: 1_000,
  timeoutMs: DRAFT_TIMEOUT_MS,
  errorKeyOf: mailTranslateErrorKey,
};

export type LetterTranslator = ReturnType<typeof createLetterTranslator>;

export function createLetterTranslator({ translate, read, write, onProblem }: {
  translate: (text: string, target: TranslationTarget, signal: AbortSignal) => Promise<{ subject: string; text: string; missing: readonly string[] }>;
  read: () => MailTranslation | null;
  write: (next: MailTranslation | null) => void;
  /** 翻译没开放（刚被关掉）：译文收掉，由页面把入口收起来。别的失败写在信里。 */
  onProblem: (error: unknown) => void;
}) {
  let session = new AbortController();
  let waiting: number[] = [];
  let running = 0;

  const change = (indexes: readonly number[], next: Partial<MailPart>, subject?: string) => {
    const current = read();
    if (!current) return;
    write({
      ...current,
      subject: current.subject || subject || "",
      parts: current.parts.map((part, index) => (indexes.includes(index) ? { ...part, ...next } : part)),
    });
  };

  async function run(index: number) {
    const mine = session;
    const current = read();
    if (!current) return;
    running += 1;
    try {
      const { subject, text, missing } = await translate(current.parts[index].source, current.target, mine.signal);
      if (mine === session) change([index], { status: "done", text, missing, errorKey: null }, subject);
    } catch (error) {
      if (mine !== session) return;
      if (isMailTranslateClosed(error)) {
        stop();
        write(null);
        onProblem(error);
        return;
      }
      change([index], { status: "failed", errorKey: mailTranslateErrorKey(error) });
    } finally {
      // 已经停掉的那一批，数目在 stop 里清过了。
      if (mine === session) {
        running -= 1;
        pump();
      }
    }
  }

  function pump() {
    while (running < PARTS_AT_ONCE && waiting.length > 0) void run(waiting.shift()!);
  }

  function ask(indexes: number[]) {
    if (indexes.length === 0) return;
    change(indexes, { status: "loading", errorKey: null });
    waiting.push(...indexes);
    pump();
  }

  function more() {
    const current = read();
    if (current) ask(nextParts(current));
  }

  /** 离开这封信：没翻完的不翻了，翻好的留着。 */
  function stop() {
    const leaving = session;
    session = new AbortController();
    waiting = [];
    running = 0;
    leaving.abort();
    const current = read();
    if (!current?.parts.some((part) => part.status === "loading")) return;
    const parts = current.parts.map((part) => (part.status === "loading" ? { ...part, status: "idle" as const } : part));
    write(parts.some((part) => part.status === "done") ? { ...current, parts } : null);
  }

  return {
    start(text: string, target: TranslationTarget) {
      stop();
      write(newTranslation(text, target));
      more();
    },
    more,
    /** 没翻成的都再来一次。 */
    retry() {
      ask((read()?.parts ?? []).flatMap((part, index) => (part.status === "failed" ? [index] : [])));
    },
    clear() {
      stop();
      if (read()) write(null);
    },
    stop,
  };
}
