// 让手机上存的聊天记录跟上服务器：连上以后先问离开期间撤回了哪些，再慢慢补齐 6 个月。
// 一次只发一个请求，正在看的聊天有请求时先让它。断开、切到后台、换账号就停，下次连上从缺的地方接着补。
import type { ChatApi } from "./api";
import { sortConversations } from "./conversations";
import { ChatError, isRejected } from "./errors";
import type { LocalHistory } from "./local-history";
import type { ConversationSummary, MessageChanges } from "./types";

/** 先保证前几个会话点进去就有，再往深处补。 */
const FIRST_ROOMS = 10;
/** 服务端一页最多 100 条，正好两段。 */
const FILL_PAGE_SIZE = 100;
const PAUSE_MS = 1_000;

export interface HistorySyncDeps {
  history: Pick<LocalHistory, "prepare" | "applyChanges" | "nextGap" | "writer" | "wipe">;
  api: Pick<ChatApi, "messageChanges" | "messages">;
  loadConversations: () => Promise<readonly ConversationSummary[]>;
  /** 内存里已经显示着的那几页也要跟着改。 */
  onRecalled: (changes: MessageChanges["conversations"]) => void;
  /** 用户正在等别的聊天请求。 */
  isBusy: () => boolean;
  wait: (ms: number) => Promise<void>;
}

/** 返回停止的函数。 */
export function startHistorySync({ history, api, loadConversations, onRecalled, isBusy, wait }: HistorySyncDeps): () => void {
  const aborter = new AbortController();
  const { signal } = aborter;

  const catchUp = async (): Promise<boolean> => {
    const prepared = await history.prepare();
    if (!prepared || signal.aborted) return false;
    let changes: MessageChanges;
    try {
      changes = await api.messageChanges(prepared.since, signal);
    } catch (error) {
      // 404：群聊服务是旧版，不知道撤回了哪些，就不能存。403：账号停用了，或者没有群聊权限了。
      if (error instanceof ChatError && (error.status === 404 || error.status === 403) && !signal.aborted) await history.wipe();
      return false;
    }
    if (signal.aborted) return false;
    onRecalled(changes.conversations);
    await history.applyChanges(changes);
    return true;
  };

  /** 补一页。返回补的是哪条之前的；已经补全、或者这个会话取不了时返回空。 */
  const fillOnce = async ({ id, lastSeq }: ConversationSummary): Promise<number | null> => {
    const beforeSeq = await history.nextGap(id, lastSeq);
    if (beforeSeq === null) return null;
    do await wait(PAUSE_MS);
    while (!signal.aborted && isBusy());
    if (signal.aborted) return null;
    const writer = history.writer(id);
    try {
      await writer.fill(beforeSeq, await api.messages(id, { beforeSeq, limit: FILL_PAGE_SIZE }, signal));
    } catch (error) {
      // 刚被移出群这类：跳过它，补别的。连不上的话整个停下，下次连上再来。
      if (isRejected(error)) return null;
      throw error;
    }
    return beforeSeq;
  };

  const run = async () => {
    if (!(await catchUp())) return;
    const rooms = sortConversations(await loadConversations()).filter((conversation) => conversation.isMember);
    for (const room of rooms.slice(0, FIRST_ROOMS)) if (!signal.aborted) await fillOnce(room);
    for (const room of rooms) {
      let previous: number | null = null;
      while (!signal.aborted) {
        const filled = await fillOnce(room);
        // 补过的地方还说缺：存不进去（比如服务器上就少这条），不能一直要。
        if (filled === null || filled === previous) break;
        previous = filled;
      }
    }
  };
  // 补不上不提示：聊天照常从服务器取。
  void run().catch(() => undefined);
  return () => aborter.abort();
}
