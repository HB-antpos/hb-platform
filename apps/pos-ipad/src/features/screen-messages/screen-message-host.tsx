import {
  getBackgroundPollingIntervalMs,
  isBackgroundPollDue,
} from "@hb/pos-domain/core/contracts/background-polling";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";

import type { ScreenMessagePort } from "./screen-message-api";
import { ScreenMessageCard } from "./screen-message-card";
import type { ScreenMessageCompletedSale } from "./screen-message-completed-sale-bar";
import {
  UNKNOWN_SCREEN_MESSAGE_ENVIRONMENT,
  type ScreenMessageEnvironment,
} from "./screen-message-environment";
import {
  createInitialScreenMessageState,
  reduceScreenMessages,
  screenMessageAgeMinutes,
  selectScreenMessageView,
  type ScreenMessageEvent,
} from "./screen-message-state";
import { ScreenMessageStrip } from "./screen-message-strip";

import { useFloatingBoardSlot } from "@/ui/shell/floating-board-slot";
import { usePosThemeVersion } from "@/ui/theme";

/**
 * 拉取周期：平板每 30 秒一次，和设备运行状态心跳同一节奏；
 * 夜间（22:00–06:00）由 background-polling 放慢到 5 分钟。
 */
export const SCREEN_MESSAGE_POLL_INTERVAL_MS = 30_000;

/** 大卡片显示中：每秒核一次是否还空闲，扫了第一件商品后尽快让出屏幕。 */
export const SCREEN_MESSAGE_CARD_ENVIRONMENT_POLL_MS = 1_000;
/** 消息条状态：和「可选更新等交易结束」一样每 3 秒核一次。 */
export const SCREEN_MESSAGE_STRIP_ENVIRONMENT_POLL_MS = 3_000;

/** 推进「收完这一单 / 空闲满 30 秒弹回」「紧急每 60 秒响一次」的节拍。 */
const TICK_INTERVAL_MS = 1_000;
/** 「N 分钟前」这类文字多久重算一次。 */
const AGE_REFRESH_BUCKET_MS = 10_000;

/**
 * 浮层层级。必须低于可选更新提示（900）和强制更新门（1000 / 1100）。
 *
 * 这一层故意不设 elevation：安卓按 elevation 优先于 zIndex 排兄弟视图，可选更新提示那一层
 * 没有 elevation，这里一设就会反过来盖住它。本层是路由栈之后的兄弟视图，本来就画在所有页面
 * （含订货页的 WebView）之上；阴影用的 elevation 只设在层内的卡片和消息条上。
 * 主管授权、通用确认框、刷卡终端弹窗都是原生 Modal（独立窗口），天然在本层之上。
 */
export const SCREEN_MESSAGE_LAYER_Z_INDEX = 800;

export type ScreenMessageHostProps = Readonly<{
  /** 收银接口；运行时还没就绪时为 null。 */
  port: ScreenMessagePort | null;
  /** 设备已认证（已注册、已审批、没锁定）。没认证时不拉取、也不显示。 */
  authorized: boolean;
  /** 网络在线。离线时不拉取，屏幕上已有的消息保留。 */
  online: boolean;
  /**
   * 读一次环境（是否空闲、是否刷卡中、是否在收银）。
   * 引用变化（例如切到付款页、刚收完一单）时会立刻重读一次，所以付款一完成就能弹。
   * 抛错按「不空闲」处理。
   */
  readEnvironment(): Promise<ScreenMessageEnvironment>;
  /** 设备身份（门店 + 设备编号）。换成另一台 / 另一家店时把屏幕上的消息清掉、从头拉取。 */
  identityKey: string | null;
  /** 本机设备编号，显示在卡片左下角。 */
  deviceCode: string | null;
  /** 当前登录收银员；没人登录为 null。 */
  cashier: Readonly<{ id: string; name: string }> | null;
  /** 收银页上正显示着的「刚收完的那一单」：大卡片会盖住它，所以在卡片顶部照样显示。没有为 null。 */
  completedSale?: ScreenMessageCompletedSale | null;
  /** 回执里带的 App 版本号。 */
  appVersion: string | null;
  /** 响一声提示音。 */
  playChime(): void;
}>;

/**
 * 收银屏消息的宿主：按节奏拉取、采样空闲状态、推进状态机，并画出大卡片或消息条。
 * 不依赖运行时上下文和路由（由 ScreenMessageBridge 接线），方便单独测试。
 */
