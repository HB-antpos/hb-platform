// 聊天页一行一行怎么排：隔久了插时间，同一个人连着发的只在第一条显示头像和名字，已读人数只挂在连续几条的最后一条，
// 连着的打卡卡片排成一组。
import { isSameUser, visiblePending } from "./messages";
import type { ChatMessage, PendingMessage } from "./types";

export type RoomRow =
  | { type: "time"; key: string; at: string }
  /** 系统消息和已撤回的消息，居中一行灰字。 */
  | { type: "notice"; key: string; message: ChatMessage }
  /** joined：上一行也是打卡卡片。 */
  | { type: "punch"; key: string; message: ChatMessage; joined: boolean }
  | { type: "message"; key: string; message: ChatMessage; mine: boolean; showSender: boolean; showReadCount: boolean }
  | { type: "pending"; key: string; pending: PendingMessage; showSender: boolean };

const TIME_GAP_MS = 5 * 60_000;

/** 从旧到新。pending 总在最后：它们还没有序号。 */
export function buildRoomRows(
  messages: readonly ChatMessage[],
  pending: readonly PendingMessage[],
  myGuid: string,
): RoomRow[] {
  const rows: RoomRow[] = [];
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
    // 自己发的用客户端编号做键：从「发送中」变成正式消息时还是同一行，不会闪。
    const key = message.clientMessageId ?? message.id;
    if (message.kind === "punch") {
      // 卡片上自己带着时间，连着的中间不再插；隔天的要插，不然分不清是哪天打的。
      const at = Date.parse(message.createdAt);
      const joined = rows[rows.length - 1]?.type === "punch" && new Date(at).toDateString() === new Date(previousAt).toDateString();
      if (joined) previousAt = at;
      else pushTime(key, message.createdAt);
      rows.push({ type: "punch", key, message, joined });
      previousSender = null;
      continue;
    }
    pushTime(key, message.createdAt);
    if (message.kind === "system" || message.recalledAt) {
      rows.push({ type: "notice", key, message });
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

/** 某条消息排在第几行（跳到置顶的消息用）；这一段里没有返回 -1。「发送中」的还没有序号，不算。 */
export function findRowIndex(rows: readonly RoomRow[], seq: number): number {
  return rows.findIndex((row) => row.type !== "time" && row.type !== "pending" && row.message.seq === seq);
}
