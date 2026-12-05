import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchPosApiEntryStores } from "@/modules/device-management/api";
import {
  fetchMainApiEntryUsage,
  fetchPosApiEntryUsage,
  updatePosApiEntryStores,
} from "@/modules/device-management/pos-api-entry-api";
import { POS_API_ENTRY_POLL_INTERVAL_MS } from "@/modules/device-management/pos-api-entry-logic";
import {
  POS_API_ENTRY_USAGE_REFRESH_INTERVAL_MS,
  type MainApiEntryUsageQuery,
  type PosApiEntryUsageQuery,
} from "@/modules/device-management/pos-api-entry-usage-logic";
import type { PosApiEntryMode } from "@/modules/device-management/runtime-presentation";

/**
 * 与 hooks.ts 里 usePosApiEntryPreferredModes 的 queryKey 相同（设备卡片靠那份缓存判断「回退中」）。
 * 本视图的分店列表挂在它下面（多一段 "list"），保存成功后按这个前缀失效，两份缓存一起刷新。
 */
export const POS_API_ENTRY_STORES_QUERY_KEY = ["deviceManagementPosApiEntryStores"] as const;

/** 「收银入口」视图的分店列表：每 30 秒自动刷新一次（与 Web 一致），只在视图打开时请求。 */
export function usePosApiEntryStores(enabled = true) {
  return useQuery({
    queryKey: [...POS_API_ENTRY_STORES_QUERY_KEY, "list"] as const,
    enabled,
    refetchInterval: enabled ? POS_API_ENTRY_POLL_INTERVAL_MS : false,
    // 没有 storeGuid 的行无法提交修改，不进入本视图（与 Web 的归一化规则一致）
    queryFn: async () => (await fetchPosApiEntryStores()).filter((item) => item.storeGuid),
  });
}

/** 批量修改首选入口。成功后先等列表刷新完成再结束（确认弹层关闭时看到的就是新数据）。 */
export function useUpdatePosApiEntryStores() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ storeGuids, mode }: { storeGuids: readonly string[]; mode: PosApiEntryMode }) =>
      updatePosApiEntryStores(storeGuids, mode),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: POS_API_ENTRY_STORES_QUERY_KEY }),
  });
}

/**
 * 收银端 POS API 的线路用量。筛选条件变化时先保留上一份结果（新数据回来前不闪空），每分钟自动刷新一次。
 * 收银端与主 API 各用各的缓存：切换来源时不会把另一边的旧数据错配到当前来源下。
 */
export function usePosApiEntryUsage(query: PosApiEntryUsageQuery, enabled: boolean) {
  return useQuery({
    queryKey: ["deviceManagementPosApiEntryUsage", query] as const,
    enabled,
    placeholderData: keepPreviousData,
    refetchInterval: enabled ? POS_API_ENTRY_USAGE_REFRESH_INTERVAL_MS : false,
    queryFn: () => fetchPosApiEntryUsage(query),
  });
}

/** 主 API（Web 后台 + 员工 App）的线路用量，行为同上。 */
export function useMainApiEntryUsage(query: MainApiEntryUsageQuery, enabled: boolean) {
  return useQuery({
    queryKey: ["deviceManagementMainApiEntryUsage", query] as const,
    enabled,
    placeholderData: keepPreviousData,
    refetchInterval: enabled ? POS_API_ENTRY_USAGE_REFRESH_INTERVAL_MS : false,
    queryFn: () => fetchMainApiEntryUsage(query),
  });
}
