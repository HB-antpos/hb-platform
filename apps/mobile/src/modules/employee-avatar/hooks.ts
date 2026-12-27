import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useIdentitySession } from "@/modules/identity-admin/user-hooks";
import { resolveLocaleTag } from "@/shared/i18n/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { AppAsyncStorage } from "@/shared/storage/async-storage";
import { PERMISSIONS } from "@/shared/utils/access";
import { useAuthStore } from "@/store/auth-store";
import { employeeAvatarApi } from "./api";
import { avatarThumbnails } from "./avatar-photo";
import { localDay, resolveReminder } from "./logic";
import type { MyAvatar } from "./types";

const mineKey = (userGuid: string) => ["employee-avatar", userGuid, "mine"] as const;
const reviewsKey = (userGuid: string) => ["employee-avatar", userGuid, "reviews"] as const;

const useUserGuid = () => useAuthStore((state) => state.user?.userGUID ?? "");

/** 我自己的头像。没对我开放、旧后端没有这个接口时，data 是空的或 enabled 为 false，各处按旧样子显示。 */
export function useMyAvatar() {
  const userGuid = useUserGuid();
  const allowed = useAuthStore((state) => state.isAuthenticated && state.sessionKind !== "iosReview");
  return useQuery({
    queryKey: mineKey(userGuid),
    queryFn: employeeAvatarApi.getMine,
    enabled: allowed && Boolean(userGuid),
    staleTime: 60_000,
  });
}

/** 提交、撤回、撤下之后，把服务端返回的最新状态写回去，自己的小头像也重新取。 */
export function useSetMyAvatar() {
  const userGuid = useUserGuid();
  const queryClient = useQueryClient();
  return useCallback(
    (mine: MyAvatar) => {
      queryClient.setQueryData(mineKey(userGuid), mine);
      avatarThumbnails.refresh(userGuid, userGuid);
    },
    [queryClient, userGuid],
  );
}

/** 「我的」页的提醒；点过「明天再提醒」当天不再出现，按账号记在手机上。 */
export function useAvatarReminder() {
  const userGuid = useUserGuid();
  const { data } = useMyAvatar();
  const storageKey = `employeeAvatar.snoozed.${userGuid}`;
  // 读到之前不显示，免得已经收起的提醒闪一下。
  const [snoozed, setSnoozed] = useState<{ key: string; day: string | null } | null>(null);
  useEffect(() => {
    let active = true;
    AppAsyncStorage.getString(storageKey)
      .catch(() => null)
      .then((day) => {
        if (active) setSnoozed({ key: storageKey, day });
      });
    return () => {
      active = false;
    };
  }, [storageKey]);

  const snooze = () => {
    const day = localDay(new Date());
    setSnoozed({ key: storageKey, day });
    void AppAsyncStorage.setString(storageKey, day).catch(() => undefined);
  };
  return { reminder: snoozed?.key === storageKey ? resolveReminder(data, snoozed.day, new Date()) : null, snooze };
}

/** 第一次拍先看要求，看过的下次直接进相机。loaded 之前不知道该先显示哪个。 */
export function useIntroSeen() {
  const storageKey = `employeeAvatar.introSeen.${useUserGuid()}`;
  const [seen, setSeen] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    AppAsyncStorage.getString(storageKey)
      .catch(() => null)
      .then((value) => {
        if (active) setSeen(value !== null);
      });
    return () => {
      active = false;
    };
  }, [storageKey]);
  return { seen, markSeen: () => void AppAsyncStorage.setString(storageKey, "1").catch(() => undefined) };
}

export function useAvatarReviewer() {
  return useIdentitySession(PERMISSIONS.EmployeeProfiles.ReviewAvatarManagedStore);
}

export function useAvatarReviewSummary() {
  const { allowed, actorKey } = useAvatarReviewer();
  return useQuery({
    queryKey: [...reviewsKey(actorKey), "summary"],
    queryFn: employeeAvatarApi.getReviewSummary,
    enabled: allowed,
    staleTime: 60_000,
  });
}

export function usePendingAvatars(active: boolean) {
  const { allowed, actorKey } = useAvatarReviewer();
  // 照片地址十分钟过期，每次打开都重新取。
  return useQuery({ queryKey: [...reviewsKey(actorKey), "pending"], queryFn: employeeAvatarApi.getPending, enabled: allowed && active, staleTime: 0 });
}

export function useMissingAvatars(active: boolean) {
  const { allowed, actorKey } = useAvatarReviewer();
  return useQuery({ queryKey: [...reviewsKey(actorKey), "missing"], queryFn: employeeAvatarApi.getMissing, enabled: allowed && active, staleTime: 0 });
}

export function useAvatarReview(id: string | null) {
  const { allowed, actorKey } = useAvatarReviewer();
  return useQuery({
    queryKey: [...reviewsKey(actorKey), "detail", id],
    queryFn: () => employeeAvatarApi.getReview(id!),
    enabled: allowed && id !== null,
    staleTime: 0,
  });
}

export function useRefreshReviews() {
  const { actorKey } = useAvatarReviewer();
  const queryClient = useQueryClient();
  return useCallback(() => queryClient.invalidateQueries({ queryKey: reviewsKey(actorKey) }), [actorKey, queryClient]);
}

/** 日期按手机语言显示：day = 1月10日，time = 12月26日 09:41。 */
export function useAvatarDates() {
  const { language } = useAppTranslation();
  const format = (value: string | null, options: Intl.DateTimeFormatOptions) =>
    value ? new Intl.DateTimeFormat(resolveLocaleTag(language), { month: "short", day: "numeric", ...options }).format(new Date(value)) : "";
  return {
    day: (value: string | null) => format(value, {}),
    time: (value: string | null) => format(value, { hour: "2-digit", minute: "2-digit", hour12: false }),
  };
}
