// 上次打开通话记录是什么时候，用来数「还没看过的未接」。只记一个时间，不记和谁通话。
import { create } from "zustand";
import { AppAsyncStorage } from "@/shared/storage/async-storage";

const storageKey = (userGuid: string) => `chat.callsSeen.${userGuid.toLowerCase()}`;

const useSeenStore = create<{ entries: Record<string, string> }>(() => ({ entries: {} }));

export async function loadCallsSeen(userGuid: string) {
  const key = storageKey(userGuid);
  if (!userGuid || key in useSeenStore.getState().entries) return;
  const stored = await AppAsyncStorage.getString(key).catch(() => null);
  useSeenStore.setState((state) => (key in state.entries ? state : { entries: { ...state.entries, [key]: stored ?? "" } }));
}

export function markCallsSeen(userGuid: string) {
  if (!userGuid) return;
  const key = storageKey(userGuid);
  const now = new Date().toISOString();
  useSeenStore.setState((state) => ({ entries: { ...state.entries, [key]: now } }));
  void AppAsyncStorage.setString(key, now).catch(() => undefined);
}

/** 还没读出来时是 null；从没看过是空串。 */
export const useCallsSeen = (userGuid: string): string | null => useSeenStore((state) => state.entries[storageKey(userGuid)] ?? null);
