// 通话的运行部分：打、接、挂、断线、切后台，和原生层、通话服务器、群聊服务三边对状态。
// 放在模块里而不是 React 组件里：锁屏上接听时 App 没有界面，这里照样要把声音连上（见 index.js）。
// 判断写在 call.ts（纯函数）。不写日志：令牌不能进中心日志。
import { AppState, Platform } from "react-native";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import * as ImagePicker from "expo-image-picker";
import { queryClient } from "@/shared/api/query-client";
import HBCall, { type HBCallSnapshot } from "../../../modules/hb-intercom/src/HBCallModule";
import {
  callErrorKey,
  goneSince,
  isOverForMe,
  leftSince,
  newerCall,
  normalizeCall,
  normalizeCallInvite,
  normalizeCallJoined,
  othersIn,
  outcomeOf,
  titleOfPeople,
  userGuidOfTicket,
  type CallInfo,
  type CallInvitation,
  type CallKind,
  type CallOutcome,
  type CallRecord,
  type JoinedCall,
} from "./call";
import { registerCallLogoutHook } from "./call-logout-hook";
import { createCallMedia, setCallAudioActive, setCallSpeaker, type CallMedia } from "./call-media";
import { useCallStore, type CallPlan, type LiveCall } from "./call-store";
import { callTicketApi, chatApi, resolveChatEntry } from "./client";
import type { ChatTranslate } from "./display";
import { ChatError, chatErrorKey } from "./errors";
import { isSameUser } from "./messages";
import { chatKeys } from "./routes";
import { stopVoice } from "./voice-player";

/** 有人在响时勤问一点，别人接没接马上能看到；都接了以后只是防漏。 */
const CHECK_RINGING_MS = 4_000;
const CHECK_TALKING_MS = 15_000;
const LOGOUT_TIMEOUT_MS = 3_000;
/** 没接、拒接的人，格子留这么久再收掉。 */
const GONE_NOTE_MS = 4_000;
/** 隔这么久重新登记一次这台手机：服务端 60 天没见过就不再往这里响。 */
const REGISTER_EVERY_MS = 12 * 60 * 60_000;

const store = useCallStore;
const native = HBCall;

/** 正在打的这一通，界面不用知道的部分。换一通就换一个对象，老的回调对不上号就作废。 */
interface Session {
  media: CallMedia | null;
  /** 连上通话服务器了，可以开关摄像头。 */
  connected: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  connectedReported: boolean;
}

let session: Session | null = null;

const errorKeyOf = (error: unknown) => callErrorKey(error instanceof ChatError ? error.code : null, chatErrorKey(error));
const showToast = (key: string, params?: Record<string, string>) => store.setState({ toast: { key, params } });

function patch(change: Partial<LiveCall>) {
  const { live } = store.getState();
  if (live) store.setState({ live: { ...live, ...change } });
}

// ---- 权限

async function hasMicrophone(): Promise<boolean> {
  const current = await getRecordingPermissionsAsync();
  if (current.granted) return true;
  // 锁着屏接起来时弹不出询问。
  if (!current.canAskAgain || AppState.currentState !== "active") return false;
  return (await requestRecordingPermissionsAsync()).granted;
}

async function hasCamera(): Promise<boolean> {
  const current = await ImagePicker.getCameraPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain || AppState.currentState !== "active") return false;
  return (await ImagePicker.requestCameraPermissionsAsync()).granted;
}

// ---- 屏幕常亮、贴耳黑屏

let screenMode = "";

function applyScreen() {
  const { live } = store.getState();
  const talking = live !== null && live.stage !== "over";
  const watching = talking && (live.cameraOn || live.tiles.some((tile) => tile.video));
  const nearEar = talking && !watching && !live.speaker;
  const mode = `${watching}-${nearEar}`;
  if (mode === screenMode) return;
  screenMode = mode;
  void native?.setScreen(watching, nearEar).catch(() => undefined);
}
store.subscribe(applyScreen);

// ---- 开始和结束

