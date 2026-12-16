import { requireOptionalNativeModule } from "expo";

/** video / voice。语音就是不开摄像头的视频，打到一半可以打开。 */
export type HBCallKind = "video" | "voice";

/** 原生层现在的情况。每次有变化都带完整的一份。 */
export interface HBCallSnapshot {
  call: {
    callId: string;
    /** 只管这一通的令牌。 */
    ticket: string;
    kind: HBCallKind;
    /** answering：已经按了接听，正在向群聊服务要进房令牌。 */
    phase: "ringing" | "answering" | "active";
    outgoing: boolean;
    /** 接听成功后群聊服务回的 CallJoined 原文（JSON）；打出去的电话由 JS 自己拿着，这里是 null。 */
    joined: string | null;
    muted: boolean;
    /** 安卓来电界面上点的是「用语音接」。 */
    cameraOff?: boolean;
  } | null;
  /** 可以开声音了。苹果要等系统说可以；安卓一直是 true。 */
  audioActive: boolean;
}

/**
 * hangup 我挂的；declined 我拒接；remote 对方或服务端先结束；missed 没接；failed 接听没成功；
 * answeredElsewhere 在另一台手机上接了；blocked 苹果勿扰模式挡掉了。
 */
export type HBCallEndReason = "hangup" | "declined" | "remote" | "missed" | "failed" | "answeredElsewhere" | "blocked";

/** 要登记到群聊服务的这台手机。pushToken 和 waitToken 只会有一个，苹果刚启动时可能都没有。 */
export interface HBCallDevice {
  deviceId: string;
  pushKind: string | null;
  pushToken: string | null;
  sandbox: boolean;
  waitToken: string | null;
}

export interface HBCallInvite {
  callId: string;
  ticket: string;
  kind: HBCallKind;
  callerGuid: string;
  callerName: string;
  conversationName: string;
  otherNames: string[];
  peopleCount: number;
  /** 响到什么时候，毫秒。 */
  ringUntil: number;
}

export interface HBCallRingChecks {
  notifications: boolean;
  /** 锁屏时能不能整屏显示来电（安卓 14 起要单独给）。 */
  fullScreen: boolean;
  /** 不受省电限制。 */
  battery: boolean;
  /** 有谷歌服务：来电走推送；没有的话靠 App 在后台等。 */
  google: boolean;
}

type HBCallEvents = {
  onCallChanged: (snapshot: HBCallSnapshot) => void;
  onCallEnded: (event: { callId: string; reason: HBCallEndReason }) => void;
  /** 推送令牌换了，要重新登记。 */
  onDeviceChanged: () => void;
};

export type HBCallNativeModule = {
  addListener<Name extends keyof HBCallEvents>(eventName: Name, listener: HBCallEvents[Name]): { remove(): void };
  /** 登录后调：记下接口地址和来电界面上的字，返回要登记的这台手机。 */
  configure(apiBaseUrl: string, labels: Record<string, string>): Promise<HBCallDevice>;
  /** 退出登录：正在打的挂掉，以后的来电不接。 */
  clear(): Promise<void>;
  /** 同步：第一帧就要知道有没有正在打的电话。 */
  getState(): HBCallSnapshot;
  /** App 开着时实时连接比推送先到，转过来；和推送按通话编号去重。 */
  handleInvite(invite: HBCallInvite): Promise<void>;
  /** 打出去的，或者中途加入成功的。 */
  startCall(options: { callId: string; ticket: string; kind: HBCallKind; title: string }): Promise<void>;
  /** reason 是 hangup 时原生层会告诉服务端；其它都是服务端或对方先结束的。 */
  endCall(callId: string, reason: HBCallEndReason): Promise<void>;
  /** keepOn 不息屏；nearEar 贴着耳朵自动黑屏。 */
  setScreen(keepOn: boolean, nearEar: boolean): Promise<void>;
  /** 现在走的是手机流量。 */
  isCellular(): Promise<boolean>;

  // ---- 只有苹果有

  /** 打出去的有人接了，系统从这时开始计时。 */
  setConnected?(callId: string): Promise<void>;
  /** 静音要和系统的来电界面一致，结果从 onCallChanged 回来。 */
  setMuted?(callId: string, muted: boolean): Promise<void>;
  setSpeaker?(on: boolean): Promise<void>;

  // ---- 只有安卓有

  /** 登记成功后调：没有谷歌服务的设备从这时起在后台等来电。 */
  registered?(): Promise<void>;
  /** 拿到麦克风、摄像头权限后调，前台服务补上这两种类型。 */
  refreshService?(): Promise<void>;
  isLocked?(): boolean;
  requestUnlock?(): Promise<void>;
  getRingChecks?(): Promise<HBCallRingChecks>;
  openRingSetting?(check: "notifications" | "fullScreen" | "battery"): Promise<void>;
};

/**
 * 可选发现：只有带通话原生层的新包才有这个模块；旧包、网页、测试环境拿到 null，
 * 调用方必须据此隐藏通话入口，也不能去加载 LiveKit（旧包里没有它的原生部分，一加载就报错）。
 */
export default requireOptionalNativeModule<HBCallNativeModule>("HBCall");
