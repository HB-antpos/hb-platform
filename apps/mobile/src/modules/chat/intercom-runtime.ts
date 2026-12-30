// 对讲的运行部分：开 / 关、和原生层对状态、收实时事件和原生事件、退出登录时关闭。
// 判断写在 intercom.ts（纯函数），这里只做接线。不写日志：令牌不能进中心日志。
import { Platform } from "react-native";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import type { QueryClient } from "@tanstack/react-query";
import HBIntercom from "../../../modules/hb-intercom/src/HBIntercomModule";
import { chatApi, resolveChatEntry } from "./client";
import type { ChatTranslate } from "./display";
import { ChatError, chatErrorKey } from "./errors";
import {
  INTERCOM_MAX_TALK_MS,
  INTERCOM_REPLY_MS,
  applyIntercomPresence,
  closedIntercomState,
  intercomErrorKey,
  isIntercomOpenHere,
  isSameId,
  normalizeIntercomChanged,
  normalizeIntercomPresence,
  normalizeIntercomTalk,
  normalizeIntercomTalkEnded,
  planNativeSync,
  talkRejectKey,
  targetAfterTalk,
  toLiveTalk,
  type IntercomState,
  type IntercomTalk,
  type IntercomTarget,
} from "./intercom";
import { registerIntercomLogoutHook } from "./intercom-logout-hook";
import { loadIntercomDeviceId, loadIntercomPanel, saveIntercomPanel } from "./intercom-prefs";
import { useIntercomStore, type IntercomToast } from "./intercom-store";
import { chatKeys } from "./routes";

/** 退出登录时等服务端关对讲最多这么久，和注销推送一样。 */
const LOGOUT_CLOSE_TIMEOUT_MS = 3_000;

export interface IntercomContext {
  queryClient: QueryClient;
  myGuid: string;
  t: ChatTranslate;
}

export type IntercomOpenResult = { ok: true; state: IntercomState } | { ok: false; errorKey: string | null };

const store = useIntercomStore;
const stateKey = (ctx: IntercomContext) => chatKeys.intercom(ctx.myGuid);

const refreshState = (ctx: IntercomContext) => {
  void ctx.queryClient.invalidateQueries({ queryKey: stateKey(ctx) });
  void ctx.queryClient.invalidateQueries({ queryKey: chatKeys.intercomMembers(ctx.myGuid) });
};

export const showIntercomToast = (toast: IntercomToast | null) => store.setState({ toast });

async function vibrate(kind: "granted" | "refused") {
  try {
    // 懒加载：旧原生包里没有这个模块时静默跳过。
    const Haptics = await import("expo-haptics");
    if (kind === "granted") await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    else await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  } catch {
    // 没有震动马达、系统里关了触感反馈都属正常。
  }
}

/** 快到 30 秒时提醒一下；只震动不出声，声音会被自己的麦克风录进去。 */
export const warnTalkEnding = () => void vibrate("refused");

let prepared: Promise<string> | null = null;

/** 读出这台手机的固定编号和上次停在打字还是对讲，并确认系统的对讲功能能用。只做一次。 */
export function prepareIntercom(): Promise<string> {
  prepared ??= (async () => {
    const [deviceId, panel, status] = await Promise.all([
      loadIntercomDeviceId(),
      loadIntercomPanel(),
      HBIntercom ? HBIntercom.getStatus().catch(() => null) : null,
    ]);
    store.setState({
      deviceId,
      panel,
      // iOS 模拟器上系统对讲不可用（available 为 false），当作没有对讲。
      supported: Boolean(status && status.available !== false),
    });
    return deviceId;
  })();
  return prepared;
}

/** 底部停在按住说话还是打字，记到下次。 */
export function setIntercomPanel(panel: boolean) {
  if (store.getState().panel === panel) return;
  store.setState({ panel });
  saveIntercomPanel(panel);
}

async function hasMicrophone(ask: boolean): Promise<boolean> {
  const current = await getRecordingPermissionsAsync();
  if (current.granted) return true;
  if (!ask || !current.canAskAgain) return false;
  return (await requestRecordingPermissionsAsync()).granted;
}

const errorKeyOf = (error: unknown) => intercomErrorKey(error instanceof ChatError ? error.code : null, chatErrorKey(error));

// ---- 说给谁听

let replyTimer: ReturnType<typeof setTimeout> | undefined;

