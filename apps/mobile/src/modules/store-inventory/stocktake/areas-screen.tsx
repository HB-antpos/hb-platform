// 盘点：选一个区域开始盘，或者接着盘没盘完的。断网打不开区域列表时，这台手机上没盘完的照样能接着录。
import { useEffect, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { Button, Snackbar, Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import { useIsFocused, useRouter, type Href } from "expo-router";
import { Chevron, PACK_COLORS, packStyles, SectionTitle } from "@/modules/packing/components/pack-ui";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { joinParts } from "../labels";
import { formatQuantity, openReceiptCount } from "../logic";
import { storeInventoryKeys } from "../query-keys";
import { countHref, countRecordsHref, receiptsHref, stocksHref } from "../routes";
import type { InventoryStore } from "../types";
import { InventoryFrame, InventoryStoreGate, LoadFailed, Mark, NoteCard } from "../ui";
import { useInventoryRefresh, useReceiptSummary } from "../use-store-inventory";
import { createArea, startCount } from "./api";
import { AreaSheet } from "./area-sheet";
import { waitingCount } from "./draft";
import { failureOf } from "./failures";
import { lastCountedLabel } from "./labels";
import { areaStateOf, countsOnPhone, offlineStoreOf } from "./logic";
import { PhoneCounts } from "./phone-counts";
import { useStocktakeText } from "./text";
import type { StockArea } from "./types";
import { useBackgroundSync, useStocktakeOverview, useStocktakeSession } from "./use-stocktake";

export function AreasScreen() {
  const { t } = useStocktakeText();
  return (
    <InventoryStoreGate title={t("title")} offlineStore={offlineStoreOf}>
      {(store) => <AreasView store={store} />}
    </InventoryStoreGate>
  );
}

function AreasView({ store }: { store: InventoryStore }) {
  const { t, tr, errorText } = useStocktakeText();
  const { storeCode, today } = store;
  const router = useRouter();
  const focused = useIsFocused();
  const query = useStocktakeOverview(storeCode, true);
  const pendingReceipts = openReceiptCount(useReceiptSummary(storeCode).data);
  const { refreshing, refresh } = useInventoryRefresh();
  const { session, state } = useStocktakeSession();
  const { busy, run } = useSubmitLock();
  const [startingGuid, setStartingGuid] = useState("");
  const [sheet, setSheet] = useState<"list" | "add" | null>(null);
  const [isSettingUp, setSettingUp] = useState(false);
  const [snackbar, setSnackbar] = useState("");
  useBackgroundSync(session);

  const overview = query.data;
  const areas = overview?.areas ?? [];
  const active = areas.filter((area) => area.isActive);
  const canCount = overview?.canCount ?? store.canCount;
  const canEditAreas = overview?.canEditAreas === true;
  const onPhone = countsOnPhone(state, storeCode, overview);
  const go = (href: string) => router.push(href as Href);

  // 别的手机已经提交、作废了的，这台还记着：取一次最新的，没有剩下要传的就自己清掉。
  useEffect(() => {
    if (!focused || !overview) return;
    countsOnPhone(session.getState(), storeCode, overview).forEach((count) => void session.refresh(count.local.countGuid));
  }, [focused, overview, session, storeCode]);

  const start = (area: StockArea) => run(async () => {
    setStartingGuid(area.areaGuid);
    try {
      const detail = await startCount(storeCode, area.areaGuid);
      await session.start(detail);
      go(countHref(storeCode, detail.count.countGuid));
    } catch (error) {
      setSnackbar(failureOf(error).kind === "offline" ? t("areas.needOnline") : errorText(error));
    } finally {
      setStartingGuid("");
    }
  });
  const openArea = (area: StockArea) => {
    if (area.openCount) {
      go(countHref(storeCode, area.openCount.countGuid));
      return;
    }
    // 先问一句：点错了就会多出一张空单。
    Alert.alert(t("areas.startTitle", { area: area.name }), t("areas.startMessage"), [
      { text: tr("common:actions.cancel"), style: "cancel" },
      { text: t("areas.start"), onPress: () => void start(area) },
    ]);
  };

  return (
    <InventoryFrame
      title={t("title")}
      subtitle={store.storeName}
      right={canEditAreas ? (
        <Pressable accessibilityRole="button" onPress={() => setSheet("list")} hitSlop={4} style={styles.manage}>
          <Text style={styles.link}>{t("manage.title")}</Text>
        </Pressable>
      ) : null}
    >
      <ScrollView
        contentContainerStyle={packStyles.body}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      >
        {onPhone.length > 0 ? <PhoneCounts counts={onPhone} /> : null}
        {!overview ? (
          query.isError
            ? <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
            : <ActivityIndicator style={packStyles.loading} />
        ) : (
          <>
            {overview.stockDate ? null : <NoteCard tone="warning">{t("areas.calculating")}</NoteCard>}
            {active.length === 0 || isSettingUp ? (
              canEditAreas ? (
                <AreaSetup storeCode={storeCode} areas={areas} onAdded={() => setSettingUp(true)} onWriteOwn={() => setSheet("add")} onError={setSnackbar} />
              ) : active.length === 0 ? <NoteCard>{t("areas.empty")}</NoteCard> : null
            ) : null}
            {active.length > 0 ? (
              <>
                <View style={styles.info}><Text style={styles.infoText}>{t("areas.hint")}</Text></View>
                {pendingReceipts > 0 ? (
                  <Pressable accessibilityRole="button" onPress={() => go(receiptsHref(storeCode))} style={styles.warning}>
                    <Text style={styles.warningText}>{t("areas.pendingReceipts", { count: pendingReceipts })}</Text>
                    <Chevron />
                  </Pressable>
                ) : null}
                {overview.storedCartonCount > 0 ? (
                  <View style={[packStyles.card, styles.stored]}>
                    <MaterialCommunityIcons name="package-variant-closed-check" size={24} color={PACK_COLORS.success} />
                    <View style={packStyles.flex}>
                      <Text style={styles.storedTitle}>{t("areas.storedTitle")}</Text>
                      <Text style={packStyles.muted}>
                        {t("areas.stored", { count: overview.storedCartonCount, quantity: formatQuantity(overview.storedCartonQuantity) })}
                      </Text>
                    </View>
                  </View>
                ) : null}
                <SectionTitle
                  title={t("areas.list")}
                  right={t("areas.progress", { counted: overview.countedAreaCountThisMonth, total: overview.areaCount })}
                />
                <View style={packStyles.cardList}>
                  {active.map((area, index) => (
                    <AreaRow
                      key={area.areaGuid}
                      area={area}
                      today={today}
                      divider={index > 0}
                      waiting={area.openCount && state.counts[area.openCount.countGuid] ? waitingCount(state.counts[area.openCount.countGuid].draft) : 0}
                      isStarting={startingGuid === area.areaGuid}
                      onPress={canCount && !busy ? () => openArea(area) : undefined}
                    />
                  ))}
                </View>
              </>
            ) : null}
            <View style={packStyles.cardList}>
              {overview.untrackedProductCount > 0 ? (
                <LinkRow
                  label={t("areas.untracked", { count: overview.untrackedProductCount })}
                  onPress={() => go(stocksHref(storeCode, "none"))}
                />
              ) : null}
              <LinkRow
                label={t("records.title")}
                divider={overview.untrackedProductCount > 0}
                onPress={() => go(countRecordsHref(storeCode))}
              />
            </View>
          </>
        )}
      </ScrollView>

      {canCount ? (
        <View style={packStyles.bar}>
          <Button
            mode="outlined"
            icon="barcode-scan"
            onPress={() => go(countHref(storeCode, overview?.openProductCount?.countGuid))}
            style={packStyles.button}
            contentStyle={packStyles.buttonContent}
          >
            {overview?.openProductCount?.lineCount
              ? t("areas.singleOpen", { count: overview.openProductCount.lineCount })
              : t("areas.single")}
          </Button>
        </View>
      ) : null}
      {sheet ? <AreaSheet storeCode={storeCode} areas={areas} startWithAdd={sheet === "add"} onClose={() => setSheet(null)} /> : null}
      <Snackbar visible={Boolean(snackbar)} onDismiss={() => setSnackbar("")} duration={4000}>{snackbar}</Snackbar>
    </InventoryFrame>
  );
}

function AreaRow({ area, today, divider, waiting, isStarting, onPress }: {
  area: StockArea;
  today: string;
  divider: boolean;
  /** 这台手机上还有几条没传上去 */
  waiting: number;
  isStarting: boolean;
  /** 只能看的账号不能点 */
  onPress?: () => void;
}) {
  const { t, tr } = useStocktakeText();
  const state = areaStateOf(area, today);
  const { openCount } = area;
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.row, divider ? styles.divider : null, openCount ? styles.rowOpen : null, pressed ? styles.pressed : null]}
    >
      <View style={styles.rowText}>
        <Text numberOfLines={2} style={styles.rowTitle}>{area.name}</Text>
        <Text style={packStyles.muted}>
          {openCount
            ? joinParts(t("areas.counting", { count: openCount.lineCount }), openCount.counterName, waiting > 0 && t("waiting", { count: waiting }))
            : lastCountedLabel(area, today, t, tr)}
        </Text>
      </View>
      {state === "this-month" ? <MaterialCommunityIcons name="check-circle-outline" size={22} color={PACK_COLORS.success} /> : null}
      {state === "overdue" ? <Mark tone="predicted" label={t("areas.overdue", { count: area.daysSinceCounted })} /> : null}
      {state === "never" ? <Mark tone="none" label={t("areas.never")} /> : null}
      {isStarting ? <ActivityIndicator size="small" /> : !onPress || state === "this-month" ? null : openCount ? (
        <View style={styles.continue}><Text style={styles.link}>{t("areas.continue")}</Text></View>
      ) : <Chevron />}
    </Pressable>
  );
}

