// 对讲给界面用的 hook。常驻的那部分（useIntercomRuntime）跟着群聊的实时连接挂在外壳里。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { chatApi } from "./client";
import { useChatConnectionStore } from "./connection-store";
import { retryUnlessAnswered } from "./errors";
import { useChatAccess, useMyGuid, useShouldPoll } from "./hooks";
import {
  describeIntercomBar,
  intercomBarOnlineCount,
  isSameId,
  type IntercomBarModel,
  type IntercomLiveTalk,
  type IntercomState,
} from "./intercom";
import {
  attachIntercomNative,
  closeIntercom,
  handleIntercomEvent,
  openIntercom,
  prepareIntercom,
  syncIntercomNative,
  type IntercomContext,
} from "./intercom-runtime";
import { useIntercomStore } from "./intercom-store";
import { chatKeys } from "./routes";
import type { ConversationSummary } from "./types";

/** 没连上实时通道时退回轮询。每次查询服务端都要问一遍主后台在不在班，所以连着的时候不轮询，靠事件。 */
const STATE_POLL_MS = 60_000;
/** 「谁在线」弹层开着时多久重取一次：没开对讲的人打卡上下班没有事件通知。 */
const MEMBERS_POLL_MS = 15_000;

function useIntercomContext(): IntercomContext {
  const queryClient = useQueryClient();
  const myGuid = useMyGuid();
  const { t } = useAppTranslation("chat");
  return useMemo(() => ({ queryClient, myGuid, t }), [queryClient, myGuid, t]);
}

/** 服务端的对讲状态。旧包（没有原生层）、没有群聊权限时不请求，返回 undefined，界面据此不显示对讲。 */
export function useIntercomState(): IntercomState | undefined {
  const myGuid = useMyGuid();
  const allowed = useChatAccess();
  const supported = useIntercomStore((state) => state.supported);
  const shouldPoll = useShouldPoll();
  const enabled = allowed && supported && Boolean(myGuid);
  const query = useQuery({
    queryKey: chatKeys.intercom(myGuid),
    enabled,
    queryFn: ({ signal }) => chatApi.intercomState(signal),
    retry: retryUnlessAnswered,
    staleTime: 30_000,
    refetchInterval: shouldPoll ? STATE_POLL_MS : false,
  });
  return enabled ? query.data : undefined;
}

/** 某个门店群谁开着对讲。键以 chatKeys.intercomMembers 开头，对讲事件来了按前缀一起作废。 */
export function useIntercomMembers(conversationId: string | null) {
  const myGuid = useMyGuid();
  return useQuery({
    queryKey: [...chatKeys.intercomMembers(myGuid), (conversationId ?? "").toLowerCase()],
    enabled: Boolean(conversationId) && Boolean(myGuid),
    queryFn: ({ signal }) => chatApi.intercomMembers(conversationId!, signal),
    retry: retryUnlessAnswered,
    refetchInterval: MEMBERS_POLL_MS,
  });
}

/**
 * 常驻部分：接原生层的事件、每次拿到新状态就和原生层对一下、回到前台重取。
 * 返回的 handleEvent 交给群聊的实时连接，对讲的事件由它处理。
 */
export function useIntercomRuntime(enabled: boolean): (name: string, payload: unknown) => boolean {
  const context = useIntercomContext();
  const contextRef = useRef(context);
  contextRef.current = context;
  const supported = useIntercomStore((state) => state.supported);
  const busy = useIntercomStore((state) => state.busy);
  const foreground = useChatConnectionStore((state) => state.foreground);
  const state = useIntercomState();
  const active = enabled && supported;

  useEffect(() => {
    if (enabled) void prepareIntercom().catch(() => undefined);
  }, [enabled]);

  useEffect(() => (active ? attachIntercomNative(() => contextRef.current) : undefined), [active]);

  // 回到前台：后台期间实时连接是断的，下班、日结、被顶掉都可能发生过。第一次进来由查询自己取，不重复。
  const wasForeground = useRef(foreground);
  useEffect(() => {
    const returned = foreground && !wasForeground.current;
    wasForeground.current = foreground;
    if (active && returned) {
      void contextRef.current.queryClient.invalidateQueries({ queryKey: chatKeys.intercom(contextRef.current.myGuid) });
    }
  }, [active, foreground]);

  useEffect(() => {
    if (active && state && !busy) void syncIntercomNative(contextRef.current, state);
  }, [active, busy, state]);

  return useCallback((name, payload) => handleIntercomEvent(contextRef.current, name, payload), []);
}

export function useIntercomActions() {
  const context = useIntercomContext();
  return useMemo(
    () => ({
      /** 员工自己点的开启：需要时会弹麦克风权限。在门店群里点的带上群编号，打卡后的提示不带（开在班的那家）。 */
      open: (conversationId?: string | null) => openIntercom(context, { ask: true, conversationId: conversationId ?? null }),
      /** 关闭，或者提示里的「这次不开」。返回出错时的文案键。 */
      close: () => closeIntercom(context),
    }),
    [context],
  );
}

export interface RoomIntercom {
  bar: IntercomBarModel;
  /** 对讲在这台手机上开着：底部可以切到按住说话。 */
  openHere: boolean;
  /** 这个群现在能开对讲（状态条上有开关）。 */
  usable: boolean;
  state: IntercomState | undefined;
  /** 这个群的编号：开启、看名单时带上。 */
  conversationId: string | null;
  /** 这个群是哪家店。 */
  storeName: string;
  /** 能点开看「谁开着对讲」时是现在的人数，不能看时为空。 */
  viewableCount: number | null;
  /** 开着的这一次是没打卡手动开的。 */
  manual: boolean;
}

/** 某个群的聊天页 / 群信息页要显示的对讲状态。 */
export function useRoomIntercom(conversation: Pick<ConversationSummary, "id" | "kind" | "isMember"> | undefined): RoomIntercom {
  const state = useIntercomState();
  const deviceId = useIntercomStore((store) => store.deviceId);
  const talk = useIntercomStore((store) => store.talk);
  const closedReason = useIntercomStore((store) => store.closedReason);
  const closedConversationId = useIntercomStore((store) => store.closedConversationId);
  return useMemo(() => {
    const conversationId = conversation?.id ?? null;
    const bar = describeIntercomBar({
      state,
      conversation,
      deviceId,
      talk,
      // 别的门店群那一次被关的原因，不写到这个群上。
      closedReason: closedConversationId && !isSameId(closedConversationId, conversationId) ? null : closedReason,
    });
    const here = Boolean(state?.available && isSameId(state.conversationId, conversationId));
    // 开在这台手机、而且就是这个群：管理员可能正开着别的店。
    const openHere = bar.kind === "on" || bar.kind === "talking";
    return {
      bar,
      usable: openHere || bar.kind === "off",
      openHere,
      state,
      conversationId,
      storeName: here
        ? state!.storeName
        : state?.otherGroups.find((group) => isSameId(group.conversationId, conversationId))?.storeName ?? "",
      viewableCount: intercomBarOnlineCount(bar),
      manual: openHere && Boolean(state?.manual),
    };
  }, [closedConversationId, closedReason, conversation, deviceId, state, talk]);
}

/** 这一句已经说了多久（毫秒），每 250 毫秒走一次。没人在说时是 0。 */
export function useTalkElapsed(talk: IntercomLiveTalk | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!talk) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [talk]);
  return talk ? Math.max(0, now - talk.sinceMs) : 0;
}
