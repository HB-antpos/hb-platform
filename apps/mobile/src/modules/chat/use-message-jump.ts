// 跳到以前的消息：点置顶栏、置顶列表里的一条、「某某置顶了一条消息」，滚到那条并高亮一下。
//
// 聊天记录是倒序列表，每行高度不一样，离得远的行没画过、量不出位置，直接滚过去靠不住。所以分两种：
// - 目标就在现在显示的这一段里：直接滚过去；那一行还没画过滚不了时，改用下面的办法。
// - 其余情况：另开一段「窗口」（见 messages.ts 的 RoomWindow），只放目标和它之前的消息，列表重新挂一次。
//   倒序列表的第一行在最下面，目标自然就是最下面那一行，不用算位置。之后往下接更新的消息时，
//   靠列表的「保持可见内容位置」不让画面跳。
// 「连到最新」的那份列表全程不动，补缺、已读、发消息照旧；点「回到最新」或者一路滑到最新，就换回去。
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { FlatListInstance } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { chatApi } from "./client";
import { ChatError } from "./errors";
import { useMyGuid } from "./hooks";
import {
  appendNewer,
  lastSeqOf,
  MESSAGE_PAGE_SIZE,
  openWindowFromLoaded,
  openWindowFromPage,
  prependOlder,
  takeNewerFromLive,
  type RoomMessages,
  type RoomWindow,
} from "./messages";
import { findRowIndex, type RoomRow } from "./room-rows";
import { chatKeys } from "./routes";

/** 跳过去以后那条消息亮多久。 */
const HIGHLIGHT_MS = 2_000;