function open(live: Pick<LiveCall, "kind" | "outgoing" | "plan" | "myGuid" | "stage"> & Partial<LiveCall>): Session {
  closeMedia();
  // 正在放的语音消息会占着声音。
  stopVoice();
  const next: Session = { media: null, connected: false, timer: undefined, connectedReported: false };
  session = next;
  store.setState({
    mini: false,
    curtain: false,
    toast: null,
    live: {
      callId: null,
      ticket: null,
      info: null,
      overKey: null,
      clockOffset: 0,
      sinceMs: Date.now(),
      tiles: [],
      gone: [],
      cameraOn: live.kind === "video",
      frontCamera: true,
      muted: false,
      speaker: live.kind === "video",
      weak: false,
      cellular: false,
      ...live,
    },
  });
  return next;
}

function closeMedia() {
  const closing = session;
  session = null;
  if (!closing) return;
  clearTimeout(closing.timer);
  void closing.media?.close();
}

/** 收掉本机的这一通。要不要告诉原生层、服务端，由调用的地方先做。 */
function finish(outcome: CallOutcome) {
  const { live } = store.getState();
  if (!live) return;
  closeMedia();
  if (outcome?.stay) {
    store.setState({ mini: false, live: { ...live, stage: "over", overKey: outcome.key, tiles: [], info: live.info } });
  } else {
    store.setState({ live: null, mini: false });
    if (outcome) showToast(outcome.key);
    if (native?.isLocked?.()) dropCurtain();
  }
  void queryClient.invalidateQueries({ queryKey: chatKeys.callRecords(live.myGuid) });
  if (live.info) {
    void queryClient.invalidateQueries({ queryKey: chatKeys.callPeople(live.myGuid, live.info.conversationId) });
  }
}

/** 锁着屏挂断：先用黑的挡住，等系统把 App 收回锁屏后面、用户自己解了锁再拿掉。 */
function dropCurtain() {
  store.setState({ curtain: true });
  const timer = setInterval(() => {
    if (store.getState().curtain && native?.isLocked?.()) return;
    clearInterval(timer);
    store.setState({ curtain: false });
  }, 500);
}

/** 我挂断。还没拿到编号时只收界面，编号回来以后 start 会自己告诉服务端。 */
export function hangUpCall() {
  const { live } = store.getState();
  if (!live) return;
  if (live.callId && live.stage !== "over") void native?.endCall(live.callId, "hangup").catch(() => undefined);
  finish(null);
}

/** 关掉「没有接听」那一屏。 */
export const dismissCall = () => finish(null);

// ---- 打出去、中途进去

async function ensureDeviceId(t: ChatTranslate): Promise<string | null> {
  const { deviceId } = store.getState();
  if (deviceId || !native) return deviceId;
  // 刚打开 App 就点了打电话，登记还没做完。
  const entry = await resolveChatEntry(false);
  const device = await native.configure(`${entry.baseUrl}/v1`, nativeLabels(t));
  store.setState({ deviceId: device.deviceId });
  return device.deviceId;
}

async function begin(
  t: ChatTranslate,
  live: { kind: CallKind; plan: CallPlan | null; myGuid: string; title: string },
  request: (deviceId: string) => Promise<JoinedCall | null>,
): Promise<string | null> {
  if (!native || session) return session ? "call.errors.alreadyInCall" : null;
  if (!(await hasMicrophone())) return "call.errors.microphone";
  const cameraOn = live.kind === "video" && (await hasCamera());
  // 等权限的时候可能正好有人打进来、接了。
  if (session) return "call.errors.alreadyInCall";
  const mine = open({ ...live, outgoing: true, stage: "starting", cameraOn });
  try {
    const deviceId = await ensureDeviceId(t);
    const joined = deviceId ? await request(deviceId) : null;
    if (!joined) throw new ChatError("CHAT_CALL_UNAVAILABLE");
    if (session !== mine) {
      // 还没打出去就点了取消：服务端已经在响对方了，替他挂掉。
      await callTicketApi.leave(joined.ticket).catch(() => undefined);
      return null;
    }
    await native.startCall({ callId: joined.call.id, ticket: joined.ticket, kind: live.kind, title: live.title });
    void join(mine, joined);
    return null;
  } catch (error) {
    if (session !== mine) return null;
    finish(null);
    return errorKeyOf(error);
  }
}

