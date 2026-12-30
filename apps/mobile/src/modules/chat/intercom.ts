// 对讲的类型、数据整理和纯判断。不引用 React Native，方便单测。
// 接口和事件对应 services/backend/BlazorApp.Chat/Intercom/IntercomDtos.cs。
import { isSameUser } from "./messages";
import type { ChatPerson, ConversationKind } from "./types";

/** 正在进行的一次说话。字段和原生层 handleTalk 要的一样。 */
export interface IntercomTalk {
  talkId: string;
  conversationId: string;
  speakerGuid: string;
  speakerName: string;
  /** 点名说的：自己说时只对某个人，听时只对我。别人之间的点名服务端不会告诉这台手机。 */
  directed: boolean;
  /** 点名说给谁的名字；对全店说时为空。 */
  recipientName: string;
}

/** 按住说话时只对谁说。没有就是对全店说。 */
export interface IntercomTarget {
  userGuid: string;
  displayName: string;
  /** true = 对方刚点名对我说过，自动停在「只回给他」，过 30 秒恢复全店；false = 自己在名单里选的。 */
  reply: boolean;
}

/** 我在的其它门店群（不是「现在这一家」）：有几个人开着对讲，我能不能在里面开。 */
export interface IntercomGroup {
  conversationId: string;
  storeName: string;
  onlineCount: number;
  /** 管理员（自己在的门店群）和店长（主分店的门店群）不用打卡也能开；开启时带上群编号。 */
  canOpen: boolean;
}

export interface IntercomState {
  /**
   * 有一家店的对讲现在归我用：在班的那家（有权限、有门店群），或者管理员 / 店长没打卡手动开着的那家。
   * 为 false 时看 reason，除 otherGroups 外各项为空。
   */
  available: boolean;
  reason: string | null;
  storeName: string;
  conversationId: string | null;
  /** 这个账号现在开着对讲，可能在另一台手机上（看 deviceId）。 */
  isOpen: boolean;
  sessionId: string | null;
  deviceId: string | null;
  /** 这张上班卡还没问过，弹一次「开启对讲」。 */
  shouldPrompt: boolean;
  onlineCount: number;
  talk: IntercomTalk | null;
  /** 这一家是没打卡手动开着的：不会因为下班关，开满 12 小时由服务端关。 */
  manual: boolean;
  /** 我在的其它门店群：能看谁开着对讲。旧的服务端没有这一项，是空的。 */
  otherGroups: IntercomGroup[];
}

export interface IntercomOpened {
  state: IntercomState;
  /** 对讲令牌，只返回这一次，直接交给原生层，不落到 JS 的任何存储里。 */
  sessionToken: string;
}

export interface IntercomMember extends ChatPerson {
  /** false = 在班但没开对讲。 */
  intercomOn: boolean;
  isSpeaking: boolean;
}

export interface IntercomChangedEvent {
  sessionId: string | null;
  reason: string | null;
}

export interface IntercomPresenceEvent {
  conversationId: string;
  onlineCount: number;
}

/** 界面上「谁正在说」。sinceMs 用本机收到的时刻，不用服务端时间：两边的钟可能差几秒。 */
export interface IntercomLiveTalk extends IntercomTalk {
  mine: boolean;
  sinceMs: number;
}

/** 一次最多说这么久，和服务端 TalkFloor 的上限一致；到点由服务端收回。 */
export const INTERCOM_MAX_TALK_MS = 30_000;
/** 被点名以后这么久之内默认只回给对方，和服务端 TalkFloor.ReplyWindow 一致（锁屏上的按钮由服务端判断）。 */
export const INTERCOM_REPLY_MS = 30_000;
/** 剩这么久时提醒一次。 */
export const INTERCOM_WARN_REMAINING_MS = 5_000;

type Raw = Record<string, unknown>;

const asRaw = (value: unknown): Raw | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null;
const asText = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** 编号是 GUID，大小写可能不一样。 */
export const isSameId = (left: string | null | undefined, right: string | null | undefined): boolean =>
  Boolean(left) && Boolean(right) && left!.toLowerCase() === right!.toLowerCase();

const UNAVAILABLE: IntercomState = {
  available: false,
  reason: null,
  storeName: "",
  conversationId: null,
  isOpen: false,
  sessionId: null,
  deviceId: null,
  shouldPrompt: false,
  onlineCount: 0,
  talk: null,
  manual: false,
  otherGroups: [],
};

const asCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;

