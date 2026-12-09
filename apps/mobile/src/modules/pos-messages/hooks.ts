// 收银屏消息的数据读取与权限 hook。发送 / 撤回成功后把 ["pos-messages"] 下的列表整组失效，详情直接写回缓存。
import { useEffect, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/store/auth-store";
import { resolvePosMessagesAccess } from "./access";
import {
  fetchPosMessageDetail,
  fetchPosMessageDevices,
  fetchPosMessages,
  fetchPosMessageStores,
  revokePosMessage,
} from "./api";
import { isPosMessageActive, POS_MESSAGE_DETAIL_REFRESH_MS } from "./logic";
import { posMessageKeys } from "./routes";
import type { PosMessageDetail, PosMessageListStatus } from "./types";

/**
 * 当前账号在收银屏消息里能做什么（见 access.ts）。
 * 权限判断统一用 auth-store 里 buildAccess() 给的 hasPermission：Admin / 管理员 / SuperAdmin 按角色名放行
 * （生产上 Admin 角色名下没有授权行），不要改成自己比对 permissions 列表。
 */
export function usePosMessagesAccess() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const hasPermission = useAuthStore((state) => state.access.hasPermission);
  const isReview = useAuthStore((state) => state.iosReviewOfflineGuardActive);
  return resolvePosMessagesAccess(isAuthenticated, hasPermission, isReview);
}

/** 当前账号可操作的分店：总部是全部分店，店长是关联分店（范围由服务端定）。 */
export function usePosMessageStores(enabled: boolean) {
  return useQuery({ queryKey: posMessageKeys.stores(), queryFn: fetchPosMessageStores, enabled, staleTime: 5 * 60_000 });
}

/** 某家分店的收银设备（Windows / 安卓平板 / iPad）。在线状态变得快，进写消息页总是重读一次。 */
export function usePosMessageDevices(storeCode: string, enabled: boolean) {
  return useQuery({
    queryKey: posMessageKeys.devices(storeCode),
    queryFn: () => fetchPosMessageDevices(storeCode),
    enabled: enabled && Boolean(storeCode),
    staleTime: 0,
  });
}

/** 消息记录：显示中 / 已结束各一份，按页码翻页（新的在前）。 */
export function usePosMessageList(status: PosMessageListStatus, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: posMessageKeys.list(status),
    queryFn: ({ pageParam }) => fetchPosMessages(status, pageParam),
    initialPageParam: 1,
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((sum, page) => sum + page.items.length, 0);
      // 这一页是空的也停：避免服务端 total 偏大时一直翻。
      return lastPage.items.length > 0 && loaded < lastPage.total ? lastPage.page + 1 : undefined;
    },
    enabled,
    staleTime: 10_000,
  });
}

/**
 * 消息详情 + 每台设备的回执。消息没结束（没撤回、没过期、没完成确认）且页面聚焦时每 15 秒自动刷新一次；
 * 结束后回执不会再变，停止自动刷新（仍可手动刷新）。
 */
export function usePosMessageDetail(messageId: string | null, options: { enabled: boolean; focused: boolean }) {
  return useQuery({
    queryKey: posMessageKeys.detail(messageId ?? ""),
    queryFn: () => fetchPosMessageDetail(messageId as string),
    enabled: options.enabled && Boolean(messageId),
    staleTime: 5_000,
    refetchInterval: (query) => (options.focused && isPosMessageActive(query.state.data) ? POS_MESSAGE_DETAIL_REFRESH_MS : false),
  });
}

/** 撤回：把返回的详情写回缓存（状态、按钮立刻跟上），并让两份列表重读（这条从「显示中」挪到「已结束」）。 */
export function useRevokePosMessage(messageId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => revokePosMessage(messageId),
    onSuccess: (detail) => {
      queryClient.setQueryData<PosMessageDetail>(posMessageKeys.detail(messageId), detail);
      void queryClient.invalidateQueries({ queryKey: posMessageKeys.lists() });
    },
    onError: () => {
      // 被拒多半是页面状态旧了（别人刚撤回、刚过期），重读详情让按钮跟上。
      void queryClient.invalidateQueries({ queryKey: posMessageKeys.detail(messageId) });
    },
  });
}

/** 每分钟刷新一次「今天 / 昨天」「已显示多久」「离线多久」（只重算显示，不重新请求接口）。 */
export function useMinuteNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
