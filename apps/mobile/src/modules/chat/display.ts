// 把消息、时间变成界面上的文字。文案都走多语言，这里只挑用哪一条。
import { isSameUser } from "./messages";
import { describePunchLine } from "./punch";
import { describeRosterRange } from "./roster";
import type { ChatMessage, ChatPerson, ChatReply, ConversationSummary, MessageKind } from "./types";

export type ChatTranslate = (key: string, options?: Record<string, unknown>) => string;

const pad2 = (value: number) => String(value).padStart(2, "0");
const clock = (date: Date) => `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;

/** 今天返回 null，其余返回「昨天」「周一」「12-03」「2025-12-03」。按手机时区。 */
function describeDay(t: ChatTranslate, date: Date, now: Date): string | null {
  const dayStart = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((dayStart(now) - dayStart(date)) / 86_400_000);
  // 手机时间比服务器慢一点时会算出「未来」，按今天显示。
  if (days <= 0) return null;
  if (days === 1) return t("time.yesterday");
  if (days < 7) return t(`time.weekdays.${date.getDay()}`);
  const monthDay = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  return date.getFullYear() === now.getFullYear() ? monthDay : `${date.getFullYear()}-${monthDay}`;
}

/** 列表右上角：今天只写几点，其余只写哪天。 */
export function describeListTime(t: ChatTranslate, iso: string, now: Date): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : describeDay(t, date, now) ?? clock(date);
}

/** 聊天页中间的时间：哪天 + 几点。 */
export function describeRoomTime(t: ChatTranslate, iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${describeDay(t, date, now) ?? t("time.today")} ${clock(date)}`;
}

/**
 * 还没到的时间（禁言几点解除）：当天只写几点，第二天写「明天 10:45」，再远的带日期。
 * 已经过了的按聊天页的写法带上哪天，免得把昨天的点数当成今天的。
 */
export function describeFutureTime(t: ChatTranslate, iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const dayStart = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((dayStart(date) - dayStart(now)) / 86_400_000);
  if (days === 0) return clock(date);
  if (days < 0) return describeRoomTime(t, iso, now);
  if (days === 1) return `${t("time.tomorrow")} ${clock(date)}`;
  const monthDay = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  return `${date.getFullYear() === now.getFullYear() ? monthDay : `${date.getFullYear()}-${monthDay}`} ${clock(date)}`;
}

/** 群名。公司公告群是服务端自动建的，名字固定是中文、也不能改，按界面语言显示；其余群名是人起的，原样显示。私聊是对方的姓名。 */
export const titleOf = (t: ChatTranslate, conversation: Pick<ConversationSummary, "kind" | "name">) =>
  conversation.kind === "announcement"
    ? t("room.kinds.announcement")
    : conversation.name || (conversation.kind === "direct" ? t("unknownPerson") : "");

/** 服务端按中文群名搜，英文界面搜不到公司公告群，由本机按看到的名字补上。 */
export const isAnnouncementMatch = (t: ChatTranslate, conversation: Pick<ConversationSummary, "kind" | "name">, keyword: string) =>
  conversation.kind === "announcement" && titleOf(t, conversation).toLowerCase().includes(keyword.toLowerCase());

/** selfKey：「你」在句首用 me，在句中用 meInline（英文大小写不同）。 */
const nameOf = (t: ChatTranslate, person: ChatPerson | null | undefined, myGuid: string, selfKey = "me") =>
  isSameUser(person?.userGuid, myGuid) ? t(selfKey) : person?.displayName || t("unknownPerson");

/** 文案里给英文名字两边留了空格；换成「你」以后前后都是汉字，去掉空格：「你撤回了一条消息」。 */
const tightenSelf = (t: ChatTranslate, text: string) =>
  text
    .replace(new RegExp(`(${t("me")}) (?=[\\u3400-\\u9fff])`, "g"), "$1")
    .replace(new RegExp(`([\\u3400-\\u9fff]) (?=${t("me")})`, "g"), "$1");

/** 非文字消息在列表和引用里显示成「[图片]」这样的短标签；商品和文件带上名称。 */
function describeContent(t: ChatTranslate, kind: MessageKind, text: string | null): string {
  if (kind === "text") return (text ?? "").replace(/\s+/g, " ").trim();
  const label = t(`kinds.${kind}`);
  return (kind === "product" || kind === "file") && text ? `${label} ${text}` : label;
}

const payloadText = (message: ChatMessage, field: string) => {
  const value = message.payload?.[field];
  return typeof value === "string" ? value : null;
};

