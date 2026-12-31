// 视频 / 语音通话的纯判断：数据整理、排几格、怎么结束的写哪句话。字段和 BlazorApp.Chat/Calls/CallDtos.cs 一一对应。
// 不引用 react-native，方便单测。
import type { ChatTranslate } from "./display";
import { isSameUser } from "./messages";
import type { ChatPerson } from "./types";

export type CallKind = "video" | "voice";
export type CallPersonState = "available" | "inCall" | "noPermission" | "outdated";
export type ParticipantState = "ringing" | "joined" | "left" | "declined" | "missed" | "busy";

export interface CallParticipant extends ChatPerson {
  state: ParticipantState;
  /** 谁叫他进来的；发起的人自己是空。 */
  invitedBy: ChatPerson | null;
}

export interface CallInfo {
  id: string;
  conversationId: string;
  conversationName: string;
  kind: CallKind;
  startedBy: ChatPerson;
  /** 下面几个时间都是服务端的毫秒；手机的钟可能不准，要和 serverTime 比。 */
  startedAt: number;
  answeredAt: number | null;
  endsAt: number;
  ringUntil: number | null;
  endedAt: number | null;
  endReason: string | null;
  maxParticipants: number;
  participants: CallParticipant[];
  serverTime: number;
}

export interface CallInvitation {
  call: CallInfo;
  ticket: string;
}

/** 已经在通话里：拿 mediaUrl 和 mediaToken 连 LiveKit。 */
export interface JoinedCall extends CallInvitation {
  mediaUrl: string;
  mediaToken: string;
}

export interface CallPerson extends ChatPerson {
  state: CallPersonState;
}

export interface CallRecord {
  id: string;
  conversationId: string;
  conversationName: string;
  kind: CallKind;
  outgoing: boolean;
  myState: ParticipantState;
  endReason: string | null;
  startedAt: string;
  endedAt: string | null;
  talkSeconds: number;
  others: ChatPerson[];
  canJoin: boolean;
}

export interface CallRecordPage {
  items: CallRecord[];
  hasMore: boolean;
}

// ---- 整理

type Raw = Record<string, unknown>;

const PERSON_STATES: ReadonlySet<string> = new Set(["available", "inCall", "noPermission", "outdated"]);
const PARTICIPANT_STATES: ReadonlySet<string> = new Set(["ringing", "joined", "left", "declined", "missed", "busy"]);

const asRaw = (value: unknown): Raw | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null;
const asText = (value: unknown): string => (typeof value === "string" ? value : "");
const asTime = (value: unknown): number | null => {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? null : time;
};
const asKind = (value: unknown): CallKind => (value === "video" ? "video" : "voice");

function asPerson(value: unknown): ChatPerson | null {
  const raw = asRaw(value);
  const userGuid = asText(raw?.userGuid);
  return userGuid ? { userGuid, displayName: asText(raw?.displayName) } : null;
}

function mapList<T>(value: unknown, map: (item: unknown) => T | null): T[] {
  return Array.isArray(value) ? value.map(map).filter((item): item is T => item !== null) : [];
}

const asParticipantState = (value: unknown): ParticipantState =>
  PARTICIPANT_STATES.has(asText(value)) ? (value as ParticipantState) : "left";

export function normalizeCall(value: unknown): CallInfo | null {
  const raw = asRaw(value);
  const id = asText(raw?.id);
  const conversationId = asText(raw?.conversationId);
  const startedBy = asPerson(raw?.startedBy);
  const startedAt = asTime(raw?.startedAt);
  const endsAt = asTime(raw?.endsAt);
  const serverTime = asTime(raw?.serverTime);
  if (!raw || !id || !conversationId || !startedBy || startedAt === null || endsAt === null || serverTime === null) return null;
  return {
    id,
    conversationId,
    conversationName: asText(raw.conversationName),
    kind: asKind(raw.kind),
    startedBy,
    startedAt,
    answeredAt: asTime(raw.answeredAt),
    endsAt,
    ringUntil: asTime(raw.ringUntil),
    endedAt: asTime(raw.endedAt),
    endReason: asText(raw.endReason) || null,
    maxParticipants: typeof raw.maxParticipants === "number" ? raw.maxParticipants : 2,
    participants: mapList(raw.participants, (item) => {
      const person = asPerson(item);
      const detail = asRaw(item);
      return person && { ...person, state: asParticipantState(detail?.state), invitedBy: asPerson(detail?.invitedBy) };
    }),
    serverTime,
  };
}

