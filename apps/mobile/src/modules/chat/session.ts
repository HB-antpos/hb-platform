// 群聊的常驻部分，挂在外壳里：App 在前台就保持实时连接（不只在聊天页），底部页签的未读数才能及时更新。
import { useEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/store/auth-store";
import { chatApi } from "./client";
import { useChatConnectionStore } from "./connection-store";
import { useChatAccess, useChatCache, useChatUnreadTotal, useConversationsOptions, useMyGuid } from "./hooks";
import { localHistoryOf, wipeLocalHistory } from "./local-history-runtime";
import { startHistorySync } from "./local-history-sync";
import { createChatRealtime } from "./realtime";
import { connectChatRealtime } from "./realtime-connect";
import { chatKeys } from "./routes";
import { useCallSession } from "./use-call";
import { useIntercomRuntime } from "./use-intercom";

/** 手机上存的聊天记录：谁登录就只留谁的，连上以后跟服务器核对、慢慢补齐。 */
function useLocalHistorySession(enabled: boolean) {
  const queryClient = useQueryClient();
  const myGuid = useMyGuid();
  const cache = useChatCache();
  const { queryKey, queryFn, staleTime } = useConversationsOptions();
  const allowed = useChatAccess();
  // 审核模式和纯设备登录（没有个人账号）碰都不碰它。
  const signedIn = useAuthStore(
    (state) => state.isAuthenticated && !state.iosReviewOfflineGuardActive && (state.sessionKind === "account" || state.sessionKind === "deviceAccount"),
  );
  const online = useChatConnectionStore((state) => state.foreground && state.connection === "online");

  useEffect(() => {
    if (!signedIn || !myGuid) return;
    // 打开时会删掉别人留下的和到期的。没有群聊权限的账号登录了，或者权限被收回了，整个删掉。
    if (allowed) void localHistoryOf(myGuid).prepare();
    else void wipeLocalHistory();
  }, [allowed, myGuid, signedIn]);

  // 列表的取法每次重画都是新的函数，用的时候再拿最新的，不能因此重新开始补。
  const conversations = useRef({ queryKey, queryFn, staleTime });
  useEffect(() => {
    conversations.current = { queryKey, queryFn, staleTime };
  });
  useEffect(() => {
    if (!enabled || !online || !myGuid) return undefined;
    return startHistorySync({
      history: localHistoryOf(myGuid),
      api: chatApi,
      loadConversations: () => queryClient.fetchQuery(conversations.current),
      onRecalled: cache.applyMissedRecalls,
      isBusy: () => queryClient.isFetching({ queryKey: chatKeys.all(myGuid) }) > 0,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
  }, [cache, enabled, myGuid, online, queryClient]);
}

/** 返回底部页签要显示的未读数。enabled 为 false 时不连接、不请求。 */
export function useChatSession(enabled: boolean): number {
  const cache = useChatCache();
  const unreadTotal = useChatUnreadTotal(enabled);
  useLocalHistorySession(enabled);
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
