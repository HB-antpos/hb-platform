import { create } from "zustand";

interface HolidayAlignState {
  /** 打开开关的账号；null 表示关闭。按账号记，换人登录后仍是默认关闭。 */
  enabledAccount: string | null;
  setEnabledAccount: (account: string | null) => void;
}

/**
 * 「按节日对比同期」开关：离开报表页后整个页面会重建，状态必须放在页面之外才能保留。
 * 只存内存不落盘，重启 App 后回到默认关闭。
 */
export const useHolidayAlignStore = create<HolidayAlignState>((set) => ({
  enabledAccount: null,
  setEnabledAccount: (enabledAccount) => set({ enabledAccount }),
}));