/** 打给这几个人。返回出错时的文案键。 */
export const startCall = (t: ChatTranslate, myGuid: string, kind: CallKind, plan: CallPlan): Promise<string | null> =>
  begin(t, { kind, plan, myGuid, title: titleOfPeople(t, plan.people, plan.conversationName) }, (deviceId) =>
    chatApi.startCall(plan.conversationId, kind, plan.people.map((person) => person.userGuid), deviceId),
  );

/** 从通话记录里进一通还没结束的。 */
export const joinOngoingCall = (
  t: ChatTranslate,
  myGuid: string,
  record: Pick<CallRecord, "id" | "kind" | "conversationName" | "others">,
): Promise<string | null> =>
  // 私聊打的电话没有群名，写对方的名字。
  begin(t, { kind: record.kind, plan: null, myGuid, title: record.conversationName || titleOfPeople(t, record.others, "") }, (deviceId) =>
    chatApi.joinCall(record.id, deviceId),
  );

// ---- 连通话服务器

async function join(mine: Session, joined: JoinedCall) {
  const { live } = store.getState();
  if (session !== mine || !live) return;
  patch({ callId: joined.call.id, ticket: joined.ticket, stage: "connecting" });
  acceptInfo(joined.call);
  if (session !== mine) return;
  void noteCellular(mine);
  const allowed = await hasMicrophone();
  if (session !== mine) return;
  if (!allowed) patch({ muted: true });
  try {
    const media = createCallMedia({
      onTiles: (tiles) => session === mine && patch({ tiles }),
      onReconnecting: (reconnecting) => session === mine && patch({ stage: reconnecting ? "reconnecting" : "live" }),
      onWeak: (weak) => session === mine && patch({ weak }),
      onClosed: (reason) => session === mine && void handleClosed(reason),
    });
    mine.media = media;
    const { speaker, muted } = store.getState().live!;
    await media.connect(joined.mediaUrl, joined.mediaToken, { speaker, muted });
  } catch {
    if (session !== mine) return;
    endWith({ stay: false, key: "call.outcome.connectFailed" });
    return;
  }
  if (session !== mine) return;
  mine.connected = true;
  patch({ stage: "live" });
  if (!allowed) showToast("call.errors.microphone");
  await native?.refreshService?.().catch(() => undefined);
  await applyCamera();
}

/** 服务端那边我还在，是这台手机撑不下去了：告诉服务端，再收掉。 */
function endWith(outcome: CallOutcome) {
  const { live } = store.getState();
  if (live?.callId) void native?.endCall(live.callId, "hangup").catch(() => undefined);
  finish(outcome);
}

async function handleClosed(reason: "replaced" | "removed" | "lost") {
  const mine = session;
  const { live } = store.getState();
  if (!mine || !live) return;
  if (reason === "replaced") {
    // 在另一台手机上进来了：这台收掉就行，不能告诉服务端「我挂了」，那会把另一台也挂掉。
    if (live.callId) void native?.endCall(live.callId, "answeredElsewhere").catch(() => undefined);
    finish({ stay: false, key: "call.errors.answeredElsewhere" });
    return;
  }
  // 电话结束了、被移出群了：问一下服务端是哪种，好写对提示。
  await checkServer(mine);
  if (session === mine) endWith({ stay: false, key: "call.outcome.lost" });
}

async function noteCellular(mine: Session) {
  const cellular = await native?.isCellular().catch(() => false);
  if (session === mine && cellular) patch({ cellular });
}

// ---- 服务端说这通电话现在怎么样

function acceptInfo(incoming: CallInfo) {
  const mine = session;
  const { live } = store.getState();
  if (!mine || !live || !isSameUser(live.callId, incoming.id)) return;
  const info = newerCall(live.info, incoming);
  if (info !== live.info) patch({ info, clockOffset: info.serverTime - Date.now() });
  if (live.outgoing && info.answeredAt !== null && !mine.connectedReported) {
    mine.connectedReported = true;
    void native?.setConnected?.(info.id).catch(() => undefined);
  }
  if (isOverForMe(info, live.myGuid)) {
    void native?.endCall(info.id, "remote").catch(() => undefined);
    finish(outcomeOf(info, live.myGuid));
    return;
  }
  if (info !== live.info) noteChanges(mine, live, info);
  clearTimeout(mine.timer);
  const ringing = othersIn(info, live.myGuid).some((person) => person.state === "ringing");
  mine.timer = setTimeout(() => void checkServer(mine), ringing ? CHECK_RINGING_MS : CHECK_TALKING_MS);
}

