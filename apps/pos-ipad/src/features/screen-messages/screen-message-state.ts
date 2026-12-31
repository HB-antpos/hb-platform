/**
 * 收银屏消息的状态机（纯逻辑，不依赖 React / React Native，时间全部由事件带入）。
 *
 * 规则来源：三端共用契约第 4 节「收银端行为规则」。这里只决定「显示哪一条、什么形态、什么时候响」，
 * 轮询、空闲判定的读取、提示音播放都在 bridge 里做，按事件喂进来。
 *
 * - 显示列表里最早的一条；确认完一条自动换下一条。
 * - 大卡片（card）/ 消息条（strip）两种形态：
 *   新消息到达：空闲 → 大卡片，不空闲 → 消息条，都响一声；
 *   大卡片显示中变成不空闲 → 自动变消息条（不计次数）；
 *   这一单收完（付款完成、挂单、清空购物车）→ 立刻变回大卡片，没确认前每收完一单弹一次；
 *   点「先收银」→ 消息条，次数 +1，收完下一单再弹；一直没有下一单，连续空闲满 30 秒也变回大卡片。
 *   变回大卡片时只有紧急消息再响一声；刷卡进行中绝不弹。
 * - 紧急消息：没确认前每 60 秒响一次，刷卡进行中不响。
 * - 下一次拉取的列表里没有了（撤回、过期、同店别的设备已确认）→ 直接撤掉。
 */

import type { ScreenMessageEnvironment } from "./screen-message-environment";

/** 点「先收银」之后一直没有下一单：连续空闲满这么久自动变回大卡片。 */
export const SCREEN_MESSAGE_IDLE_REBOUND_MS = 30_000;
/** 紧急消息没确认前，每隔这么久响一次提示音。 */
export const SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS = 60_000;
/** 「先收银」次数上限，与服务端回执列的取值范围一致。 */
export const SCREEN_MESSAGE_MAX_MINIMIZE_COUNT = 10_000;

export type ScreenMessageImage = Readonly<{
  id: string;
  url: string;
  width: number | null;
  height: number | null;
  /** 只有名单比对提醒才有：名单原始照片 / 当前抓拍照片。 */
  role?: "reference" | "capture";
}>;

/** 名单比对提醒：卡片改为并排显示两张照片。 */
export type ScreenMessageFaceHit = Readonly<{
  scorePercent: number | null;
  capturedAtMs: number | null;
}>;

export type ScreenMessage = Readonly<{
  id: string;
  body: string;
  isUrgent: boolean;
  senderName: string;
  /** true = 发给本店全部收银设备；false = 只发给指定的几台。只用于卡片副标题。 */
  targetAllDevices: boolean;
  /** 发送时间（服务器时间，毫秒）。 */
  createdAtMs: number;
  expiresAtMs: number;
  images: readonly ScreenMessageImage[];
  /** 有值 = 名单比对提醒；普通总部消息没有这一项。 */
  faceHit?: ScreenMessageFaceHit;
}>;

export type ScreenMessageForm = "card" | "strip";

export type ScreenMessageAckStatus = "idle" | "sending" | "network-error";

