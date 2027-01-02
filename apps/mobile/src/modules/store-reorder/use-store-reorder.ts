// 订货推荐各页的取数。写操作之后用 refreshReorder 把 ["store-reorder"] 下的缓存整组作废，各页一起跟上。
// 这里的请求只在订货推荐自己的页面上发：别的页面（包括工作台）不引用这个文件，没启用库存的分店不会多一条请求。
import { useCallback, useState } from "react";
import { useIsFocused } from "expo-router";
import { useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAppNavigationAccess } from "@/modules/navigation/access-context";
import {
  fetchOrderCartQuantities,
  fetchPlacedOrders,
  fetchReorderItems,
  fetchReorderOpportunities,
  fetchReorderOverview,
  fetchReorderStores,
} from "./api";
import { nextOpportunityLimit, OPPORTUNITY_PAGE_SIZE } from "./logic";
import { storeReorderKeys } from "./query-keys";
import { ORDER_CART_ROUTE_NAME, STORE_REORDER_ROUTE_NAME } from "./routes";

/** 推荐一天算一次，但同事随时可能标已下单、加入订货：回到页面时，超过这么久的重新取。 */
const FRESH_MS = 30_000;

export function refreshReorder(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: storeReorderKeys.all });
}

/** 加进购物车之后，订货前台的购物车角标和商品页上的数量也要跟上（它们的缓存键在 shop 模块里）。 */
export function refreshOrderCart(queryClient: QueryClient, storeCode: string): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["cartSummary", storeCode] }),
    queryClient.invalidateQueries({ queryKey: ["shopDynamicData", storeCode] }),
  ]);
}

/** 下拉刷新：只是重新取数，不重新计算。只有手动下拉才显示转圈，后台自己重新取的时候页面不跳。 */
export function useReorderRefresh() {
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshReorder(queryClient);
    } finally {
      setRefreshing(false);
    }
  }, [queryClient]);
  return { refreshing, refresh };
}

/** 菜单里有没有「订货推荐」。店员下班、闭店后菜单先没了，页面跟着收起来，不再去问。 */
export function useHasReorderMenu(): boolean {
  return useAppNavigationAccess().orderedVisibleRouteNames.includes(STORE_REORDER_ROUTE_NAME);
}

/**
 * 这个账号平时用不用订货购物车：看菜单里有没有「购物车」。
 * 打卡上班才看得到订货推荐的店员通常没有订货权限，往购物车里加会被后端拒绝，所以不给他们「加进购物车」。
 */
export function useHasOrderCartMenu(): boolean {
  return useAppNavigationAccess().orderedVisibleRouteNames.includes(ORDER_CART_ROUTE_NAME);
}

/** 这个账号能看哪几家店、各店启用了库存没有。 */
export function useReorderStores(enabled = true) {
  return useQuery({
    queryKey: storeReorderKeys.stores(),
    queryFn: ({ signal }) => fetchReorderStores(signal),
    enabled,
    staleTime: FRESH_MS,
  });
}

export function useReorderOverview(storeCode: string) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: storeReorderKeys.overview(storeCode),
    queryFn: ({ signal }) => fetchReorderOverview(storeCode, signal),
    enabled: focused && Boolean(storeCode),
    staleTime: FRESH_MS,
  });
}

export function useReorderItems(storeCode: string, supplierCode: string) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: storeReorderKeys.items(storeCode, supplierCode),
    queryFn: ({ signal }) => fetchReorderItems(storeCode, supplierCode, signal),
    enabled: focused && Boolean(storeCode && supplierCode),
    staleTime: FRESH_MS,
  });
}

/**
 * 「别店好卖」。先列 OPPORTUNITY_PAGE_SIZE 个；点「还有 N 个」（fetchNextPage）是按总数再要一次，拿回来的是完整的一份。
 * 接口只有「先列几个」、没有翻页，这里借分页查询来做，并且只留最新的那一份（maxPages: 1，用 data.pages[0]）：
 * 多要的时候已经列出来的不动；没取成也还在，再点一次就是重试；之后重新取数按多要之后的个数取，列表不会缩回去。
 */
export function useReorderOpportunities(storeCode: string, supplierCode: string) {
  const focused = useIsFocused();
  return useInfiniteQuery({
    queryKey: storeReorderKeys.opportunities(storeCode, supplierCode),
    queryFn: ({ pageParam, signal }) => fetchReorderOpportunities(storeCode, supplierCode, pageParam, signal),
    initialPageParam: OPPORTUNITY_PAGE_SIZE,
    getNextPageParam: (list, _lists, limit) => nextOpportunityLimit(list, limit),
    maxPages: 1,
    enabled: focused && Boolean(storeCode && supplierCode),
    staleTime: FRESH_MS,
  });
}

/** 这家供应商的「已下单」。展开那一块的时候才取。 */
export function usePlacedOrders(storeCode: string, supplierCode: string, enabled: boolean) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: storeReorderKeys.placedOrders(storeCode, supplierCode),
    queryFn: ({ signal }) => fetchPlacedOrders(storeCode, supplierCode, signal),
    enabled: enabled && focused && Boolean(storeCode && supplierCode),
    staleTime: FRESH_MS,
  });
}

/** 订货购物车里各商品现在的数量。只有仓库供应商那一页、而且账号用得了购物车时才取。 */
export function useOrderCart(storeCode: string, enabled: boolean) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: storeReorderKeys.cart(storeCode),
    queryFn: ({ signal }) => fetchOrderCartQuantities(storeCode, signal),
    enabled: enabled && focused && Boolean(storeCode),
    // 购物车是整家店共用的，同事随时在加：每次回到页面都重新取。
    staleTime: 0,
    // 没权限的不用再试：页面会改成只给「复制订货清单」。
    retry: false,
  });
}
