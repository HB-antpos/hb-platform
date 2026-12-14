// 哪些语音听过了：没听过的带红点。只记在本机，换手机会重新出现红点。只存消息编号，不存内容。
import { create } from "zustand";
import { AppAsyncStorage } from "@/shared/storage/async-storage";

/** 语音只保留 90 天，记最近这么多条足够。 */
const MAX_REMEMBERED = 1000;
const storageKey = (userGuid: string) => `chat.heardVoices.${userGuid.toLowerCase()}`;

const useHeardStore = create<{ userGuid: string | null; ids: ReadonlySet<string> }>(() => ({ userGuid: null, ids: new Set() }));

export async function loadHeardVoices(userGuid: string) {
  if (!userGuid || useHeardStore.getState().userGuid === userGuid) return;
  const stored = await AppAsyncStorage.getString(storageKey(userGuid)).catch(() => null);
  useHeardStore.setState({ userGuid, ids: new Set(stored ? stored.split(",") : []) });
}

export function markVoiceHeard(userGuid: string, messageId: string) {
  const { userGuid: loadedFor, ids } = useHeardStore.getState();
  if (loadedFor !== userGuid || ids.has(messageId)) return;
  const next = [...ids, messageId].slice(-MAX_REMEMBERED);
  useHeardStore.setState({ ids: new Set(next) });
  void AppAsyncStorage.setString(storageKey(userGuid), next.join(",")).catch(() => undefined);
}

/** 记录还没读出来时先当作听过，免得红点闪一下。 */
export const useIsVoiceHeard = (messageId: string) =>
  useHeardStore((state) => state.userGuid === null || state.ids.has(messageId));