const SUGGESTED = ["aisle1", "aisle2", "queue", "counter", "backRoom"] as const;

/** 一个区域都没有时先教人建：给几个现成的名字，一点就加。 */
function AreaSetup({ storeCode, areas, onAdded, onWriteOwn, onError }: {
  storeCode: string;
  areas: readonly StockArea[];
  onAdded: () => void;
  onWriteOwn: () => void;
  onError: (message: string) => void;
}) {
  const { t, errorText } = useStocktakeText();
  const queryClient = useQueryClient();
  const { run } = useSubmitLock();
  const labels: Record<(typeof SUGGESTED)[number], string> = {
    aisle1: t("areas.suggested.aisle1"),
    aisle2: t("areas.suggested.aisle2"),
    queue: t("areas.suggested.queue"),
    counter: t("areas.suggested.counter"),
    backRoom: t("areas.suggested.backRoom"),
  };
  const names = SUGGESTED.map((key) => labels[key]).filter((name) => !areas.some((area) => area.name === name));
  const add = (name: string) => run(async () => {
    try {
      await createArea(storeCode, name);
      onAdded();
      await queryClient.invalidateQueries({ queryKey: storeInventoryKeys.overview(storeCode) });
    } catch (error) {
      onError(errorText(error));
    }
  });
  return (
    <View style={[packStyles.card, styles.setup]}>
      <Text style={styles.storedTitle}>{t("areas.setupTitle")}</Text>
      <Text style={styles.setupHint}>{t("areas.setupHint")}</Text>
      <View style={styles.names}>
        {names.map((name) => (
          <Button
            key={name}
            mode="outlined"
            compact
            icon="plus"
            onPress={() => void add(name)}
            style={packStyles.button}
            contentStyle={packStyles.buttonContent}
          >
            {name}
          </Button>
        ))}
        <Button mode="outlined" compact onPress={onWriteOwn} style={packStyles.button} contentStyle={packStyles.buttonContent}>
          {t("areas.setupOther")}
        </Button>
      </View>
    </View>
  );
}

