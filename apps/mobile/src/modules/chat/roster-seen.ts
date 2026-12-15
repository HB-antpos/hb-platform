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

/** 记录还没读出来时是 null：先当作都看过，免得「排班有更新」闪一下。 */
export const useRosterSeen = (userGuid: string, conversationId: string): SeenRoster | null =>
  useSeenStore((state) => state.entries[storageKey(userGuid, conversationId)] ?? null);
