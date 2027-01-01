// 库存各页的取数。入库、撤销之后用 refreshInventory 把 ["store-inventory"] 下的缓存整组作废，各页一起跟上。
import { useCallback, useState } from "react";
import { useIsFocused } from "expo-router";
import { useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAppNavigationAccess } from "@/modules/navigation/access-context";
import { useCartStore } from "@/store/cart-store";
import {
  fetchInventoryStores,
  fetchProductStock,
  fetchReceipt,
  fetchReceipts,
  fetchReceiptSummary,
  fetchStockDetail,
  fetchStockMovements,
  fetchStocks,
  fetchStockSummary,
  fetchStockTickets,
} from "./api";
import {
  isSameStockView,
  keepFirstPage,
  nextPageOf,
  openReceiptCount,
  pickInventoryStore,
  toReceiptListQuery,
  toStockListQuery,
  type ReceiptListKind,
  type StockListFilters,
} from "./logic";
import { storeInventoryKeys } from "./query-keys";
import { STORE_INVENTORY_ROUTE_NAME } from "./routes";
import type { ReceiptDocumentType } from "./types";

/** 单据和汇总随时在变（别人在入库、在签收）：回到页面时，超过这么久的重新取。 */
const FRESH_MS = 30_000;
/** 库存列表翻过的每一页都会重新取，所以放宽一些；销量本来就是每半小时更新一次，自己入库、撤销之后会马上作废。 */
const LIST_FRESH_MS = 5 * 60_000;
/** 刚启用的店还在算库存，隔这么久再看一次。 */
const CALCULATING_POLL_MS = 30_000;
const MOVEMENT_PAGE_SIZE = 30;

export function refreshInventory(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: storeInventoryKeys.all });
}

/** 下拉刷新。只有手动下拉才显示转圈，后台自己重新取的时候页面不跳。 */
export function useInventoryRefresh() {
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      // 人已经拉到最上面了：列表只留第一页再重新取，不把翻过的几十页全部重取一遍。
      queryClient.setQueriesData({ queryKey: storeInventoryKeys.all }, keepFirstPage);
      await refreshInventory(queryClient);
    } finally {
      setRefreshing(false);
    }
  }, [queryClient]);
  return { refreshing, refresh };
}

export interface PagedQuery {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  fetchNextPage: () => Promise<unknown>;
}

/** 滚到底时接着取。正在取的不重复发；刚才没取成的也不自己重试，由列表底下的「重试」来。 */
export function fetchMore(query: PagedQuery): void {
  if (query.hasNextPage && !query.isFetchingNextPage && !query.isFetchNextPageError) void query.fetchNextPage();
}

/** 这个账号能看哪几家店、各店启用了没有。 */
export function useInventoryStores(enabled = true) {
  return useQuery({
    queryKey: storeInventoryKeys.stores(),
    queryFn: ({ signal }) => fetchInventoryStores(signal),
    enabled,
    // 后台刚给哪家店打开、关掉，要很快看得到。
    staleTime: FRESH_MS,
  });
}

/** 菜单里有没有「库存管理」。没有的账号，别的页面上的库存和角标都不取，一个请求也不多发。 */
export function useHasInventoryMenu(): boolean {
  return useAppNavigationAccess().orderedVisibleRouteNames.includes(STORE_INVENTORY_ROUTE_NAME);
}

/** 工作台入口的角标：还有几张单据没入完。看的是打开「库存管理」时默认进的那家店。 */
export function useInventoryBadge(): number {
  const hasMenu = useHasInventoryMenu();
  const selectedStoreCode = useCartStore((state) => state.selectedStore?.storeCode);
  const stores = useInventoryStores(hasMenu).data?.stores ?? [];
  // 店员下班后菜单没了，缓存里的分店还在：不能再拿它去问。
  const store = hasMenu ? pickInventoryStore(stores.filter((item) => item.isEnabled), null, selectedStoreCode) : null;
  return openReceiptCount(useReceiptSummary(store?.storeCode ?? "").data);
}

export function useStockSummary(storeCode: string) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: storeInventoryKeys.summary(storeCode),
    queryFn: ({ signal }) => fetchStockSummary(storeCode, signal),
    enabled: focused && Boolean(storeCode),
    staleTime: FRESH_MS,
    refetchInterval: (query) => (query.state.data && !query.state.data.stockDate ? CALCULATING_POLL_MS : false),
  });
}