/** 几个人一起时有人没接、有人走了：没接的写在他那一格里，走了的底下弹一句。 */
function noteChanges(mine: Session, before: LiveCall, info: CallInfo) {
  const gone = goneSince(before.info, info, before.myGuid);
  if (gone.length > 0) {
    patch({ gone: [...before.gone, ...gone] });
    setTimeout(() => {
      const { live } = store.getState();
      if (session === mine && live) patch({ gone: live.gone.filter((person) => !gone.includes(person)) });
    }, GONE_NOTE_MS);
  }
  const [left] = leftSince(before.info, info, before.myGuid);
  if (left) showToast("call.tips.left", { name: left.displayName });
}

/** 主动问一次。实时连接在后台是断的，靠它知道别人接没接、电话还在不在。 */
async function checkServer(mine: Session) {
  const ticket = store.getState().live?.ticket;
  if (session !== mine || !ticket) return;
  try {
    const info = await callTicketApi.current(ticket);
    if (session === mine && info) acceptInfo(info);
  } catch (error) {
    if (session !== mine) return;
    if (error instanceof ChatError && error.status === 401) {
      const callId = store.getState().live?.callId;
      if (callId) void native?.endCall(callId, "remote").catch(() => undefined);
      finish(null);
      return;
    }
    clearTimeout(mine.timer);
    mine.timer = setTimeout(() => void checkServer(mine), CHECK_RINGING_MS);
  }
}

// ---- 通话里的几个按钮

export function setCallMuted(muted: boolean) {
  const { live } = store.getState();
  if (!live || live.muted === muted) return;
  if (live.callId) void native?.setMuted?.(live.callId, muted).catch(() => undefined);
  applyMuted(muted);
}

function applyMuted(muted: boolean) {
  patch({ muted });
  const media = session?.connected ? session.media : null;
  media?.setMuted(muted).catch(() => {
    // 没有麦克风权限时打不开。
    patch({ muted: true });
    showToast("call.errors.microphone");
  });
}

/** 摄像头要不要真的开着：自己开了，而且 App 在前台（切走以后系统会收回摄像头，别人只会看到定住的画面）。 */
async function applyCamera() {
  const mine = session;
  const { live } = store.getState();
  if (!mine?.connected || !live) return;
  try {
    await mine.media?.setCamera(live.cameraOn && AppState.currentState === "active", live.frontCamera);
  } catch {
    if (session === mine) {
      patch({ cameraOn: false });
      showToast("call.errors.camera");
    }
  }
}

export async function setCallCamera(on: boolean) {
  const mine = session;
  if (on && !(await hasCamera())) {
    showToast("call.errors.camera");
    return;
  }
  if (session !== mine) return;
  patch({ cameraOn: on });
  if (on) await native?.refreshService?.().catch(() => undefined);
  await applyCamera();
}

export function flipCallCamera() {
  const { live } = store.getState();
  if (!live?.cameraOn) return;
  const frontCamera = !live.frontCamera;
  patch({ frontCamera });
  if (session?.connected) void session.media?.flip(frontCamera).catch(() => undefined);
}

export function setSpeaker(on: boolean) {
  patch({ speaker: on });
  if (session?.connected) void setCallSpeaker(on).catch(() => undefined);
}

/** 通话里加人。返回出错时的文案键。 */
export async function inviteToCall(userGuids: string[]): Promise<string | null> {
  const mine = session;
  const ticket = store.getState().live?.ticket;
  if (!mine || !ticket) return null;
  try {
    const info = await callTicketApi.invite(ticket, userGuids);
    if (session === mine && info) acceptInfo(info);
    return null;
  } catch (error) {
    return errorKeyOf(error);
  }
}

/** 锁着屏时不能看通话以外的东西（App 的内容、群里有谁）：先请人解锁。返回 true 表示还锁着。 */
export function askUnlock(): boolean {
  if (!native?.isLocked?.()) return false;
  void native.requestUnlock?.().catch(() => undefined);
  return true;
}