export function normalizeCallInvite(value: unknown): CallInvitation | null {
  const raw = asRaw(value);
  const call = normalizeCall(raw?.call);
  const ticket = asText(raw?.ticket);
  return call && ticket ? { call, ticket } : null;
}

export function normalizeCallJoined(value: unknown): JoinedCall | null {
  const invite = normalizeCallInvite(value);
  const raw = asRaw(value);
  const mediaUrl = asText(raw?.mediaUrl);
  const mediaToken = asText(raw?.mediaToken);
  return invite && mediaUrl && mediaToken ? { ...invite, mediaUrl, mediaToken } : null;
}

export const normalizeCallPeople = (value: unknown): CallPerson[] =>
  mapList(value, (item) => {
    const person = asPerson(item);
    const state = asText(asRaw(item)?.state);
    // 以后新加的状态这个版本不认识，按「App 需要更新」处理：不能选，也不会打错。
    return person && { ...person, state: PERSON_STATES.has(state) ? (state as CallPersonState) : "outdated" };
  });

export function normalizeCallRecords(value: unknown): CallRecordPage {
  const page = asRaw(value);
  return {
    items: mapList(page?.items, (item) => {
      const raw = asRaw(item);
      const id = asText(raw?.id);
      const startedAt = asText(raw?.startedAt);
      if (!raw || !id || !startedAt) return null;
      return {
        id,
        conversationId: asText(raw.conversationId),
        conversationName: asText(raw.conversationName),
        kind: asKind(raw.kind),
        outgoing: raw.outgoing === true,
        myState: asParticipantState(raw.myState),
        endReason: asText(raw.endReason) || null,
        startedAt,
        endedAt: asText(raw.endedAt) || null,
        talkSeconds: typeof raw.talkSeconds === "number" ? raw.talkSeconds : 0,
        others: mapList(raw.others, asPerson),
        canJoin: raw.canJoin === true,
      };
    }),
    hasMore: page?.hasMore === true,
  };
}

// ---- 一通电话现在怎么样

/** 事件和查询谁先回来不一定，只留新的那份。 */
export const newerCall = (current: CallInfo | null, next: CallInfo): CallInfo =>
  current && current.id === next.id && current.serverTime > next.serverTime ? current : next;

export const participantOf = (call: CallInfo | null, userGuid: string): CallParticipant | undefined =>
  call?.participants.find((person) => isSameUser(person.userGuid, userGuid));

/** 还在里面或者还在响的人，不含自己。 */
export const othersIn = (call: CallInfo | null, myGuid: string): CallParticipant[] =>
  (call?.participants ?? []).filter(
    (person) => !isSameUser(person.userGuid, myGuid) && (person.state === "joined" || person.state === "ringing"),
  );

/** 还能加几个人进来。 */
export const seatsLeft = (call: CallInfo): number =>
  Math.max(0, call.maxParticipants - call.participants.filter((person) => person.state === "joined" || person.state === "ringing").length);

/** 已经打了多久（毫秒）。offset = 服务端时间 − 手机时间。还没人接时为 0。 */
export const talkedMs = (call: CallInfo | null, now: number, offset: number): number =>
  call?.answeredAt ? Math.max(0, now + offset - call.answeredAt) : 0;