export type ScreenMessageState = Readonly<{
  /** 本机当前应显示的全部消息，最早的在前（服务端给的顺序）。 */
  messages: readonly ScreenMessage[];
  /** 上次拉取到的指纹，下次轮询原样带回；启动后第一次为空串。 */
  hash: string;
  /** 本次运行见过的消息 id：用来判断「新消息到达」，只增不减。 */
  seenIds: ReadonlySet<string>;
  /**
   * 本机已确认（或确认时服务端说已不存在）的消息 id。
   * 确认请求和一次在途的轮询可能交错，晚到的旧列表里还带着这条，靠它滤掉，免得卡片又弹回来。
   */
  dismissedIds: ReadonlySet<string>;
  /** 当前这一条的形态；没有消息时无意义。 */
  form: ScreenMessageForm;
  /** 最近一次采样：本机是否空闲（可以安全装更新，且不在付款页）。还没采样过按不空闲。 */
  idle: boolean;
  /** 最近一次采样：是否有刷卡 / 付款在进行（紧急提示音此时不响）。 */
  cardBusy: boolean;
  /** 这一段连续空闲从什么时候开始；不空闲时为 null。 */
  idleSinceMs: number | null;
  /** 当前这条是什么时候变成消息条的；大卡片时为 null。 */
  stripSinceMs: number | null;
  /**
   * 消息条状态下：一空闲就立刻变回大卡片，不等 30 秒。
   * 收银中到的消息、因为收银让开的卡片，以及点「先收银」之后真的又收了一单，都是这样。
   * 点「先收银」会清掉它：后台写库造成的短暂「不空闲」不能让卡片马上又弹回来。
   */
  reopenWhenIdle: boolean;
  /** 每条消息在本机被手动点「先收银」的次数。 */
  minimizeCounts: Readonly<Record<string, number>>;
  /** 上一次响提示音的时间；紧急消息的 60 秒间隔从它算起。 */
  lastChimeAtMs: number | null;
  /** 当前这条的确认请求状态；null = 还没按过（或上一次已经有结果）。 */
  ack: Readonly<{ id: string; status: "sending" | "network-error" }> | null;
  /** 服务器时间 − 本机时间。显示「N 分钟前」时用它校正，本机时钟不准也不会算错。 */
  clockOffsetMs: number;
}>;

export type ScreenMessageEvent =
  | Readonly<{
      /** 一次轮询成功返回。请求失败不发事件：屏幕上已有的消息原样保留。 */
      type: "sync-received";
      nowMs: number;
      changed: boolean;
      hash: string;
      /** changed 为 false 时是 null。 */
      messages: readonly ScreenMessage[] | null;
      serverTimeMs: number | null;
      /** 拿到结果这一刻采样的环境，新消息据此决定弹大卡片还是消息条。 */
      idle: boolean;
      cardBusy: boolean;
      selling: boolean;
    }>
  | Readonly<{
      type: "environment-sampled";
      nowMs: number;
      idle: boolean;
      cardBusy: boolean;
      /** 真的在收银：购物车有商品、在付款页或有没结清的付款（后台写库、打印小票不算）。 */
      selling: boolean;
    }>
  /** 定时推进：检查「收完这一单 / 空闲满 30 秒弹回」和「紧急消息每 60 秒响一次」。 */
  | Readonly<{ type: "tick"; nowMs: number }>
  /** 点了「先收银」。 */
  | Readonly<{ type: "minimize-pressed"; nowMs: number }>
  /** 点了消息条。 */
  | Readonly<{ type: "strip-pressed"; nowMs: number }>
  /** 按住满 2 秒，确认请求已发出。 */
  | Readonly<{ type: "ack-started"; id: string }>
  | Readonly<{
      type: "ack-finished";
      nowMs: number;
      id: string;
      /** acked = 成功；gone = 服务端返回 404（已撤回 / 已过期）；network-error = 没发成功。 */
      outcome: "acked" | "gone" | "network-error";
    }>
  /** 设备身份变了（重新注册、换店）：从头开始。 */
  | Readonly<{ type: "reset" }>;

/** 目前只有一种副作用：响一声提示音。 */
export type ScreenMessageEffect = "chime";

export type ScreenMessageTransition = Readonly<{
  state: ScreenMessageState;
  effects: readonly ScreenMessageEffect[];
}>;

const NO_EFFECTS: readonly ScreenMessageEffect[] = Object.freeze([]);
const CHIME: readonly ScreenMessageEffect[] = Object.freeze(["chime"]);
const EMPTY_IDS: ReadonlySet<string> = new Set<string>();

export function createInitialScreenMessageState(): ScreenMessageState {
  return Object.freeze({
    messages: Object.freeze([]),
    hash: "",
    seenIds: EMPTY_IDS,
    dismissedIds: EMPTY_IDS,
    form: "strip",
    idle: false,
    cardBusy: false,
    idleSinceMs: null,
    stripSinceMs: null,
    reopenWhenIdle: false,
    minimizeCounts: Object.freeze({}),
    lastChimeAtMs: null,
    ack: null,
    clockOffsetMs: 0,
  });
}

