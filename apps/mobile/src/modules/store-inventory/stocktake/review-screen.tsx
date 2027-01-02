// 提交前核对：盘到的和系统差多少；差得多的可以回去再数；上次盘到、这次没盘到的逐个说清楚，系统不会自己清零。
// 核对结果不放进查询缓存：它只对这一刻的单子有效，提交之后别处一刷新也不能再去取它。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useQueryClient } from "@tanstack/react-query";
import { useIsFocused, useLocalSearchParams, useRouter, type Href } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { registerPendingWorkCheck } from "@/modules/account-switch/pending-work";
import { InlineAction, PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { inventoryErrorCode } from "../errors";
import { dateLabel, joinParts, timeLabel } from "../labels";
import { formatQuantity } from "../logic";
import { countHref, firstParam, nextSingleCountHref, stocktakeHref, type CountProductParams } from "../routes";
import type { InventoryStore } from "../types";
import { InventoryFrame, InventoryStoreGate, LoadFailed, NoteCard } from "../ui";
import { useLeaveGuard } from "../use-leave-guard";
import { refreshInventory } from "../use-store-inventory";
import { fetchReview, submitCount } from "./api";
import { CountClosed } from "./count-closed";
import { ProblemRow, RefusedRow } from "./count-list";
import { problemEntries, refusedUnclaimed, replay, slotOfLine, waitingCount, type CountDraft } from "./draft";
import { countName } from "./labels";
import { decisionsFor, offlineStoreOf } from "./logic";
import { ResultRow, TotalsCard } from "./result-row";
import { isClosed, type CountState, type StocktakeSession } from "./session";
import { SettleProblem } from "./settle-problem";
import { SlotRow } from "./slot-row";
import { SyncNotice } from "./sync-notice";
import { useStocktakeText } from "./text";
import type { CountLine, CountReview, MissingAction, MissingDecision, MissingProduct } from "./types";
import { useBackgroundSync, useOpenRecord, useStocktakeSession } from "./use-stocktake";

/** 没选的多过这么多个，才给「剩下的都选没盘」；只剩两三个就逐个看一眼。 */
const KEEP_REST_FROM = 4;

export function ReviewScreen() {
  const { t, tr } = useStocktakeText();
  const title = t("review.title");
  return (
    <InventoryStoreGate title={title} fullScreen offlineStore={offlineStoreOf}>
      {(store) => (store.canCount ? <ReviewView store={store} /> : (
        <InventoryFrame title={title} fullScreen><EmptyState title={tr("errors.notAllowed")} /></InventoryFrame>
      ))}
    </InventoryStoreGate>
  );
}

function ReviewView({ store }: { store: InventoryStore }) {
  const { t, tr } = useStocktakeText();
  const focused = useIsFocused();
  const params = useLocalSearchParams<{ countGuid?: string }>();
  const countGuid = firstParam(params.countGuid);
  const { session, state } = useStocktakeSession();
  const count = state.counts[countGuid];
  const [review, setReview] = useState<CountReview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const loadingRef = useRef(false);
  useBackgroundSync(session, countGuid);

  const isBlocked = count !== undefined && (isClosed(count) || hasProblems(count.draft) || waitingCount(count.draft) > 0);

  /** 先把手机上的都传完再核对，不然差异是按少了几条的单子算的。 */
  const load = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setError(null);
    try {
      const failure = await session.refresh(countGuid);
      if (failure) {
        setError(failure.error);
        return;
      }
      const latest = session.getState().counts[countGuid];
      // 补传回来才知道有要人处理的、单子已经关了：页面会换成那些，不用核对。
      if (isClosed(latest) || hasProblems(latest.draft) || waitingCount(latest.draft) > 0) return;
      setReview(await fetchReview(countGuid));
    } catch (loadError) {
      setError(loadError);
    } finally {
      loadingRef.current = false;
    }
  }, [countGuid, session]);

  useEffect(() => {
    if (countGuid && focused && state.isLoaded && !isBlocked && !review && !error) void load();
  }, [countGuid, error, focused, isBlocked, load, review, state.isLoaded]);

  const area = count && countName(count.local, t, tr);
  const frame = (children: ReactElement) => (
    <InventoryFrame
      fullScreen
      title={area ? t("review.titleOf", { area }) : t("review.title")}
      subtitle={review && joinParts(
        t("products", { count: review.lines.length }),
        t("record.started", { time: timeLabel(review.count.startedAt, store.today, tr), name: review.count.counterName }),
      )}
    >
      {children}
    </InventoryFrame>
  );

  if (!countGuid) return frame(<EmptyState title={tr("errors.countNotFound")} />);
  if (count && isClosed(count)) return frame(<CountClosed storeCode={store.storeCode} count={count} session={session} />);
  if (count && hasProblems(count.draft)) return frame(<Problems count={count} session={session} />);
  if (count && isBlocked) return frame(<Waiting store={store} count={count} session={session} />);
  if (error) return frame(<LoadFailed error={error} onRetry={() => void load()} />);
  if (!review) {
    return frame(
      <View style={styles.checking}>
        <ActivityIndicator />
        <Text style={packStyles.muted}>{t("review.checking")}</Text>
      </View>,
    );
  }
  return frame(
    <ReviewBody
      store={store}
      review={review}
      choices={count?.draft.choices ?? []}
      notice={notice}
      session={session}
      onReload={(reason) => {
        setNotice(reason);
        setReview(null);
      }}
    />,
  );
}

