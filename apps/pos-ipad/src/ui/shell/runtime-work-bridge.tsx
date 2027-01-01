import {
  getBackgroundPollingIntervalMs,
  isBackgroundPollDue,
} from "@hb/pos-domain/core/contracts/background-polling";
import { useEffect, useMemo, useRef } from "react";
import { AppState, type AppStateStatus } from "react-native";

import { usePosShellStore } from "./pos-shell-store";
import {
  RuntimeWorkController,
  type RuntimeBackgroundWorkPort,
} from "./runtime-work-controller";

import type { ExpoPosRuntimeServices } from "@/core/runtime/expo-pos-runtime";
import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import {
  APP_UPDATE_BACKGROUND_CHECK_INTERVAL_MS,
  AppUpdateBackgroundCheckScheduler,
} from "@/features/app-updates/app-update-background-check-scheduler";

/**
 * 设备运行状态心跳周期：后台设备管理页以 45 秒为在线阈值（夜间窗口放宽到 12 分钟，见 WPF #926），
 * 白天 30 秒一次，夜间由 background-polling 放慢到 5 分钟。
 */
const RUNTIME_STATUS_HEARTBEAT_INTERVAL_MS = 30_000;

/** 总部下发小票资料的定时检查周期。 */
const RECEIPT_PROFILE_SYNC_INTERVAL_MS = 60_000;

function isDeviceAuthorized(
  services: Pick<ExpoPosRuntimeServices, "device"> | null,
): boolean {
  return (
    services?.device === "authorized-online" ||
    services?.device === "authorized-local"
  );
}

/** 设备未认证（待注册/待审批/已锁定）时不暴露下发资料、收银端设置、促销与套装码清单同步，避免无凭据请求。 */
function toWorkPort(services: ExpoPosRuntimeServices): RuntimeBackgroundWorkPort {
  return isDeviceAuthorized(services)
    ? services
    : {
        ...services,
        receiptProfileSync: undefined,
        posSettingsSync: undefined,
        promotionSync: undefined,
        setCodeSync: undefined,
      };
}

