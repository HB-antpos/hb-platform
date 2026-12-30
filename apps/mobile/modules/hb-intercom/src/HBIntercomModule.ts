// Expo SDK 58 起 expo-modules-core 只作为 expo 的内部依赖安装（不再提升到顶层 node_modules），
// 原生模块 API 统一从 expo 主包导入（expo 原样再导出同一实现）。
import { requireOptionalNativeModule } from "expo";

import type {
  HBIntercomEvents,
  HBIntercomStartOptions,
  HBIntercomStatus,
  HBIntercomTalkNotice,
  HBIntercomTalkTarget,
} from "./HBIntercom.types";

export type * from "./HBIntercom.types";

export type HBIntercomNativeModule = {
  addListener<Name extends keyof HBIntercomEvents>(
    eventName: Name,
    listener: HBIntercomEvents[Name],
  ): { remove(): void };
  /** 服务端 open 成功后调：记下令牌、加入系统对讲频道（iOS）/ 挂常驻通知（安卓）、上报推送令牌。 */
  start(options: HBIntercomStartOptions): Promise<void>;
  /** 只清本机并退出频道，不通知服务端：服务端的 close 由 JS 自己调。 */
  stop(): Promise<void>;
  getStatus(): Promise<HBIntercomStatus>;
  /** App 开着时实时连接比推送先到，收到「有人开始说话」就转过来；和推送按 talkId 去重。 */
  handleTalk(talk: HBIntercomTalkNotice): Promise<void>;
  /**
   * 按住说话，说给 target 听（null 是全店）。调用前要先拿到麦克风权限；抢没抢到从 onTalk / onTalkRejected 事件回来。
   * 锁屏和通知上的按钮不经过这里，那里选不了人，由服务端决定是回给刚点名的人还是对全店说。
   */
  beginTalk(target: HBIntercomTalkTarget): Promise<void>;
  /** 松手。 */
  endTalk(): Promise<void>;
};

/**
 * 可选发现：只有带对讲原生层的新包才有这个模块；旧包、网页、测试环境拿到 null，
 * 调用方必须据此隐藏对讲入口（群聊文字 / 图片 / 语音消息不受影响）。
 */
export default requireOptionalNativeModule<HBIntercomNativeModule>("HBIntercom");