/** 有服务器没收下、要人处理的。 */
function hasProblems(draft: CountDraft): boolean {
  return problemEntries(draft).length + refusedUnclaimed(draft).length > 0;
}

/** 没传完不能核对：说清楚还差几条，连上了会自己传完、自己接着核对。 */
function Waiting({ store, count, session }: { store: InventoryStore; count: CountState; session: StocktakeSession }) {
  const { t } = useStocktakeText();
  const router = useRouter();
  return (
    <View style={packStyles.body}>
      <SyncNotice
        count={count}
        onRetry={() => void session.retry()}
        onForget={() => {
          void session.forget(count.local.countGuid);
          router.dismissTo(stocktakeHref(store.storeCode) as Href);
        }}
      />
      {count.isSending ? <ActivityIndicator style={packStyles.loading} /> : (
        <EmptyState title={t("review.waiting", { count: waitingCount(count.draft) })} actionLabel={t("sync.retry")} onAction={() => void session.retry()} />
      )}
    </View>
  );
}

function Problems({ count, session }: { count: CountState; session: StocktakeSession }) {
  const { t } = useStocktakeText();
  const { countGuid } = count.local;
  const problems = problemEntries(count.draft);
  const discard = (entryId: string) => void session.discard(countGuid, entryId);
  const [openId, setOpenId] = useState("");
  const open = problems.find((entry) => entry.entryId === openId);
  const lines = useMemo(() => replay(count.sheet?.lines ?? [], count.draft.entries), [count.draft.entries, count.sheet]);
  return (
    <ScrollView contentContainerStyle={packStyles.body}>
      <NoteCard tone="warning">{t("review.problems")}</NoteCard>
      {open ? (
        <SettleProblem key={open.entryId} countGuid={countGuid} entry={open} lines={lines} session={session} onClose={() => setOpenId("")} />
      ) : (
        <View style={styles.problems}>
          {problems.map((entry) => (
            <ProblemRow key={entry.entryId} entry={entry} actions={{ onSettle: () => setOpenId(entry.entryId), onDiscard: discard }} />
          ))}
          {refusedUnclaimed(count.draft).map((item) => <RefusedRow key={item.entryId} item={item} onDiscard={discard} />)}
        </View>
      )}
    </ScrollView>
  );
}

type Item =
  | { kind: "title"; key: string; text: string }
  | { kind: "line"; key: string; line: CountLine; canRecount: boolean }
  | { kind: "missing"; key: string; item: MissingProduct; action: MissingAction | null }
  | { kind: "button"; key: string; text: string; onPress: () => void };