export function RuntimeWorkBridge() {
  const runtime = usePosRuntime();
  const applicationLog = runtime.services?.applicationLog ?? null;
  const connectivity = usePosShellStore((state) => state.connectivity);
  const lastAppState = useRef<AppStateStatus>(AppState.currentState);
  const controller = useMemo(
    () =>
      runtime.services
        ? new RuntimeWorkController(toWorkPort(runtime.services))
        : null,
    [runtime.services],
  );
  // 控制器只在设备认证就绪后才带上下发资料同步入口；设备状态变化会换新 services，
  // 随之重建控制器并立即补一次同步，即「设备认证就绪后立即一次」。
  const receiptProfileEnabled = controller !== null && isDeviceAuthorized(runtime.services);

  useEffect(() => {
    if (!controller) return undefined;
    applicationLog?.onApplicationStarted();
    void controller.onApplicationStarted().catch((error: unknown) => {
      applicationLog?.record({
        level: "Error",
        message: "Runtime background work failed during application startup.",
        category: "runtime.background-work",
        error,
        properties: { trigger: "application-started" },
      });
      // 同步/外设队列保留了失败事实；后台触发器不能让 React 树崩溃。
    });
    return undefined;
  }, [applicationLog, controller]);

  useEffect(() => {
    // 前台常驻且在线时每 60 秒检查一次总部下发的小票资料；后台不轮询，回前台另有立即触发。
    if (!controller || !receiptProfileEnabled || connectivity !== "online") {
      return undefined;
    }
    // 夜间（22:00–06:00）放慢到 5 分钟（对齐 WPF #926）：基础定时器仍按 60 秒唤醒，
    // 距上次执行不足当前目标间隔时跳过；回前台、网络恢复等事件触发的同步不受影响。
    // 启动与网络恢复时本来就会立即同步一次，周期计时从挂载时刻起算。
    let lastRunAtMs: number | null = Date.now();
    const timer = setInterval(() => {
      if (AppState.currentState !== "active") return;
      const intervalMs = getBackgroundPollingIntervalMs(
        new Date(),
        RECEIPT_PROFILE_SYNC_INTERVAL_MS,
      );
      if (!isBackgroundPollDue(Date.now(), lastRunAtMs, intervalMs)) return;
      lastRunAtMs = Date.now();
      controller.onReceiptProfileTimer();
      // 促销规则搭同一个定时器：总部改促销后一分钟内自动生效（与 WPF 一致）。
      controller.onPromotionTimer();
    }, RECEIPT_PROFILE_SYNC_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [connectivity, controller, receiptProfileEnabled]);

  const runtimeStatus = runtime.services?.runtimeStatus ?? null;
  const deviceAuthorized = isDeviceAuthorized(runtime.services);

  useEffect(() => {
    // 运行期间定时后台检查更新（对齐 WPF）：收银平板常驻前台，只靠回前台检查会一整天都查不到新版本。
    // 只在前台且在线时检查；离线时不计时，联网恢复另有立即检查。
    if (!controller || connectivity !== "online") return undefined;
    const scheduler = new AppUpdateBackgroundCheckScheduler({
      canCheck: () => AppState.currentState === "active",
      check: async () => {
        const result = await controller.onAppUpdateTimer(
          APP_UPDATE_BACKGROUND_CHECK_INTERVAL_MS,
        );
        // 设备还没认证时 POS 策略接口本来就拿不到结果，不做 5 分钟快速重试，按正常节奏再查。
        return deviceAuthorized ? result : "ok";
      },
      onError: (error) => {
        applicationLog?.record({
          level: "Warning",
          message: "Scheduled app update check failed.",
          category: "app-update.background-check",
          error,
          properties: { trigger: "timer" },
        });
      },
    });
    scheduler.start();
    return () => scheduler.stop();
  }, [applicationLog, connectivity, controller, deviceAuthorized]);
  useEffect(() => {
    // 设备已认证且在线时上报运行状态心跳（在线、应用版本），后台设备管理页据此显示（对齐 WPF #613）。
    // 心跳是看板信息：失败只吞掉，绝不影响收银；后台不发，回前台立即补发一次。
    if (!runtimeStatus || !deviceAuthorized || connectivity !== "online") {
      return undefined;
    }
    let lastRunAtMs = Date.now();
    const send = () => {
      lastRunAtMs = Date.now();
      void runtimeStatus.report().catch(() => undefined);
    };
    if (AppState.currentState === "active") send();
    const timer = setInterval(() => {
      if (AppState.currentState !== "active") return;
      const intervalMs = getBackgroundPollingIntervalMs(
        new Date(),
        RUNTIME_STATUS_HEARTBEAT_INTERVAL_MS,
      );
      if (!isBackgroundPollDue(Date.now(), lastRunAtMs, intervalMs)) return;
      send();
    }, RUNTIME_STATUS_HEARTBEAT_INTERVAL_MS);
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") send();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [connectivity, deviceAuthorized, runtimeStatus]);

  useEffect(() => {
    if (!controller || connectivity === "checking") return undefined;
    applicationLog?.onNetworkChanged(connectivity === "online");
    void controller
      .onNetworkChanged(connectivity === "online")
      .catch((error: unknown) => {
        applicationLog?.record({
          level: "Error",
          message: "Runtime background work failed after network change.",
          category: "runtime.background-work",
          error,
          properties: { trigger: "network-change" },
        });
        // 网络恢复失败由 outbox 退避，不能在 UI 生命周期中强制重试。
      });
    return undefined;
  }, [applicationLog, connectivity, controller]);

  useEffect(() => {
    if (!controller) return undefined;
    const subscription = AppState.addEventListener("change", (next) => {
      const becameActive =
        next === "active" && lastAppState.current !== "active";
      lastAppState.current = next;
      if (becameActive) {
        applicationLog?.onForeground();
        void controller.onForeground().catch((error: unknown) => {
          applicationLog?.record({
            level: "Error",
            message: "Runtime background work failed after foreground resume.",
            category: "runtime.background-work",
            error,
            properties: { trigger: "foreground" },
          });
          // 前台恢复失败保持队列现状，主管可从同步/履约历史继续处理。
        });
      }
    });
    return () => subscription.remove();
  }, [applicationLog, controller]);

  return null;
}