/** 界面要画的东西；没有消息时为 null。 */
export type ScreenMessageView = Readonly<{
  message: ScreenMessage;
  form: ScreenMessageForm;
  /** 当前是第几条（从 1 起，恒为 1：只显示最早的一条）和总条数，多于一条时标题旁显示「1 / N」。 */
  position: number;
  total: number;
  minimizeCount: number;
  ackStatus: ScreenMessageAckStatus;
}>;

export function selectScreenMessageView(
  state: ScreenMessageState,
): ScreenMessageView | null {
  const message = state.messages[0];
  if (!message) return null;
  return {
    message,
    form: state.form,
    position: 1,
    total: state.messages.length,
    minimizeCount: state.minimizeCounts[message.id] ?? 0,
    ackStatus: state.ack?.id === message.id ? state.ack.status : "idle",
  };
}

/** 距发送时间过去了几分钟（向下取整，不为负）。nowMs 是本机时间，用 clockOffsetMs 换算成服务器时间。 */
export function screenMessageAgeMinutes(
  message: Pick<ScreenMessage, "createdAtMs">,
  nowMs: number,
  clockOffsetMs: number,
): number {
  const elapsed = nowMs + clockOffsetMs - message.createdAtMs;
  return Number.isFinite(elapsed) && elapsed > 0
    ? Math.floor(elapsed / 60_000)
    : 0;
}

export function reduceScreenMessages(
  state: ScreenMessageState,
  event: ScreenMessageEvent,
): ScreenMessageTransition {
  switch (event.type) {
    case "reset":
      return { state: createInitialScreenMessageState(), effects: NO_EFFECTS };
    case "sync-received":
      return onSyncReceived(state, event);
    case "environment-sampled":
      return advance(
        applyEnvironment(state, event, event.nowMs),
        event.nowMs,
        false,
      );
    case "tick":
      return advance(dropExpiredFaceHits(state, event.nowMs), event.nowMs, false);
    case "minimize-pressed":
      return onMinimizePressed(state, event.nowMs);
    case "strip-pressed":
      // 点消息条任意位置展开成大卡片：不响、不计次数。不空闲时也照样展开（店员自己要看）。
      if (state.messages.length === 0 || state.form === "card") {
        return { state, effects: NO_EFFECTS };
      }
      return {
        state: {
          ...state,
          form: "card",
          stripSinceMs: null,
          reopenWhenIdle: false,
        },
        effects: NO_EFFECTS,
      };
    case "ack-started":
      if (state.messages[0]?.id !== event.id) {
        return { state, effects: NO_EFFECTS };
      }
      return {
        state: { ...state, ack: { id: event.id, status: "sending" } },
        effects: NO_EFFECTS,
      };
    case "ack-finished":
      return onAckFinished(state, event);
  }
}

/**
 * 记下一次环境采样。
 * 空闲 → 不空闲：正显示大卡片就自动变消息条（不计入「先收银」次数），连续空闲计时清零；
 * 不空闲 → 空闲：从这一刻起算连续空闲；
 * 消息条状态下看到真的在收银：记下「收完就弹」。
 */
function applyEnvironment(
  current: ScreenMessageState,
  { cardBusy, idle, selling }: ScreenMessageEnvironment,
  nowMs: number,
): ScreenMessageState {
  const state =
    selling &&
    !current.reopenWhenIdle &&
    current.messages.length > 0 &&
    current.form === "strip"
      ? { ...current, reopenWhenIdle: true }
      : current;
  if (state.idle === idle && state.cardBusy === cardBusy) return state;
  if (idle === state.idle) return { ...state, cardBusy };
  if (idle) {
    return { ...state, idle: true, cardBusy, idleSinceMs: nowMs };
  }
  const collapse = state.messages.length > 0 && state.form === "card";
  return {
    ...state,
    idle: false,
    cardBusy,
    idleSinceMs: null,
    ...(collapse
      ? { form: "strip" as const, stripSinceMs: nowMs, reopenWhenIdle: true }
      : {}),
  };
}

