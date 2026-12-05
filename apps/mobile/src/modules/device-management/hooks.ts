import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  activateDevice,
  disableDevice,
  fetchAppDeviceStatuses,
  fetchAppDeviceStatusSummary,
  fetchAppVersionDistribution,
  fetchDeviceManagementDevices,
  fetchDeviceVersionSummary,
  fetchPosApiEntryStores,
  lockDevice,
} from "@/modules/device-management/api";
import { buildPreferredModeMap } from "@/modules/device-management/runtime-presentation";
import { DEVICE_STATUS } from "@/modules/device-management/status";
import type {
  AppDeviceStatusQuery,
  DeviceManagementActionPayload,
  DeviceManagementListViewResult,
  DeviceManagementQuery,
} from "@/modules/device-management/types";

export function deviceManagementQueryKey(query: DeviceManagementQuery = {}) {
  return ["deviceManagement", query] as const;
}

export function useDeviceManagementDevices(query: DeviceManagementQuery = {}, enabled = true) {
  return useQuery({
    queryKey: deviceManagementQueryKey(query),
    enabled,
    queryFn: () => fetchDeviceManagementDevices(query),
  });
}

/**
 * 各分店收银入口首选 → 查表，供设备卡片判断「回退中」。
 * 这是锦上添花的对照数据：没有权限或请求失败时返回空表，卡片只显示实际入口，不能拖垮设备列表。
 */
export function usePosApiEntryPreferredModes(enabled = true) {
  return useQuery({
    queryKey: ["deviceManagementPosApiEntryStores"] as const,
    enabled,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      try {
        return buildPreferredModeMap(await fetchPosApiEntryStores());
      } catch {
        return buildPreferredModeMap([]);
      }
    },
  });
}

/** 待确认设备数：只取 total，用来在列表顶部提示「有新设备等待确认」。 */
export function usePendingDeviceCount(storeCode?: string | null, enabled = true) {
  return useQuery({
    queryKey: ["deviceManagement", "pendingCount", storeCode ?? null] as const,
    enabled,
    queryFn: async () => {
      const result = await fetchDeviceManagementDevices({
        pageNumber: 1,
        pageSize: 1,
        status: DEVICE_STATUS.PENDING_CONFIRMATION,
        storeCode: storeCode || undefined,
      });
      return result.pagination.totalCount;
    },
  });
}

export function appDeviceStatusQueryKey(query: AppDeviceStatusQuery = {}) {
  return ["appDeviceStatus", query] as const;
}

export function useAppDeviceStatuses(query: AppDeviceStatusQuery = {}, enabled = true) {
  return useQuery({
    queryKey: appDeviceStatusQueryKey(query),
    enabled,
    queryFn: () => fetchAppDeviceStatuses(query),
  });
}

export function useAppDeviceStatusSummary(
  query: Omit<AppDeviceStatusQuery, "onlineState" | "pageNumber" | "pageSize"> = {},
  enabled = true
) {
  return useQuery({
    queryKey: ["appDeviceStatusSummary", query] as const,
    enabled,
    queryFn: () => fetchAppDeviceStatusSummary(query),
  });
}

/** 设备注册的版本汇总：筛选条件与列表一致，但不含版本条件，点选版本后其余版本仍可切换。 */
export function useDeviceVersionSummary(
  query: Omit<DeviceManagementQuery, "pageNumber" | "pageSize" | "appVersions" | "versionState"> = {},
  enabled = true
) {
  return useQuery({
    queryKey: ["deviceVersionSummary", query] as const,
    enabled,
    queryFn: () => fetchDeviceVersionSummary(query),
  });
}

export function useAppVersionDistribution(
  query: Pick<AppDeviceStatusQuery, "keyword" | "storeCode" | "deviceSystem"> = {},
  enabled = true
) {
  return useQuery({
    queryKey: ["appVersionDistribution", query] as const,
    enabled,
    queryFn: () => fetchAppVersionDistribution(query),
  });
}

export function useDeviceManagementList(query: DeviceManagementQuery = {}, enabled = true) {
  return useQuery({
    queryKey: deviceManagementQueryKey(query),
    enabled,
    queryFn: async (): Promise<DeviceManagementListViewResult> => {
      const result = await fetchDeviceManagementDevices(query);
      return {
        items: result.devices,
        total: result.pagination.totalCount,
        pageNumber: result.pagination.pageNumber,
        pageSize: result.pagination.pageSize,
        totalPages: result.pagination.totalPages,
      };
    },
  });
}

export function useDeviceManagementMutations(_query?: DeviceManagementQuery) {
  const queryClient = useQueryClient();
  const invalidateDeviceManagement = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["deviceManagement"] }),
      queryClient.invalidateQueries({ queryKey: ["deviceVersionSummary"] }),
    ]);

  const activateMutation = useMutation({
    mutationFn: ({ id }: DeviceManagementActionPayload) => activateDevice(id),
    onSuccess: invalidateDeviceManagement,
  });

  const disableMutation = useMutation({
    mutationFn: ({ id }: DeviceManagementActionPayload) => disableDevice(id),
    onSuccess: invalidateDeviceManagement,
  });

  const lockMutation = useMutation({
    mutationFn: ({ id }: DeviceManagementActionPayload) => lockDevice(id),
    onSuccess: invalidateDeviceManagement,
  });

  return {
    activateMutation,
    disableMutation,
    lockMutation,
  };
}
