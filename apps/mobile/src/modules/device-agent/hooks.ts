import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/store/auth-store";
import { resolveDeviceAgentAccess } from "./access";
import {
  fetchDeviceAgentDevices,
  fetchDeviceAgentLocations,
  fetchDeviceAgentLostCase,
  fetchDeviceAgentLostPrecheck,
  fetchDeviceAgentLostTrack,
  fetchDeviceAgentPhotoPrecheck,
  fetchDeviceAgentPhotos,
  fetchDeviceAgentPolicyVersion,
  postDeviceAgentAcknowledgeLostCase,
  postDeviceAgentEditLostCase,
  postDeviceAgentFindCommand,
  postDeviceAgentLostAutoPhoto,
  postDeviceAgentLostForceClose,
  postDeviceAgentLostFound,
  postDeviceAgentMarkLost,
  postDeviceAgentPhotoCommand,
  putDeviceAgentKioskOverride,
  resetDeviceAgentLockPassword,
} from "./api";
import { applyDeviceAgentLostCase } from "./lost-logic";
import { deviceAgentKeys } from "./routes";
import type {
  DeviceAgentDevice,
  DeviceAgentEditLostCaseRequest,
  DeviceAgentFindCommandType,
  DeviceAgentKioskOverrideRequest,
  DeviceAgentLostAutoPhotoAction,
  DeviceAgentLostCase,
  DeviceAgentLostCaseDetail,
  DeviceAgentLostForceCloseRequest,
  DeviceAgentLostFoundRequest,
  DeviceAgentMarkLostRequest,
  DeviceAgentPhotoRequest,
} from "./types";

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

/**
 * 改本机锁机设置（要 Manage）。成功后把返回的这一行写回列表缓存：锁机页的设置、「实际生效」与列表卡片的「本机强制」立刻跟上。
 * 被拒多半是页面状态旧了（刚被吊销、别人刚改过），失败后重读列表。
 */
export function useDeviceAgentSetKioskOverride(deviceId: string) {
  const queryClient = useQueryClient();
  const replace = useReplaceDeviceInCache();
  return useMutation({
    mutationFn: (request: DeviceAgentKioskOverrideRequest) => putDeviceAgentKioskOverride(deviceId, request),
    onSuccess: replace,
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: deviceAgentKeys.devices() });
    },
  });
}

