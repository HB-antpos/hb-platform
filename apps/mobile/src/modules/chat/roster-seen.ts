// 排班上次看到的样子，用来判断「有没有我没看过的变化」。只记在本机，换手机会再提示一次。
// 存的是每个班的短摘要（见 roster.ts 的 SeenWeek），读不出谁几点上班；每个门店群一条，过去的周跟着丢。
import { create } from "zustand";
import { AppAsyncStorage } from "@/shared/storage/async-storage";
import type { SeenRoster } from "./roster";

const storageKey = (userGuid: string, conversationId: string) => `chat.rosterSeen.${userGuid.toLowerCase()}.${conversationId}`;

const useSeenStore = create<{ entries: Record<string, SeenRoster> }>(() => ({ entries: {} }));

/** 存下来的东西按不可信处理：形状不对的整周丢掉，等于那一周没看过。 */
export function parseSeenRoster(stored: string | null): SeenRoster {
  let raw: unknown;
  try {
    raw = stored ? JSON.parse(stored) : null;
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const seen: SeenRoster = {};
  for (const [weekStart, value] of Object.entries(raw as Record<string, unknown>)) {
    const week = value as { version?: unknown; published?: unknown; days?: unknown } | null;
    if (!week || typeof week.version !== "number" || typeof week.published !== "boolean" || !week.days || typeof week.days !== "object") continue;
    const days = Object.entries(week.days as Record<string, unknown>).filter(
      (entry): entry is [string, string[]] => Array.isArray(entry[1]) && entry[1].every((mark) => typeof mark === "string"),
    );
    seen[weekStart] = { version: week.version, published: week.published, days: Object.fromEntries(days) };
  }
  return seen;
}

export async function loadRosterSeen(userGuid: string, conversationId: string) {
  const key = storageKey(userGuid, conversationId);
  if (!userGuid || key in useSeenStore.getState().entries) return;
  const stored = await AppAsyncStorage.getString(key).catch(() => null);
  // 读盘期间已经点开看过的话，以刚看过的为准。
  useSeenStore.setState((state) => (key in state.entries ? state : { entries: { ...state.entries, [key]: parseSeenRoster(stored) } }));
}

export function markRosterSeen(userGuid: string, conversationId: string, seen: SeenRoster) {
  if (!userGuid) return;
  const key = storageKey(userGuid, conversationId);
  useSeenStore.setState((state) => ({ entries: { ...state.entries, [key]: seen } }));
  void AppAsyncStorage.setString(key, JSON.stringify(seen)).catch(() => undefined);
}

// ---- 排班卡片是不是自己收起来了。也只记在本机，每个门店群一条。
// 存的是收起那一刻排班的版本（roster-card.ts 的 rosterStampOf）：之后排班有了没看过的变化，卡片自动展开一次；再收起就记新的版本。

const foldKey = (userGuid: string, conversationId: string) => `chat.rosterFold.${userGuid.toLowerCase()}.${conversationId}`;

/** 值是收起时的版本；null 是展开着。键不在里面 = 还没读出来。 */
const useFoldStore = create<{ entries: Record<string, string | null> }>(() => ({ entries: {} }));

export async function loadRosterFold(userGuid: string, conversationId: string) {
  const key = foldKey(userGuid, conversationId);
  if (!userGuid || key in useFoldStore.getState().entries) return;
  const stored = await AppAsyncStorage.getString(key).catch(() => null);
  // 读盘期间已经点过收起、展开的话，以刚点的为准。
  useFoldStore.setState((state) => (key in state.entries ? state : { entries: { ...state.entries, [key]: stored || null } }));
}

/** stamp：收起时排班的版本；null 是展开。 */
export function setRosterFold(userGuid: string, conversationId: string, stamp: string | null) {
  if (!userGuid) return;
  const key = foldKey(userGuid, conversationId);
  useFoldStore.setState((state) => ({ entries: { ...state.entries, [key]: stamp } }));
  void AppAsyncStorage.setString(key, stamp ?? "").catch(() => undefined);
}

/** 还没读出来时是 undefined：先按收起的画（就是原来那一行），读出来是展开的再展开，免得大卡片闪一下又收回去。 */
export const useRosterFold = (userGuid: string, conversationId: string): string | null | undefined =>
  useFoldStore((state) => state.entries[foldKey(userGuid, conversationId)]);

/** 记录还没读出来时是 null：先当作都看过，免得「排班有更新」闪一下。 */
export const useRosterSeen = (userGuid: string, conversationId: string): SeenRoster | null =>
  useSeenStore((state) => state.entries[storageKey(userGuid, conversationId)] ?? null);