function normalizeIntercomGroups(value: unknown): IntercomGroup[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const raw = asRaw(item);
    const conversationId = asText(raw?.conversationId);
    if (!conversationId) return [];
    return [{
      conversationId,
      storeName: asText(raw?.storeName) ?? "",
      onlineCount: asCount(raw?.onlineCount),
      canOpen: raw?.canOpen === true,
    }];
  });
}

export function normalizeIntercomTalk(value: unknown): IntercomTalk | null {
  const raw = asRaw(value);
  const speaker = asRaw(raw?.speaker);
  const talkId = asText(raw?.talkId);
  const conversationId = asText(raw?.conversationId);
  const speakerGuid = asText(speaker?.userGuid);
  if (!talkId || !conversationId || !speakerGuid) return null;
  const recipient = asRaw(raw?.recipient);
  return {
    talkId,
    conversationId,
    speakerGuid,
    speakerName: asText(speaker?.displayName) ?? "",
    directed: recipient !== null,
    recipientName: asText(recipient?.displayName) ?? "",
  };
}

export function normalizeIntercomState(value: unknown): IntercomState {
  const raw = asRaw(value);
  const conversationId = asText(raw?.conversationId);
  const otherGroups = normalizeIntercomGroups(raw?.otherGroups);
  if (raw?.available !== true || !conversationId) return { ...UNAVAILABLE, reason: asText(raw?.reason), otherGroups };
  const sessionId = asText(raw.sessionId);
  const isOpen = raw.isOpen === true && sessionId !== null;
  return {
    available: true,
    reason: null,
    storeName: asText(raw.storeName) ?? "",
    conversationId,
    isOpen,
    sessionId: isOpen ? sessionId : null,
    deviceId: isOpen ? asText(raw.deviceId) : null,
    shouldPrompt: raw.shouldPrompt === true,
    onlineCount: asCount(raw.onlineCount),
    talk: normalizeIntercomTalk(raw.talk),
    manual: isOpen && raw.manual === true,
    otherGroups,
  };
}

/** 没有令牌或没有会话编号的回答不能用：原生层起不来。 */
export function normalizeIntercomOpened(value: unknown): IntercomOpened | null {
  const raw = asRaw(value);
  const sessionToken = asText(raw?.sessionToken);
  const state = normalizeIntercomState(raw?.state);
  return sessionToken && state.isOpen ? { state, sessionToken } : null;
}

export function normalizeIntercomMembers(value: unknown): IntercomMember[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const raw = asRaw(item);
    const userGuid = asText(raw?.userGuid);
    if (!userGuid) return [];
    return [{
      userGuid,
      displayName: asText(raw?.displayName) ?? "",
      intercomOn: raw?.intercomOn === true,
      isSpeaking: raw?.isSpeaking === true,
    }];
  });
}

export function normalizeIntercomChanged(value: unknown): IntercomChangedEvent {
  const raw = asRaw(value);
  return { sessionId: asText(raw?.sessionId), reason: asText(raw?.reason) };
}

export function normalizeIntercomPresence(value: unknown): IntercomPresenceEvent | null {
  const raw = asRaw(value);
  const conversationId = asText(raw?.conversationId);
  const onlineCount = raw?.onlineCount;
  if (!conversationId || typeof onlineCount !== "number" || !Number.isFinite(onlineCount)) return null;
  return { conversationId, onlineCount: Math.max(0, Math.trunc(onlineCount)) };
}

export const normalizeIntercomTalkEnded = (value: unknown): string | null => asText(asRaw(value)?.talkId);

export const applyIntercomPresence = (state: IntercomState, event: IntercomPresenceEvent): IntercomState => {
  if (state.available && isSameId(state.conversationId, event.conversationId)) return { ...state, onlineCount: event.onlineCount };
  // 其它门店群的人数也跟着变：没打卡的管理员、店长看的就是这个。
  return state.otherGroups.some((group) => isSameId(group.conversationId, event.conversationId))
    ? {
      ...state,
      otherGroups: state.otherGroups.map((group) =>
        isSameId(group.conversationId, event.conversationId) ? { ...group, onlineCount: event.onlineCount } : group),
    }
    : state;
};

/** 这个群现在有几个人开着对讲；不是门店群、或者我看不到的，是 0。 */
export function intercomOnlineCountOf(state: IntercomState | undefined, conversationId: string): number {
  if (!state) return 0;
  if (state.available && isSameId(state.conversationId, conversationId)) return state.onlineCount;
  return state.otherGroups.find((group) => isSameId(group.conversationId, conversationId))?.onlineCount ?? 0;
}