/** 拍照前检查（要 TakePhoto）：每次打开拍照弹层重新查，不复用旧结果（次数、在不在门店随时会变），关掉就从缓存里删。 */
export function useDeviceAgentPhotoPrecheck(deviceId: string, enabled: boolean) {
  return useQuery({
    queryKey: deviceAgentKeys.photoPrecheck(deviceId),
    queryFn: () => fetchDeviceAgentPhotoPrecheck(deviceId),
    enabled: enabled && Boolean(deviceId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** 远程照片列表（要 ViewPhoto），只有元数据。照理由、发起人都属敏感信息：离开页面一分钟后从内存缓存里清掉。 */
export function useDeviceAgentPhotos(deviceId: string, days: number, enabled: boolean) {
  return useQuery({
    queryKey: deviceAgentKeys.photos(deviceId, days),
    queryFn: () => fetchDeviceAgentPhotos(deviceId, days),
    enabled: enabled && Boolean(deviceId),
    staleTime: 15_000,
    gcTime: 60_000,
  });
}

/** 下「拍照」指令。成功后写回设备行（按钮立刻显示「等平板执行」）并让照片列表重读；被拒多半是页面状态旧了，重读列表和检查结果。 */
export function useDeviceAgentTakePhoto(deviceId: string) {
  const queryClient = useQueryClient();
  const replace = useReplaceDeviceInCache();
  return useMutation({
    mutationFn: (request: DeviceAgentPhotoRequest) => postDeviceAgentPhotoCommand(deviceId, request),
    onSuccess: (updated) => {
      replace(updated);
      void queryClient.invalidateQueries({ queryKey: [...deviceAgentKeys.all, "photos", deviceId] });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: deviceAgentKeys.devices() });
      void queryClient.invalidateQueries({ queryKey: deviceAgentKeys.photoPrecheck(deviceId) });
    },
  });
}

// ───────────── 丢失模式（解锁 PIN 不走 react-query，见 lost-pin-sheet.tsx） ─────────────

/** 标记丢失前检查（要 LostMode）：每次打开标记弹层重新查，关掉就从缓存里删（在不在门店、能不能设 PIN 随时会变）。 */
export function useDeviceAgentLostPrecheck(deviceId: string) {
  return useQuery({
    queryKey: deviceAgentKeys.lostPrecheck(deviceId),
    queryFn: () => fetchDeviceAgentLostPrecheck(deviceId),
    enabled: Boolean(deviceId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** 案件详情（要 LostMode）。含留言、电话、操作人：离开页面一分钟后从内存缓存里清掉。caseId 为 null 时不请求。 */
export function useDeviceAgentLostCase(deviceId: string, caseId: number | null) {
  return useQuery({
    queryKey: deviceAgentKeys.lostCase(deviceId, caseId ?? 0),
    queryFn: () => fetchDeviceAgentLostCase(caseId as number),
    enabled: Boolean(deviceId) && caseId !== null,
    staleTime: 15_000,
    gcTime: 60_000,
  });
}

/** 案件轨迹（要 ViewLocation）：点开轨迹才请求；坐标是敏感信息，离开一分钟后从内存缓存里清掉。 */
export function useDeviceAgentLostTrack(deviceId: string, caseId: number, enabled: boolean) {
  return useQuery({
    queryKey: deviceAgentKeys.lostTrack(deviceId, caseId),
    queryFn: () => fetchDeviceAgentLostTrack(caseId),
    enabled: enabled && Boolean(deviceId),
    staleTime: 15_000,
    gcTime: 60_000,
  });
}

/**
 * 丢失模式的每个操作返回的是案件、不是设备行：成功后先把案件写回设备行和案件缓存（标签、按钮立刻跟上），
 * 再重读设备列表和这台的案件（时间线、平板执行情况）。失败也重读：被拒多半是页面状态旧了（别人刚标记 / 刚找回）。
 */
function useDeviceAgentLostMutation<TVariables>(deviceId: string, mutationFn: (variables: TVariables) => Promise<DeviceAgentLostCase>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (lostCase) => {
      queryClient.setQueryData<DeviceAgentDevice[]>(deviceAgentKeys.devices(), (current) =>
        current?.map((device) => (device.deviceId === deviceId ? applyDeviceAgentLostCase(device, lostCase) : device)),
      );
      queryClient.setQueryData<DeviceAgentLostCaseDetail>(deviceAgentKeys.lostCase(deviceId, lostCase.caseId), (current) =>
        current ? { ...current, ...lostCase } : current,
      );
    },
    onSettled: () => {
      // 重读成败不影响操作结果，所以不等它。
      void queryClient.invalidateQueries({ queryKey: deviceAgentKeys.devices() });
      void queryClient.invalidateQueries({ queryKey: [...deviceAgentKeys.all, "lost", deviceId] });
      // 标记弹层开着时再查一遍：例如打开后平板回到了门店网络，要让「很可能正在使用」和多勾的一项出现。
      void queryClient.invalidateQueries({ queryKey: deviceAgentKeys.lostPrecheck(deviceId) });
    },
  });
}

export function useDeviceAgentMarkLost(deviceId: string) {
  return useDeviceAgentLostMutation(deviceId, (request: DeviceAgentMarkLostRequest) => postDeviceAgentMarkLost(deviceId, request));
}

export function useDeviceAgentEditLostCase(deviceId: string, caseId: number) {
  return useDeviceAgentLostMutation(deviceId, (request: DeviceAgentEditLostCaseRequest) => postDeviceAgentEditLostCase(caseId, request));
}

export function useDeviceAgentAcknowledgeLostCase(deviceId: string, caseId: number) {
  return useDeviceAgentLostMutation(deviceId, (_: void) => postDeviceAgentAcknowledgeLostCase(caseId));
}

export function useDeviceAgentLostAutoPhoto(deviceId: string, caseId: number) {
  return useDeviceAgentLostMutation(deviceId, (action: DeviceAgentLostAutoPhotoAction) => postDeviceAgentLostAutoPhoto(caseId, action));
}

export function useDeviceAgentLostFound(deviceId: string, caseId: number) {
  return useDeviceAgentLostMutation(deviceId, (request: DeviceAgentLostFoundRequest) => postDeviceAgentLostFound(caseId, request));
}

export function useDeviceAgentLostForceClose(deviceId: string, caseId: number) {
  return useDeviceAgentLostMutation(deviceId, (request: DeviceAgentLostForceCloseRequest) => postDeviceAgentLostForceClose(caseId, request));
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
