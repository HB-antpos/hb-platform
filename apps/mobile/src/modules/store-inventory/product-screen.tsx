// 商品库存页：现在有几件、这个数怎么算出来的、盘点前的预测准不准、最近的进出；底下直接去登记自用、损耗或者盘一下。
// 套装先看合计，再逐个子项看。
import { useMemo } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { PreviewableImage } from "@/components/ui/PreviewableImage";
import { Chevron, PACK_COLORS, packStyles, SectionTitle } from "@/modules/packing/components/pack-ui";
import { StockChildRow } from "./child-row";
import {
  adjustKindLabel,
  asOfLabel,
  childName,
  forecastGapLabel,
  joinParts,
  retiredLabel,
  stepLabel,
  stepNote,
  structureLabel,
  supplierLabel,
  totalNote,
} from "./labels";
import {
  barcodeTail,
  coverOf,
  EMPTY_CELL,
  forecastGapOf,
  formatAverage,
  formatQuantity,
  formatSigned,
  formatStock,
  isOpeningStep,
} from "./logic";
import { MovementRow } from "./movement-row";
import { adjustHref, countHref, firstParam, movementsHref, productHref } from "./routes";
import type { InventoryStore, StockChild, StockDetail, StockFigures, StockItem, StockStep } from "./types";
import { InventoryFrame, InventoryStoreGate, LoadFailed, Mark, NoteCard, SourceMark, StockNumber, useInventoryText } from "./ui";
import { useInventoryRefresh, useStockDetail, useStockMovements } from "./use-store-inventory";

const MOVEMENT_PREVIEW_COUNT = 5;

export function ProductStockScreen() {
  const { t } = useInventoryText();
  return <InventoryStoreGate title={t("product.title")}>{(store) => <ProductView store={store} />}</InventoryStoreGate>;
}

function ProductView({ store }: { store: InventoryStore }) {
  const { t } = useInventoryText();
  const params = useLocalSearchParams<{ productCode?: string; setCodeId?: string; fromSet?: string }>();
  const productCode = firstParam(params.productCode);
  const setCodeId = firstParam(params.setCodeId);
  const query = useStockDetail(store.storeCode, productCode);
  const { refreshing, refresh } = useInventoryRefresh();
  return (
    <InventoryFrame title={t("product.title")} subtitle={store.storeName}>
      {!query.data ? (
        query.isError
          ? <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
          : <ActivityIndicator style={packStyles.loading} />
      ) : (
        <>
          <ScrollView
            contentContainerStyle={packStyles.body}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
          >
            <ProductDetail store={store} detail={query.data} setCodeId={setCodeId} fromSet={firstParam(params.fromSet) === "1"} />
          </ScrollView>
          <ActionBar store={store} item={query.data.item} setCodeId={setCodeId} />
        </>
      )}
    </InventoryFrame>
  );
}

function ProductDetail({ store, detail, setCodeId, fromSet }: {
  store: InventoryStore;
  detail: StockDetail;
  setCodeId: string;
  fromSet: boolean;
}) {
  const { t } = useInventoryText();
  const router = useRouter();
  const { item } = detail;
  const children = item.children.filter((child) => child.isActive);
  const child = setCodeId ? item.children.find((option) => option.setCodeId === setCodeId) : undefined;
  const isWholeSet = !child && children.length > 0;
  const steps = detail.explanations.find((explanation) => explanation.setCodeId === (child?.setCodeId ?? ""))?.steps ?? [];
  const retired = child ? null : retiredLabel(item.children, t);
  return (
    <>
      <ProductCard
        item={item}
        child={child}
        // 从整套那页点进来的，返回就是整套；扫子项的码直接进来的才给入口。
        onViewSet={child && !fromSet ? () => router.replace(productHref(store.storeCode, item.productCode) as Href) : undefined}
      />
      {setCodeId && !child ? <NoteCard tone="warning">{t("product.notInSet")}</NoteCard> : null}
      {detail.stockDate ? (
        <FiguresCard item={item} child={child} isWholeSet={isWholeSet} asOf={asOfLabel(detail.salesSyncedAt, store.today, t)} today={store.today} />
      ) : (
        <NoteCard>{t("calculating")}</NoteCard>
      )}
      {detail.stockDate && !isWholeSet ? (
        <>
          <CalculationCard figures={child ?? item} steps={steps} today={store.today} />
          <ForecastCard steps={steps} />
        </>
      ) : null}
      {isWholeSet ? (
        <>
          <SectionTitle title={t("product.children")} />
          <View style={packStyles.cardList}>
            {children.map((option, index) => (
              <StockChildRow
                key={option.setCodeId}
                child={option}
                divider={index > 0}
                onPress={() => router.push(productHref(store.storeCode, item.productCode, option.setCodeId, true) as Href)}
              />
            ))}
          </View>
          <NoteCard>{t("product.setHint")}</NoteCard>
        </>
      ) : null}
      {retired ? <Text style={styles.footnote}>{retired}</Text> : null}
      <MovementsCard store={store} productCode={item.productCode} setCodeId={child?.setCodeId ?? ""} />
    </>
  );
}

