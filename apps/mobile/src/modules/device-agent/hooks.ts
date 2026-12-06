import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/store/auth-store";
import { resolveDeviceAgentAccess } from "./access";
import {
  fetchDeviceAgentDevices,
  fetchDeviceAgentLocations,
  fetchDeviceAgentPolicyVersion,
  postDeviceAgentFindCommand,
  resetDeviceAgentLockPassword,
} from "./api";
import { deviceAgentKeys } from "./routes";
import type { DeviceAgentDevice, DeviceAgentFindCommandType } from "./types";

/**
 * 当前账号在设备管家里能做什么（见 access.ts 的接口对照表）。
 * 权限判断统一用 auth-store 里 buildAccess() 给的 hasPermission：Admin / 管理员 / SuperAdmin / 超级管理员按角色名放行
 * （生产上 Admin 角色名下没有授权行），不要改成自己比对 permissions 列表。
 */
export function useDeviceAgentAccess() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const hasPermission = useAuthStore((state) => state.access.hasPermission);
  const isReview = useAuthStore((state) => state.iosReviewOfflineGuardActive);
  return resolveDeviceAgentAccess(isAuthenticated, hasPermission, isReview);
}

/** 受管平板列表：列表页与详情页共用一份（主后台没有单台查询接口，详情从列表里取）。 */
export function useDeviceAgentDevices(enabled: boolean) {
  return useQuery({
    queryKey: deviceAgentKeys.devices(),
    queryFn: fetchDeviceAgentDevices,
    enabled,
    staleTime: 15_000,
  });
}

/** 当前策略版本号：只用来标「策略落后」。读不到不影响列表，按 null 处理。 */
export function useDeviceAgentPolicyVersion(enabled: boolean) {
  return useQuery({
    queryKey: deviceAgentKeys.policyVersion(),
    queryFn: async () => {
      try {
        return await fetchDeviceAgentPolicyVersion();
      } catch {
        return null;
      }
    },
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** 位置历史（要 ViewLocation）。坐标是敏感信息：离开页面一分钟后就从内存缓存里清掉。 */
export function useDeviceAgentLocations(deviceId: string, days: number, enabled: boolean) {
  return useQuery({
    queryKey: deviceAgentKeys.locations(deviceId, days),
    queryFn: () => fetchDeviceAgentLocations(deviceId, days),
    enabled: enabled && Boolean(deviceId),
    staleTime: 15_000,
    gcTime: 60_000,
  });
}

/** 把接口返回的这一行写回列表缓存：按钮状态（等平板执行、阶段）立刻跟上，不用等重读。 */
function useReplaceDeviceInCache() {
  const queryClient = useQueryClient();
  return (updated: DeviceAgentDevice) => {
    queryClient.setQueryData<DeviceAgentDevice[]>(deviceAgentKeys.devices(), (current) =>
      current?.map((device) => (device.deviceId === updated.deviceId ? updated : device)),
    );
  };
}

/** 立即定位 / 响铃 / 停止响铃。被拒多半是页面状态旧了（刚被吊销、别人刚下过），失败后重读列表。 */
export function useDeviceAgentFindCommand(deviceId: string) {
  const queryClient = useQueryClient();
  const replace = useReplaceDeviceInCache();
  return useMutation({
    mutationFn: (action: DeviceAgentFindCommandType) => postDeviceAgentFindCommand(deviceId, action),
    onSuccess: replace,
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: deviceAgentKeys.devices() });
    },
  });
}

export function useDeviceAgentLockReset(deviceId: string) {
  const queryClient = useQueryClient();
  const replace = useReplaceDeviceInCache();
  return useMutation({
    mutationFn: () => resetDeviceAgentLockPassword(deviceId),
    onSuccess: replace,
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: deviceAgentKeys.devices() });
    },
  });
}

/** 每分钟刷新一次「几分钟前」与在线判定（只重算显示，不重新请求接口）。 */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