export function useMessageJump({ conversationId, listRef, rowsRef, onProblem }: {
  conversationId: string;
  listRef: RefObject<FlatListInstance | null>;
  /** 现在显示出来的行（倒序），聊天页每次重画后写进来。 */
  rowsRef: RefObject<readonly RoomRow[]>;
  /** 没跳成：消息不在了、看不到，或者网络不通。 */
  onProblem: (error: unknown) => void;
}) {
  const queryClient = useQueryClient();
  const myGuid = useMyGuid();
  const liveKey = useMemo(() => chatKeys.messages(myGuid, conversationId), [myGuid, conversationId]);
  const windowKey = useMemo(() => chatKeys.history(myGuid, conversationId), [myGuid, conversationId]);

  // 窗口放在缓存里而不是组件状态里：撤回、已读事件要能改到它（cache.ts 的 updateRoom）。没开着时为 null。
  const past =
    useQuery<RoomWindow | null>({
      queryKey: windowKey,
      // 只在本机内存里，没有接口可取。
      enabled: false,
      queryFn: () => null,
      gcTime: 0,
    }).data ?? null;

  /** 列表每重新挂一次加 1：开窗口、点「回到最新」。 */
  const [epoch, setEpoch] = useState(0);
  const [highlightSeq, setHighlightSeq] = useState<number | null>(null);
  /** 在「连到最新」的那份里往上跳过；离开底部期间右下角给「回到最新」。 */
  const [jumped, setJumped] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const fetching = useRef(false);
  const loadingNewer = useRef(false);
  /** 正在直接滚向的那条；滚不了时（onScrollToIndexFailed）改开窗口要用。 */
  const scrollingTo = useRef<number | null>(null);
  /** 开窗口以后用户有没有自己拖过列表。 */
  const dragged = useRef(false);
  const wasAway = useRef(false);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 页面每次重画都会给一个新的 onProblem；存起来用，jumpTo 才不会跟着换（它在每一行的上下文里）。
  const report = useRef(onProblem);
  useEffect(() => {
    report.current = onProblem;
  });
  /** 聊天页还在不在。请求回来时页面已经关了，就不能再往缓存里写窗口，不然下次进群会接着显示它。 */
  const alive = useRef(true);

  const getWindow = useCallback(() => queryClient.getQueryData<RoomWindow | null>(windowKey) ?? null, [queryClient, windowKey]);
  const getLive = useCallback(() => queryClient.getQueryData<RoomMessages>(liveKey), [queryClient, liveKey]);
  const setWindow = useCallback(
    (next: RoomWindow | null) => queryClient.setQueryData<RoomWindow | null>(windowKey, next),
    [queryClient, windowKey],
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (highlightTimer.current) clearTimeout(highlightTimer.current);
      // 离开聊天页就不留了，下次进来从最新的看起。
      queryClient.removeQueries({ queryKey: windowKey, exact: true });
    };
  }, [queryClient, windowKey]);

  const flash = useCallback((seq: number) => {
    setHighlightSeq(seq);
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlightSeq(null), HIGHLIGHT_MS);
  }, []);

  /** 另开一段显示。列表重新挂一次，目标就是最下面那一行。 */
  const openWindow = useCallback(
    (next: RoomWindow, seq: number) => {
      if (!alive.current) return;
      dragged.current = false;
      wasAway.current = false;
      scrollingTo.current = null;
      setWindow(next);
      setEpoch((value) => value + 1);
      setJumped(false);
      flash(seq);
    },
    [flash, setWindow],
  );

  const jumpTo = useCallback(
    async (seq: number) => {
      if (fetching.current) return;
      const index = findRowIndex(rowsRef.current, seq);
      if (index >= 0) {
        scrollingTo.current = seq;
        if (!getWindow()) setJumped(true);
        flash(seq);
        // 那一行还没画过时列表会同步回调 onScrollToIndexFailed，由 onScrollFailed 接手。
        listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
        return;
      }
      // 正看着别的窗口，而目标在「连到最新」的那份里：不用取。
      const loaded = openWindowFromLoaded(getLive(), seq);
      if (loaded) return openWindow(loaded, seq);
      fetching.current = true;
      try {
        const page = await chatApi.messages(conversationId, { beforeSeq: seq + 1, limit: MESSAGE_PAGE_SIZE });
        const opened = openWindowFromPage(page, seq);
        if (opened) openWindow(opened, seq);
        else if (alive.current) report.current(new ChatError("CHAT_MESSAGE_NOT_FOUND", 404));
      } catch (error) {
        if (alive.current) report.current(error);
      } finally {
        fetching.current = false;
      }
    },
    [conversationId, flash, getLive, getWindow, listRef, openWindow, rowsRef],
  );

  /** 目标在已经加载的一段里，但离现在看的地方太远、那一行还没画过：改成从目标那里重新显示。 */
  const onScrollFailed = useCallback(() => {
    const seq = scrollingTo.current;
    scrollingTo.current = null;
    if (seq === null) return;
    const loaded = openWindowFromLoaded(getWindow(), seq) ?? openWindowFromLoaded(getLive(), seq);
    if (loaded) openWindow(loaded, seq);
  }, [getLive, getWindow, openWindow]);

  /** 窗口里往上翻。请求期间又跳到了别处的话，这一页作废。 */
  const loadOlder = useCallback(async () => {
    const current = getWindow();
    if (!current || loadingOlder || !current.hasOlder || current.items.length === 0) return;
    const first = current.items[0].seq;
    setLoadingOlder(true);
    try {
      const page = await chatApi.messages(conversationId, { beforeSeq: first, limit: MESSAGE_PAGE_SIZE });
      const latest = getWindow();
      if (alive.current && latest && latest.items[0]?.seq === first) setWindow(prependOlder(latest, page));
    } catch {
      // 翻历史失败不打断，再往上滑会重试。
    } finally {
      setLoadingOlder(false);
    }
  }, [conversationId, getWindow, loadingOlder, setWindow]);

  /** 窗口里滑到最下面：往后接一页。列表排好版以后才会触发，所以不会抢在目标定位之前。 */
  const loadNewer = useCallback(async () => {
    const current = getWindow();
    if (!current || !current.hasNewer || loadingNewer.current) return;
    const last = lastSeqOf(current.items);
    loadingNewer.current = true;
    try {
      const page =
        takeNewerFromLive(getLive(), last, MESSAGE_PAGE_SIZE) ??
        (await chatApi.messages(conversationId, { afterSeq: last, limit: MESSAGE_PAGE_SIZE }));
      const latest = getWindow();
      if (!alive.current || !latest || lastSeqOf(latest.items) !== last) return;
      // 后面什么都没有：窗口本来就已经到最新了，直接换回「连到最新」的那份（最下面几行是同样的消息，画面不动）。
      if (page.items.length === 0 && !page.hasMore) setWindow(null);
      else setWindow(appendNewer(latest, page));
    } catch {
      // 没接上不提示，再滑到底会重试；也可以点「回到最新」。
    } finally {
      loadingNewer.current = false;
    }
  }, [conversationId, getLive, getWindow, setWindow]);

  /** 用户自己拖了列表。 */
  const onDragged = useCallback(() => {
    dragged.current = true;
    // 跳过去的那条离底部很近、压根没离开过底部：之后自己往上翻就是普通的看历史，不再给「回到最新」。
    if (!wasAway.current) setJumped(false);
  }, []);

  /** 每次滚动都报一下离没离开底部。 */
  const onScrolled = useCallback(
    (away: boolean) => {
      if (away) {
        wasAway.current = true;
        return;
      }
      // 窗口已经接到最新，用户也自己滑回了最下面：换回「连到最新」的那份，新消息才会跟着出来。
      // 要求「自己拖过」：刚开窗口时本来就停在最下面（目标那一行），那时不能换。
      const current = getWindow();
      if (current && !current.hasNewer && dragged.current) setWindow(null);
      if (wasAway.current) {
        wasAway.current = false;
        setJumped(false);
      }
    },
    [getWindow, setWindow],
  );

  /** 点「回到最新」，或者自己发了消息。 */
  const backToLatest = useCallback(
    (animated: boolean) => {
      wasAway.current = false;
      setJumped(false);
      if (getWindow()) {
        setWindow(null);
        // 重新挂一次，直接落在最下面。
        setEpoch((value) => value + 1);
      } else {
        listRef.current?.scrollToOffset({ offset: 0, animated });
      }
    },
    [getWindow, listRef, setWindow],
  );

  return { past, epoch, highlightSeq, jumped, loadingOlder, jumpTo, backToLatest, loadOlder, loadNewer, onDragged, onScrolled, onScrollFailed };
}