function onSyncReceived(
  state: ScreenMessageState,
  event: Extract<ScreenMessageEvent, { type: "sync-received" }>,
): ScreenMessageTransition {
  let next = applyEnvironment(state, event, event.nowMs);
  if (event.serverTimeMs !== null && Number.isFinite(event.serverTimeMs)) {
    const clockOffsetMs = event.serverTimeMs - event.nowMs;
    if (clockOffsetMs !== next.clockOffsetMs) next = { ...next, clockOffsetMs };
  }
  // 指纹没变：本机手里的列表就是最新的，不动。
  if (!event.changed || event.messages === null) {
    return advance(next, event.nowMs, false);
  }

  const incomingIds = new Set(event.messages.map((message) => message.id));
  // 服务端已经不再下发的 id 不必继续记着；还在下发的（确认与轮询交错）继续滤掉。
  const dismissedIds = filterIds(next.dismissedIds, (id) => incomingIds.has(id));
  const messages = event.messages.filter(
    (message) => !dismissedIds.has(message.id),
  );
  const arrived = messages.filter((message) => !next.seenIds.has(message.id));
  const seenIds =
    arrived.length === 0
      ? next.seenIds
      : new Set([...next.seenIds, ...arrived.map((message) => message.id)]);

  const previousHeadId = next.messages[0]?.id ?? null;
  const headId = messages[0]?.id ?? null;
  let form = next.form;
  let stripSinceMs = next.stripSinceMs;
  let reopenWhenIdle = next.reopenWhenIdle;
  const toIdleForm = () => {
    form = next.idle ? "card" : "strip";
    stripSinceMs = next.idle ? null : event.nowMs;
    reopenWhenIdle = !next.idle;
  };
  if (headId === null) {
    form = "strip";
    stripSinceMs = null;
    reopenWhenIdle = false;
  } else if (arrived.length > 0) {
    // 新消息到达：空闲 → 大卡片；不空闲 → 消息条。
    // 不空闲、而且店员正开着同一条的大卡片在看：不替他收起来，只响一声。
    if (next.idle || previousHeadId !== headId) toIdleForm();
    // 同一条还缩在顶栏、后面又来了新的：空下来就弹，不等 30 秒。
    else if (form === "strip") reopenWhenIdle = true;
  } else if (previousHeadId !== headId) {
    // 原来显示的那条被撤掉了（撤回、过期、别的设备已确认），换成下一条。
    toIdleForm();
  }

  const minimizeCounts = pickCounts(next.minimizeCounts, messages);
  next = {
    ...next,
    messages: Object.freeze(messages),
    hash: event.hash,
    seenIds,
    dismissedIds,
    form,
    stripSinceMs,
    reopenWhenIdle,
    minimizeCounts,
    ack: next.ack !== null && next.ack.id === headId ? next.ack : null,
  };
  return advance(next, event.nowMs, arrived.length > 0);
}

function onMinimizePressed(
  state: ScreenMessageState,
  nowMs: number,
): ScreenMessageTransition {
  const head = state.messages[0];
  if (!head || state.form !== "card") return { state, effects: NO_EFFECTS };
  const count = Math.min(
    (state.minimizeCounts[head.id] ?? 0) + 1,
    SCREEN_MESSAGE_MAX_MINIMIZE_COUNT,
  );
  return {
    state: {
      ...state,
      form: "strip",
      // 「连续空闲满 30 秒」从缩起来这一刻重新算，不然点完马上又弹回来。
      stripSinceMs: nowMs,
      // 还没开始下一单；采样到真的在收银时再置位。
      reopenWhenIdle: false,
      minimizeCounts: { ...state.minimizeCounts, [head.id]: count },
    },
    effects: NO_EFFECTS,
  };
}

