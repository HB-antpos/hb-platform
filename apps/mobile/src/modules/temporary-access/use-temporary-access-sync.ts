import { useEffect, useMemo, useRef } from "react";
import { Alert } from "react-native";
import { useRouter } from "expo-router";
import { TAB_PATHS } from "@/modules/navigation/default-route";
import type { AppNavigationMenuItem } from "@/modules/navigation/types";
import { subscribeApiForbidden } from "@/shared/api/forbidden-events";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useAuthStore } from "@/store/auth-store";
import {
  findLostTemporaryRoutes,
  findRouteForPath,
  isOnShiftRoute,
  mayUseTemporaryAccess,
  resolveLostReason,
  temporaryRouteLabelKey,
  temporaryRouteNames,
} from "./logic";
import { refreshTemporaryAccess } from "./refresh";
import type { TemporaryAccessItem } from "./types";

/** 回到前台时的最短间隔：来回切 App 不重复请求。 */
const FOREGROUND_MIN_INTERVAL_MS = 60_000;
/** 有临时授权时的定时核对，用来发现闭店；闭店由收银机日结决定，App 自己不会知道。 */
const POLL_INTERVAL_MS = 5 * 60_000;
/** 403 触发的核对：一个页面常同时报好几个 403，合并成一次。 */
const FORBIDDEN_MIN_INTERVAL_MS = 10_000;

const NO_ITEMS: TemporaryAccessItem[] = [];

/**
 * 外壳里统一处理临时权限：按时机刷新，页面失效时提示原因并退回工作台。
 * 全部功能都有正式权限的账号（店长、管理员等）不会触发任何请求。
 */
export function useTemporaryAccessSync({
  appActive,
  pathname,
  menuItems,
  menuReady,
  isReviewSession,
}: {
  appActive: boolean;
  pathname: string;
  menuItems: readonly AppNavigationMenuItem[];
  menuReady: boolean;
  isReviewSession: boolean;
}) {
  const router = useRouter();
  const { t } = useAppTranslation(["temporaryAccess", "workbench"]);
  const userGuid = useAuthStore((state) => state.user?.userGUID);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const hasPermission = useAuthStore((state) => state.access.hasPermission);
  const items = useAuthStore((state) => state.user?.temporaryAccess) ?? NO_ITEMS;

  const enabled = menuReady && mayUseTemporaryAccess({ isAuthenticated, isReviewSession, hasPermission, items });
  const temporaryRoutes = useMemo(() => temporaryRouteNames(menuItems), [menuItems]);
  // 打卡就能用的页面没有授权记录，只出现在菜单里，同样要定时核对才发现得了闭店。
  const needsPolling = items.length > 0 || temporaryRoutes.length > 0;
  const hasActive = items.some((item) => item.status === "active");
  const mayHitForbidden = hasActive || temporaryRoutes.length > 0;

  // 后台 → 前台：员工常在切出去的时候下班，或店长刚好授了权。
  const wasActiveRef = useRef(appActive);
  useEffect(() => {
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = appActive;
    if (enabled && appActive && !wasActive) {
      void refreshTemporaryAccess({ minIntervalMs: FOREGROUND_MIN_INTERVAL_MS });
    }
  }, [appActive, enabled]);

  useEffect(() => {
    if (!enabled || !appActive || !needsPolling) return undefined;
    const timer = setInterval(() => void refreshTemporaryAccess(), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [appActive, enabled, needsPolling]);

  useEffect(() => {
    if (!enabled || !mayHitForbidden) return undefined;
    return subscribeApiForbidden(() => {
      void refreshTemporaryAccess({ minIntervalMs: FORBIDDEN_MIN_INTERVAL_MS });
    });
  }, [enabled, mayHitForbidden]);

  // 菜单里有临时页面、账号数据里却没有使用中的授权（断网恢复后只有菜单重试成功）：补拉一次，
  // 否则价格更新页不知道自己能操作哪家店。打卡就能用的页面本来就没有授权记录，不算。
  const menuAheadOfUser = enabled && !hasActive && temporaryRoutes.some((routeName) => !isOnShiftRoute(routeName));
  useEffect(() => {
    if (menuAheadOfUser) {
      void refreshTemporaryAccess({ minIntervalMs: FOREGROUND_MIN_INTERVAL_MS });
    }
  }, [menuAheadOfUser]);

  // 失效的页面一直记着，直到它重新出现在菜单里：失效时压在下面的子页（如打包明细），返回时同样要退出。
  const trackedRef = useRef<{ userGuid: string | undefined; temporary: string[]; lost: string[] }>({
    userGuid,
    temporary: [],
    lost: [],
  });
  // 已经提示过的路径：退出动画期间本 effect 可能再跑一次，不能弹第二遍。
  const notifiedPathRef = useRef<string | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => {
    const tracked = trackedRef.current;
    if (!menuReady || tracked.userGuid !== userGuid) {
      // 登出、换账号或菜单重新加载：上一个人的记录作废。
      trackedRef.current = { userGuid, temporary: menuReady ? temporaryRoutes : [], lost: [] };
      return;
    }
    const lost = findLostTemporaryRoutes([...new Set([...tracked.temporary, ...tracked.lost])], menuItems);
    trackedRef.current = { userGuid, temporary: temporaryRoutes, lost };

    const routeName = findRouteForPath(pathname, lost);
    if (!routeName) {
      notifiedPathRef.current = null;
      return;
    }
    if (notifiedPathRef.current === pathname) return;
    notifiedPathRef.current = pathname;
    const labelKey = temporaryRouteLabelKey(routeName);
    router.dismissTo(TAB_PATHS.workbench as Parameters<typeof router.dismissTo>[0]);
    Alert.alert(
      t("lost.title", { name: labelKey ? t(labelKey) : t("card.title") }),
      t(`lost.reasons.${resolveLostReason(itemsRef.current, routeName)}`),
      [{ text: t("lost.confirm") }],
    );
  }, [menuItems, menuReady, pathname, router, t, temporaryRoutes, userGuid]);
}