const SYSTEM_EVENT_KEYS: Record<string, string> = {
  created: "system.created",
  members_added: "system.membersAdded",
  member_removed: "system.memberRemoved",
  member_left: "system.memberLeft",
  renamed: "system.renamed",
  muted_all_on: "system.mutedAllOn",
  muted_all_off: "system.mutedAllOff",
  notice_updated: "system.noticeUpdated",
  notice_cleared: "system.noticeCleared",
  message_pinned: "system.messagePinned",
  roster_published: "system.rosterPublished",
  roster_updated: "system.rosterUpdated",
};

/** 「某某置顶了一条消息」这行提示指的是哪条消息；不是这种提示、或者没带序号时返回 null。 */
export function pinnedSeqOf(message: ChatMessage): number | null {
  if (message.kind !== "system" || payloadText(message, "event") !== "message_pinned") return null;
  const seq = message.payload?.seq;
  return typeof seq === "number" && Number.isInteger(seq) && seq > 0 ? seq : null;
}

/** 「Mia 发布了排班 12/14–12/20」这行提示说的是哪一周（周一的日期）；不是排班提示、或者没带日期时返回 null。 */
export function rosterWeekOf(message: ChatMessage): string | null {
  if (message.kind !== "system") return null;
  const event = payloadText(message, "event");
  if (event !== "roster_published" && event !== "roster_updated") return null;
  const weekStart = payloadText(message, "weekStart") ?? "";
  return /^\d{4}-\d{2}-\d{2}$/.test(weekStart) ? weekStart : null;
}

/** 「Mia 把 Ava 拉进了群聊」。名字用当时记下的，改名或停用后仍然看得懂。 */
export function describeSystemMessage(t: ChatTranslate, message: ChatMessage, myGuid: string): string {
  const key = SYSTEM_EVENT_KEYS[payloadText(message, "event") ?? ""];
  if (!key) return t("system.unknown");
  const targets = Array.isArray(message.payload?.targets) ? (message.payload.targets as ChatPerson[]) : [];
  const rosterWeek = rosterWeekOf(message);
  return tightenSelf(
    t,
    t(key, {
      actor: nameOf(t, message.payload?.actor as ChatPerson | undefined, myGuid),
      targets: targets.map((person) => nameOf(t, person, myGuid, "meInline")).join(t("listSeparator")),
      name: payloadText(message, "name") ?? "",
      // 只有排班提示用得上。
      range: rosterWeek ? describeRosterRange(t, rosterWeek) : "",
    }).trimEnd(),
  );
}

export function describeRecalled(t: ChatTranslate, message: ChatMessage, myGuid: string): string {
  const by = nameOf(t, message.recalledBy ?? message.sender, myGuid);
  const recalledOwn = !message.recalledBy || isSameUser(message.recalledBy.userGuid, message.sender?.userGuid);
  return tightenSelf(
    t,
    recalledOwn
      ? t("recalled.own", { name: by })
      : t("recalled.byManager", { name: by, sender: nameOf(t, message.sender, myGuid, "meInline") }),
  );
}

/** 消息正文。图片、语音另有气泡，这里给读屏和复制用；商品、订货单卡片的正式样式在后面的版本做。 */
export const describeBody = (t: ChatTranslate, message: ChatMessage) =>
  message.kind === "text" ? message.body ?? "" : describeContent(t, message.kind, payloadText(message, "name"));

/** 列表第二行。inDirect：私聊里对方说的不重复写他的名字，自己说的仍写「你：」。 */
export function describeLastMessage(t: ChatTranslate, message: ChatMessage | null, myGuid: string, inDirect = false): string {
  if (!message) return "";
  if (message.kind === "system") return describeSystemMessage(t, message, myGuid);
  if (message.kind === "punch") return describePunchLine(t, message);
  if (message.recalledAt) return describeRecalled(t, message, myGuid);
  const text = describeContent(t, message.kind, message.kind === "text" ? message.body : payloadText(message, "name"));
  if (inDirect && !isSameUser(message.sender?.userGuid, myGuid)) return text;
  return t("senderAndText", { name: nameOf(t, message.sender, myGuid), text });
}

export function describeReply(t: ChatTranslate, reply: ChatReply, myGuid: string): string {
  if (reply.recalled) return t("recalled.quoted");
  return t("senderAndText", { name: nameOf(t, reply.sender, myGuid), text: describeContent(t, reply.kind, reply.text) });
}

/** 头像上的一个字：英文取首字母大写，中文取第一个字。 */
export const initialOf = (name: string) => Array.from(name.trim())[0]?.toUpperCase() ?? "?";
