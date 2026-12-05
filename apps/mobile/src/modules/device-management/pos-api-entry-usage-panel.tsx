// 设备管理页「线路用量」视图：按日期范围 / 粒度 / 分店（或客户端类别）看各线路的请求用量。
// 功能口径对照 Web 的 PosApiEntryUsagePanel.tsx；Web 的三张表格在手机上改成卡片列表，列排序改成排序选项。
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Icon, IconButton, SegmentedButtons, Text } from "react-native-paper";
import { MonthDatePickerField } from "@/components/attendance/MonthDatePicker";
import { EntryNote, RouteDot, StatTile, getEntryModeLabel } from "@/components/device-management/PosApiEntryParts";
import { PosApiEntryUsageChart, getUsageEntryColor } from "@/components/device-management/PosApiEntryUsageChart";
import { CARD_STYLE, FilterChip, StatusTag, TONE_COLORS, type Translate } from "@/components/device-management/primitives";
import { EmptyState } from "@/components/ui/EmptyState";
import { StorePickerModal } from "@/components/ui/StorePickerModal";
import { useMainApiEntryUsage, usePosApiEntryUsage } from "@/modules/device-management/pos-api-entry-hooks";
import {
  MAIN_API_CLIENT_KINDS,
  POS_API_ENTRY_USAGE_ENTRIES,
  POS_API_ENTRY_USAGE_MAX_RANGE_DAYS,
  USAGE_DETAIL_PAGE_SIZE,
  USAGE_GRANULARITIES,
  buildUsagePresets,
  cycleUsageSort,
  findMatchingPreset,
  findUsageEntry,
  formatBucketTitle,
  formatCount,
  formatErrorRate,
  formatShare,
  getDefaultUsageRange,
  getSydneyToday,
  sortUsageRows,
  validateUsageRange,
  type MainApiClientKind,
  type MainApiEntryUsageClientKindItem,
  type PosApiEntryUsageBucket,
  type PosApiEntryUsageCounts,
  type PosApiEntryUsageEntry,
  type PosApiEntryUsageEntryItem,
  type PosApiEntryUsageGranularity,
  type PosApiEntryUsageStore,
  type UsageRange,
  type UsageSort,
  type UsageSortKey,
} from "@/modules/device-management/pos-api-entry-usage-logic";
import type { Store } from "@/modules/shop/types";
import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";

/** 用量来源：收银端 POS API（按分店拆分）/ 主 API（Web 后台 + 员工 App，按客户端类别拆分）。 */
type UsageSource = "pos" | "main";
const USAGE_SOURCES: readonly UsageSource[] = ["pos", "main"];

const EMPTY_BUCKETS: PosApiEntryUsageBucket[] = [];
const EMPTY_STORES: PosApiEntryUsageStore[] = [];
const EMPTY_ENTRIES: PosApiEntryUsageEntryItem[] = [];
const BASE_SORT_KEYS: readonly UsageSortKey[] = ["total", ...POS_API_ENTRY_USAGE_ENTRIES, "status4xx", "status5xx"];
const CLIENT_SORT_KEYS: readonly UsageSortKey[] = ["kindShare", ...BASE_SORT_KEYS];

function getEntryLabel(entry: PosApiEntryUsageEntry, t: Translate): string {
  return entry === "unknown" ? t("deviceManagement:apiUsage.entries.unknown") : getEntryModeLabel(entry, t);
}

function getSortLabel(key: UsageSortKey, t: Translate): string {
  if (key === "total") return t("deviceManagement:apiUsage.columns.total");
  if (key === "status4xx") return t("deviceManagement:apiUsage.columns.clientError");
  if (key === "status5xx") return t("deviceManagement:apiUsage.columns.serverError");
  if (key === "kindShare") return t("deviceManagement:apiUsage.columns.kindShare");
  return getEntryLabel(key, t);
}

function formatErrors(counts: PosApiEntryUsageCounts, t: Translate): string {
  return t("deviceManagement:apiUsage.summary.errors", { s4xx: formatCount(counts.status4xx), s5xx: formatCount(counts.status5xx) });
}

interface UsageDetailRow {
  total: PosApiEntryUsageCounts;
  entries: PosApiEntryUsageEntryItem[];
  share?: number;
}

