import { create } from "zustand";
import type { ChatConnectionState } from "./realtime";

interface ChatConnectionStore {
  connection: ChatConnectionState;
  /** App 在前台。iOS 下拉通知中心时是 inactive，仍算前台，不断开连接。 */
  foreground: boolean;
}

/** 由 session.ts 维护，页面只读。 */
export const useChatConnectionStore = create<ChatConnectionStore>(() => ({ connection: "connecting", foreground: true }));
