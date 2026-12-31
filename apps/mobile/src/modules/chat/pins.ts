// 置顶消息：聊天页顶上那一条显示什么、一共几条、哪些消息能置顶。纯计算。
import { describeLastMessage, describeRoomTime, type ChatTranslate } from "./display";
import type { ChatMessage, ConversationDetail, MessageKind, PinnedMessage } from "./types";

/** 能置顶的消息类型，和服务端一致。语音在横条上看不出内容，群提示、打卡卡片也不行。 */
const PINNABLE_KINDS: ReadonlySet<MessageKind> = new Set(["text", "image", "file", "product", "order"]);

export const canPinMessage = (message: ChatMessage) => PINNABLE_KINDS.has(message.kind) && !message.recalledAt;

export const isPinned = (pins: readonly PinnedMessage[], seq: number) => pins.some((pin) => pin.message.seq === seq);

/** 本机先看一眼满没满，省一次请求；最终由服务端判断（CHAT_PIN_LIMIT）。 */
export const isPinFull = (detail: Pick<ConversationDetail, "pins" | "pinLimit">) => detail.pins.length >= detail.pinLimit;

/** 把一条消息从置顶里去掉（它被撤回了）。本来就不在置顶里时原样返回，不触发重画。 */
export function removePin(detail: ConversationDetail, seq: number): ConversationDetail {
  return isPinned(detail.pins, seq) ? { ...detail, pins: detail.pins.filter((pin) => pin.message.seq !== seq) } : detail;
}

/** 一条置顶的摘要：「Mia：周五 18:00 全店盘点」。图片写「[图片]」，商品、文件带名称。 */
export const describePin = (t: ChatTranslate, pin: PinnedMessage, myGuid: string) => describeLastMessage(t, pin.message, myGuid);

/** 列表里每条下面那行：「Mia 置顶 · 今天 09:20」。 */
export function describePinnedBy(t: ChatTranslate, pin: PinnedMessage, now: Date): string {
  const name = pin.pinnedBy?.displayName || t("unknownPerson");
  const time = describeRoomTime(t, pin.pinnedAt, now);
  return time ? t("pins.pinnedBy", { name, time }) : name;
}

export type PinBar =
  /** 显示最新置顶的那条消息，点一下跳到它。 */
  | { kind: "pin"; text: string; seq: number; total: number }
  /** 没有置顶消息、只有群公告。 */
  | { kind: "notice"; text: string; total: number };

/**
 * 聊天页顶上那一条。群公告和置顶消息合在一起算条数：有置顶消息就显示最新置顶的那条，
 * 没有才显示群公告；都没有不显示。total 大于 1 时右边写「共 N 条」，点开看全部。
 */
export function describePinBar(
  t: ChatTranslate,
  detail: Pick<ConversationDetail, "notice" | "pins"> | undefined,
  myGuid: string,
): PinBar | null {
  if (!detail) return null;
  const total = detail.pins.length + (detail.notice ? 1 : 0);
  const latest = detail.pins[0];
  if (latest) return { kind: "pin", text: describePin(t, latest, myGuid), seq: latest.message.seq, total };
  return detail.notice ? { kind: "notice", text: t("room.noticeInline", { text: detail.notice.replace(/\s+/g, " ") }), total } : null;
}

/** 列表弹层的副标题：「群公告 1 条，置顶消息 2 条（最多 5 条）」。 */
export function describePinSummary(t: ChatTranslate, detail: Pick<ConversationDetail, "notice" | "pins" | "pinLimit">): string {
  const counts = { count: detail.pins.length, limit: detail.pinLimit };
  return t(detail.notice ? "pins.summaryWithNotice" : "pins.summary", counts);
}