export function useStockList(storeCode: string, filters: StockListFilters) {
  const focused = useIsFocused();
  const queryKey = storeInventoryKeys.stocks(storeCode, filters);
  return useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => fetchStocks(toStockListQuery(storeCode, filters, pageParam), signal),
    initialPageParam: 1,
    getNextPageParam: nextPageOf,
    enabled: focused && Boolean(storeCode),
    staleTime: LIST_FRESH_MS,
    // 打字搜索时先留着上一次的结果，列表不一闪一闪；换了筛选、排序、分店就不能留，会看到别的条件的商品。
    placeholderData: (previous, previousQuery) => (isSameStockView(previousQuery?.queryKey, queryKey) ? previous : undefined),
  });
}

export function useStockDetail(storeCode: string, productCode: string) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: storeInventoryKeys.product(storeCode, productCode),
    queryFn: ({ signal }) => fetchStockDetail(storeCode, productCode, signal),
    enabled: focused && Boolean(storeCode && productCode),
    staleTime: FRESH_MS,
  });
}

/** 商品查询页上那一行库存；没启用、或没有库存数据的商品 items 是空的。 */
export function useProductStock(storeCode: string, productCode: string, enabled: boolean) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: storeInventoryKeys.brief(storeCode, productCode),
    queryFn: ({ signal }) => fetchProductStock(storeCode, productCode, signal),
    enabled: enabled && focused,
    staleTime: FRESH_MS,
  });
}

/** setCodeId 空着 = 整个商品的流水。 */
export function useStockMovements(storeCode: string, productCode: string, setCodeId: string) {
  const focused = useIsFocused();
  return useInfiniteQuery({
    queryKey: storeInventoryKeys.movements(storeCode, productCode, setCodeId),
    queryFn: ({ pageParam, signal }) =>
      fetchStockMovements(
        { storeCode, productCode, setCodeId: setCodeId || undefined, page: pageParam, pageSize: MOVEMENT_PAGE_SIZE },
        signal,
      ),
    initialPageParam: 1,
    getNextPageParam: nextPageOf,
    enabled: focused && Boolean(storeCode && productCode),
    staleTime: LIST_FRESH_MS,
  });
}

/** 某一天卖这个商品的小票。 */
export function useStockTickets(storeCode: string, productCode: string, setCodeId: string, date: string) {
  return useQuery({
    queryKey: storeInventoryKeys.tickets(storeCode, productCode, setCodeId, date),
    queryFn: ({ signal }) => fetchStockTickets({ storeCode, productCode, setCodeId: setCodeId || undefined, date }, signal),
    staleTime: FRESH_MS,
  });
}

export function useReceiptSummary(storeCode: string) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: storeInventoryKeys.receiptSummary(storeCode),
    queryFn: ({ signal }) => fetchReceiptSummary(storeCode, signal),
    enabled: focused && Boolean(storeCode),
    staleTime: FRESH_MS,
  });
}

export function useReceipts(storeCode: string, kind: ReceiptListKind, keyword: string, enabled = true) {
  const focused = useIsFocused();
  return useInfiniteQuery({
    queryKey: storeInventoryKeys.receipts(storeCode, kind, keyword),
    queryFn: ({ pageParam, signal }) => fetchReceipts(toReceiptListQuery(storeCode, kind, keyword, pageParam), signal),
    initialPageParam: 1,
    getNextPageParam: nextPageOf,
    enabled: enabled && focused && Boolean(storeCode),
    staleTime: FRESH_MS,
  });
}

/**
 * 一张单据的明细。正在填实收，页面开着的时候不自己重新取：数据一换，填到一半的数就没了。
 * 离开就丢掉缓存（gcTime 0），所以每次打开都是新取的，别人可能刚入过。
 */
export function useReceipt(documentType: ReceiptDocumentType | null, documentGuid: string) {
  return useQuery({
    queryKey: storeInventoryKeys.receipt(documentType ?? "invoice", documentGuid),
    queryFn: ({ signal }) => fetchReceipt(documentType as ReceiptDocumentType, documentGuid, signal),
    enabled: Boolean(documentType && documentGuid),
    staleTime: Infinity,
    gcTime: 0,
  });
}
