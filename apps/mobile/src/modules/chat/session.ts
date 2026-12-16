// 群聊的常驻部分，挂在外壳里：App 在前台就保持实时连接（不只在聊天页），底部页签的未读数才能及时更新。
import { useEffect, useMemo } from "react";
import { AppState } from "react-native";
import { useChatConnectionStore } from "./connection-store";
import { useChatCache, useChatUnreadTotal } from "./hooks";
import { createChatRealtime } from "./realtime";
import { connectChatRealtime } from "./realtime-connect";
import { useCallSession } from "./use-call";
import { useIntercomRuntime } from "./use-intercom";

/** 返回底部页签要显示的未读数。enabled 为 false 时不连接、不请求。 */
export function useChatSession(enabled: boolean): number {
  const cache = useChatCache();
  const unreadTotal = useChatUnreadTotal(enabled);
  const foreground = useChatConnectionStore((state) => state.foreground);
  // 对讲跟着群聊一起常驻：它的状态变化（被关、有人说话）也从这条实时连接来。
  const handleIntercomEvent = useIntercomRuntime(enabled);
  const handleCallEvent = useCallSession(enabled);

  useEffect(() => {
    const update = (state: string | null | undefined) => useChatConnectionStore.setState({ foreground: state !== "background" });
    update(AppState.currentState);
    const subscription = AppState.addEventListener("change", update);
    return () => subscription.remove();
  }, []);

  const realtime = useMemo(
    () =>
      createChatRealtime({
        connect: connectChatRealtime,
        onEvent: (name, payload) => {
          if (!handleIntercomEvent(name, payload) && !handleCallEvent(name, payload)) cache.handleEvent(name, payload);
        },
        onStateChange: (connection) => {
          useChatConnectionStore.setState({ connection });
          // 连上之前可能漏了消息、撤回和已读，全部重新核对一遍。
          if (connection === "online") cache.refreshAll();
        },
        schedule: (run, delayMs) => {
          const timer = setTimeout(run, delayMs);
          return () => clearTimeout(timer);
        },
        now: () => Date.now(),
      }),
    [cache, handleCallEvent, handleIntercomEvent],
  );

  // 切到后台要主动断开：系统把 App 挂起后，服务端约 30 秒才发现它断了，这段时间会当它在线，不发推送。
  useEffect(() => {
    if (!enabled || !foreground) return undefined;
    realtime.start();
    return () => realtime.stop();
  }, [enabled, foreground, realtime]);

  return unreadTotal;
}
