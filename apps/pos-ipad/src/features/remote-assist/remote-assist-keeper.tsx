import { useEffect } from "react";
import { AppState } from "react-native";

import type { RemoteAssistService } from "./remote-assist-service";

/** 中心在线阈值 60 秒、心跳最小间隔 10 秒。 */
export const REMOTE_ASSIST_SYNC_INTERVAL_MS = 30_000;

/**
 * 收银页外壳里常驻（不渲染任何内容）：在线登录的收银员在位且 App 在前台时，
 * 每 30 秒登记（需要时）并发一次心跳。失败只影响远程协助，不打扰收银。
 */
export function RemoteAssistKeeper({ service }: Readonly<{ service: RemoteAssistService | null }>) {
  useEffect(() => {
    if (!service) return undefined;
    const tick = () => {
      if (AppState.currentState !== "active") return;
      void service.sync().catch(() => undefined);
    };
    tick();
    const timer = setInterval(tick, REMOTE_ASSIST_SYNC_INTERVAL_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") tick();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [service]);
  return null;
}