/** 明细卡片：标题 + 合计，四条线路的请求数与占比（占该行合计），4xx / 5xx / 5xx 占比。 */
function UsageDetailCard({ head, row, showKindShare, t }: { head: ReactNode; row: UsageDetailRow; showKindShare?: boolean; t: Translate }) {
  return (
    <View style={styles.detailCard}>
      <View style={styles.detailHead}>
        <View style={styles.detailHeadMain}>{head}</View>
        <View style={styles.detailTotal}>
          <Text style={styles.detailTotalLabel}>{t("deviceManagement:apiUsage.columns.total")}</Text>
          <Text style={styles.detailTotalValue}>{formatCount(row.total.requests)}</Text>
        </View>
      </View>
      <View style={styles.entryGrid}>
        {POS_API_ENTRY_USAGE_ENTRIES.map((entry) => {
          const item = findUsageEntry(row.entries, entry);
          return (
            <View key={entry} style={styles.entryCell}>
              <View style={styles.entryLabelRow}>
                <RouteDot color={getUsageEntryColor(entry)} />
                <Text style={styles.entryLabel} numberOfLines={1}>{getEntryLabel(entry, t)}</Text>
              </View>
              <Text style={styles.entryValue}>
                {formatCount(item.requests)}
                <Text style={styles.entryShare}>{`  ${formatShare(item.share)}`}</Text>
              </Text>
            </View>
          );
        })}
      </View>
      <Text style={styles.detailMeta}>
        {showKindShare ? `${t("deviceManagement:apiUsage.columns.kindShare")} ${formatShare(row.share ?? 0)} · ` : ""}
        {`${t("deviceManagement:apiUsage.columns.clientError")} ${formatCount(row.total.status4xx)} · ${t("deviceManagement:apiUsage.columns.serverError")} `}
        <Text style={row.total.status5xx > 0 ? styles.warnText : undefined}>{formatCount(row.total.status5xx)}</Text>
        {` · ${t("deviceManagement:apiUsage.columns.errorRate")} ${formatErrorRate(row.total)}`}
      </Text>
    </View>
  );
}

/**
 * 一段明细（时间 / 分店 / 客户端）：排序选项对应 Web 表格各列的排序，
 * 每次多显示 20 行对应 Web 表格的分页。
 */
function UsageDetailSection<T extends UsageDetailRow>({
  title,
  hint,
  rows,
  getKey,
  renderHead,
  sortKeys,
  showKindShare,
  loading,
  t,
}: {
  title: string;
  hint?: string;
  rows: readonly T[];
  getKey: (row: T) => string;
  renderHead: (row: T) => ReactNode;
  sortKeys: readonly UsageSortKey[];
  showKindShare?: boolean;
  loading: boolean;
  t: Translate;
}) {
  const [sort, setSort] = useState<UsageSort | null>(null);
  const [visibleCount, setVisibleCount] = useState(USAGE_DETAIL_PAGE_SIZE);
  const sorted = useMemo(() => sortUsageRows(rows, sort), [rows, sort]);
  const visible = sorted.slice(0, visibleCount);
  const remaining = sorted.length - visible.length;

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>{title}</Text>
      {hint ? <Text style={styles.caption}>{hint}</Text> : null}
      {rows.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.sortRow}>
          <Text style={styles.sortLabel}>{t("deviceManagement:apiUsage.sort.label")}</Text>
          {sortKeys.map((key) => {
            const active = sort?.key === key ? sort.direction : null;
            const label = getSortLabel(key, t);
            return (
              <FilterChip
                key={key}
                label={label}
                icon={active === "desc" ? "arrow-down" : active === "asc" ? "arrow-up" : undefined}
                selected={active !== null}
                accessibilityLabel={
                  active === "desc"
                    ? t("deviceManagement:apiUsage.sort.desc", { column: label })
                    : active === "asc"
                      ? t("deviceManagement:apiUsage.sort.asc", { column: label })
                      : label
                }
                onPress={() => {
                  setSort((current) => cycleUsageSort(current, key));
                  // 换了排序从头看起
                  setVisibleCount(USAGE_DETAIL_PAGE_SIZE);
                }}
              />
            );
          })}
        </ScrollView>
      ) : null}
      {visible.map((row) => (
        <UsageDetailCard key={getKey(row)} head={renderHead(row)} row={row} showKindShare={showKindShare} t={t} />
      ))}
      {rows.length === 0 ? (
        <Text style={styles.emptyText}>{loading ? "—" : t("deviceManagement:apiUsage.empty")}</Text>
      ) : null}
      {remaining > 0 ? (
        <Button mode="outlined" onPress={() => setVisibleCount((current) => current + USAGE_DETAIL_PAGE_SIZE)}>
          {t("deviceManagement:apiUsage.showMore", { count: remaining })}
        </Button>
      ) : null}
    </View>
  );
}

