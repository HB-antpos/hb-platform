/** 服务端 intercom/open 成功后交给原生层的东西。 */
export type HBIntercomStartOptions = Readonly<{
  /** 群聊接口前缀，到 /chat-api/v1 为止（原生层在后面接 /intercom/rt/...）。 */
  apiBaseUrl: string;
  /** 对讲令牌（open 只返回这一次）。只能调 intercom/rt 下面的接口，对讲一关就作废。 */
  sessionToken: string;
  sessionId: string;
  conversationId: string;
  /** 锁屏对讲界面 / 常驻通知上显示的名字，一般是门店群名。 */
  channelName: string;
  /** 自己的账号编号：自己说的话不用再放给自己听。 */
  userGuid: string;
  /**
   * 安卓常驻通知上的字，按当前语言传（原生层没有 App 的翻译表）。
   * iOS 的锁屏界面是系统画的，只用得到 directed。
   */
  labels?: Readonly<{
    /** 有人点名只对我说时显示的名字，例如「{name}（只对你）」。两端都用。 */
    directed?: string;
    /** 通知类别的名字，例如「对讲」。 */
    channel?: string;
    /** 平时的标题，例如「对讲已开启」。 */
    status?: string;
    /** 有人说话时的标题，{name} 会换成说话人的名字。 */
    speaking?: string;
    /** 自己正在说话时的标题。 */
    talking?: string;
    /** 自己正在只对某个人说时的标题，{name} 会换成对方的名字。 */
    talkingTo?: string;
    /** 按钮：开始说话。 */
    talk?: string;
    /** 按钮：说完了。 */
    finish?: string;
    /** 按钮：关闭对讲。 */
    close?: string;
  }>;
}>;

export type HBIntercomStatus = Readonly<{
  /** 只有 iOS 会回：系统的对讲功能在这台设备上能不能用（模拟器上不能）。 */
  available?: boolean;
  /** 原生层认为对讲开着（有这一次的令牌，iOS 上还要已经在系统频道里）。 */
  joined: boolean;
  sessionId: string | null;
}>;

/** JS 从实时连接收到「有人开始说话」后转给原生层的内容。 */
export type HBIntercomTalkNotice = Readonly<{
  talkId: string;
  conversationId: string;
  speakerGuid: string;
  speakerName: string;
  /** 点名只对我说。 */
  directed: boolean;
}>;

/** 按住说话时说给谁听：某个人的账号编号；null 是全店。 */
export type HBIntercomTalkTarget = string | null;

export type HBIntercomTalkEvent = Readonly<{
  talkId: string;
  speakerGuid: string;
  speakerName: string;
  /** true = 自己抢到了话语权，正在录音上传；false = 正在放别人的声音。 */
  mine: boolean;
  /** 点名说的：自己说时是只对某个人说，听时是只对我说。 */
  directed: boolean;
  /** 自己点名说时对方的名字，其它情况是空字符串。 */
  recipientName: string;
}>;

export type HBIntercomTalkEndedEvent = Readonly<{ talkId: string; mine: boolean }>;

export type HBIntercomTalkRejectedEvent = Readonly<{
  /**
   * 服务端的错误码（CHAT_INTERCOM_BUSY、CHAT_INTERCOM_TARGET_OFFLINE、CHAT_TOO_MANY_REQUESTS ...），或原生层自己的：
   * CHAT_INTERCOM_NATIVE_BLOCKED（没有麦克风权限 / 系统不让录）、CHAT_INTERCOM_NATIVE_FAILED（网络不通等）。
   */
  errorCode: string;
  /** 服务端给的说明（有人在说时带对方名字），原生层自己的错误是空字符串。 */
  message: string;
}>;

export type HBIntercomSessionEndedEvent = Readonly<{
  sessionId: string;
  /**
   * user = 在锁屏界面 / 通知上关的；sessionEnded = 令牌已作废；local = JS 自己调了 stop；
   * 其它是服务端推送里带的原因（clockedOut、replaced ...）。
   */
  reason: string;
}>;

export type HBIntercomEvents = {
  onTalk(event: HBIntercomTalkEvent): void;
  onTalkEnded(event: HBIntercomTalkEndedEvent): void;
  onTalkRejected(event: HBIntercomTalkRejectedEvent): void;
  onSessionEnded(event: HBIntercomSessionEndedEvent): void;
};