function LinkRow({ label, divider = false, onPress }: { label: string; divider?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.linkRow, divider ? styles.divider : null, pressed ? styles.pressed : null]}
    >
      <Text style={styles.linkRowText}>{label}</Text>
      <Chevron />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  manage: { minHeight: 44, justifyContent: "center", paddingHorizontal: 6 },
  link: { fontSize: 14, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.action },
  info: { padding: 12, borderRadius: 12, borderWidth: 1, borderColor: PACK_COLORS.infoBorder, backgroundColor: PACK_COLORS.infoBg },
  infoText: { fontSize: 13, lineHeight: 19, color: PACK_COLORS.infoText },
  warning: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: PACK_COLORS.warningBorder,
    backgroundColor: PACK_COLORS.warningBg,
  },
  warningText: { flex: 1, fontSize: 13, lineHeight: 19, color: PACK_COLORS.warning },
  stored: { flexDirection: "row", alignItems: "center", gap: 10 },
  storedTitle: { fontSize: 15, lineHeight: 21, fontWeight: "700", color: PACK_COLORS.ink },
  row: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10 },
  // 正在盘的那几行淡蓝底；负边距让底色铺满整张卡。
  rowOpen: { marginHorizontal: -12, paddingHorizontal: 12, backgroundColor: "#F5FAFF" },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PACK_COLORS.outlineMuted },
  pressed: { opacity: 0.6 },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15, lineHeight: 21, fontWeight: "600", color: PACK_COLORS.ink },
  continue: { minHeight: 34, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: PACK_COLORS.action, backgroundColor: PACK_COLORS.white },
  setup: { gap: 6 },
  setupHint: { fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary },
  names: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 6 },
  linkRow: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10 },
  linkRowText: { flex: 1, fontSize: 14, lineHeight: 20, color: PACK_COLORS.ink },
});
