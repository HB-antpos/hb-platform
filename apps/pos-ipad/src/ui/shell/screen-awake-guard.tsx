import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import {
  type PropsWithChildren,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, StyleSheet } from "react-native";

import {
  loadPowerStateSource,
  type PowerStateSource,
  useBatteryState,
} from "./screen-power-state";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import { PosPanResponderView } from "@/ui/controls/pos-pan-responder-view";

/** 没接电源时，多久没人操作就不再强制常亮（之后由平板系统自己的屏幕超时熄屏）。 */
export const UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS = 30 * 60_000;

/** 多久查一次是否到点：到点后最多晚这么久放开，对 30 分钟的期限可以忽略。 */
export const SCREEN_AWAKE_CHECK_INTERVAL_MS = 30_000;

/** 常亮标记：全 App 只有这一处申请常亮，放开时按同一个标记释放。 */
export const SCREEN_AWAKE_TAG = "hb-pos-screen-awake";

/**
 * 是否在用电池。只认明确读到的「没接电源」：
 * 读不到状态、插着电但没在充（满电保护时系统报的是未知）都按接着电处理，保持常亮，行为与改动前一致。
 */
export function isRunningOnBattery(batteryState: string | undefined): boolean {
  return batteryState === "unplugged";
}

/** 距上次操作是否已满闲置期限。 */
export function isScreenIdleExpired(lastActivityAt: number, nowMs: number): boolean {
  return nowMs - lastActivityAt >= UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS;
}

export type ScreenAwakeGuardProps = PropsWithChildren<
  Readonly<{
    /** 测试注入。 */
    now?: () => number;
    /** 测试注入；不传时读原生模块，旧安装包没有这个模块时为 null（一直常亮）。 */
    powerStateSource?: PowerStateSource | null;
  }>
>;

/**
 * 收银屏常亮守卫：接着电时一直常亮；没接电源时，30 分钟没人操作就放开常亮，让屏幕熄灭省电。
 *
 * 中文注释：
 * 1. App 没有权限直接关屏，只能「不再要求常亮」。放开后由系统的屏幕超时接手，
 *    所以实际熄屏时间 = 闲置 30 分钟 + 平板自己的屏幕超时；系统设成「永不」的平板不会熄。
 * 2. 算作操作的：触摸屏幕（各页面自己的弹窗也算，事件沿组件树冒泡到这里）、扫码、拔掉电源那一刻、
 *    App 回到前台（屏幕熄灭后再点亮就是回到前台，重新常亮 30 分钟）。
 * 3. 放开之后只要有人真在操作，系统自己的计时会不断重置，屏幕不会在使用中熄掉；
 *    这里漏记某种操作（挂在本组件外层的主管授权弹窗、外接键盘打字）的后果只是晚一点恢复常亮。
 * 4. 触摸很频繁，所以只改时间戳、靠定时器判断到点，不在每次触摸时重新渲染。
 * 5. 这里只「旁观」触摸、从不接管：在触摸开始的捕获阶段记一下时间并返回 false，
 *    按钮、滚动、左滑等照常由各自的控件处理（触摸音也仍由它们负责）。
 *    用 PosPanResponderView 承载，是因为业务组件不允许直接在 View 上绑定触摸事件（触控审计）。
 */
export function ScreenAwakeGuard({
  children,
  now = Date.now,
  powerStateSource,
}: ScreenAwakeGuardProps) {
  const source = useMemo(
    () => (powerStateSource === undefined ? loadPowerStateSource() : powerStateSource),
    [powerStateSource],
  );
  const onBattery = isRunningOnBattery(useBatteryState(source));
  const scanner = usePosRuntime().services?.scanner.router ?? null;
  const lastActivityAtRef = useRef(now());
  const [idleExpired, setIdleExpired] = useState(false);

  const markActivity = useCallback(() => {
    lastActivityAtRef.current = now();
    // 值没变时 React 不会重新渲染，所以每次触摸都调用也没有开销。
    setIdleExpired(false);
  }, [now]);

  // 扫码不经过触摸事件（蓝牙 / 串口扫码枪连系统输入都不算），单独记一次操作。
  useEffect(() => {
    if (!scanner) return undefined;
    const unsubscribe = scanner.subscribe(markActivity);
    return () => {
      unsubscribe();
    };
  }, [markActivity, scanner]);

  useEffect(() => {
    if (!onBattery) return undefined;
    // 拔掉电源那一刻算一次操作：从这时起满 30 分钟没人碰才放开。
    markActivity();
    const timer = setInterval(() => {
      if (isScreenIdleExpired(lastActivityAtRef.current, now())) setIdleExpired(true);
    }, SCREEN_AWAKE_CHECK_INTERVAL_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") markActivity();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
      // 插回电源时清掉到点状态：否则下次拔电会带着上一次的结果，先放开一下再重新申请常亮。
      setIdleExpired(false);
    };
  }, [markActivity, now, onBattery]);

  const keepAwake = !onBattery || !idleExpired;

  useEffect(() => {
    if (!keepAwake) return undefined;
    activateKeepAwakeAsync(SCREEN_AWAKE_TAG).catch((error: unknown) => {
      // 申请常亮失败不影响收银，只是屏幕会按系统超时熄灭；记一条诊断方便排查。
      reportSwallowedError({ area: "screen-awake", action: "activate", error });
    });
    return () => {
      // 放开失败（多半是界面已经不在了）没有可做的补救，直接忽略。
      deactivateKeepAwake(SCREEN_AWAKE_TAG).catch(() => undefined);
    };
  }, [keepAwake]);

  const touchObserver = useMemo(
    () => ({
      onStartShouldSetResponderCapture: () => {
        markActivity();
        return false;
      },
    }),
    [markActivity],
  );

  return (
    <PosPanResponderView panHandlers={touchObserver} style={styles.fill}>
      {children}
    </PosPanResponderView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
