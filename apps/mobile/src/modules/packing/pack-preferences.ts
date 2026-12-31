import { create } from "zustand";
import { AppAsyncStorage } from "@/shared/storage/async-storage";
import type { ScanCountMode } from "./types";

const STORAGE_KEY = "hbweb_packing_preferences";

interface PackPreferencesState {
  /** 装箱计数方式：换箱后沿用上一只箱的选择。 */
  scanMode: ScanCountMode;
  /** 自动添加：开 = 扫到就装入；关 = 先弹出来看已有数量，确认才装入。记在本机，默认开。 */
  autoAdd: boolean;
  /** 小标签（472 点宽）：与商品查询页的「小标签」开关同义，只在本次运行内记住。 */
  smallLabel: boolean;
  setScanMode: (mode: ScanCountMode) => void;
  setAutoAdd: (autoAdd: boolean) => void;
  toggleSmallLabel: () => void;
}

// 读盘完成前用户已经拨过开关：以用户这次的选择为准，不被旧值覆盖。
let changedBeforeHydrate = false;

export const usePackPreferences = create<PackPreferencesState>((set) => ({
  scanMode: "each",
  autoAdd: true,
  smallLabel: false,
  setScanMode: (scanMode) => set({ scanMode }),
  setAutoAdd: (autoAdd) => {
    changedBeforeHydrate = true;
    set({ autoAdd });
    void AppAsyncStorage.setObject(STORAGE_KEY, { autoAdd }).catch(() => undefined);
  },
  toggleSmallLabel: () => set((state) => ({ smallLabel: !state.smallLabel })),
}));

let hydratePromise: Promise<void> | null = null;

/** 进箱页时读一次本机的「自动添加」；没存过或读失败保持默认（开）。 */
export function hydratePackPreferences() {
  if (!hydratePromise) {
    hydratePromise = AppAsyncStorage.getObject<{ autoAdd?: unknown }>(STORAGE_KEY)
      .then((stored) => {
        if (!changedBeforeHydrate && stored?.autoAdd === false) usePackPreferences.setState({ autoAdd: false });
      })
      .catch(() => undefined);
  }
  return hydratePromise;
}

export function packPrintType(smallLabel: boolean) {
  return smallLabel ? "small" : null;
}
