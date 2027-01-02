// 盘点各页的取数，和把补传引擎（session.ts）接到界面上：每个登录用户一份。
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import * as Crypto from "expo-crypto";
import { useIsFocused, useRouter, type Href } from "expo-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { isAccountSwitchInProgress } from "@/modules/account-switch/account-switch-gate";
import { AppAsyncStorage } from "@/shared/storage/async-storage";
import { useAuthStore } from "@/store/auth-store";
import { uploadPhoto } from "../api";
import { nextPageOf } from "../logic";
import { storeInventoryKeys } from "../query-keys";
import { countRecordHref, stocktakeHref } from "../routes";
import { fetchCount, fetchCounts, fetchOverview, fetchSalesToday, lookupCode, saveEntries, saveUnclaimed } from "./api";
import type { CountSlot } from "./draft";
import { keptPhotos } from "./photo-files";
import { createStocktakeSession, type StocktakeSession } from "./session";
import type { CountStatus } from "./types";

/** 断网后隔这么久自己再试一次；联网时也顺便看一眼别人有没有在盘同一张。 */
const SYNC_INTERVAL_MS = 15_000;
const FRESH_MS = 30_000;
const COUNT_PAGE_SIZE = 20;

type Login = ReturnType<typeof useAuthStore.getState>["user"];

const ownerOf = (user: Login) => (user?.userGUID || user?.userGuid || "").trim().toLowerCase();

// 换回来的时候接着用同一份：同一个人有两份在写同一块存储，会互相盖掉。
const sessions = new Map<string, StocktakeSession>();

function sessionOf(owner: string): StocktakeSession {
  const existing = sessions.get(owner);
  if (existing) return existing;
  const session = createStocktakeSession({
    owner,
    storage: AppAsyncStorage,
    api: { fetchCount, lookupCode, saveEntries, uploadPhoto, saveUnclaimed },
    photos: keptPhotos,
    now: () => Date.now(),
    newId: () => Crypto.randomUUID(),
    later: (task) => void setTimeout(task, SYNC_INTERVAL_MS),
    isCurrent: () => ownerOf(useAuthStore.getState().user) === owner && !isAccountSwitchInProgress(),
  });
  sessions.set(owner, session);
  return session;
}

/** 现在登录的人在这台手机上没盘完的单。只读手机，不发请求。 */
export function useStocktakeSession() {
  const session = sessionOf(useAuthStore((state) => ownerOf(state.user)));
  const state = useSyncExternalStore(session.subscribe, session.getState);
  return { session, state };
}

/**
 * 进到页面、回到前台时把没传完的传掉，停下来等人的也再试一次；App 重开过的靠它接着传。
 * countGuid：正在盘的那张，页面开着时还隔一会儿看一眼，跟上别人录的。
 */
export function useBackgroundSync(session: StocktakeSession, countGuid?: string) {
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) return undefined;
    void session.retry();
    const timer = setInterval(() => void session.tick(countGuid), SYNC_INTERVAL_MS);
    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "active") void session.retry();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [countGuid, focused, session]);
}

/** 这张单不用再录了：把录数量、核对那两页都收掉，回到区域列表，再打开这张单的结果。 */
export function useOpenRecord(storeCode: string) {
  const router = useRouter();
  return (countGuid: string) => {
    router.dismissTo(stocktakeHref(storeCode) as Href);
    router.push(countRecordHref(storeCode, countGuid) as Href);
  };
}

// ---- 取数 ----

/** 区域和本月进度。录过、提交过之后，由改动的那一页把它作废。 */
export function useStocktakeOverview(storeCode: string, enabled: boolean) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: storeInventoryKeys.overview(storeCode),
    queryFn: ({ signal }) => fetchOverview(storeCode, signal),
    enabled: enabled && focused && Boolean(storeCode),
    staleTime: FRESH_MS,
  });
}

/** 提交过的单，差异和合计以后还可能变（别人补交了更早的一张、作废了一张），所以每次打开都重新取。 */
export function useCounts(storeCode: string, status: CountStatus | null) {
  const focused = useIsFocused();
  return useInfiniteQuery({
    queryKey: storeInventoryKeys.counts(storeCode, status),
    queryFn: ({ pageParam, signal }) =>
      fetchCounts({ storeCode, status: status ?? undefined, page: pageParam, pageSize: COUNT_PAGE_SIZE }, signal),
    initialPageParam: 1,
    getNextPageParam: nextPageOf,
    enabled: focused && Boolean(storeCode),
    staleTime: 0,
  });
}

export function useCount(countGuid: string) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: storeInventoryKeys.count(countGuid),
    queryFn: ({ signal }) => fetchCount(countGuid, signal),
    enabled: focused && Boolean(countGuid),
    staleTime: 0,
  });
}

/** 今天卖过几件。只是一句提醒，取不到就不显示，不重试也不报错。 */
export function useSalesToday(storeCode: string, slot: CountSlot | undefined) {
  const { productCode = "", setCodeId = "" } = slot ?? {};
  return useQuery({
    queryKey: storeInventoryKeys.salesToday(storeCode, productCode, setCodeId),
    queryFn: ({ signal }) => fetchSalesToday({ storeCode, productCode, setCodeId }, signal),
    enabled: Boolean(productCode),
    staleTime: FRESH_MS,
    retry: false,
  }).data;
}
