import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";

import type { PosRecoveryCenterSummaryService } from "@/core/runtime/recovery-center-pending-count";

/**
 * 销售页「恢复中心」入口的未结数量角标。
 *
 * - 只在页面聚焦时读取一次（进入销售页、从恢复中心 / 退货页 / 付款页回来），不轮询：
 *   处理动作都发生在别的页面，回到销售页必然触发聚焦，数字随之刷新。
 * - 例外是后台复核查到迟到的批准：这时收银员通常正停在销售页，由 summary.subscribe 通知重新读取。
 * - 读取失败（会话失效、账本异常等）一律不显示角标（0），绝不抛错、不影响收银。
 * - enabled 为 false（销售页尚未就绪）时不读取，也不显示。
 */
export function useRecoveryCenterPendingCount(
  summary: PosRecoveryCenterSummaryService | null | undefined,
  enabled: boolean,
): number {
  const [count, setCount] = useState(0);
  useFocusEffect(
    useCallback(() => {
      if (!summary || !enabled) {
        setCount(0);
        return undefined;
      }
      let active = true;
      const read = () => {
        void summary.countPending().then(
          (value) => {
            if (active) setCount(Number.isSafeInteger(value) && value > 0 ? value : 0);
          },
          () => {
            if (active) setCount(0);
          },
        );
      };
      read();
      const unsubscribe = summary.subscribe?.(read);
      return () => {
        active = false;
        unsubscribe?.();
      };
    }, [summary, enabled]),
  );
  return count;
}
