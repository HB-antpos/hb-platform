// 库存管理首页：多少商品有库存数据、其中多少是实数多少是估的；入口和要处理的单据；哪些商品要留意。
import { useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useRouter, type Href } from "expo-router";
import { PatternFill } from "@/components/attendance/approvals/approval-ui";
import { EmptyState } from "@/components/ui/EmptyState";
import { StorePickerModal } from "@/components/ui/StorePickerModal";
import { Chevron, PACK_COLORS, packStyles, SectionTitle } from "@/modules/packing/components/pack-ui";
import { useCartStore } from "@/store/cart-store";
import { asOfLabel, joinParts } from "./labels";
import { formatQuantity, openReceiptCount, pickInventoryStore } from "./logic";
import { receiptsHref, stocksHref } from "./routes";
import type { InventoryStore, ReceiptSummary, StockSummary } from "./types";
import { CountBadge, InventoryFrame, LoadFailed, NoteCard, STOCK_COLORS, useInventoryText, type IconName } from "./ui";
import { useInventoryRefresh, useInventoryStores, useReceiptSummary, useStockSummary } from "./use-store-inventory";

export function InventoryHomeScreen() {
  const { t } = useInventoryText();
  const selectedStoreCode = useCartStore((state) => state.selectedStore?.storeCode);
  const storesQuery = useInventoryStores();
  const [requested, setRequested] = useState<string | null>(null);
  const [pickerVisible, setPickerVisible] = useState(false);
  const stores = useMemo(() => (storesQuery.data?.stores ?? []).filter((item) => item.isEnabled), [storesQuery.data]);
  const store = pickInventoryStore(stores, requested, selectedStoreCode);
  const canSwitch = stores.length > 1;

  return (
    <InventoryFrame
      title={t("home.title")}
      right={store ? (
        <Pressable
          accessibilityRole={canSwitch ? "button" : undefined}
          accessibilityLabel={canSwitch ? t("switchStore", { store: store.storeName }) : store.storeName}
          disabled={!canSwitch}
          onPress={() => setPickerVisible(true)}
          hitSlop={4}
          style={styles.storeChip}
        >
          <MaterialCommunityIcons name="store-outline" size={18} color={PACK_COLORS.textSecondary} />
          <Text numberOfLines={1} style={styles.storeName}>{store.storeName}</Text>
          {canSwitch ? <MaterialCommunityIcons name="chevron-down" size={18} color={PACK_COLORS.textSecondary} /> : null}
        </Pressable>
      ) : null}
    >
      {store ? (
        <HomeBody key={store.storeCode} store={store} />
      ) : storesQuery.data ? (
        <EmptyState title={storesQuery.data.canManage ? t("noStoreForManager") : t("noStore")} />
      ) : storesQuery.isError ? (
        <LoadFailed error={storesQuery.error} onRetry={() => void storesQuery.refetch()} />
      ) : (
        <ActivityIndicator style={packStyles.loading} />
      )}
      <StorePickerModal
        visible={pickerVisible}
        presentation="sheet"
        stores={stores}
        selectedStoreCode={store?.storeCode}
        title={t("common:labels.selectStore")}
        cancelLabel={t("common:actions.cancel")}
        onDismiss={() => setPickerVisible(false)}
        onSelectStore={(picked) => {
          setPickerVisible(false);
          if (picked) setRequested(picked.storeCode);
        }}
      />
    </InventoryFrame>
  );
}

