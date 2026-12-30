// 实时连接的保持：断了自动重连，间隔逐步拉长。真正的 SignalR 连接由 realtime-connect.ts 提供。
//
// 没用 SignalR 自带的自动重连：它只试几次就放弃，而且一直用原来的令牌和入口；
// 令牌 15 分钟到期时服务端会断开连接，重连必须重新取令牌和入口。

/** 服务端推的事件名，对应 BlazorApp.Chat 的 ChatEvents。 */
export const CHAT_EVENTS = [
  "message",
  "messageRecalled",
  "read",
  "conversationChanged",
  "conversationRemoved",
  // 门店的排班变了（发布、改班、删班）。只带群编号，内容要重取。
  "rosterChanged",
  // 对讲的四个事件由 use-intercom.ts 处理，不进群聊缓存。
  "intercomChanged",
  "intercomPresence",
  "intercomTalk",
  "intercomTalkEnded",
  // 有人打来、通话里的人有变化，由 call-runtime.ts 处理。
  "callIncoming",
  "callChanged",
] as const;
export type ChatEventName = (typeof CHAT_EVENTS)[number];

export interface ChatConnection {
  stop: () => Promise<void>;
}

export interface ChatConnectionHandlers {
  onEvent: (name: ChatEventName, payload: unknown) => void;
  onClose: () => void;
}

/** online 已连上；connecting 正在连，不用打扰人；offline 没连成功过，界面提示「正在重连」。 */
export type ChatConnectionState = "online" | "connecting" | "offline";

interface ChatRealtimeOptions {
  connect: (handlers: ChatConnectionHandlers) => Promise<ChatConnection>;
  onEvent: ChatConnectionHandlers["onEvent"];
  onStateChange: (state: ChatConnectionState) => void;
  /** 返回取消函数。 */
  schedule: (run: () => void, delayMs: number) => () => void;
  now: () => number;
}

const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/** 连上超过这么久才算稳定。一连上就断的，间隔要继续拉长，不能每秒重连。 */
const STABLE_AFTER_MS = 10_000;

export function createChatRealtime({ connect, onEvent, onStateChange, schedule, now }: ChatRealtimeOptions) {
  /** 每次开始或停止都加一。连接是异步建立的，建好时编号已经变了，说明这一轮作废。 */
  let round = 0;
  let running = false;
  let failures = 0;
  let connection: ChatConnection | null = null;
  let cancelRetry: (() => void) | null = null;

  const retryLater = (current: number, state: ChatConnectionState) => {
    const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)];
    failures += 1;
    onStateChange(state);
    cancelRetry = schedule(() => void open(current), delay);
  };

  async function open(current: number) {
    cancelRetry = null;
    let openedAt: number | null = null;
    try {
      const opened = await connect({
        onEvent: (name, payload) => {
          if (current === round) onEvent(name, payload);
        },
        onClose: () => {
          if (current !== round || openedAt === null) return;
          connection = null;
          // 令牌每 15 分钟到期一次，服务端都会断开，这种马上就能连回来，不提示。
          const stable = now() - openedAt >= STABLE_AFTER_MS;
          if (stable) failures = 0;
          retryLater(current, stable ? "connecting" : "offline");
        },
      });
      if (current !== round) {
        void opened.stop();
        return;
      }
      connection = opened;
      openedAt = now();
      onStateChange("online");
    } catch {
      if (current === round) retryLater(current, "offline");
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      round += 1;
      failures = 0;
      onStateChange("connecting");
      void open(round);
    },
    stop() {
      if (!running) return;
      running = false;
      round += 1;
      cancelRetry?.();
      cancelRetry = null;
      const opened = connection;
      connection = null;
      onStateChange("connecting");
      void opened?.stop();
    },
  };
}