/** 只对这个人说；null 是对全店说。自动停在「只回给他」的，过 30 秒恢复全店。 */
export function setIntercomTarget(target: IntercomTarget | null) {
  clearTimeout(replyTimer);
  store.setState({ target });
  if (target?.reply) replyTimer = setTimeout(() => store.setState({ target: null }), INTERCOM_REPLY_MS);
}

/** 离开对讲面板：手指可能还按着，收不到松手，要自己结束；自己选的人也不留到下次，免得忘了还在只对一个人说。 */
export function leaveIntercomPanel() {
  endIntercomTalk();
  if (store.getState().target?.reply === false) setIntercomTarget(null);
}

// ---- 谁正在说

let talkTimer: ReturnType<typeof setTimeout> | undefined;

function showTalk(talk: IntercomTalk, myGuid: string) {
  const current = store.getState();
  if (isSameId(talk.talkId, current.lastEndedTalkId) || isSameId(talk.talkId, current.talk?.talkId)) return;
  const live = toLiveTalk(talk, myGuid, Date.now());
  store.setState({ talk: live });
  // 抢到话语权震一下。实时事件和原生事件谁先到不一定，放在这里两条路都只震一次。
  if (live.mine) void vibrate("granted");
  clearTimeout(talkTimer);
  // 结束的事件万一丢了，过了上限也要自己收起来，不能一直显示「正在说」。
  talkTimer = setTimeout(() => hideTalk(talk.talkId), INTERCOM_MAX_TALK_MS + 2_000);
}

function hideTalk(talkId: string) {
  const { talk, pressing, target } = store.getState();
  const current = isSameId(talk?.talkId, talkId);
  if (current) clearTimeout(talkTimer);
  if (talk && current) {
    const next = targetAfterTalk(talk, target);
    if (next !== target) setIntercomTarget(next);
  }
  store.setState({
    lastEndedTalkId: talkId,
    ...(current ? { talk: null, pressing: talk?.mine ? false : pressing } : {}),
  });
}

const clearLocal = (closedReason: string | null) => {
  clearTimeout(talkTimer);
  setIntercomTarget(null);
  const { localConversationId, closedConversationId } = store.getState();
  store.setState({
    localSessionId: null,
    localConversationId: null,
    talk: null,
    pressing: false,
    closedReason,
    // 原生层的「已结束」可能在本机清过以后才到，这时沿用上一次记的群。
    closedConversationId: closedReason ? localConversationId ?? closedConversationId : null,
  });
};

// ---- 开 / 关

/**
 * 开对讲：先要到麦克风权限，再让服务端开，最后把令牌交给原生层。
 * ask 为 false 是自动重开（见 syncIntercomNative），这时不弹权限框。
 * conversationId：在哪个门店群里开；为空是在班的那家店。管理员、店长没打卡手动开，靠它告诉服务端开哪家。
 * 本机正开着别的店时不用先关：服务端把旧的那次顶掉，原生层自己先退出旧频道再进新的。
 */
export async function openIntercom(
  ctx: IntercomContext,
  { ask, conversationId = null }: { ask: boolean; conversationId?: string | null },
): Promise<IntercomOpenResult> {
  const native = HBIntercom;
  if (!native || store.getState().busy) return { ok: false, errorKey: null };
  store.setState({ busy: true });
  try {
    const deviceId = await prepareIntercom();
    if (!(await hasMicrophone(ask))) return { ok: false, errorKey: "voice.permissionDenied" };
    const opened = await chatApi.openIntercom(deviceId, Platform.OS === "ios" ? "ios" : "android", conversationId);
    if (!opened) return { ok: false, errorKey: "intercom.errors.startFailed" };
    const { state, sessionToken } = opened;
    try {
      const entry = await resolveChatEntry(false);
      await native.start({
        apiBaseUrl: `${entry.baseUrl}/v1`,
        sessionToken,
        sessionId: state.sessionId!,
        conversationId: state.conversationId!,
        channelName: ctx.t("intercom.channel", { store: state.storeName }),
        userGuid: ctx.myGuid,
        labels: {
          channel: ctx.t("intercom.notification.channel"),
          status: ctx.t("intercom.notification.status"),
          speaking: ctx.t("intercom.notification.speaking"),
          talking: ctx.t("intercom.notification.talking"),
          directed: ctx.t("intercom.notification.directed"),
          talkingTo: ctx.t("intercom.notification.talkingTo"),
          talk: ctx.t("intercom.notification.talk"),
          finish: ctx.t("intercom.notification.finish"),
          close: ctx.t("intercom.notification.close"),
        },
      });
    } catch {
      // 原生层没起来：服务端那一次不能留着，否则同事看到「在线」，这台手机其实听不到。
      await chatApi.closeIntercom().catch(() => undefined);
      await native.stop().catch(() => undefined);
      refreshState(ctx);
      return { ok: false, errorKey: "intercom.errors.startFailed" };
    }
    // 之前发出去还没回来的查询是开之前的状态，回来了也不能用。
    await ctx.queryClient.cancelQueries({ queryKey: stateKey(ctx) });
    ctx.queryClient.setQueryData(stateKey(ctx), state);
    store.setState({
      localSessionId: state.sessionId,
      localConversationId: state.conversationId,
      closedReason: null,
      closedConversationId: null,
    });
    if (state.talk) showTalk(state.talk, ctx.myGuid);
    // 刚点完「开启对讲」时停在对讲。
    setIntercomPanel(true);
    return { ok: true, state };
  } catch (error) {
    refreshState(ctx);
    return { ok: false, errorKey: errorKeyOf(error) };
  } finally {
    store.setState({ busy: false });
  }
}