function HomeBody({ store }: { store: InventoryStore }) {
  const { t } = useInventoryText();
  const router = useRouter();
  const summaryQuery = useStockSummary(store.storeCode);
  const receiptQuery = useReceiptSummary(store.storeCode);
  const { refreshing, refresh } = useInventoryRefresh();
  const summary = summaryQuery.data;
  const receipts = receiptQuery.data;
  const openCount = openReceiptCount(receipts);
  const go = (href: string) => router.push(href as Href);

  return (
    <ScrollView
      contentContainerStyle={packStyles.body}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
    >
      {!summary ? (
        summaryQuery.isError
          ? <View style={packStyles.card}><LoadFailed error={summaryQuery.error} onRetry={() => void summaryQuery.refetch()} /></View>
          : <View style={[packStyles.card, styles.summaryLoading]}><ActivityIndicator /></View>
      ) : summary.stockDate ? (
        <SummaryCard summary={summary} today={store.today} onPress={() => go(stocksHref(store.storeCode))} />
      ) : (
        <NoteCard>{t("calculating")}</NoteCard>
      )}

      <View style={styles.actions}>
        <ActionTile icon="clipboard-list-outline" label={t("home.stocks")} onPress={() => go(stocksHref(store.storeCode))} />
        <ActionTile icon="package-down" label={t("home.receipts")} badge={openCount} onPress={() => go(receiptsHref(store.storeCode))} />
      </View>

      <SectionTitle title={t("home.todo")} />
      <View style={packStyles.cardList}>
        <HomeRow
          icon="package-down"
          tone="blue"
          title={t("home.pendingTitle")}
          note={receipts ? pendingNote(receipts, t) : undefined}
          right={<CountBadge count={openCount} />}
          onPress={() => go(receiptsHref(store.storeCode))}
        />
      </View>

      {summary?.stockDate ? (
        <>
          <SectionTitle title={t("home.watch")} />
          <View style={packStyles.cardList}>
            <HomeRow
              icon="alert-outline"
              tone={summary.attentionCount > 0 ? "red" : "gray"}
              title={t("home.attentionTitle")}
              note={joinParts(productTotal(summary.attentionCount, t), t("home.attentionNote"))}
              onPress={() => go(stocksHref(store.storeCode, "attention"))}
            />
            <HomeRow
              divider
              icon="timer-sand"
              tone={summary.lowStockCount > 0 ? "orange" : "gray"}
              title={t("home.lowTitle")}
              note={productTotal(summary.lowStockCount, t)}
              onPress={() => go(stocksHref(store.storeCode, "low"))}
            />
            <HomeRow
              divider
              icon="help-circle-outline"
              tone="gray"
              title={t("home.untrackedTitle")}
              note={joinParts(productTotal(summary.untrackedCount, t), t("home.untrackedNote"))}
              onPress={() => go(stocksHref(store.storeCode, "none"))}
            />
          </View>
        </>
      ) : null}
    </ScrollView>
  );
}

type Translate = ReturnType<typeof useInventoryText>["t"];

function productTotal(count: number, t: Translate): string {
  return t("home.products", { count, total: formatQuantity(count) });
}

/** 三个数加起来就是角标上的张数。 */
function pendingNote(receipts: ReceiptSummary, t: Translate): string {
  const { pendingInvoiceCount, pendingOrderCount, partialCount } = receipts;
  return joinParts(
    pendingInvoiceCount > 0 && t("home.pendingInvoices", { count: pendingInvoiceCount }),
    pendingOrderCount > 0 && t("home.pendingOrders", { count: pendingOrderCount }),
    partialCount > 0 && t("home.pendingPartial", { count: partialCount }),
  ) || t("home.pendingNone");
}

/** 有库存数据的商品里，哪些是实数、哪些是估的；最后一段是在售但没有库存数据的。 */
function SummaryCard({ summary, today, onPress }: { summary: StockSummary; today: string; onPress: () => void }) {
  const { t } = useInventoryText();
  const segments = [
    { key: "counted", label: t("source.counted"), count: summary.countedCount, color: STOCK_COLORS.counted },
    { key: "accumulated", label: t("source.accumulated"), count: summary.accumulatedCount, color: STOCK_COLORS.accumulated },
    { key: "predicted", label: t("source.predicted"), count: summary.predictedCount, color: STOCK_COLORS.predicted },
    { key: "none", label: t("home.untracked"), count: summary.untrackedCount, color: STOCK_COLORS.none },
  ].filter((segment) => segment.count > 0);

  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={packStyles.card}>
      <View style={styles.summaryHead}>
        <Text style={styles.summaryLabel}>{t("home.tracked")}</Text>
        <Text style={packStyles.muted}>{asOfLabel(summary.salesSyncedAt, today, t)}</Text>
      </View>
      <View style={styles.summaryTotal}>
        <Text style={styles.summaryNumber}>{formatQuantity(summary.productCount)}</Text>
        <Text style={styles.summaryUnit}>{t("home.unit", { count: summary.productCount })}</Text>
      </View>
      {segments.length > 0 ? (
        <View style={styles.bar} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          {segments.map(({ key, count, color }) => (
            <View
              key={key}
              style={[styles.barSegment, { flexGrow: count, backgroundColor: key === "predicted" ? STOCK_COLORS.predictedFill : color }]}
            >
              {key === "predicted" ? <PatternFill variant="diagonal" color={color} /> : null}
            </View>
          ))}
        </View>
      ) : null}
      <View style={styles.legend}>
        {segments.map(({ key, label, count, color }) => (
          <View key={key} style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: color }]} />
            <Text style={styles.legendText}>
              {label} <Text style={styles.legendCount}>{formatQuantity(count)}</Text>
            </Text>
          </View>
        ))}
      </View>
    </Pressable>
  );
}

