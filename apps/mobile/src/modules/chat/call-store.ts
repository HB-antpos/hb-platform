// 正在打的这一通电话。界面只读这里；改它的只有 call-runtime.ts。
import { create } from "zustand";
import type { CallInfo, CallKind, GonePerson } from "./call";
import type { CallTile } from "./call-media";
import type { ChatPerson } from "./types";

/**
 * starting 正在请服务端打出去；answering 按了接听，原生层正在要进房令牌；connecting 正在连通话服务器；
 * live 连上了；reconnecting 断了正在重连；over 没接通，停在「没有接听」那一屏。
 */
export type CallStage = "starting" | "answering" | "connecting" | "live" | "reconnecting" | "over";

/** 再打一次时用。 */
export interface CallPlan {
  conversationId: string;
  conversationName: string;
  people: ChatPerson[];
}

export interface LiveCall {
  /** 服务端还没回来时为空。 */
  callId: string | null;
  ticket: string | null;
  myGuid: string;
  kind: CallKind;
  outgoing: boolean;
  plan: CallPlan | null;
  info: CallInfo | null;
  stage: CallStage;
  /** 停在 over 时写什么。 */
  overKey: string | null;
  /** 服务端时间 − 手机时间。 */
  clockOffset: number;
  /** 这一屏从什么时候开始的，「正在响铃 0:08」用。 */
  sinceMs: number;
  /** 通话服务器上现在有谁，自己排最后。 */
  tiles: CallTile[];
  /** 刚刚没接、拒接、正忙的人，他们的格子留几秒写明原因。 */
  gone: GonePerson[];
  /** 我要不要开摄像头。切到后台会临时关，回来按这个恢复。 */
  cameraOn: boolean;
  frontCamera: boolean;
  muted: boolean;
  speaker: boolean;
  /** 我这边网络不好。 */
  weak: boolean;
  /** 正在用手机流量。 */
  cellular: boolean;
}

interface CallStore {
  /** 这个安装包带通话的原生部分。为 false 时所有通话入口都不显示。 */
  supported: boolean;
  /** 这台手机的固定编号，原生层生成。 */
  deviceId: string | null;
  live: LiveCall | null;
  /** 缩成小窗了。 */
  mini: boolean;
  /**
   * 锁着屏通话时 App 是盖在锁屏上面的。刚挂断、系统还没把它收回去的这一小会儿，
   * 用一块黑的挡住，不能让人看到 App 里的内容。
   */
  curtain: boolean;
  /** 一句话的提示，通话界面外面显示；显示完清掉。 */
  toast: { key: string; params?: Record<string, string> } | null;
}

export const useCallStore = create<CallStore>(() => ({
  supported: false,
  deviceId: null,
  live: null,
  mini: false,
  curtain: false,
  toast: null,
}));

/** 正在打电话（停在「没有接听」那一屏不算）。这时不能放语音、录语音：会抢走通话的声音。 */
export const isInCall = (): boolean => {
  const { live } = useCallStore.getState();
  return live !== null && live.stage !== "over";
};
