// 查找聊天记录的条件和结果。都只在本机内存里：点一条跳回聊天页以后，5 分钟内再打开还是上次的条件和结果。
import { useCallback, useMemo } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { chatApi } from "./client";
import { retryUnlessAnswered } from "./errors";
import { flattenHistory, NO_FILTER, nextHistoryCursor, toHistoryQuery, type HistoryFilter } from "./history-filter";
import { useMyGuid } from "./hooks";
import { chatKeys } from "./routes";

export function useHistoryFilter(conversationId: string) {
  const queryClient = useQueryClient();
  const myGuid = useMyGuid();
  const queryKey = useMemo(() => [...chatKeys.lookup(myGuid, conversationId), "filter"] as const, [conversationId, myGuid]);
  // 没有接口可取，只借缓存存一下；退出登录会跟着全部缓存一起清掉。
  const filter = useQuery<HistoryFilter>({ queryKey, enabled: false, queryFn: () => NO_FILTER }).data ?? NO_FILTER;
  const change = useCallback(
    (next: Partial<HistoryFilter>) =>
      queryClient.setQueryData<HistoryFilter>(queryKey, (current) => ({ ...NO_FILTER, ...current, ...next })),
    [queryClient, queryKey],
  );
  return { filter, change };
}

export function useHistoryResults(conversationId: string, filter: HistoryFilter) {
  const myGuid = useMyGuid();
  const query = useMemo(() => toHistoryQuery(filter), [filter]);
  const result = useInfiniteQuery({
    queryKey: [...chatKeys.lookup(myGuid, conversationId), "results", query],
    enabled: Boolean(myGuid),
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) => chatApi.findMessages(conversationId, query, pageParam, signal),
    getNextPageParam: nextHistoryCursor,
    retry: retryUnlessAnswered,
    staleTime: 0,
  });
  const messages = useMemo(() => flattenHistory(result.data?.pages), [result.data]);
  return { ...result, messages };
}