function ActionTile({ icon, label, badge = 0, onPress }: { icon: IconName; label: string; badge?: number; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={badge > 0 ? `${label} ${badge}` : label}
      onPress={onPress}
      style={({ pressed }) => [styles.tile, pressed ? styles.pressed : null]}
    >
      <View>
        <MaterialCommunityIcons name={icon} size={26} color={PACK_COLORS.action} />
        <CountBadge count={badge} style={styles.tileBadge} />
      </View>
      <Text numberOfLines={1} style={styles.tileLabel}>{label}</Text>
    </Pressable>
  );
}

const ROW_TONES = {
  blue: { background: PACK_COLORS.infoBg, color: PACK_COLORS.action },
  red: { background: PACK_COLORS.dangerBg, color: PACK_COLORS.danger },
  orange: { background: PACK_COLORS.warningBg, color: PACK_COLORS.warning },
  gray: { background: PACK_COLORS.neutralChipBg, color: PACK_COLORS.textSecondary },
} as const;

function HomeRow({ icon, tone, title, note, right, divider = false, onPress }: {
  icon: IconName;
  tone: keyof typeof ROW_TONES;
  title: string;
  note?: string;
  right?: ReactNode;
  divider?: boolean;
  onPress: () => void;
}) {
  const colors = ROW_TONES[tone];
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, divider ? styles.rowDivider : null, pressed ? styles.pressed : null]}
    >
      <View style={[styles.rowIcon, { backgroundColor: colors.background }]}>
        <MaterialCommunityIcons name={icon} size={20} color={colors.color} />
      </View>
      <View style={styles.rowText}>
        <Text style={styles.rowTitle}>{title}</Text>
        {note ? <Text style={styles.rowNote}>{note}</Text> : null}
      </View>
      {right}
      <Chevron />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  storeChip: {
    minHeight: 36,
    maxWidth: 180,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: PACK_COLORS.outline,
    backgroundColor: PACK_COLORS.white,
  },
  storeName: { flexShrink: 1, fontSize: 14, lineHeight: 20, color: PACK_COLORS.neutralChipText },
  summaryLoading: { minHeight: 128, justifyContent: "center" },
  summaryHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  summaryLabel: { flexShrink: 1, fontSize: 13, lineHeight: 18, color: PACK_COLORS.textSecondary },
  summaryTotal: { flexDirection: "row", alignItems: "baseline", gap: 5, marginTop: 2 },
  summaryNumber: { fontSize: 34, lineHeight: 40, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  summaryUnit: { fontSize: 13, lineHeight: 18, color: PACK_COLORS.textSecondary },
  bar: { height: 10, flexDirection: "row", gap: 2, marginTop: 8, borderRadius: 5, overflow: "hidden" },
  barSegment: { flexBasis: 0, minWidth: 3, overflow: "hidden" },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 18, rowGap: 4, marginTop: 9 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  legendDot: { width: 9, height: 9, borderRadius: 2 },
  legendText: { fontSize: 12.5, lineHeight: 18, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  legendCount: { fontSize: 12.5, lineHeight: 18, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  actions: { flexDirection: "row", gap: 8 },
  tile: {
    flex: 1,
    minHeight: 72,
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingVertical: 11,
    paddingHorizontal: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: PACK_COLORS.outlineMuted,
    backgroundColor: PACK_COLORS.white,
  },
  tileLabel: { fontSize: 13.5, lineHeight: 19, fontWeight: "600", color: PACK_COLORS.ink },
  tileBadge: { position: "absolute", top: -6, right: -14 },
  pressed: { opacity: 0.6 },
  row: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 11, paddingVertical: 10 },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PACK_COLORS.outlineMuted },
  rowIcon: { width: 36, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15, lineHeight: 21, fontWeight: "600", color: PACK_COLORS.ink },
  rowNote: { fontSize: 12.5, lineHeight: 18, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
});
