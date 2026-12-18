// 邮件的数据读取与权限 hook。读信 / 发信 / 删信后按需让 ["mail"] 下的数据失效。
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@/store/auth-store";
import { resolveMailAccess } from "./access";
import { fetchMailAccounts, fetchMailDetail, fetchMailFolders, fetchMailMessages } from "./api";
import { MAIL_PAGE_SIZE } from "./logic";
import { mailKeys } from "./routes";
import type { MailListFilter } from "./types";

/** 权限判断统一用 auth-store 的 hasPermission（Admin 角色名下没有授权行，按角色名放行）。 */
export function useMailAccess() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const hasPermission = useAuthStore((state) => state.access.hasPermission);
  const isReview = useAuthStore((state) => state.iosReviewOfflineGuardActive);
  return resolveMailAccess(isAuthenticated, hasPermission, isReview);
}

export function useMailAccounts(enabled: boolean) {
  return useQuery({ queryKey: mailKeys.accounts(), queryFn: fetchMailAccounts, enabled, staleTime: 60_000 });
}

export function useMailFolders(accountId: string, enabled: boolean) {
  return useQuery({
    queryKey: mailKeys.folders(accountId),
    queryFn: () => fetchMailFolders(accountId),
    enabled: enabled && Boolean(accountId),
    staleTime: 30_000,
    retry: false,
  });
}

/** 某个邮箱某个文件夹的信件列表：按偏移量翻页，新的在前；filter 是未读 / 已读 / 星标 / 带附件筛选。 */
export function useMailList(accountId: string, folder: string, search: string, filter: MailListFilter, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: mailKeys.list(accountId, folder, search, filter),
    queryFn: ({ pageParam }) => fetchMailMessages(accountId, folder, search, filter, pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) =>
      lastPage.hasMore && lastPage.items.length > 0 ? allPages.length * MAIL_PAGE_SIZE : undefined,
    enabled: enabled && Boolean(accountId),
    staleTime: 15_000,
    retry: false,
  });
}

export function useMailDetail(accountId: string, folder: string, uid: string, enabled: boolean) {
  return useQuery({
    queryKey: mailKeys.detail(accountId, folder, uid),
    queryFn: () => fetchMailDetail(accountId, folder, uid),
    enabled: enabled && Boolean(accountId && uid),
    staleTime: 60_000,
    retry: false,
  });
}