/** 缩成小窗。 */
export function minimizeCall() {
  if (!askUnlock()) store.setState({ mini: true });
}

export const expandCall = () => store.setState({ mini: false });

// ---- 原生层的事件

let lastNativeMuted = false;

function applySnapshot({ call, audioActive }: HBCallSnapshot) {
  setCallAudioActive(audioActive);
  if (!call || call.phase === "ringing") return;
  const { live } = store.getState();
  if (call.outgoing) {
    if (!session) {
      // JS 重新加载过（热更新重启）：进房令牌没了，接不回去，只能挂掉。
      void native?.endCall(call.callId, "hangup").catch(() => undefined);
    }
  } else if (!session || !isSameUser(live?.callId, call.callId)) {
    open({
      callId: call.callId,
      ticket: call.ticket,
      kind: call.kind,
      myGuid: userGuidOfTicket(call.ticket),
      outgoing: false,
      plan: null,
      stage: "answering",
      cameraOn: call.kind === "video" && !call.cameraOff,
      muted: call.muted,
    });
    lastNativeMuted = call.muted;
  }
  if (call.joined && session && store.getState().live?.stage === "answering") {
    const joined = parseJoined(call.joined);
    if (joined) void join(session, joined);
    else endWith({ stay: false, key: "call.outcome.connectFailed" });
  }
  // 在系统的来电界面上按了静音。只认变化，免得把刚在 App 里按的又改回去。
  if (call.muted !== lastNativeMuted) {
    lastNativeMuted = call.muted;
    if (store.getState().live?.muted !== call.muted) applyMuted(call.muted);
  }
}

function parseJoined(text: string): JoinedCall | null {
  try {
    return normalizeCallJoined(JSON.parse(text));
  } catch {
    return null;
  }
}

/** 在锁屏、通知上挂断的，或者接听没成功。JS 自己挂的这时 live 已经是空的，什么都不用做。 */
function handleNativeEnded(callId: string, reason: string) {
  const { live } = store.getState();
  if (!live || live.stage === "over" || !isSameUser(live.callId, callId)) {
    // 响着没接起来的也要刷新未接。
    void queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === "chat" && queryKey[2] === "callRecords" });
    return;
  }
  finish(
    reason === "failed"
      ? { stay: false, key: "call.outcome.connectFailed" }
      : reason === "answeredElsewhere"
        ? { stay: false, key: "call.errors.answeredElsewhere" }
        : null,
  );
}

/** App 一启动（包括没有界面时）调一次。 */
export function attachCallNative() {
  if (!native) return;
  store.setState({ supported: true });
  native.addListener("onCallChanged", applySnapshot);
  native.addListener("onCallEnded", ({ callId, reason }) => handleNativeEnded(callId, reason));
  native.addListener("onDeviceChanged", () => {
    registeredKey = "";
    void registerCallDevice().catch(() => undefined);
  });
  AppState.addEventListener("change", (state) => {
    // 苹果下拉控制中心时是 inactive，不用关摄像头。
    if (state === "active" || state === "background") void applyCamera();
  });
  applySnapshot(native.getState());
}

// ---- 群聊实时连接上的事件

const ring = ({ call, ticket }: CallInvitation, myGuid: string) => {
  const mine = call.participants.find((person) => isSameUser(person.userGuid, myGuid));
  if (!native || mine?.state !== "ringing") return;
  const caller = mine.invitedBy ?? call.startedBy;
  const others = othersIn(call, myGuid);
  void native
    .handleInvite({
      callId: call.id,
      ticket,
      kind: call.kind,
      callerGuid: caller.userGuid,
      callerName: caller.displayName,
      conversationName: call.conversationName,
      // 和推送里的算法一样（CallService.RingAsync）。
      otherNames: others.filter((person) => !isSameUser(person.userGuid, caller.userGuid)).map((person) => person.displayName).slice(0, 3),
      peopleCount: others.length + 1,
      // 按手机自己的钟算还能响多久。
      ringUntil: Date.now() + Math.max(0, (call.ringUntil ?? call.serverTime) - call.serverTime),
    })
    .catch(() => undefined);
};

