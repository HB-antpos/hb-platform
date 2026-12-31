// 对讲里只有本机知道的东西：谁正在说、手指有没有按着、本机这一次的编号。
// 服务端的状态（在不在班、开没开、几人在线）在 react-query 缓存里，见 use-intercom.ts。
import { create } from "zustand";
import type { IntercomLiveTalk, IntercomTarget } from "./intercom";

export interface IntercomToast {
  key: string;
  params?: Record<string, string>;
}

interface IntercomStore {
  /** 这个包带对讲原生层，而且系统的对讲功能在这台设备上能用。为 false 时所有对讲入口都不显示。 */
  supported: boolean;
  /** App 给这台手机生成的固定编号，用来认出「在另一台手机上开着」。 */
  deviceId: string | null;
  /** 本机正开着的这一次；没开着为空。 */
  localSessionId: string | null;
  /** 本机这一次开在哪个门店群。 */
  localConversationId: string | null;
  talk: IntercomLiveTalk | null;
  /** 按住说话时只对谁说；为空是对全店说。 */
  target: IntercomTarget | null;
  /** 刚结束的那一句：实时事件先说「结束了」，原生层才报「开始放」时不再亮起来。 */
  lastEndedTalkId: string | null;
  /** 手指正按着说话按钮（还没抢到，或者正在说）。 */
  pressing: boolean;
  /** 正在开 / 关，期间不重复点，也不和服务端对状态。 */
  busy: boolean;
  /** 本机这一次是被什么关掉的（在另一台手机上开了、下班、日结……）；自己关的为空。 */
  closedReason: string | null;
  /** 被关掉的那一次开在哪个门店群：管理员在几个门店群之间切，原因只写在那一个群的状态条上。 */
  closedConversationId: string | null;
  /** 聊天页底部停在按住说话（true）还是打字（false）。 */
  panel: boolean;
  /** 一句话的提示（有人在说、没有麦克风权限）；聊天页显示后清掉。 */
  toast: IntercomToast | null;
}

export const useIntercomStore = create<IntercomStore>(() => ({
  supported: false,
  deviceId: null,
  localSessionId: null,
  localConversationId: null,
  talk: null,
  target: null,
  lastEndedTalkId: null,
  pressing: false,
  busy: false,
  closedReason: null,
  closedConversationId: null,
  panel: true,
  toast: null,
}));
