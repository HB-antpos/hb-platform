// 翻译在本机记的两样东西：哪几个聊天开着翻译、第一次用的说明看过没有。按账号分开记，没有聊天内容。
import { create } from "zustand";
import { AppAsyncStorage } from "@/shared/storage/async-storage";
import { NO_TRANSLATE_PREFS, parseTranslatePrefs, type TranslatePrefs } from "./translation";

const storageKey = (userGuid: string) => `chat.translate.${userGuid.toLowerCase()}`;

const usePrefsStore = create<{ entries: Record<string, TranslatePrefs> }>(() => ({ entries: {} }));

export async function loadTranslatePrefs(userGuid: string) {
  const key = storageKey(userGuid);
  if (!userGuid || key in usePrefsStore.getState().entries) return;
  const stored = parseTranslatePrefs(await AppAsyncStorage.getString(key).catch(() => null));
  usePrefsStore.setState((state) => (key in state.entries ? state : { entries: { ...state.entries, [key]: stored } }));
}

/** 先等读出来再改：不然刚进聊天页就点开关，会把别的聊天开着的记录盖掉。 */
async function update(userGuid: string, change: (current: TranslatePrefs) => TranslatePrefs) {
  if (!userGuid) return;
  await loadTranslatePrefs(userGuid);
  const key = storageKey(userGuid);
  const next = change(usePrefsStore.getState().entries[key] ?? NO_TRANSLATE_PREFS);
  usePrefsStore.setState((state) => ({ entries: { ...state.entries, [key]: next } }));
  void AppAsyncStorage.setString(key, JSON.stringify(next)).catch(() => undefined);
}

export const setTranslateOn = (userGuid: string, conversationId: string, on: boolean) =>
  void update(userGuid, (current) => {
    const others = current.on.filter((id) => id !== conversationId);
    return { ...current, on: on ? [...others, conversationId] : others };
  });

export const markTranslateIntroduced = (userGuid: string) =>
  void update(userGuid, (current) => ({ ...current, introduced: true }));

export const useTranslatePrefs = (userGuid: string): TranslatePrefs =>
  usePrefsStore((state) => state.entries[storageKey(userGuid)] ?? NO_TRANSLATE_PREFS);