function ReviewBody({ store, review, choices, notice, session, onReload }: {
  store: InventoryStore;
  review: CountReview;
  choices: readonly MissingDecision[];
  notice: string;
  session: StocktakeSession;
  /** 单子和屏幕上的对不上了：重新取一份核对结果，选过的留着 */
  onReload: (reason: string) => void;
}) {
  const { t, tr, errorText } = useStocktakeText();
  const router = useRouter();
  const queryClient = useQueryClient();
  const openRecord = useOpenRecord(store.storeCode);
  const { busy, run, lockRef } = useSubmitLock();
  // 提交到一半不能走，也不能切换账号：走开了就看不到交没交上、为什么没交上。选过的存在手机上，平时离开不用问。
  const allowLeave = useLeaveGuard({ dirty: false, busy });
  useEffect(() => registerPendingWorkCheck(() => lockRef.current), [lockRef]);
  const [showsRest, setShowsRest] = useState(false);
  const [message, setMessage] = useState("");
  const { count, lines, missing, totals } = review;
  const { countGuid } = count;
  const isSingle = !count.areaGuid;
  const decisions = decisionsFor(missing, choices);
  const undecided = missing.filter((_, index) => !decisions[index]);
  const invalid = lines.filter((line) => line.isInvalid);
  const isEmpty = lines.length === 0 && !decisions.some((decision) => decision?.action === "zero");

  const backToCount = (product?: CountProductParams) => router.dismissTo(countHref(store.storeCode, countGuid, product) as Href);
  const decide = (items: readonly MissingProduct[], action: MissingAction) =>
    void session.choose(countGuid, items.map(({ productCode, setCodeId }) => ({ productCode, setCodeId, action })));

  const submit = () => run(async () => {
    setMessage("");
    try {
      await submitCount(countGuid, review.version, decisions.filter((decision) => decision !== null));
    } catch (error) {
      switch (inventoryErrorCode(error)) {
        case "COUNT_CHANGED":
        case "COUNT_MISSING_UNDECIDED":
          onReload(t("review.changed"));
          return;
        case "COUNT_LINE_INVALID":
          onReload(errorText(error));
          return;
        case "COUNT_NOT_OPEN":
          // 取到最新的状态，页面会换成「这张单已经提交 / 作废了」；万一没取到，这里也有话。
          setMessage(errorText(error));
          await session.refresh(countGuid);
          return;
        default:
          // 区域停用了、还没算完、正忙：单子和选过的都留着，处理好再点一次。
          setMessage(errorText(error));
          return;
      }
    }
    await session.forget(countGuid);
    allowLeave();
    // 单品盘点回去扫下一个；一个区域盘完了，看这张单的结果。
    if (isSingle) router.dismissTo(nextSingleCountHref(store.storeCode, countGuid) as Href);
    else openRecord(countGuid);
    void refreshInventory(queryClient);
  });

  const removeLine = (line: CountLine) => run(async () => {
    await session.record(countGuid, { mode: "remove", quantity: 0, slot: slotOfLine(line) });
    onReload("");
  });

  const items: Item[] = [];
  const addLines = (title: string, group: CountLine[], canRecount: boolean) => {
    if (group.length === 0) return;
    items.push({ kind: "title", key: title, text: title });
    group.forEach((line) => items.push({ kind: "line", key: line.lineGuid, line, canRecount }));
  };
  const rest = lines.filter((line) => !line.isInvalid && !line.result?.isLarge);
  addLines(t("review.invalid"), invalid, false);
  addLines(t("review.large"), lines.filter((line) => !line.isInvalid && line.result?.isLarge), true);
  if (missing.length > 0) {
    items.push({ kind: "title", key: "missing", text: joinParts(t("review.missing"), t("review.missingCount", { count: missing.length })) });
    if (undecided.length >= KEEP_REST_FROM) {
      items.push({ kind: "button", key: "keep-rest", text: t("review.keepRest"), onPress: () => decide(undecided, "keep") });
    }
    missing.forEach((item, index) =>
      items.push({ kind: "missing", key: `missing-${item.productCode}/${item.setCodeId}`, item, action: decisions[index]?.action ?? null }));
  }
  if (showsRest) addLines(joinParts(t("review.rest"), t("products", { count: rest.length })), rest, true);
  else if (rest.length > 0) {
    items.push({ kind: "button", key: "show-rest", text: t("review.showRest", { count: rest.length }), onPress: () => setShowsRest(true) });
  }

  const renderItem = ({ item }: { item: Item }) => {
    switch (item.kind) {
      case "title":
        return <Text style={styles.title}>{item.text}</Text>;
      case "button":
        return (
          <Pressable accessibilityRole="button" onPress={item.onPress} style={[styles.cell, styles.textButton]}>
            <Text style={styles.textButtonLabel}>{item.text}</Text>
          </Pressable>
        );
      case "line":
        return (
          <View style={styles.cell}>
            <ResultRow
              line={item.line}
              today={store.today}
              action={item.line.isInvalid ? (
                <InlineAction icon="delete-outline" danger label={t("review.removeLine")} disabled={busy} onPress={() => void removeLine(item.line)} />
              ) : item.canRecount ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => backToCount({ productCode: item.line.productCode, setCodeId: item.line.setCodeId, recount: true })}
                  hitSlop={6}
                  style={styles.recount}
                >
                  <Text style={styles.recountText}>{t("count.redo")}</Text>
                </Pressable>
              ) : null}
            />
          </View>
        );
      case "missing":
        return (
          <View style={styles.cell}>
            <SlotRow
              showImage
              slot={item.item}
              notes={[joinParts(
                t("review.lastQuantity", { quantity: formatQuantity(item.item.lastQuantity) }),
                dateLabel(item.item.lastCountedAt, store.today, tr),
              )]}
              below={(
                <View style={styles.options}>
                  <Choice label={t("review.zero")} isSelected={item.action === "zero"} onPress={() => decide([item.item], "zero")} />
                  <Choice label={t("review.keep")} isSelected={item.action === "keep"} onPress={() => decide([item.item], "keep")} />
                </View>
              )}
            />
          </View>
        );
    }
  };

  return (
    <>
      <FlatList
        data={items}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        style={packStyles.flex}
        contentContainerStyle={styles.list}
        initialNumToRender={16}
        ListHeaderComponent={(
          <View style={styles.header}>
            {notice ? <NoteCard tone="warning">{notice}</NoteCard> : null}
            {lines.length === 0 ? <EmptyState title={t("review.nothing")} /> : <TotalsCard totals={totals} />}
          </View>
        )}
        ListFooterComponent={review.pendingUnclaimedCount > 0 ? (
          <View style={styles.footer}><NoteCard>{t("review.unclaimed", { count: review.pendingUnclaimedCount })}</NoteCard></View>
        ) : undefined}
      />
      <View style={packStyles.bar}>
        {undecided.length > 0 ? <Text style={packStyles.muted}>{t("review.undecided", { count: undecided.length })}</Text> : null}
        {message ? <Text accessibilityLiveRegion="polite" style={packStyles.errorText}>{message}</Text> : null}
        <View style={packStyles.barRow}>
          <Button
            mode="outlined"
            compact
            disabled={busy}
            onPress={() => backToCount()}
            style={[packStyles.button, styles.back]}
            contentStyle={packStyles.buttonContent}
          >
            {t("review.keepCounting")}
          </Button>
          <Button
            mode="contained"
            loading={busy}
            disabled={busy || isEmpty || undecided.length > 0 || invalid.length > 0}
            onPress={() => void submit()}
            style={[packStyles.button, packStyles.flex]}
            contentStyle={packStyles.buttonContent}
          >
            {t("review.submit")}
          </Button>
        </View>
      </View>
    </>
  );
}

