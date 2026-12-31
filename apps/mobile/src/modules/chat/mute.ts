// 按人禁言：选多久、禁言中怎么写、到点什么时候重取、成员和消息上各有哪些操作。纯计算。
// 能不能禁言、能不能解除都由服务端算好给过来（canMute、mute.canLift），这里不自己按角色判断。
import { describeFutureTime, describeRoomTime, type ChatTranslate } from "./display";
import { isSameUser } from "./messages";
import { canPinMessage, isPinned } from "./pins";
import type { TranslationTarget } from "./translation";
import type { ChatMessage, ConversationDetail, ConversationMember, MemberMute, MuteDuration, MyMute } from "./types";

/** 四档时长，顺序就是弹层里从上到下的顺序。 */
export const MUTE_DURATIONS: readonly { value: MuteDuration; labelKey: string }[] = [
  { value: "10m", labelKey: "mute.durations.m10" },
  { value: "1h", labelKey: "mute.durations.h1" },
  { value: "24h", labelKey: "mute.durations.h24" },
  { value: "forever", labelKey: "mute.durations.forever" },
];

export const DEFAULT_MUTE_DURATION: MuteDuration = "1h";

/** 主按钮跟着选的时长变：「禁言 1 小时」；「直到我解除」那一档单独一句。 */
export function describeMuteConfirm(t: ChatTranslate, duration: MuteDuration): string {
  if (duration === "forever") return t("mute.confirmForever");
  const option = MUTE_DURATIONS.find((item) => item.value === duration);
  return t("mute.confirm", { duration: option ? t(option.labelKey) : "" });
}

/**
 * 现在还算不算禁言中。服务端只在取群信息那一刻算一次，别人的禁言到点不会通知，
 * 所以显示前按手机时间再看一眼，免得成员页一直挂着已经过了点的「到 10:45」。
 */
export function isMuteActive(mute: MyMute | null | undefined, now: Date): boolean {
  if (!mute) return false;
  return mute.until === null || !(Date.parse(mute.until) <= now.getTime());
}

/** 成员行名字下面：「到 10:45」，没有期限的写「直到解除」。 */
export const describeMuteUntil = (t: ChatTranslate, mute: MyMute, now: Date) =>
  mute.until ? t("mute.until", { time: describeFutureTime(t, mute.until, now) }) : t("mute.untilLifted");

/** 操作弹层的副标题：「禁言中 · 10:45 解除 · Grace 今天 09:45 设置」。 */
export function describeMuteStatus(t: ChatTranslate, mute: MemberMute, now: Date): string {
  const status = mute.until ? t("mute.status", { time: describeFutureTime(t, mute.until, now) }) : t("mute.statusForever");
  const time = mute.at ? describeRoomTime(t, mute.at, now) : "";
  if (!time) return status;
  return `${status} · ${t("mute.setBy", { name: mute.by?.displayName || t("unknownPerson"), time })}`;
}

/**
 * 自己被禁言时底部那行字。
 * intercom：对讲面板上用，对讲也不能说时要写明白；输入栏上只说禁言。
 */
export function describeMyMute(t: ChatTranslate, mute: MyMute, now: Date, place: "composer" | "intercom"): string {
  const time = mute.until ? describeFutureTime(t, mute.until, now) : null;
  if (place === "intercom" && mute.intercom) return time ? t("mute.mineIntercomUntil", { time }) : t("mute.mineIntercom");
  return time ? t("mute.mineUntil", { time }) : t("mute.mine");
}

/** 到点以后多等 1 秒再取，免得服务端的钟慢一点、取回来还是禁言中。 */
const REFRESH_GRACE_MS = 1_000;
/** 到点了取回来还是禁言中（手机的钟比服务端快），隔这么久再取。 */
const REFRESH_RETRY_MS = 15_000;
/** 定时器一次最多等这么久，到了再重新算；直接等几天的定时器在手机上不可靠。 */
const REFRESH_MAX_WAIT_MS = 6 * 3_600_000;

/**
 * 自己的禁言到点不会有通知，要自己到点重取群信息。返回过多久取一次；没有期限（直到解除）时返回 null，
 * 那种只能等别人解除，服务端会发「群有变化」。
 */
export function muteRefreshDelay(until: string | null | undefined, now: number): number | null {
  if (!until) return null;
  const at = Date.parse(until);
  if (Number.isNaN(at)) return null;
  const wait = at + REFRESH_GRACE_MS - now;
  return wait > 0 ? Math.min(wait, REFRESH_MAX_WAIT_MS) : REFRESH_RETRY_MS;
}

export type MemberAction = "mute" | "unmute" | "changeMute" | "remove";

/**
 * 成员页点「⋯」出来的操作。没禁言：禁言、移出；已禁言：解除、改时长、移出。
 * 总部禁的人店长解除不了（canLift 为假），那两项不给。一项都没有时这一行不显示「⋯」。
 */
export function listMemberActions(member: ConversationMember, now: Date): MemberAction[] {
  const actions: MemberAction[] = [];
  if (isMuteActive(member.mute, now)) {
    if (member.mute?.canLift) actions.push("unmute", "changeMute");
  } else if (member.canMute) {
    actions.push("mute");
  }
  if (member.canRemove) actions.push("remove");
  return actions;
}

export type MessageAction =
  | "reply"
  | "mention"
  | "copy"
  | "translateToZh"
  | "translateToEn"
  | "copyTranslation"
  | "hideTranslation"
  | "pin"
  | "unpin"
  | "mute"
  | "recall";

/** 自己的消息 30 分钟内能撤回，和服务端 MessageService.RecallWindow 一致；最终由服务端判断。 */
export const RECALL_WINDOW_MS = 30 * 60_000;

/**
 * 长按一条消息出来的菜单，顺序就是显示的顺序。群信息还没取回来时只给不需要权限的（复制）。
 * - 置顶 / 取消置顶：能置顶的人，文字、图片、文件、商品、订货单；语音、群提示、打卡卡片不给。
 * - 禁言某某：成员列表里这个人能被我禁言、现在也没在禁言中。
 * - 翻译：translation 是这条能翻成哪种；shown 是译文正显示着，换成复制译文和收起。没开放翻译时不传。
 * - 私聊里没有 @；置顶、禁言、撤回对方的消息，服务端都不给权限，自然不出现。
 */
export function listMessageActions(
  message: ChatMessage,
  detail: Pick<ConversationDetail, "conversation" | "permissions" | "members" | "pins"> | undefined,
  myGuid: string,
  now: Date,
  translation: TranslationTarget | "shown" | null = null,
): MessageAction[] {
  const actions: MessageAction[] = [];
  const author = message.sender;
  const mine = isSameUser(author?.userGuid, myGuid);
  if (detail?.permissions.canSend) {
    actions.push("reply");
    if (author && !mine && detail.conversation.kind !== "direct") actions.push("mention");
  }
  if (message.kind === "text") actions.push("copy");
  if (translation === "shown") actions.push("copyTranslation", "hideTranslation");
  else if (translation) actions.push(translation === "zh" ? "translateToZh" : "translateToEn");
  if (detail?.permissions.canPin && canPinMessage(message)) actions.push(isPinned(detail.pins, message.seq) ? "unpin" : "pin");
  const member = author && !mine ? detail?.members.find((item) => isSameUser(item.userGuid, author.userGuid)) : undefined;
  if (member?.canMute && !isMuteActive(member.mute, now)) actions.push("mute");
  const inWindow = now.getTime() - Date.parse(message.createdAt) < RECALL_WINDOW_MS;
  if (detail?.permissions.canManage || (mine && inWindow)) actions.push("recall");
  return actions;
}