/** 返回 true 表示是通话的事件，不用再交给群聊缓存。 */
export function handleCallEvent(name: string, payload: unknown, myGuid: string): boolean {
  if (name === "callIncoming") {
    const invite = normalizeCallInvite(payload);
    if (invite) ring(invite, myGuid);
    return true;
  }
  if (name !== "callChanged") return false;
  const info = normalizeCall(payload);
  if (info) {
    acceptInfo(info);
    void queryClient.invalidateQueries({ queryKey: chatKeys.callRecords(myGuid) });
    void queryClient.invalidateQueries({ queryKey: chatKeys.callPeople(myGuid, info.conversationId) });
  }
  return true;
}

/** 回到前台、刚登录：推送可能丢了，问一下有没有正在响我的。 */
export async function checkIncomingCall(myGuid: string): Promise<void> {
  if (!native || session) return;
  const invite = await chatApi.activeCall();
  if (invite) ring(invite, myGuid);
}

// ---- 登记这台手机能接电话

export interface CallRegistrant {
  t: ChatTranslate;
  language: string;
  myGuid: string;
}

let registrant: CallRegistrant | null = null;
/** 上次登记的是哪个账号、什么语言；推送令牌换了、退出登录时清空。 */
let registeredKey = "";
let registeredAt = 0;

/** 进主界面、换语言、每次回到前台时带参数调，没变化而且不久前登记过就跳过。推送令牌换了时不带参数，用上次的。 */
export async function registerCallDevice(next?: CallRegistrant): Promise<void> {
  if (next) registrant = next;
  const current = registrant;
  if (!native || !current) return;
  const key = `${current.myGuid}:${current.language}`;
  if (key === registeredKey && Date.now() - registeredAt < REGISTER_EVERY_MS) return;
  const entry = await resolveChatEntry(false);
  if (registrant !== current) return;
  const device = await native.configure(`${entry.baseUrl}/v1`, nativeLabels(current.t));
  store.setState({ deviceId: device.deviceId });
  // 苹果刚启动时推送令牌还没到，到了会有 onDeviceChanged。
  if (!device.pushToken && !device.waitToken) return;
  if (registrant !== current) return;
  await chatApi.registerCallDevice({ ...device, platform: Platform.OS === "ios" ? "ios" : "android" });
  if (registrant !== current) return;
  registeredKey = key;
  registeredAt = Date.now();
  await native.registered?.();
}

/** 让服务端过 10 秒往这台手机打一个试响。返回出错时的文案键。 */
export async function testRingThisPhone(): Promise<string | null> {
  const { deviceId } = store.getState();
  // 还没登记上（刚装好、推送令牌没拿到）就响不了。
  if (!deviceId || !registeredKey) {
    await registerCallDevice().catch(() => undefined);
    if (!registeredKey) return "call.check.notReady";
  }
  try {
    await chatApi.testRing(store.getState().deviceId ?? "");
    return null;
  } catch (error) {
    return errorKeyOf(error);
  }
}

const NATIVE_LABELS = [
  "testCaller", "testHint", "callerWithOthers", "video", "voice", "incomingVideo", "incomingVoice", "others",
  "nameSeparator", "alsoCalled", "alsoCalledMore", "answer", "voiceOnly", "decline", "hangUp", "connecting", "ongoing",
  "ringChannel", "ongoingChannel", "waitChannel", "waitTitle", "waitText",
] as const;

/** 来电界面和通知由原生层画，锁屏时没有 JS，所以先把这些字给它存着。 */
const nativeLabels = (t: ChatTranslate) => Object.fromEntries(NATIVE_LABELS.map((key) => [key, t(`call.native.${key}`)]));

// 退出登录、切换账号都会走这里，访问令牌这时还是旧账号的。
registerCallLogoutHook(async () => {
  registrant = null;
  registeredKey = "";
  if (!native) return;
  const { deviceId } = store.getState();
  hangUpCall();
  if (deviceId) {
    // 最多等 3 秒，到点就取消：不能拖到换完账号才发出去，那会把新账号的登记删掉。
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), LOGOUT_TIMEOUT_MS);
    await chatApi.removeCallDevice(deviceId, abort.signal).catch(() => undefined);
    clearTimeout(timer);
  }
  await native.clear().catch(() => undefined);
  store.setState({ toast: null });
});