/** 员工自己关掉以后的样子：同一张上班卡不再弹提示。在线人数等服务端的事件来改。 */
export const closedIntercomState = (state: IntercomState): IntercomState => ({
  ...state,
  isOpen: false,
  sessionId: null,
  deviceId: null,
  shouldPrompt: false,
  talk: null,
});

export const toLiveTalk = (talk: IntercomTalk, myGuid: string, nowMs: number): IntercomLiveTalk => ({
  ...talk,
  mine: isSameUser(talk.speakerGuid, myGuid),
  sinceMs: nowMs,
});

/** 一句话结束后说话对象停在谁身上：别人点名对我说的，默认只回给他；自己在名单里选了人的不动。 */
export const targetAfterTalk = (talk: IntercomLiveTalk, current: IntercomTarget | null): IntercomTarget | null =>
  talk.directed && !talk.mine && (!current || current.reply)
    ? { userGuid: talk.speakerGuid, displayName: talk.speakerName, reply: true }
    : current;

/** 对讲在这台手机上开着：服务端说开着，而且记的是这台手机。开在哪个群看 state.conversationId。 */
export const isIntercomOpenHere = (state: IntercomState | undefined, deviceId: string | null): boolean =>
  Boolean(state?.available && state.isOpen && isSameId(state.deviceId, deviceId));

// ---- 原生层和服务端要不要对一下

export type NativeSyncPlan = "none" | "adopt" | "reopen" | "stop";

/**
 * 服务端的状态和本机对不上时怎么办。
 * adopt：App 重开后 JS 忘了，但原生层还留着这一次（令牌在钥匙串 / 本机存储里），接着用。
 * reopen：服务端记着这台手机开着，原生层却没有这一次（被系统清掉了），按「仍然开着」重开一次。
 * stop：服务端已经关了，或者改在另一台手机上开了，本机要停。
 */
export function planNativeSync({ state, deviceId, localSessionId, nativeSessionId }: {
  state: IntercomState;
  deviceId: string | null;
  localSessionId: string | null;
  nativeSessionId: string | null;
}): NativeSyncPlan {
  if (!isIntercomOpenHere(state, deviceId)) return localSessionId || nativeSessionId ? "stop" : "none";
  if (isSameId(state.sessionId, localSessionId)) return "none";
  return isSameId(state.sessionId, nativeSessionId) ? "adopt" : "reopen";
}

// ---- 聊天页顶部的状态条

export type IntercomBarModel =
  | { kind: "hidden" }
  /** 没打上班卡，也不是能手动开的人：写「打卡上班后可用」，没有开关。onlineCount 为空 = 不知道这个群几个人开着。 */
  | { kind: "offDuty"; onlineCount: number | null }
  /** 门店已经日结。 */
  | { kind: "storeClosed"; onlineCount: number | null }
  /** 今天在别的店上班：这个群只能看谁开着，没有开关。 */
  | { kind: "watch"; onlineCount: number }
  | { kind: "off"; onlineCount: number; elsewhere: boolean; reason: string | null }
  | { kind: "on"; onlineCount: number }
  | { kind: "talking"; talk: IntercomLiveTalk };

export function describeIntercomBar({ state, conversation, deviceId, talk, closedReason }: {
  state: IntercomState | undefined;
  conversation: { id: string; kind: ConversationKind; isMember: boolean } | undefined;
  deviceId: string | null;
  talk: IntercomLiveTalk | null;
  /** 本机这一次是被什么关掉的；自己关的为空。 */
  closedReason: string | null;
}): IntercomBarModel {
  if (!state || !conversation || conversation.kind !== "store" || !conversation.isMember) return { kind: "hidden" };
  // 「现在这一家」：在班的那家店，或者手动开着的那家。
  if (state.available && isSameId(state.conversationId, conversation.id)) {
    if (!isIntercomOpenHere(state, deviceId)) {
      return { kind: "off", onlineCount: state.onlineCount, elsewhere: state.isOpen, reason: state.isOpen ? null : closedReason };
    }
    return talk && isSameId(talk.conversationId, conversation.id)
      ? { kind: "talking", talk }
      : { kind: "on", onlineCount: state.onlineCount };
  }
  // 我在的其它门店群。旧的服务端不给这一项，那就和以前一样。
  const other = state.otherGroups.find((group) => isSameId(group.conversationId, conversation.id));
  // 管理员、店长：没打卡也有开关。
  if (other?.canOpen) return { kind: "off", onlineCount: other.onlineCount, elsewhere: false, reason: state.isOpen ? null : closedReason };
  const onlineCount = other ? other.onlineCount : null;
  if (!state.available) {
    if (state.reason === "waitingClockIn" || state.reason === "clockedOut") return { kind: "offDuty", onlineCount };
    if (state.reason === "storeClosed") return { kind: "storeClosed", onlineCount };
  }
  return other ? { kind: "watch", onlineCount: other.onlineCount } : { kind: "hidden" };
}

