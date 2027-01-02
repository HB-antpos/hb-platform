// 聊天页一行一行怎么排：隔久了插时间，同一个人连着发的只在第一条显示头像和名字，已读人数只挂在连续几条的最后一条，
// 连着的打卡卡片排成一组，同一个人同一天的只留最新一张；同一周的排班提示只有最新一条画成卡片。
import { rosterWeekOf } from "./display";
import { isSameUser, lastSeqOf, visiblePending } from "./messages";
import { isWithdrawnPunch, punchDayKey } from "./punch-day";
import { rosterCardOf, showsRosterCard } from "./roster-card";
import type { ChatMessage, PendingMessage } from "./types";

export type RoomRow =
  | { type: "time"; key: string; at: string }
  /** 系统消息和已撤回的消息，居中一行灰字。superseded：排班提示，同一周后面又出了新的，这一行后面写「已更新」。 */
  | { type: "notice"; key: string; message: ChatMessage; superseded: boolean }
  /** 排班发布、更新的卡片：同一周里最新的那一条。 */
  | { type: "roster"; key: string; message: ChatMessage }
  /** joined：上一行也是打卡卡片。partial：后面还有没加载的消息，这张不一定是当天最新的。 */
  | { type: "punch"; key: string; message: ChatMessage; joined: boolean; partial: boolean }
  | { type: "message"; key: string; message: ChatMessage; mine: boolean; showSender: boolean; showReadCount: boolean }
  | { type: "pending"; key: string; pending: PendingMessage; showSender: boolean };

const TIME_GAP_MS = 5 * 60_000;

/** 从旧到新。pending 总在最后：它们还没有序号。partial：这一段后面还有没加载的消息（从置顶跳到了以前）。 */
export function buildRoomRows(
  messages: readonly ChatMessage[],
  pending: readonly PendingMessage[],
  myGuid: string,
  partial = false,
): RoomRow[] {
  const rows: RoomRow[] = [];
  // 每张卡最新的那条是哪条。每条都带着当天的全部打卡，前面的收起来不会少内容。
  const latestPunch = new Map<string, number>();
  for (const message of messages) {
    const day = punchDayKey(message);
    if (day) latestPunch.set(day, message.seq);
  }
  // 同一周的排班提示最新的是哪条：只有它画成卡片，前面的收成一行灰字，免得同一周的卡片摞好几张。
  const latestRoster = new Map<string, number>();
  for (const message of messages) {
    const week = rosterWeekOf(message);
    if (week) latestRoster.set(week, message.seq);
  }
  let previousAt = Number.NEGATIVE_INFINITY;
  /** 上一条气泡是谁发的；中间隔了时间或系统消息就清空。 */
  let previousSender: string | null = null;

  const pushTime = (key: string, at: string) => {
    const time = Date.parse(at);
    if (time - previousAt > TIME_GAP_MS) {
      rows.push({ type: "time", key: `time-${key}`, at });
      previousSender = null;
    }
    previousAt = time;
  };

  for (const message of messages) {
    const day = punchDayKey(message);
    // 收起来的当作不存在：不占行，也不影响时间和头像怎么分段。
    if (day && (latestPunch.get(day) !== message.seq || isWithdrawnPunch(message))) continue;
    // 自己发的用客户端编号做键：从「发送中」变成正式消息时还是同一行，不会闪。
    const key = message.clientMessageId ?? message.id;
    if (message.kind === "punch") {
      // 卡片上自己带着时间，连着的中间不再插；隔天的要插，不然分不清是哪天打的。
      const at = Date.parse(message.createdAt);
      const joined = rows[rows.length - 1]?.type === "punch" && new Date(at).toDateString() === new Date(previousAt).toDateString();
      if (joined) previousAt = at;
      else pushTime(key, message.createdAt);
      rows.push({ type: "punch", key, message, joined, partial });
      previousSender = null;
      continue;
    }
    pushTime(key, message.createdAt);
    if (message.kind === "system" || message.recalledAt) {
      const week = rosterWeekOf(message);
      const latest = week === null || latestRoster.get(week) === message.seq;
      if (week !== null && latest && showsRosterCard(rosterCardOf(message))) rows.push({ type: "roster", key, message });
      else rows.push({ type: "notice", key, message, superseded: !latest });
      previousSender = null;
      continue;
    }
    const sender = message.sender?.userGuid.toLowerCase() ?? "";
    const mine = isSameUser(sender, myGuid);
    const previous = rows[rows.length - 1];
    const showSender = sender !== previousSender;
    if (mine && !showSender && previous?.type === "message") previous.showReadCount = false;
    rows.push({ type: "message", key, message, mine, showSender, showReadCount: mine });
    previousSender = sender;
  }

  for (const item of visiblePending(pending, messages)) {
    pushTime(item.clientMessageId, item.createdAt);
    const showSender = !isSameUser(previousSender, myGuid);
    rows.push({ type: "pending", key: item.clientMessageId, pending: item, showSender });
    previousSender = myGuid.toLowerCase();
  }
  return rows;
}

/** 上次排好时加载到哪、有几行。 */
export interface LoadedRows { firstSeq: number; lastSeq: number; count: number }

export const loadedRowsOf = (messages: readonly ChatMessage[], rows: readonly RoomRow[]): LoadedRows =>
  ({ firstSeq: messages[0]?.seq ?? 0, lastSeq: lastSeqOf(messages), count: rows.length });

/**
 * 刚加载的一页全是被收起来的打卡，一行都没多出来：列表高度没变，不会再叫我们加载，要自己接着往那一头翻。
 */
export function stalledSide(before: LoadedRows | null, after: LoadedRows): "older" | "newer" | null {
  if (!before || before.firstSeq === 0 || after.count > before.count) return null;
  if (after.firstSeq < before.firstSeq) return "older";
  return after.lastSeq > before.lastSeq ? "newer" : null;
}

/** 某条消息排在第几行（跳到置顶的消息用）；这一段里没有返回 -1。「发送中」的还没有序号，不算。 */
export function findRowIndex(rows: readonly RoomRow[], seq: number): number {
  return rows.findIndex((row) => row.type !== "time" && row.type !== "pending" && row.message.seq === seq);
}
