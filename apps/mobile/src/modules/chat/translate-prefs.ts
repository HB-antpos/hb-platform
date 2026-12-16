// 翻译在本机记的两样东西：哪几个聊天（邮箱）开着翻译、第一次用的说明看过没有。
// 聊天和邮件分开记，每个账号也分开记，没有聊天和邮件的内容。
import { create } from "zustand";
import { AppAsyncStorage } from "@/shared/storage/async-storage";
import { NO_TRANSLATE_PREFS, parseTranslatePrefs, type TranslatePrefs } from "./translation";

export type TranslateScope = "chat" | "mail";

const storageKey = (userGuid: string, scope: TranslateScope) => `${scope}.translate.${userGuid.toLowerCase()}`;

const usePrefsStore = create<{ entries: Record<string, TranslatePrefs> }>(() => ({ entries: {} }));

export async function loadTranslatePrefs(userGuid: string, scope: TranslateScope = "chat") {
  const key = storageKey(userGuid, scope);
  if (!userGuid || key in usePrefsStore.getState().entries) return;
  const stored = parseTranslatePrefs(await AppAsyncStorage.getString(key).catch(() => null));
  usePrefsStore.setState((state) => (key in state.entries ? state : { entries: { ...state.entries, [key]: stored } }));
}

/** 先等读出来再改：不然刚进聊天页就点开关，会把别的聊天开着的记录盖掉。 */
async function update(userGuid: string, scope: TranslateScope, change: (current: TranslatePrefs) => TranslatePrefs) {
  if (!userGuid) return;
  await loadTranslatePrefs(userGuid, scope);
  const key = storageKey(userGuid, scope);
  const next = change(usePrefsStore.getState().entries[key] ?? NO_TRANSLATE_PREFS);
  usePrefsStore.setState((state) => ({ entries: { ...state.entries, [key]: next } }));
  void AppAsyncStorage.setString(key, JSON.stringify(next)).catch(() => undefined);
}

/** id：聊天的编号，或者邮箱的编号。 */
export const setTranslateOn = (userGuid: string, id: string, on: boolean, scope: TranslateScope = "chat") =>
  void update(userGuid, scope, (current) => {
    const others = current.on.filter((other) => other !== id);
    return { ...current, on: on ? [...others, id] : others };
  });

export const markTranslateIntroduced = (userGuid: string, scope: TranslateScope = "chat") =>
  void update(userGuid, scope, (current) => ({ ...current, introduced: true }));

export const useTranslatePrefs = (userGuid: string, scope: TranslateScope = "chat"): TranslatePrefs =>
  usePrefsStore((state) => state.entries[storageKey(userGuid, scope)] ?? NO_TRANSLATE_PREFS);