function ProductCard({ item, child, onViewSet }: { item: StockItem; child?: StockChild; onViewSet?: () => void }) {
  const { t } = useInventoryText();
  const name = item.productName || item.itemNumber || item.barcode || "";
  const tail = barcodeTail(child?.barcode);
  return (
    <View style={packStyles.card}>
      <View style={styles.product}>
        <PreviewableImage uri={item.productImage} size={56} label={name} caption={item.itemNumber} />
        <View style={packStyles.flex}>
          <Text style={styles.productName}>{name}</Text>
          <Text style={styles.productLine}>
            {child
              ? joinParts(
                t("product.childItemNumber", { itemNumber: childName(child) }),
                tail && t("stocks.barcodeTail", { digits: tail }),
              )
              : joinParts(
                item.itemNumber && t("product.itemNumber", { no: item.itemNumber }),
                supplierLabel(item.supplierCode, item.supplierName, t),
                structureLabel(item, t),
              )}
          </Text>
        </View>
      </View>
      {onViewSet ? (
        <Pressable accessibilityRole="button" onPress={onViewSet} style={styles.viewSet}>
          <Text style={styles.link}>{t("product.viewSet")}</Text>
          <Chevron />
        </Pressable>
      ) : null}
    </View>
  );
}

function FiguresCard({ item, child, isWholeSet, asOf, today }: {
  item: StockItem;
  child?: StockChild;
  isWholeSet: boolean;
  asOf: string | null;
  today: string;
}) {
  const { t } = useInventoryText();
  const figures: StockFigures = child ?? item;
  const cover = coverOf(figures);
  // 没有库存数据的子项，接口没有它自己的销量。
  const hasSales = !child || child.source !== "none";
  const metrics = [
    ...(isWholeSet ? [{
      label: t("product.wholeSets"),
      value: typeof item.setQuantity === "number"
        ? t("product.sets", { count: item.setQuantity, quantity: formatStock(item.source, item.setQuantity) })
        : EMPTY_CELL,
    }] : []),
    { label: t("product.average"), value: hasSales ? formatAverage(figures.averageDailySales) : EMPTY_CELL },
    {
      label: t("product.cover"),
      value: cover.kind === "unknown" ? EMPTY_CELL : cover.kind === "out" ? t("cover.out") : t("product.coverDays", { count: cover.days }),
      isUrgent: cover.kind === "out" || (cover.kind === "days" && cover.isLow),
    },
    ...(isWholeSet ? [] : [{ label: t("product.soldToday"), value: hasSales ? formatQuantity(figures.salesToday) : EMPTY_CELL }]),
  ];
  return (
    <View style={packStyles.card}>
      <View style={styles.cardHead}>
        <Text style={styles.cardLabel}>{isWholeSet ? t("product.stockNowSet") : t("product.stockNow")}</Text>
        <Text style={packStyles.muted}>{asOf}</Text>
      </View>
      <View style={styles.hero}>
        <StockNumber figures={figures} size="hero" />
        <SourceMark figures={figures} today={today} />
        {isWholeSet && item.outOfStockChildCount > 0
          ? <Mark tone="danger" label={t("stocks.childrenOut", { count: item.outOfStockChildCount })} />
          : null}
      </View>
      {figures.unresolvedSalesQuantity !== 0 ? (
        <Text style={styles.problem}>
          {joinParts(
            t("stocks.unresolved", { quantity: formatQuantity(figures.unresolvedSalesQuantity) }),
            t("stocks.unresolvedHint"),
          )}
        </Text>
      ) : null}
      <View style={styles.metrics}>
        {metrics.map(({ label, value, ...metric }) => (
          <View key={label} style={styles.metric}>
            <Text style={[styles.metricValue, "isUrgent" in metric && metric.isUrgent ? styles.danger : null]}>{value}</Text>
            <Text style={packStyles.muted}>{label}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/** 把这个数一步一步列出来：每次进货加多少，到下次进货之前卖掉多少。 */
function CalculationCard({ figures, steps, today }: { figures: StockFigures; steps: readonly StockStep[]; today: string }) {
  const { t } = useInventoryText();
  const hasSteps = figures.source !== "none" && steps.length > 0;
  const notes = [
    totalNote(figures, steps, t),
    figures.isOversold && figures.source === "predicted" ? t("calc.oversoldNote") : null,
  ].filter(Boolean);
  return (
    <View style={packStyles.card}>
      <Text style={styles.cardTitle}>{t("calc.title")}</Text>
      {hasSteps ? (
        <>
          {steps.map((step, index) => {
            const note = stepNote(step, index === steps.length - 1, figures.source, t);
            return (
              <View key={`${step.kind}-${step.date}-${index}`} style={styles.step}>
                <Text style={styles.stepText}>
                  {stepLabel(step, today, t)}
                  {note ? <Text style={packStyles.muted}>{`  ${note}`}</Text> : null}
                </Text>
                <Text style={[styles.stepValue, step.quantity > 0 && !isOpeningStep(step) ? styles.positive : null]}>
                  {isOpeningStep(step) ? formatQuantity(step.balance) : formatSigned(step.quantity)}
                </Text>
              </View>
            );
          })}
          <View style={[styles.step, styles.divider, styles.stepTotal]}>
            <Text style={styles.totalLabel}>{figures.source === "predicted" ? t("calc.predictedTotal") : t("calc.total")}</Text>
            <StockNumber figures={figures} size="small" />
          </View>
          {notes.map((note) => <Text key={note} style={packStyles.muted}>{note}</Text>)}
        </>
      ) : (
        <Text style={styles.cardLabel}>{t("calc.none")}</Text>
      )}
    </View>
  );
}

/** 盘过的：盘之前估的是几件、实际几件、差多少。没估过的（新店、半年内没进货的）不显示。 */
function ForecastCard({ steps }: { steps: readonly StockStep[] }) {
  const { t } = useInventoryText();
  const count = steps.find((step) => step.count)?.count;
  if (count?.predictedQuantity === undefined) return null;
  const { predictedQuantity, countedQuantity } = count;
  const { difference, percent } = forecastGapOf(predictedQuantity, countedQuantity);
  return (
    <View style={packStyles.card}>
      <Text style={styles.cardTitle}>{t("calc.comparison")}</Text>
      <View style={[styles.metrics, styles.comparison]}>
        <View style={styles.metric}>
          <Text style={styles.metricValue}>{formatStock("predicted", predictedQuantity)}</Text>
          <Text style={packStyles.muted}>{t("calc.predictedAtCount")}</Text>
        </View>
        <View style={styles.metric}>
          <Text style={styles.metricValue}>{formatStock("counted", countedQuantity)}</Text>
          <Text style={packStyles.muted}>{t("calc.countedQuantity")}</Text>
        </View>
        <View style={styles.metric}>
          <Text style={[styles.metricValue, difference === 0 ? null : styles.danger]}>{forecastGapLabel(predictedQuantity, countedQuantity, t)}</Text>
          {difference !== 0 && percent !== null ? <Text style={packStyles.muted}>{t("calc.gapPercent", { percent })}</Text> : null}
        </View>
      </View>
      <Text style={[packStyles.muted, styles.comparisonNote]}>{t("calc.comparisonNote")}</Text>
    </View>
  );
}

/** 正在看套装里的哪一个，就带着那一个去登记、去盘；已经停用的不能登记，只带商品。 */
function ActionBar({ store, item, setCodeId }: { store: InventoryStore; item: StockItem; setCodeId: string }) {
  const { t } = useInventoryText();
  const router = useRouter();
  const { storeCode, canAdjust, canCount } = store;
  const { productCode } = item;
  if (!canAdjust && !canCount) return null;
  const childId = item.children.find((child) => child.isActive && child.setCodeId === setCodeId)?.setCodeId;
  const go = (href: string) => router.push(href as Href);
  return (
    <View style={[packStyles.bar, styles.actions]}>
      {canAdjust ? (["store-use", "write-off"] as const).map((kind) => (
        <Button
          key={kind}
          mode="outlined"
          onPress={() => go(adjustHref(storeCode, kind, productCode, childId))}
          style={[packStyles.button, canCount ? null : packStyles.flex]}
          contentStyle={packStyles.buttonContent}
          labelStyle={styles.actionLabel}
        >
          {adjustKindLabel(kind, t)}
        </Button>
      )) : null}
      {canCount ? (
        <Button
          mode="contained"
          icon="clipboard-check-outline"
          onPress={() => go(countHref(storeCode, undefined, { productCode, setCodeId: childId }))}
          style={[packStyles.button, packStyles.flex]}
          contentStyle={packStyles.buttonContent}
          labelStyle={styles.countLabel}
        >
          {t("product.count")}
        </Button>
      ) : null}
    </View>
  );
}

function MovementsCard({ store, productCode, setCodeId }: { store: InventoryStore; productCode: string; setCodeId: string }) {
  const { t } = useInventoryText();
  const router = useRouter();
  const query = useStockMovements(store.storeCode, productCode, setCodeId);
  const items = useMemo(() => query.data?.pages[0]?.items.slice(0, MOVEMENT_PREVIEW_COUNT) ?? [], [query.data]);
  return (
    <View style={packStyles.card}>
      <View style={styles.cardHead}>
        <Text style={styles.cardTitle}>{t("movements.title")}</Text>
        {items.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            hitSlop={12}
            onPress={() => router.push(movementsHref(store.storeCode, productCode, setCodeId) as Href)}
          >
            <Text style={styles.link}>{t("movements.viewAll")}</Text>
          </Pressable>
        ) : null}
      </View>
      {!query.data ? (
        query.isError
          ? <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
          : <ActivityIndicator style={styles.movementsLoading} />
      ) : items.length === 0 ? (
        <Text style={styles.cardLabel}>{t("movements.empty")}</Text>
      ) : (
        items.map((movement, index) => (
          <View key={movement.id} style={index > 0 ? styles.divider : null}>
            <MovementRow movement={movement} today={store.today} />
          </View>
        ))
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  product: { flexDirection: "row", alignItems: "center", gap: 12 },
  productName: { fontSize: 16, lineHeight: 22, fontWeight: "600", color: PACK_COLORS.ink },
  productLine: { fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary },
  viewSet: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 10,
    marginBottom: -8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: PACK_COLORS.outlineMuted,
  },
  link: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: PACK_COLORS.action },
  cardHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  cardLabel: { flexShrink: 1, fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary },
  cardTitle: { flexShrink: 1, fontSize: 15, lineHeight: 21, fontWeight: "700", color: PACK_COLORS.ink },
  hero: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 4, marginTop: 2 },
  problem: { marginTop: 4, fontSize: 12.5, lineHeight: 18, color: PACK_COLORS.danger },
  metrics: {
    flexDirection: "row",
    gap: 8,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: PACK_COLORS.outlineMuted,
  },
  metric: { flex: 1, minWidth: 0 },
  metricValue: { fontSize: 16, lineHeight: 22, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  danger: { color: PACK_COLORS.danger },
  positive: { color: PACK_COLORS.success },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PACK_COLORS.outlineMuted },
  step: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 12, paddingVertical: 4 },
  stepText: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  stepValue: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  stepTotal: { marginTop: 4, paddingTop: 8 },
  totalLabel: { fontSize: 14, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.ink },
  footnote: { paddingHorizontal: 4, fontSize: 12, lineHeight: 17, color: PACK_COLORS.textSecondary },
  comparison: { marginTop: 8 },
  comparisonNote: { marginTop: 8 },
  actions: { flexDirection: "row" },
  // 三个按钮并排，窄屏上默认的左右留白放不下英文。
  actionLabel: { marginHorizontal: 12 },
  // 组件库把图标往右收了 16：左边距压到 12 的话，图标会叠在字上。
  countLabel: { marginLeft: 22, marginRight: 12 },
  movementsLoading: { marginVertical: 12 },
});