/**
 * 员工自己关，或者提示里点「这次不开」。先让服务端关：关不成就什么都不动，
 * 不然本机停了、服务端还开着，下次对状态时又会自动重开。返回出错时的文案键。
 */
export async function closeIntercom(ctx: IntercomContext): Promise<string | null> {
  if (store.getState().busy) return null;
  store.setState({ busy: true });
  try {
    await chatApi.closeIntercom();
    await HBIntercom?.stop().catch(() => undefined);
    clearLocal(null);
    await ctx.queryClient.cancelQueries({ queryKey: stateKey(ctx) });
    ctx.queryClient.setQueryData<IntercomState>(stateKey(ctx), (old) => (old ? closedIntercomState(old) : old));
    refreshState(ctx);
    return null;
  } catch (error) {
    return errorKeyOf(error);
  } finally {
    store.setState({ busy: false });
  }
}

// ---- 按住说话

export function beginIntercomTalk() {
  const native = HBIntercom;
  const { localSessionId, pressing, talk, target } = store.getState();
  if (!native || !localSessionId || pressing || talk) return;
  store.setState({ pressing: true });
  // 抢没抢到从原生事件回来（onTalk / onTalkRejected）。
  native.beginTalk(target?.userGuid ?? null).catch(() => {
    store.setState({ pressing: false });
    showIntercomToast({ key: "intercom.errors.talkFailed" });
  });
}

export function endIntercomTalk() {
  if (!store.getState().pressing) return;
  store.setState({ pressing: false });
  void HBIntercom?.endTalk().catch(() => undefined);
}

// ---- 和原生层对状态

let reopenTriedFor: string | null = null;

/** 每次拿到新的服务端状态后对一下。判断见 planNativeSync。 */
export async function syncIntercomNative(ctx: IntercomContext, state: IntercomState): Promise<void> {
  const native = HBIntercom;
  if (!native || store.getState().busy) return;
  const deviceId = await prepareIntercom();
  const status = await native.getStatus().catch(() => null);
  const latest = store.getState();
  // 等的时候可能已经点了开 / 关，或者来了更新的状态：这一份作废，新的那份会再对一次。
  if (!status || latest.busy || ctx.queryClient.getQueryData(stateKey(ctx)) !== state) return;
  switch (planNativeSync({ state, deviceId, localSessionId: latest.localSessionId, nativeSessionId: status.sessionId })) {
    case "adopt":
      store.setState({
        localSessionId: state.sessionId,
        localConversationId: state.conversationId,
        closedReason: null,
        closedConversationId: null,
      });
      break;
    case "stop":
      await native.stop().catch(() => undefined);
      // 本机原来开着、现在服务端说在别的手机上开着：被顶掉了。其它原因由 intercomChanged 带来。
      clearLocal(state.isOpen && latest.localSessionId ? "replaced" : latest.closedReason);
      break;
    case "reopen":
      // 只试一次，开不起来就停在「关着」，等员工自己点。
      if (isSameId(reopenTriedFor, state.sessionId)) return;
      reopenTriedFor = state.sessionId;
      // 带上群编号：手动开的那一次没有上班卡，服务端要靠它知道重开哪家。
      await openIntercom(ctx, { ask: false, conversationId: state.conversationId });
      return;
    case "none":
      break;
  }
  if (state.talk && isIntercomOpenHere(state, deviceId)) showTalk(state.talk, ctx.myGuid);
}