function Choice({ label, isSelected, onPress }: { label: string; isSelected: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: isSelected }}
      onPress={onPress}
      style={[styles.option, isSelected ? styles.optionSelected : null]}
    >
      <Text style={[styles.optionText, isSelected ? styles.optionTextSelected : null]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  checking: { alignItems: "center", gap: 10, marginTop: 48 },
  problems: { borderRadius: 12, overflow: "hidden" },
  list: { paddingBottom: 16 },
  header: { gap: 10, padding: 12, paddingBottom: 0 },
  footer: { padding: 12 },
  title: {
    paddingHorizontal: 12,
    paddingTop: 14,
    paddingBottom: 6,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
    color: PACK_COLORS.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  cell: { paddingHorizontal: 12, backgroundColor: PACK_COLORS.white },
  textButton: { minHeight: 48, alignItems: "center", justifyContent: "center" },
  textButtonLabel: { fontSize: 13.5, lineHeight: 19, fontWeight: "700", color: PACK_COLORS.action, fontVariant: ["tabular-nums"] },
  recount: {
    minHeight: 34,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: PACK_COLORS.outline,
  },
  recountText: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: PACK_COLORS.action },
  options: { flexDirection: "row", gap: 8, paddingBottom: 10 },
  option: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: PACK_COLORS.outline,
  },
  optionSelected: { borderColor: PACK_COLORS.action, backgroundColor: PACK_COLORS.infoBg },
  optionText: { fontSize: 13, lineHeight: 18, textAlign: "center", color: PACK_COLORS.neutralChipText },
  optionTextSelected: { fontWeight: "700", color: PACK_COLORS.action },
  back: { minWidth: 104 },
});
