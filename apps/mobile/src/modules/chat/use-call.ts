// 通话给界面用的 hook。流程在 call-runtime.ts，常驻的那部分（useCallSession）跟着群聊的实时连接挂在外壳里。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import type { CallKind, CallRecord } from "./call";
import { checkIncomingCall, handleCallEvent, joinOngoingCall, registerCallDevice, startCall } from "./call-runtime";
import { useCallStore, type CallPlan } from "./call-store";
import { chatApi } from "./client";
import { useChatConnectionStore } from "./connection-store";
import { retryUnlessAnswered } from "./errors";
import { useChatAccess, useChatMe, useMyGuid } from "./hooks";
import { chatKeys } from "./routes";

/** 能不能打电话：账号有权限，而且装的是带通话的安装包。为 false 时所有入口都不显示。 */
export function useCanCall(): boolean {
  const allowed = useChatAccess();
  const supported = useCallStore((state) => state.supported);
  return useChatMe().data?.canCall === true && allowed && supported;
}

/** 常驻部分：登记这台手机、回到前台时看有没有漏掉的来电。返回的函数处理实时连接上的通话事件。 */
export function useCallSession(enabled: boolean): (name: string, payload: unknown) => boolean {
  const myGuid = useMyGuid();
  const { t, language } = useAppTranslation("chat");
  const canCall = useCanCall() && enabled;
  const foreground = useChatConnectionStore((state) => state.foreground);
  const latest = useRef({ t, language, myGuid });
  latest.current = { t, language, myGuid };

  // 换了语言要重新交一遍：来电界面上的字存在原生层。登记失败不提示，下次回到前台再来。
  useEffect(() => {
    if (canCall && foreground) void registerCallDevice(latest.current).catch(() => undefined);
  }, [canCall, foreground, language, myGuid]);

  useEffect(() => {
    if (canCall && foreground) void checkIncomingCall(myGuid).catch(() => undefined);
  }, [canCall, foreground, myGuid]);

  return useCallback((name, payload) => handleCallEvent(name, payload, latest.current.myGuid), []);
}

/** 打电话、进一通还没结束的。出错时在屏幕底下提示，调用的地方不用管。 */
export function useCallActions() {
  const { t } = useAppTranslation("chat");
  const myGuid = useMyGuid();
  return useMemo(() => {
    const report = async (action: Promise<string | null>) => {
      const errorKey = await action;
      if (errorKey) useCallStore.setState({ toast: { key: errorKey } });
      return errorKey === null;
    };
    return {
      call: (kind: CallKind, plan: CallPlan) => report(startCall(t, myGuid, kind, plan)),
      join: (record: CallRecord) => report(joinOngoingCall(t, myGuid, record)),
    };
  }, [myGuid, t]);
}

/** 这个群里每个人能不能打。 */
export function useCallPeople(conversationId: string | null, enabled = true) {
  const myGuid = useMyGuid();
  return useQuery({
    queryKey: chatKeys.callPeople(myGuid, conversationId ?? ""),
    enabled: enabled && Boolean(conversationId) && Boolean(myGuid),
    queryFn: ({ signal }) => chatApi.callPeople(conversationId!, signal),
    retry: retryUnlessAnswered,
    // 谁正在通话变得快，每次打开都重取；先显示上一次的。
    staleTime: 0,
  });
}

/** 从新到旧，滑到底再取下一页。 */
export function useCallRecords(missed: boolean, enabled = true) {
  const myGuid = useMyGuid();
  return useInfiniteQuery({
    queryKey: [...chatKeys.callRecords(myGuid), missed],
    enabled: enabled && Boolean(myGuid),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => chatApi.callRecords(missed, pageParam, signal),
    // 还没结束的排在最前而且只在第一页，所以用这一页最后一条的时间往前翻。
    getNextPageParam: (page) => (page.hasMore ? page.items[page.items.length - 1]?.startedAt ?? null : null),
    retry: retryUnlessAnswered,
    staleTime: 0,
  });
}

/** 每秒走一次的钟，只在要用的时候走。 */
export function useSecondClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}