/** 状态条能不能点开看「谁开着对讲」，以及点开前就知道的人数。正在说话时不让点（读秒在跳）。 */
export function intercomBarOnlineCount(bar: IntercomBarModel): number | null {
  switch (bar.kind) {
    case "offDuty":
    case "storeClosed":
      return bar.onlineCount;
    case "watch":
    case "on":
      return bar.onlineCount;
    case "off":
      return bar.elsewhere ? null : bar.onlineCount;
    default:
      return null;
  }
}

// ---- 底部按住说话的按钮

export type IntercomTalkPhase = "idle" | "connecting" | "mine" | "other";

export function describeTalkPhase(talk: IntercomLiveTalk | null, pressing: boolean): IntercomTalkPhase {
  if (talk) return talk.mine ? "mine" : "other";
  return pressing ? "connecting" : "idle";
}

/** 0:05 这样的时间。 */
export function formatTalkClock(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** 还能说几秒，向上取整：剩 0.3 秒时显示 1 而不是 0。 */
export const remainingTalkSeconds = (elapsedMs: number): number =>
  Math.max(0, Math.ceil((INTERCOM_MAX_TALK_MS - elapsedMs) / 1000));

// ---- 文案键

const CLOSE_REASON_KEYS: Record<string, string> = {
  replaced: "intercom.closed.replaced",
  shiftChanged: "intercom.closed.shiftChanged",
  groupUnavailable: "intercom.closed.groupUnavailable",
  unverified: "intercom.closed.unverified",
  clockedOut: "intercom.closed.clockedOut",
  waitingClockIn: "intercom.closed.clockedOut",
  storeClosed: "intercom.closed.storeClosed",
  accountDisabled: "intercom.closed.noAccess",
  noPermission: "intercom.closed.noAccess",
  noStoreGroup: "intercom.closed.groupUnavailable",
  manualExpired: "intercom.closed.manualExpired",
};

/** 自己关的（user）、本机清的（local）、令牌作废（sessionEnded）不用另外说明。 */
export const closeReasonKey = (reason: string | null): string | null => (reason && CLOSE_REASON_KEYS[reason]) || null;

const TALK_REJECT_KEYS: Record<string, string> = {
  CHAT_INTERCOM_BUSY: "intercom.errors.busy",
  CHAT_INTERCOM_TARGET_OFFLINE: "intercom.errors.targetOffline",
  CHAT_INTERCOM_TARGET_IN_CALL: "intercom.errors.targetInCall",
  // 自己正在打电话时在锁屏、通知栏上按了对讲。
  CHAT_INTERCOM_IN_CALL: "call.intercomPaused",
  // 被禁言并且连对讲也禁了：按住说话本来就按不动，这里管的是锁屏、通知栏上按的那一下。
  CHAT_INTERCOM_MUTED: "mute.mineIntercom",
  CHAT_TOO_MANY_REQUESTS: "errors.tooManyRequests",
  CHAT_INTERCOM_NATIVE_BLOCKED: "voice.permissionDenied",
  CHAT_INTERCOM_NATIVE_FAILED: "errors.network",
  CHAT_INTERCOM_NOT_AVAILABLE: "intercom.errors.notAvailable",
  CHAT_INTERCOM_SESSION_ENDED: "intercom.errors.notAvailable",
};

export const talkRejectKey = (errorCode: string): string => TALK_REJECT_KEYS[errorCode] ?? "intercom.errors.talkFailed";

const OPEN_ERROR_KEYS: Record<string, string> = {
  CHAT_INTERCOM_NOT_AVAILABLE: "intercom.errors.notAvailable",
  CHAT_INTERCOM_UNCONFIRMED: "intercom.errors.unconfirmed",
};

/** 开 / 关对讲接口的错误；不认识的交给群聊通用的错误提示。 */
export const intercomErrorKey = (code: string | null, fallback: string): string => (code && OPEN_ERROR_KEYS[code]) || fallback;