export function PosApiEntryUsagePanel({
  header,
  stores,
  language,
  t,
  onMessage,
}: {
  /** 页面标题与页签，由页面渲染后传入，跟随内容一起滚动。 */
  header: ReactNode;
  /** 分店筛选的候选（设备管理页已加载的可管理分店）。 */
  stores: Store[];
  language: string;
  t: Translate;
  onMessage: (message: string) => void;
}) {
  // 悉尼「今天」：整个面板的日期口径与后端一致，不用设备本地日期
  const today = useMemo(() => getSydneyToday(), []);
  const [granularity, setGranularity] = useState<PosApiEntryUsageGranularity>("day");
  const [range, setRange] = useState<UsageRange>(() => getDefaultUsageRange("day", today));
  // 用户手动选过日期后，切换粒度就不再覆盖他选的范围
  const rangeTouchedRef = useRef(false);
  const [source, setSource] = useState<UsageSource>("pos");
  const [storeCode, setStoreCode] = useState<string | undefined>(undefined);
  const [clientKind, setClientKind] = useState<MainApiClientKind | undefined>(undefined);
  const [storePickerVisible, setStorePickerVisible] = useState(false);
  const [selectedBucketStart, setSelectedBucketStart] = useState<string | null>(null);
  // 下拉 / 点刷新按钮才转圈；每分钟的自动刷新在后台静默进行
  const [manualRefreshing, setManualRefreshing] = useState(false);

  // 范围不合法（开始晚于结束、超过 400 天）时不发请求，只提示；与后端的校验规则一致
  const problem = validateUsageRange(range.startDate, range.endDate);
  // 两个来源各用各的查询：切换来源时显示的是该来源自己上一次的结果，不会把另一边的数据错配过来
  const posQuery = usePosApiEntryUsage({ ...range, granularity, storeCode }, source === "pos" && !problem);
  const mainQuery = useMainApiEntryUsage({ ...range, granularity, clientKind }, source === "main" && !problem);
  const activeQuery = source === "main" ? mainQuery : posQuery;
  const result = activeQuery.data ?? null;
  const posResult = posQuery.data ?? null;
  const mainResult = mainQuery.data ?? null;
  // 筛选变化后、新数据返回前仍在显示上一份结果
  const loading = !problem && (activeQuery.isLoading || (activeQuery.isFetching && activeQuery.isPlaceholderData));
  const showError = !problem && activeQuery.isError && !result;
  // 桶的标题 / 轴标签按「当前展示的数据」的粒度格式化：切换粒度后、新数据返回前，旧数据仍按旧粒度显示，不会错配
  const bucketGranularity = result?.granularity ?? granularity;

  const presets = useMemo(() => buildUsagePresets(today), [today]);
  const activePreset = findMatchingPreset(range, presets);
  const selectedStore = useMemo(() => stores.find((store) => store.storeCode === storeCode) ?? null, [storeCode, stores]);

  const changeRange = (next: UsageRange) => {
    rangeTouchedRef.current = true;
    setRange(next);
  };

  const changeGranularity = (next: PosApiEntryUsageGranularity) => {
    setGranularity(next);
    if (!rangeTouchedRef.current) setRange(getDefaultUsageRange(next, today));
  };

  const refresh = useCallback(async () => {
    if (problem) return;
    setManualRefreshing(true);
    try {
      const refreshed = await activeQuery.refetch();
      if (refreshed.isError) {
        console.warn("[device-management] api entry usage refresh failed", refreshed.error);
        onMessage(resolveLocalizedErrorMessage(refreshed.error, { t, language, fallbackKey: "deviceManagement:apiUsage.messages.loadFailed" }));
      }
    } finally {
      setManualRefreshing(false);
    }
  }, [activeQuery, language, onMessage, problem, t]);

  const buckets = result?.buckets ?? EMPTY_BUCKETS;
  // 明细里最新的时间段排最前
  const bucketRows = useMemo(() => [...buckets].reverse(), [buckets]);
  const summaryEntries = POS_API_ENTRY_USAGE_ENTRIES.map((entry) => findUsageEntry(result?.entries ?? EMPTY_ENTRIES, entry));
  const hasData = (result?.total.requests ?? 0) > 0;
  const selectedBucket = selectedBucketStart ? buckets.find((bucket) => bucket.bucketStart === selectedBucketStart) ?? null : null;
  const clientKinds: MainApiEntryUsageClientKindItem[] =
    mainResult?.clientKinds ??
    // 主 API 还没有数据时的占位类别（三格先显示 0，加载完成后换成真实数据）
    MAIN_API_CLIENT_KINDS.map((kind) => ({ clientKind: kind, total: { requests: 0, status4xx: 0, status5xx: 0 }, share: 0, entries: [] }));

  return (
    <View style={styles.root}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={manualRefreshing} onRefresh={() => void refresh()} />}
      >
        {header}
        <EntryNote text={source === "main" ? t("deviceManagement:apiUsage.mainIntro") : t("deviceManagement:apiUsage.intro")} />

        <View style={styles.toolbarRow}>
          <View accessibilityLabel={t("deviceManagement:apiUsage.source.aria")} style={styles.chipRowFlex}>
            {USAGE_SOURCES.map((value) => (
              <FilterChip
                key={value}
                label={t(`deviceManagement:apiUsage.source.${value}`)}
                selected={source === value}
                onPress={() => setSource(value)}
              />
            ))}
          </View>
          <IconButton
            mode="outlined"
            icon="refresh"
            size={22}
            accessibilityLabel={t("deviceManagement:actions.refresh")}
            disabled={manualRefreshing || Boolean(problem)}
            onPress={() => void refresh()}
            style={styles.refreshButton}
          />
        </View>

        <View accessibilityLabel={t("deviceManagement:apiUsage.toolbar.granularityAria")}>
          <SegmentedButtons
            value={granularity}
            onValueChange={(value) => changeGranularity(value as PosApiEntryUsageGranularity)}
            buttons={USAGE_GRANULARITIES.map((value) => ({
              value,
              label: t(`deviceManagement:apiUsage.granularity.${value}`),
              showSelectedCheck: false,
            }))}
          />
        </View>

        <View style={styles.dateRow}>
          {/* 不能选悉尼「明天」及以后：那一天不可能有数据 */}
          <MonthDatePickerField
            compact
            value={range.startDate}
            maxDate={today}
            label={t("deviceManagement:apiUsage.toolbar.startDate")}
            onChange={(startDate) => changeRange({ ...range, startDate })}
            style={styles.dateField}
          />
          <Text style={styles.dateSeparator}>~</Text>
          <MonthDatePickerField
            compact
            value={range.endDate}
            maxDate={today}
            label={t("deviceManagement:apiUsage.toolbar.endDate")}
            onChange={(endDate) => changeRange({ ...range, endDate })}
            style={styles.dateField}
          />
        </View>

        <View style={styles.chipRow}>
          {presets.map((preset) => (
            <FilterChip
              key={preset.key}
              label={t(`deviceManagement:apiUsage.presets.${preset.key}`)}
              selected={activePreset === preset.key}
              onPress={() => changeRange({ startDate: preset.startDate, endDate: preset.endDate })}
            />
          ))}
        </View>

        {source === "main" ? (
          <View style={styles.chipRow}>
            <FilterChip
              label={t("deviceManagement:apiUsage.toolbar.clientKindPlaceholder")}
              selected={!clientKind}
              onPress={() => setClientKind(undefined)}
            />
            {MAIN_API_CLIENT_KINDS.map((kind) => (
              <FilterChip
                key={kind}
                label={t(`deviceManagement:apiUsage.clientKinds.${kind}`)}
                selected={clientKind === kind}
                onPress={() => setClientKind((current) => (current === kind ? undefined : kind))}
              />
            ))}
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => setStorePickerVisible(true)}
            style={({ pressed }) => [styles.select, pressed && styles.pressed]}
          >
            <View style={styles.selectLabel}>
              <Icon source="store-outline" size={18} color={HB_COLORS.textSecondary} />
              <Text style={styles.selectText} numberOfLines={1}>
                {storeCode
                  ? selectedStore ? `${selectedStore.storeName} (${storeCode})` : storeCode
                  : t("deviceManagement:apiUsage.toolbar.storePlaceholder")}
              </Text>
            </View>
            <Icon source="chevron-right" size={18} color={HB_COLORS.textSecondary} />
          </Pressable>
        )}

        {problem ? (
          <View style={styles.warnBanner} accessibilityRole="alert">
            <Icon source="alert-circle-outline" size={18} color={TONE_COLORS.warn.fg} />
            <Text style={styles.warnBannerText}>
              {t(`deviceManagement:apiUsage.rangeProblem.${problem}`, { max: POS_API_ENTRY_USAGE_MAX_RANGE_DAYS })}
            </Text>
          </View>
        ) : null}

        {loading ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator />
          </View>
        ) : null}

        {showError ? (
          <EmptyState
            title={t("deviceManagement:apiUsage.messages.loadFailed")}
            description={resolveLocalizedErrorMessage(activeQuery.error, { t, language, fallbackKey: "deviceManagement:messages.loadFailedDescription" })}
            primaryAction={{ label: t("common:actions.retry"), icon: "refresh", onPress: () => void refresh() }}
          />
        ) : (
          <>
            <View style={styles.statGrid}>
              <StatTile
                style={styles.statFull}
                label={t("deviceManagement:apiUsage.summary.total")}
                value={formatCount(result?.total.requests ?? 0)}
                unit={t("deviceManagement:apiUsage.summary.requestUnit")}
                hint={formatErrors(result?.total ?? { requests: 0, status4xx: 0, status5xx: 0 }, t)}
              />
              {summaryEntries.map((item) => (
                <StatTile
                  key={item.entry}
                  dot={getUsageEntryColor(item.entry)}
                  label={getEntryLabel(item.entry, t)}
                  value={formatCount(item.requests)}
                  unit={formatShare(item.share)}
                  hint={formatErrors(item, t)}
                />
              ))}
            </View>
            {/* Web 把这句放在「未识别」的悬停提示里；手机没有悬停，直接写出来 */}
            <Text style={styles.caption}>{t("deviceManagement:apiUsage.entryHints.unknown")}</Text>

            {source === "main" ? (
              <View style={styles.statGrid}>
                {clientKinds.map((item) => (
                  <StatTile
                    key={item.clientKind}
                    label={t(`deviceManagement:apiUsage.clientKinds.${item.clientKind}`)}
                    value={formatCount(item.total.requests)}
                    unit={formatShare(item.share)}
                    hint={formatErrors(item.total, t)}
                  />
                ))}
              </View>
            ) : null}

            <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionTitle}>{t("deviceManagement:apiUsage.chart.title")}</Text>
              {result && hasData ? (
                <View style={styles.chartCard}>
                  <View style={styles.legend}>
                    {POS_API_ENTRY_USAGE_ENTRIES.map((entry) => (
                      <View key={entry} style={styles.legendItem}>
                        <RouteDot color={getUsageEntryColor(entry)} />
                        <Text style={styles.legendText}>{getEntryLabel(entry, t)}</Text>
                      </View>
                    ))}
                  </View>
                  <PosApiEntryUsageChart
                    buckets={buckets}
                    granularity={bucketGranularity}
                    selectedBucketStart={selectedBucket?.bucketStart ?? null}
                    onSelect={setSelectedBucketStart}
                    accessibilityLabel={t("deviceManagement:apiUsage.chart.aria", {
                      count: buckets.length,
                      summary: summaryEntries
                        .map((item) => `${getEntryLabel(item.entry, t)} ${formatCount(item.requests)} (${formatShare(item.share)})`)
                        .join(t("deviceManagement:apiEntry.listSeparator")),
                    })}
                  />
                  {selectedBucket ? (
                    // 对应 Web 悬停柱子时的提示：时间段、合计、各线路请求数与占比
                    <View style={styles.chartDetail}>
                      <Text style={styles.chartDetailTitle}>
                        {formatBucketTitle(selectedBucket, bucketGranularity)}
                        {selectedBucket.partial ? ` ${t("deviceManagement:apiUsage.chart.tooltipPartial")}` : ""}
                      </Text>
                      <Text style={styles.chartDetailLine}>
                        {t("deviceManagement:apiUsage.chart.tooltipTotal", { count: formatCount(selectedBucket.total.requests) })}
                      </Text>
                      {selectedBucket.entries.map((item) => (
                        <Text key={item.entry} style={styles.chartDetailLine}>
                          {`${getEntryLabel(item.entry, t)}: ${formatCount(item.requests)} (${formatShare(item.share)})`}
                        </Text>
                      ))}
                    </View>
                  ) : (
                    <Text style={styles.caption}>{t("deviceManagement:apiUsage.chart.tapHint")}</Text>
                  )}
                </View>
              ) : (
                <Text style={styles.emptyText}>{loading && !result ? "—" : t("deviceManagement:apiUsage.chart.empty")}</Text>
              )}
            </View>

            <UsageDetailSection<PosApiEntryUsageBucket>
              title={t("deviceManagement:apiUsage.sections.buckets")}
              hint={buckets.some((bucket) => bucket.partial) ? t("deviceManagement:apiUsage.partialHint") : undefined}
              rows={bucketRows}
              getKey={(bucket) => bucket.bucketStart}
              sortKeys={BASE_SORT_KEYS}
              loading={loading}
              t={t}
              renderHead={(bucket) => (
                <View style={styles.headRow}>
                  <Text style={styles.detailTitle}>{formatBucketTitle(bucket, bucketGranularity)}</Text>
                  {bucket.partial ? <StatusTag tone="muted" label={t("deviceManagement:apiUsage.partialTag")} /> : null}
                </View>
              )}
            />

            {/* 两段明细各带 key：切换来源时不沿用另一段的排序与已展开条数 */}
            {source === "main" ? (
              <UsageDetailSection<MainApiEntryUsageClientKindItem>
                key="clients"
                title={t("deviceManagement:apiUsage.sections.clients")}
                rows={mainResult?.clientKinds ?? []}
                getKey={(item) => item.clientKind}
                sortKeys={CLIENT_SORT_KEYS}
                showKindShare
                loading={loading}
                t={t}
                renderHead={(item) => (
                  <>
                    <Text style={styles.detailTitle}>{t(`deviceManagement:apiUsage.clientKinds.${item.clientKind}`)}</Text>
                    <Text style={styles.caption}>{t(`deviceManagement:apiUsage.clientKindHints.${item.clientKind}`)}</Text>
                  </>
                )}
              />
            ) : (
              <UsageDetailSection<PosApiEntryUsageStore>
                key="stores"
                title={t("deviceManagement:apiUsage.sections.stores")}
                rows={posResult?.stores ?? EMPTY_STORES}
                getKey={(store) => store.storeCode || "__unassigned__"}
                sortKeys={BASE_SORT_KEYS}
                loading={loading}
                t={t}
                renderHead={(store) =>
                  store.storeCode ? (
                    <>
                      <Text style={styles.detailTitle} numberOfLines={1}>{store.storeName || store.storeCode}</Text>
                      <Text style={styles.caption}>{store.storeCode}</Text>
                    </>
                  ) : (
                    <>
                      <Text style={styles.detailTitle}>{t("deviceManagement:apiUsage.unassignedStore")}</Text>
                      <Text style={styles.caption}>{t("deviceManagement:apiUsage.unassignedHint")}</Text>
                    </>
                  )
                }
              />
            )}

            {result ? (
              <Text style={styles.footerText}>
                {source === "main"
                  ? t("deviceManagement:apiUsage.mainFooter", {
                      timeZone: result.timeZone,
                      start: result.startDate,
                      end: result.endDate,
                      buckets: result.buckets.length,
                    })
                  : t("deviceManagement:apiUsage.footer", {
                      timeZone: result.timeZone,
                      start: result.startDate,
                      end: result.endDate,
                      buckets: result.buckets.length,
                      stores: posResult?.stores.length ?? 0,
                    })}
              </Text>
            ) : null}
          </>
        )}
      </ScrollView>

      <StorePickerModal
        visible={storePickerVisible}
        presentation="sheet"
        stores={stores}
        selectedStoreCode={storeCode ?? null}
        title={t("common:labels.selectStore")}
        cancelLabel={t("common:actions.cancel")}
        includeAllOption
        allLabel={t("deviceManagement:apiUsage.toolbar.storePlaceholder")}
        onDismiss={() => setStorePickerVisible(false)}
        onSelectStore={(store) => {
          setStoreCode(store?.storeCode ?? undefined);
          setStorePickerVisible(false);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { gap: HB_SPACING.sm, padding: HB_SPACING.md, paddingBottom: 32 },
  pressed: { opacity: 0.7 },
  toolbarRow: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.xs },
  chipRowFlex: { flex: 1, flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  refreshButton: { margin: 0, borderColor: HB_COLORS.outline },
  dateRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  dateField: { flex: 1, backgroundColor: HB_COLORS.white },
  dateSeparator: { fontSize: 14, color: HB_COLORS.textSecondary },
  select: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.sm, borderRadius: 10, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, backgroundColor: HB_COLORS.white },
  selectLabel: { flex: 1, flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  selectText: { flexShrink: 1, fontSize: 14, color: HB_COLORS.textPrimary },
  warnBanner: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, padding: HB_SPACING.sm, borderRadius: 10, backgroundColor: "#FEF0C7", borderWidth: 1, borderColor: "#FEDF89" },
  warnBannerText: { flex: 1, fontSize: 13, lineHeight: 18, color: HB_COLORS.textPrimary },
  loadingWrap: { alignItems: "center", paddingVertical: HB_SPACING.xs },
  statGrid: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  statFull: { flexBasis: "100%" },
  caption: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  section: { gap: HB_SPACING.xs, marginTop: HB_SPACING.xs },
  sectionTitle: { fontSize: 16, lineHeight: 24, fontWeight: "700", color: HB_COLORS.textPrimary },
  chartCard: { ...CARD_STYLE, padding: HB_SPACING.sm },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: HB_SPACING.sm, rowGap: 2 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  legendText: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  chartDetail: { gap: 2, padding: HB_SPACING.xs, borderRadius: 8, backgroundColor: HB_COLORS.surfaceMuted },
  chartDetailTitle: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: HB_COLORS.textPrimary },
  chartDetailLine: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  emptyText: { fontSize: 13, lineHeight: 20, color: HB_COLORS.textSecondary, textAlign: "center", paddingVertical: HB_SPACING.md },
  sortRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, paddingVertical: 2 },
  sortLabel: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  detailCard: { ...CARD_STYLE, padding: HB_SPACING.sm, gap: HB_SPACING.xs },
  detailHead: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: HB_SPACING.sm },
  detailHeadMain: { flex: 1, minWidth: 0, gap: 2 },
  headRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: HB_SPACING.xs },
  detailTitle: { flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: "700", color: HB_COLORS.textPrimary },
  detailTotal: { alignItems: "flex-end" },
  detailTotalLabel: { fontSize: 11, lineHeight: 16, color: HB_COLORS.textSecondary },
  detailTotalValue: { fontSize: 16, lineHeight: 22, fontWeight: "700", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  entryGrid: { flexDirection: "row", flexWrap: "wrap", rowGap: HB_SPACING.xs, columnGap: HB_SPACING.sm },
  entryCell: { flexBasis: "47%", flexGrow: 1, gap: 1 },
  entryLabelRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  entryLabel: { flexShrink: 1, fontSize: 11, lineHeight: 16, color: HB_COLORS.textSecondary },
  entryValue: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  entryShare: { fontSize: 12, fontWeight: "400", color: HB_COLORS.textSecondary },
  detailMeta: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  warnText: { color: HB_COLORS.warning, fontWeight: "700" },
  footerText: { fontSize: 11.5, lineHeight: 17, color: HB_COLORS.textSecondary, paddingTop: HB_SPACING.xs },
});