export function ScreenMessageHost({
  appVersion,
  authorized,
  cashier,
  completedSale = null,
  deviceCode,
  identityKey,
  online,
  playChime,
  port,
  readEnvironment,
}: ScreenMessageHostProps) {
  usePosThemeVersion();
  const [state, setState] = useState(createInitialScreenMessageState);
  const stateRef = useRef(state);
  // 身份变化的次数：拉取与采样按它重启，旧身份下还在路上的结果一律作废。
  const [epoch, setEpoch] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const playChimeRef = useRef(playChime);
  playChimeRef.current = playChime;
  const readEnvironmentRef = useRef(readEnvironment);
  readEnvironmentRef.current = readEnvironment;
  const portRef = useRef(port);
  portRef.current = port;
  const ackContextRef = useRef({ appVersion, cashier });
  ackContextRef.current = { appVersion, cashier };

  // 状态机是纯函数：这里负责保存新状态，并把它要求的副作用（响提示音）做掉。
  const dispatch = useCallback((event: ScreenMessageEvent) => {
    const transition = reduceScreenMessages(stateRef.current, event);
    if (transition.state !== stateRef.current) {
      stateRef.current = transition.state;
      setState(transition.state);
    }
    for (const effect of transition.effects) {
      if (effect === "chime") playChimeRef.current();
    }
  }, []);

  const sampleEnvironment = useCallback(
    async (
      read: () => Promise<ScreenMessageEnvironment>,
    ): Promise<ScreenMessageEnvironment> => {
      try {
        return await read();
      } catch {
        return UNKNOWN_SCREEN_MESSAGE_ENVIRONMENT;
      }
    },
    [],
  );

  // 设备身份换了（重新注册、换店）：清空重来。身份暂时读不到（null）不算换，
  // 运行时每次重建都会先把它清成 null 再读回来。
  const lastIdentityRef = useRef<string | null>(identityKey);
  useEffect(() => {
    if (identityKey === null) return;
    if (lastIdentityRef.current === null) {
      lastIdentityRef.current = identityKey;
      return;
    }
    if (lastIdentityRef.current === identityKey) return;
    lastIdentityRef.current = identityKey;
    dispatch({ type: "reset" });
    setEpoch((current) => current + 1);
  }, [dispatch, identityKey]);

  const pollingEnabled = port !== null && authorized && online;
  useEffect(() => {
    // 设备已认证且在线、App 在前台时才拉取；后台不拉，回前台立即补一次。
    if (!port || !pollingEnabled) return undefined;
    let cancelled = false;
    let inFlight = false;
    let lastRunAtMs: number | null = null;

    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      lastRunAtMs = Date.now();
      try {
        // 带上次的指纹；启动后第一次是空串。
        const sync = await port.fetchPending(stateRef.current.hash);
        if (cancelled) return;
        // 列表变了才需要现读一次环境：新消息靠它决定弹大卡片还是消息条。
        const environment =
          sync.changed && sync.messages !== null && sync.messages.length > 0
            ? await sampleEnvironment(readEnvironmentRef.current)
            : {
                idle: stateRef.current.idle,
                cardBusy: stateRef.current.cardBusy,
                // 这一轮没有现读：不能凭它说「在收银」。
                selling: false,
              };
        if (cancelled) return;
        dispatch({
          type: "sync-received",
          nowMs: Date.now(),
          changed: sync.changed,
          hash: sync.hash,
          messages: sync.messages,
          serverTimeMs: sync.serverTimeMs,
          ...environment,
        });
      } catch {
        // 请求失败：屏幕上已有的消息原样保留，不清空，等下一轮再拉。
      } finally {
        inFlight = false;
      }
    };

    if (AppState.currentState === "active") void poll();
    const timer = setInterval(() => {
      if (AppState.currentState !== "active") return;
      const intervalMs = getBackgroundPollingIntervalMs(
        new Date(),
        SCREEN_MESSAGE_POLL_INTERVAL_MS,
      );
      if (!isBackgroundPollDue(Date.now(), lastRunAtMs, intervalMs)) return;
      void poll();
    }, SCREEN_MESSAGE_POLL_INTERVAL_MS);
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void poll();
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      subscription.remove();
    };
  }, [dispatch, epoch, pollingEnabled, port, sampleEnvironment]);

  const hasMessages = state.messages.length > 0;
  const form = state.form;

  useEffect(() => {
    // 屏幕上有消息时才盯着空闲状态：只读核验，不进租约、不改任何东西。
    if (!hasMessages) return undefined;
    let cancelled = false;
    const sample = () => {
      void sampleEnvironment(readEnvironment).then((environment) => {
        if (cancelled) return;
        dispatch({
          type: "environment-sampled",
          nowMs: Date.now(),
          ...environment,
        });
      });
    };
    sample();
    const timer = setInterval(
      sample,
      form === "card"
        ? SCREEN_MESSAGE_CARD_ENVIRONMENT_POLL_MS
        : SCREEN_MESSAGE_STRIP_ENVIRONMENT_POLL_MS,
    );
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [dispatch, epoch, form, hasMessages, readEnvironment, sampleEnvironment]);

  useEffect(() => {
    if (!hasMessages) return undefined;
    const tick = () => {
      const now = Date.now();
      dispatch({ type: "tick", nowMs: now });
      setNowMs((previous) =>
        Math.floor(now / AGE_REFRESH_BUCKET_MS) !==
        Math.floor(previous / AGE_REFRESH_BUCKET_MS)
          ? now
          : previous,
      );
    };
    setNowMs(Date.now());
    const timer = setInterval(tick, TICK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [dispatch, hasMessages]);

  const minimize = useCallback(
    () => dispatch({ type: "minimize-pressed", nowMs: Date.now() }),
    [dispatch],
  );
  const expand = useCallback(
    () => dispatch({ type: "strip-pressed", nowMs: Date.now() }),
    [dispatch],
  );
  const confirm = useCallback(() => {
    const current = selectScreenMessageView(stateRef.current);
    if (!current || current.ackStatus === "sending") return;
    const id = current.message.id;
    dispatch({ type: "ack-started", id });
    const context = ackContextRef.current;
    const activePort = portRef.current;
    const request = activePort
      ? activePort.acknowledge(id, {
          // 没人登录（收银员登录页）时两项都传 null。
          cashierId: context.cashier?.id ?? null,
          cashierName: context.cashier?.name ?? null,
          minimizeCount: current.minimizeCount,
          appVersion: context.appVersion,
        })
      : Promise.reject(new Error("SCREEN_MESSAGE_PORT_UNAVAILABLE"));
    request.then(
      (outcome) =>
        dispatch({ type: "ack-finished", nowMs: Date.now(), id, outcome }),
      // 没发成功：卡片留着，提示「网络不通，稍后再按一次」，不自动重试。
      () =>
        dispatch({
          type: "ack-finished",
          nowMs: Date.now(),
          id,
          outcome: "network-error",
        }),
    );
  }, [dispatch]);

  const view = authorized ? selectScreenMessageView(state) : null;
  // 没人登录时不显示比对照片：只留中性的提示条，登录后按当前形态弹出。
  const signInRequired =
    view?.message.faceHit !== undefined && cashier === null;
  const showCard = view?.form === "card" && !signInRequired;
  // 充气预定提醒的大卡片正开着时先不出来，等店员处理完那张再显示。
  const visible = useFloatingBoardSlot(
    "message",
    view ? (showCard ? "card" : "strip") : "none",
  );
  if (!view || !visible) return null;
  const ageMinutes = screenMessageAgeMinutes(
    view.message,
    nowMs,
    state.clockOffsetMs,
  );

  return (
    <View
      pointerEvents="box-none"
      style={styles.layer}
      testID="screen-message-layer"
    >
      {showCard ? (
        <ScreenMessageCard
          ageMinutes={ageMinutes}
          cashierName={cashier?.name ?? null}
          completedSale={completedSale}
          deviceCode={deviceCode}
          // 换了一条消息就重新挂载：图片序号、按住进度都从头开始。
          key={view.message.id}
          onConfirm={confirm}
          onMinimize={minimize}
          view={view}
        />
      ) : (
        <ScreenMessageStrip
          ageMinutes={ageMinutes}
          onExpand={expand}
          signInRequired={signInRequired}
          view={view}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  layer: {
    ...StyleSheet.absoluteFillObject,
    zIndex: SCREEN_MESSAGE_LAYER_Z_INDEX,
  },
});
