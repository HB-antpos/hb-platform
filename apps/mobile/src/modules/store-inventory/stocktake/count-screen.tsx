// 录数量页：先把盘的是哪一张定下来，再交给 count-entry.tsx 去录。
// 带着单号来的就是那张；没带的是单品盘点，扫第一个码时才开单（自己有没提交的，服务器会接着给那张）。
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator } from "react-native";
import { useIsFocused, useLocalSearchParams } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { packStyles } from "@/modules/packing/components/pack-ui";
import { firstParam } from "../routes";
import type { InventoryStore } from "../types";
import { InventoryFrame, InventoryStoreGate, LoadFailed } from "../ui";
import { startCount } from "./api";
import { CountClosed } from "./count-closed";
import { CountEntry } from "./count-entry";
import { failureOf, isRetryable } from "./failures";
import { countName } from "./labels";
import { offlineStoreOf } from "./logic";
import { isClosed, isFinished } from "./session";
import { useStocktakeText } from "./text";
import { useBackgroundSync, useStocktakeSession } from "./use-stocktake";

export function CountScreen() {
  const { t, tr } = useStocktakeText();
  const title = t("title");
  return (
    <InventoryStoreGate title={title} fullScreen offlineStore={offlineStoreOf}>
      {(store) => (store.canCount ? <CountView store={store} /> : (
        <InventoryFrame title={title} fullScreen><EmptyState title={tr("errors.notAllowed")} /></InventoryFrame>
      ))}
    </InventoryStoreGate>
  );
}

function CountView({ store }: { store: InventoryStore }) {
  const { t, tr } = useStocktakeText();
  const focused = useIsFocused();
  const params = useLocalSearchParams<{ countGuid?: string }>();
  const requested = firstParam(params.countGuid);
  const { storeCode } = store;
  const { session, state } = useStocktakeSession();
  const [singleGuid, setSingleGuid] = useState("");
  const [loadError, setLoadError] = useState<unknown>(null);
  const countGuid = requested || singleGuid;
  const count = state.counts[countGuid];
  useBackgroundSync(session, countGuid || undefined);

  const load = useCallback(async () => {
    setLoadError(null);
    const failure = await session.refresh(requested);
    if (failure) setLoadError(failure.error);
  }, [requested, session]);
  // 手机上有的先拿来用，每次打开、回到这页再取一次最新的：别人可能用另一台手机录过，或者已经提交了。
  useEffect(() => {
    if (focused && requested && state.isLoaded) void load();
  }, [focused, load, requested, state.isLoaded]);

  const openingRef = useRef<Promise<string> | null>(null);
  const openSingle = async () => {
    try {
      const detail = await startCount(storeCode);
      await session.start(detail);
      return detail.count.countGuid;
    } catch (error) {
      // 连不上，但手机上有没提交的单品盘点：接着录那张。
      const local = Object.values(session.getState().counts).find((item) =>
        item.local.storeCode === storeCode && !item.local.areaName && !isFinished(item));
      if (!local || !isRetryable(failureOf(error))) throw error;
      return local.local.countGuid;
    }
  };
  const ensureCount = async () => {
    if (countGuid && session.getState().counts[countGuid]) return countGuid;
    openingRef.current ??= openSingle().finally(() => {
      openingRef.current = null;
    });
    const opened = await openingRef.current;
    setSingleGuid(opened);
    return opened;
  };

  const title = count ? countName(count.local, t, tr) : requested ? t("title") : tr("movements.singleCount");
  if (count && isClosed(count)) {
    return <InventoryFrame title={title} fullScreen><CountClosed storeCode={storeCode} count={count} session={session} /></InventoryFrame>;
  }
  if (!count && requested) {
    return (
      <InventoryFrame title={title} fullScreen>
        {loadError ? <LoadFailed error={loadError} onRetry={() => void load()} /> : <ActivityIndicator style={packStyles.loading} />}
      </InventoryFrame>
    );
  }
  return (
    <CountEntry
      store={store}
      title={title}
      isSingle={count ? !count.local.areaName : true}
      count={count}
      session={session}
      ensureCount={ensureCount}
    />
  );
}
