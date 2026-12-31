// 读信、写信页用的翻译。规则在 translation.ts，什么时候去翻在 translators.ts。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { describeDraft } from "@/modules/chat/translation";
import { createDraftTranslator } from "@/modules/chat/translators";
import { translateMailDraft, translateMailPart } from "./api";
import { isMailTranslateClosed } from "./errors";
import { mailKeys } from "./routes";
import { draftKeyOf, MAX_DRAFT_LENGTH, MAX_SUBJECT_LENGTH, type MailTranslation } from "./translation";
import { createLetterTranslator, MAIL_DRAFT_RULES } from "./translators";

/** 刚被关掉翻译：重取一次邮箱列表，入口自己收起来。 */
function useTranslateProblem() {
  const queryClient = useQueryClient();
  return useCallback(
    (error: unknown) => {
      if (isMailTranslateClosed(error)) void queryClient.invalidateQueries({ queryKey: mailKeys.accounts() });
    },
    [queryClient],
  );
}

/** 一封信的译文。离开以后再打开还在，关掉 App 就没有了；没翻完就离开的不接着翻。 */
export function useMailTranslation({ accountId, folder, uid, subject }: { accountId: string; folder: string; uid: string; subject: string }) {
  const queryClient = useQueryClient();
  const onProblem = useTranslateProblem();
  const { data } = useQuery<MailTranslation | null>({
    queryKey: mailKeys.translation(accountId, folder, uid),
    // 只在本机内存里，没有接口可取；由下面的 write 写进来。
    enabled: false,
    queryFn: () => null,
    gcTime: Infinity,
  });
  const translator = useMemo(() => {
    const key = mailKeys.translation(accountId, folder, uid);
    return createLetterTranslator({
      translate: (text, target, signal) =>
        translateMailPart(accountId, { target, subject: subject.slice(0, MAX_SUBJECT_LENGTH), text }, signal),
      read: () => queryClient.getQueryData<MailTranslation | null>(key) ?? null,
      write: (next) => void queryClient.setQueryData<MailTranslation | null>(key, next),
      onProblem,
    });
  }, [accountId, folder, onProblem, queryClient, subject, uid]);
  useEffect(() => () => translator.stop(), [translator]);
  return { translation: data ?? null, translator };
}

/** 「翻回中文」：把要发出去的英文翻成中文核对，只有自己看得到。英文改过以后，旧的就不显示了。 */
export function useBackTranslation(accountId: string) {
  const onProblem = useTranslateProblem();
  const current = useRef<MailTranslation | null>(null);
  const [shown, setShown] = useState<{ source: string; translation: MailTranslation | null }>({ source: "", translation: null });
  const translator = useMemo(
    () =>
      createLetterTranslator({
        translate: (text, target, signal) => translateMailPart(accountId, { target, subject: "", text }, signal),
        read: () => current.current,
        write: (next) => {
          current.current = next;
          setShown((last) => ({ ...last, translation: next }));
        },
        onProblem,
      }),
    [accountId, onProblem],
  );
  useEffect(() => () => translator.stop(), [translator]);
  return {
    of: (english: string) => (shown.source === english ? shown.translation : null),
    start: (english: string) => {
      setShown({ source: english, translation: null });
      translator.start(english, "zh");
    },
    retry: translator.retry,
    more: translator.more,
    hide: translator.clear,
  };
}

const NO_NAMES: readonly string[] = [];

/** 写信时边打边翻。subject：新写的信才传，回复和转发的主题不翻。original：要回的那封信的最新一段。 */
export function useMailDraftTranslation({ accountId, on, subject, notes, original }: {
  accountId: string;
  on: boolean;
  subject: string | null;
  notes: string;
  original: string | undefined;
}) {
  const onProblem = useTranslateProblem();
  const latest = useRef({ subject, notes, original });
  const translator = useMemo(
    () =>
      createDraftTranslator({
        rules: MAIL_DRAFT_RULES,
        // 「边打边翻」只认一段字，主题和正文要分开发，所以发的时候直接取现在的。字一变上一次就作废，不会对不上。
        translate: (_key, _names, signal) =>
          translateMailDraft(
            accountId,
            { text: latest.current.notes.trim(), subject: latest.current.subject?.trim() || undefined, original: latest.current.original },
            signal,
          ),
        onProblem,
      }),
    [accountId, onProblem],
  );
  const state = useSyncExternalStore(translator.subscribe, translator.getState);
  const key = on ? draftKeyOf(subject, notes) : "";
  // 画出来之前就跟上刚打的字，不然会闪一下上一段的英文。没变化时 setText 和 reset 什么也不做，所以每次画都可以调。
  useLayoutEffect(() => {
    latest.current = { subject, notes, original };
    if (on) translator.setText(key, NO_NAMES);
    else translator.reset();
  });
  useEffect(() => () => translator.reset(), [translator]);
  return {
    view: describeDraft(state, MAX_DRAFT_LENGTH),
    /** 刚打的字还没跟上时先不让发，免得发出去的是上一段的英文。 */
    inStep: state.text === key,
    edit: translator.edit,
    again: translator.again,
  };
}
