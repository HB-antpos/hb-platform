// 聊天页用的翻译：点过翻译的消息、正在打的字。规则在 translation.ts，什么时候去翻在 translators.ts。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { chatApi } from "./client";
import { isTranslateClosed } from "./errors";
import { useChatCache, useChatMe, useMyGuid } from "./hooks";
import { chatKeys } from "./routes";
import { describeDraft, outgoingOf, type RoomTranslations } from "./translation";
import { CHAT_DRAFT_RULES, createDraftTranslator, createMessageTranslator } from "./translators";

/** 能不能用翻译。没开放时长按菜单、输入框和群公告里都没有翻译。 */
export const useCanTranslate = (): boolean => useChatMe().data?.canTranslate === true;

/** 刚被关掉翻译：重取一次身份，入口自己收起来。 */
function useTranslateProblem(onProblem?: (error: unknown) => void) {
  const queryClient = useQueryClient();
  const myGuid = useMyGuid();
  const latest = useRef(onProblem);
  useEffect(() => {
    latest.current = onProblem;
  });
  return useCallback(
    (error: unknown) => {
      if (isTranslateClosed(error)) void queryClient.invalidateQueries({ queryKey: chatKeys.me(myGuid) });
      latest.current?.(error);
    },
    [myGuid, queryClient],
  );
}

const NO_TRANSLATIONS: RoomTranslations = {};

/** 这个聊天里点过翻译的消息和群公告。onProblem：原文已经不在了、翻译没开放，由页面提示。 */
export function useRoomTranslations(conversationId: string, onProblem: (error: unknown) => void) {
  const myGuid = useMyGuid();
  const cache = useChatCache();
  const report = useTranslateProblem(onProblem);
  const { data } = useQuery<RoomTranslations>({
    queryKey: chatKeys.translations(myGuid, conversationId),
    // 只在本机内存里，没有接口可取；写在 cache.ts 的 setTranslation。
    enabled: false,
    queryFn: () => NO_TRANSLATIONS,
    gcTime: Infinity,
  });
  const translator = useMemo(() => createMessageTranslator({ api: chatApi, cache, onProblem: report }), [cache, report]);
  return { entries: data ?? NO_TRANSLATIONS, translator };
}

/** 边打边翻。放在聊天页而不是输入栏里：切到对讲时输入栏会卸掉，写到一半的中英文都要留着。 */
export function useDraftTranslation({ conversationId, on, text, mentionNames }: {
  conversationId: string;
  on: boolean;
  text: string;
  mentionNames: readonly string[];
}) {
  const report = useTranslateProblem();
  const translator = useMemo(
    () =>
      createDraftTranslator({
        rules: CHAT_DRAFT_RULES,
        translate: (draft, names, signal) => chatApi.translateDraft(conversationId, { text: draft, target: "en", mentionNames: names }, signal),
        onProblem: report,
      }),
    [conversationId, report],
  );
  const state = useSyncExternalStore(translator.subscribe, translator.getState);
  // 画出来之前就跟上刚打的字，不然会闪一下上一段的英文。没变化时 setText 和 reset 什么也不做，所以每次画都可以调。
  useLayoutEffect(() => {
    if (on) translator.setText(text, mentionNames);
    else translator.reset();
  });
  useEffect(() => () => translator.reset(), [translator]);
  return {
    view: describeDraft(state),
    // 刚打的字还没跟上时先不让发，免得发出去的是上一段的英文。
    outgoing: state.text === text.trim() ? outgoingOf(state) : null,
    edit: translator.edit,
    again: translator.again,
  };
}