/** 0:08、12:30、1:02:03。 */
export function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(total % 60)}` : `${minutes}:${pad(total % 60)}`;
}

/**
 * 电话没了，留给我看什么。
 * stay：停在「没有接听」那一屏，能马上再打；toast：收起来，底下弹一句；null：收起来，什么都不说。
 */
export type CallOutcome = { stay: true; key: string } | { stay: false; key: string } | null;

export function outcomeOf(call: CallInfo, myGuid: string): CallOutcome {
  const mine = participantOf(call, myGuid);
  if (call.endedAt === null) {
    // 电话还在，我不在里面了：不是自己挂的就是被移出了群，或者断线太久。
    return mine?.state === "joined" ? null : { stay: false, key: "call.outcome.removed" };
  }
  if (call.endReason === "timeLimit") return { stay: false, key: "call.outcome.timeLimit" };
  if (call.answeredAt === null && isSameUser(call.startedBy.userGuid, myGuid)) {
    if (call.endReason === "declined") return { stay: true, key: "call.outcome.declined" };
    if (call.endReason === "busy") return { stay: true, key: "call.outcome.busy" };
    if (call.endReason === "noAnswer") return { stay: true, key: "call.outcome.noAnswer" };
  }
  return null;
}

/** 这通电话对我来说结束了。 */
export const isOverForMe = (call: CallInfo, myGuid: string): boolean =>
  call.endedAt !== null || participantOf(call, myGuid)?.state !== "joined";

/** 令牌的第二段是我的账号编号（base64url）。锁屏接听时没有登录信息，靠它知道「我」是谁。 */
export function userGuidOfTicket(ticket: string): string {
  try {
    return atob((ticket.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    return "";
  }
}

// ---- 打给谁

export const canPick = (person: CallPerson): boolean => person.state === "available" || person.state === "inCall";

const PERSON_NOTE_KEYS: Record<CallPersonState, string | null> = {
  available: null,
  inCall: "call.person.inCall",
  noPermission: "call.person.noPermission",
  outdated: "call.person.outdated",
};

/** 右边写什么；能打的不写。 */
export const personNoteKey = (state: CallPersonState): string | null => PERSON_NOTE_KEYS[state];

/** 通知和系统来电界面上写谁：一个人写名字，多个人写「Mia、Noah」，再多写人数。 */
export function titleOfPeople(t: ChatTranslate, people: readonly ChatPerson[], fallback: string): string {
  const names = people.map((person) => person.displayName).filter(Boolean);
  if (names.length === 0) return fallback;
  if (names.length <= 3) return names.join(t("listSeparator"));
  return t("call.namesAndMore", { names: names.slice(0, 2).join(t("listSeparator")), count: names.length });
}

// ---- 画面怎么排

/** 一共几格排几列。一对一不走这里（对方占满，自己是小画面）。 */
export const columnsOf = (count: number): number => (count <= 2 ? 1 : 2);

/** 按行切开；最后一行不满时，那一格自己占满一行。 */
export function rowsOf<T>(items: readonly T[]): T[][] {
  const columns = columnsOf(items.length);
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += columns) rows.push(items.slice(index, index + columns));
  return rows;
}

// ---- 出错

const CALL_ERROR_KEYS: Record<string, string> = {
  CHAT_CALL_UNAVAILABLE: "call.errors.unavailable",
  CHAT_CALL_ENDED: "call.errors.ended",
  CHAT_CALL_ANSWERED_ELSEWHERE: "call.errors.answeredElsewhere",
  CHAT_CALL_ALREADY_IN_CALL: "call.errors.alreadyInCall",
  CHAT_CALL_FULL: "call.errors.full",
  CHAT_CALL_TARGET_BUSY: "call.outcome.busy",
  CHAT_CALL_TARGET_OUTDATED: "call.errors.targetOutdated",
  CHAT_CALL_TARGET_NOT_ALLOWED: "call.errors.targetNotAllowed",
};

/** 通话自己的错误码用自己的话；其余（断网、没登录……）沿用群聊的。 */
export const callErrorKey = (code: string | null, fallbackKey: string): string => (code && CALL_ERROR_KEYS[code]) || fallbackKey;

/** 「5 分 17 秒」。 */
export function describeTalk(t: ChatTranslate, seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return t("call.records.hours", { hours, minutes });
  return minutes > 0 ? t("call.records.minutes", { minutes, seconds: total % 60 }) : t("call.records.seconds", { seconds: total });
}

export type RecordTone = "ongoing" | "missed" | "outgoing" | "incoming";

/** 一条通话记录的第二行写什么、画哪个图标。 */
export function describeRecord(t: ChatTranslate, record: CallRecord): { text: string; tone: RecordTone } {
  const kind = t(record.kind === "video" ? "call.records.video" : "call.records.voice");
  const separator = t("call.records.separator");
  if (record.canJoin) return { text: t("call.records.ongoing", { count: record.others.length }), tone: "ongoing" };
  if (isMissed(record)) {
    return { text: [t("call.records.missed"), kind, record.conversationName].filter(Boolean).join(separator), tone: "missed" };
  }
  const tone = record.outgoing ? "outgoing" : "incoming";
  if (record.talkSeconds > 0) return { text: `${kind} ${describeTalk(t, record.talkSeconds)}`, tone };
  const result = record.outgoing
    ? record.endReason === "cancelled" ? "cancelled" : record.endReason === "declined" ? "theyDeclined" : "noAnswer"
    : record.myState === "declined" ? "iDeclined" : "notConnected";
  return { text: [kind, t(`call.records.${result}`)].join(separator), tone };
}

/** 打给我、我没接到（正在别的通话里也算）。 */
export const isMissed = (record: CallRecord): boolean =>
  !record.outgoing && (record.myState === "missed" || record.myState === "busy");

// ---- 通话页上每一格是谁

/** 没叫进来的人。noteKey 是写在他那一格里的原因。 */
export interface GonePerson extends ChatPerson {
  noteKey: string;
}

const GONE_KEYS: Partial<Record<ParticipantState, string>> = {
  declined: "call.outcome.declined",
  missed: "call.outcome.noAnswer",
  busy: "call.outcome.busy",
};

/**
 * 和上一份比，刚刚有谁没接、拒接、正忙。他的格子留几秒写明原因再收掉，不打断别人。
 * 第一份没有上一份可比：我发起的时候就在忙的也算；中途进来的，以前没接的人和我没关系，不算。
 */
export function goneSince(before: CallInfo | null, after: CallInfo, myGuid: string): GonePerson[] {
  if (!before && (after.answeredAt !== null || !isSameUser(after.startedBy.userGuid, myGuid))) return [];
  return after.participants.flatMap((person) => {
    const noteKey = GONE_KEYS[person.state];
    const changed = participantOf(before, person.userGuid)?.state !== person.state;
    return noteKey && changed && !isSameUser(person.userGuid, myGuid)
      ? [{ userGuid: person.userGuid, displayName: person.displayName, noteKey }]
      : [];
  });
}

/** 和上一份比，刚刚谁走了（自己挂的、断线的、被移出群的都算）。 */
export const leftSince = (before: CallInfo | null, after: CallInfo, myGuid: string): ChatPerson[] =>
  after.participants.filter(
    (person) =>
      person.state === "left" &&
      participantOf(before, person.userGuid)?.state === "joined" &&
      !isSameUser(person.userGuid, myGuid),
  );

export interface CallSeat<Tile> extends ChatPerson {
  ringing: boolean;
  /** 没接、拒接、正忙。 */
  noteKey: string | null;
  /** 还没连上通话服务器时为空。 */
  tile: Tile | null;
}

/**
 * 除我以外的每一格。名单以服务端的为准（正在响的人通话服务器上还看不到），声音画面以通话服务器的为准。
 * 通话服务器上已经有、服务端的名单还没更新的人也先显示出来。
 * invited：刚点了打电话、服务端还没回来时，先按要叫的人排好。
 */
export function seatsOf<Tile extends { userGuid: string; name: string; mine: boolean }>(
  live: { info: CallInfo | null; tiles: readonly Tile[]; gone: readonly GonePerson[]; myGuid: string },
  invited: readonly ChatPerson[] = [],
): CallSeat<Tile>[] {
  const others = live.tiles.filter((tile) => !tile.mine);
  const people = live.info
    ? othersIn(live.info, live.myGuid).map((person) => ({ ...person, ringing: person.state === "ringing" }))
    : invited.map((person) => ({ ...person, ringing: true }));
  const seats: CallSeat<Tile>[] = people.map(({ userGuid, displayName, ringing }) => {
    const tile = others.find((item) => isSameUser(item.userGuid, userGuid)) ?? null;
    return { userGuid, displayName, ringing: ringing && !tile, noteKey: null, tile };
  });
  const add = (seat: CallSeat<Tile>) => {
    if (!seats.some((item) => isSameUser(item.userGuid, seat.userGuid))) seats.push(seat);
  };
  others.forEach((tile) => add({ userGuid: tile.userGuid, displayName: tile.name, ringing: false, noteKey: null, tile }));
  live.gone.forEach((person) => add({ ...person, ringing: false, tile: null }));
  return seats;
}

/** 快到最长时间了：最后一分钟提醒一次。 */
export const isLastMinute = (call: CallInfo | null, now: number, offset: number): boolean =>
  call !== null && call.answeredAt !== null && call.endsAt - (now + offset) <= 60_000;

/** 还没看过的未接有几个。seenAt 是上次打开通话记录的时间，从没打开过是空串。 */
export const unseenMissed = (records: readonly CallRecord[], seenAt: string): number => {
  const seen = Date.parse(seenAt) || 0;
  return records.filter((record) => isMissed(record) && Date.parse(record.startedAt) > seen).length;
};