// ---- 事件

/** 群聊实时连接上的对讲事件。返回 true 表示是对讲的事件，不用再交给群聊缓存。 */
export function handleIntercomEvent(ctx: IntercomContext, name: string, payload: unknown): boolean {
  switch (name) {
    case "intercomChanged": {
      const { sessionId, reason } = normalizeIntercomChanged(payload);
      // 只在被关的是本机这一次时记原因；别的手机上的那一次不关这台的事。
      if (reason && isSameId(sessionId, store.getState().localSessionId)) store.setState({ closedReason: reason });
      refreshState(ctx);
      return true;
    }
    case "intercomPresence": {
      const event = normalizeIntercomPresence(payload);
      if (event) {
        ctx.queryClient.setQueryData<IntercomState>(stateKey(ctx), (old) => (old ? applyIntercomPresence(old, event) : old));
        void ctx.queryClient.invalidateQueries({ queryKey: chatKeys.intercomMembers(ctx.myGuid) });
      }
      return true;
    }
    case "intercomTalk": {
      const talk = normalizeIntercomTalk(payload);
      if (!talk || !store.getState().localSessionId) return true;
      showTalk(talk, ctx.myGuid);
      // App 开着时实时连接比推送先到，转给原生层去取声音；它会和推送按 talkId 去重，自己说的不放。
      void HBIntercom?.handleTalk(talk).catch(() => undefined);
      return true;
    }
    case "intercomTalkEnded": {
      const talkId = normalizeIntercomTalkEnded(payload);
      if (talkId) hideTalk(talkId);
      return true;
    }
    default:
      return false;
  }
}

/** 接原生层的事件。getContext 每次取最新的（换了语言、换了账号）。返回取消订阅。 */
export function attachIntercomNative(getContext: () => IntercomContext): () => void {
  const native = HBIntercom;
  if (!native) return () => undefined;
  const subscriptions = [
    native.addListener("onTalk", (event) => {
      const { localSessionId, talk } = store.getState();
      if (!localSessionId) return;
      showTalk({ ...event, conversationId: talk?.conversationId ?? currentConversationId(getContext()) }, getContext().myGuid);
    }),
    native.addListener("onTalkEnded", (event) => hideTalk(event.talkId)),
    native.addListener("onTalkRejected", (event) => {
      store.setState({ pressing: false });
      void vibrate("refused");
      const { talk: speaker, target } = store.getState();
      showIntercomToast(
        event.errorCode === "CHAT_INTERCOM_BUSY" && speaker && !speaker.mine && speaker.speakerName
          ? { key: "intercom.errors.busyNamed", params: { name: speaker.speakerName } }
          : event.errorCode === "CHAT_INTERCOM_TARGET_OFFLINE" && target?.displayName
            ? { key: "intercom.errors.targetOfflineNamed", params: { name: target.displayName } }
            : event.errorCode === "CHAT_INTERCOM_TARGET_IN_CALL" && target?.displayName
              ? { key: "intercom.errors.targetInCallNamed", params: { name: target.displayName } }
              : { key: talkRejectKey(event.errorCode) },
      );
      // 可能是没收到「有人开始说话」：重取一次，把正在说的人显示出来。
      refreshState(getContext());
    }),
    native.addListener("onSessionEnded", (event) => {
      // local 是 JS 自己调的 stop，已经处理过了。
      if (event.reason === "local") return;
      const selfClosed = event.reason === "user" || event.reason === "sessionEnded";
      clearLocal(selfClosed ? store.getState().closedReason : event.reason);
      refreshState(getContext());
    }),
  ];
  return () => subscriptions.forEach((subscription) => subscription.remove());
}

const currentConversationId = (ctx: IntercomContext): string =>
  ctx.queryClient.getQueryData<IntercomState>(stateKey(ctx))?.conversationId ?? "";

// ---- 退出登录

registerIntercomLogoutHook(async () => {
  const native = HBIntercom;
  if (!native) return;
  const status = await native.getStatus().catch(() => null);
  if (!status?.sessionId && !store.getState().localSessionId) return;
  // 先让服务端关（访问令牌这时还在），最多等 3 秒；等不到也要把本机停掉，不能带着上一个账号的对讲继续听。
  await Promise.race([
    chatApi.closeIntercom().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, LOGOUT_CLOSE_TIMEOUT_MS)),
  ]);
  await native.stop().catch(() => undefined);
  clearLocal(null);
});