function onAckFinished(
  state: ScreenMessageState,
  event: Extract<ScreenMessageEvent, { type: "ack-finished" }>,
): ScreenMessageTransition {
  if (event.outcome === "network-error") {
    // 网络不通：卡片留着，按钮下方提示，不自动重试。
    if (state.ack?.id !== event.id) return { state, effects: NO_EFFECTS };
    return {
      state: { ...state, ack: { id: event.id, status: "network-error" } },
      effects: NO_EFFECTS,
    };
  }
  // 成功，或服务端说这条已经不存在（404）：都把它撤掉，接着显示下一条。
  if (!state.messages.some((message) => message.id === event.id)) {
    return { state, effects: NO_EFFECTS };
  }
  const messages = state.messages.filter((message) => message.id !== event.id);
  const headChanged = state.messages[0]?.id === event.id;
  const minimizeCounts = pickCounts(state.minimizeCounts, messages);
  let next: ScreenMessageState = {
    ...state,
    messages: Object.freeze(messages),
    dismissedIds: new Set([...state.dismissedIds, event.id]),
    minimizeCounts,
    ack: state.ack?.id === event.id ? null : state.ack,
  };
  if (headChanged) {
    next =
      messages.length > 0 && next.idle
        ? { ...next, form: "card", stripSinceMs: null, reopenWhenIdle: false }
        : {
            ...next,
            form: "strip",
            stripSinceMs: messages.length > 0 ? event.nowMs : null,
            reopenWhenIdle: messages.length > 0,
          };
  }
  return advance(next, event.nowMs, false);
}

/**
 * 比对提醒到期就在本机撤掉，不等下一次拉取：断网时也不能让人脸照片一直留在屏幕上。
 * 普通消息仍由服务端决定什么时候不再下发。
 */
function dropExpiredFaceHits(
  state: ScreenMessageState,
  nowMs: number,
): ScreenMessageState {
  const serverNowMs = nowMs + state.clockOffsetMs;
  return state.messages
    .filter((message) => message.faceHit && message.expiresAtMs <= serverNowMs)
    .reduce(
      (current, message) =>
        onAckFinished(current, {
          type: "ack-finished",
          nowMs,
          id: message.id,
          outcome: "gone",
        }).state,
      state,
    );
}

/**
 * 按当前时间推进两条定时规则，并把这一步要不要响提示音合并成最多一声：
 * 1. 消息条 + 空闲（这一单刚收完，或连续空闲满 30 秒）→ 大卡片（只有紧急消息再响）；
 * 2. 列表里还有紧急消息：距上次响满 60 秒再响一次，刷卡进行中不响（刷完下一次推进时补响）。
 */
function advance(
  state: ScreenMessageState,
  nowMs: number,
  chimeForArrival: boolean,
): ScreenMessageTransition {
  const head = state.messages[0];
  if (!head) return { state, effects: NO_EFFECTS };
  let next = state;
  let chime = chimeForArrival;

  if (
    next.form === "strip" &&
    next.idle &&
    !next.cardBusy &&
    (next.reopenWhenIdle ||
      (next.idleSinceMs !== null &&
        next.stripSinceMs !== null &&
        nowMs - Math.max(next.idleSinceMs, next.stripSinceMs) >=
          SCREEN_MESSAGE_IDLE_REBOUND_MS))
  ) {
    next = {
      ...next,
      form: "card",
      stripSinceMs: null,
      reopenWhenIdle: false,
    };
    if (head.isUrgent) chime = true;
  }

  if (
    !chime &&
    !next.cardBusy &&
    next.messages.some((message) => message.isUrgent) &&
    (next.lastChimeAtMs === null ||
      nowMs - next.lastChimeAtMs >= SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS)
  ) {
    chime = true;
  }

  if (!chime) return { state: next, effects: NO_EFFECTS };
  return { state: { ...next, lastChimeAtMs: nowMs }, effects: CHIME };
}

function filterIds(
  ids: ReadonlySet<string>,
  keep: (id: string) => boolean,
): ReadonlySet<string> {
  if (ids.size === 0) return ids;
  const kept = [...ids].filter(keep);
  return kept.length === ids.size ? ids : new Set(kept);
}

function pickCounts(
  counts: Readonly<Record<string, number>>,
  messages: readonly ScreenMessage[],
): Readonly<Record<string, number>> {
  const keys = Object.keys(counts);
  if (keys.length === 0) return counts;
  const picked: Record<string, number> = {};
  for (const message of messages) {
    const count = counts[message.id];
    if (count !== undefined) picked[message.id] = count;
  }
  return Object.keys(picked).length === keys.length ? counts : picked;
}
