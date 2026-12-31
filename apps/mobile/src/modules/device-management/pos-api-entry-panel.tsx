// 设备管理页「收银入口」视图：各分店收银机首选哪条线路（EdgeOne / AWS 悉尼 / 直连），查看 + 有管理权限时修改。
// 功能口径对照 Web 的 PosApiEntryPanel.tsx；Web 的表格在手机上改成分店卡片，弹窗改成底部弹层。
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, HelperText, Icon, IconButton, Searchbar, Text } from "react-native-paper";
import {
  EntryDistribution,
  EntryNote,
  FallbackOrderLine,
  FieldLabel,
  ROUTE_COLORS,
  RouteDot,
  RouteSwitch,
  StatTile,
  getEntryModeLabel,
} from "@/components/device-management/PosApiEntryParts";
import { CARD_STYLE, FilterChip, StatusTag, type Translate } from "@/components/device-management/primitives";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { EmptyState } from "@/components/ui/EmptyState";
import { usePosApiEntryStores, useUpdatePosApiEntryStores } from "@/modules/device-management/pos-api-entry-hooks";
import {
  POS_API_ENTRY_HOSTS,
  POS_API_ENTRY_MAX_STORES_PER_UPDATE,
  POS_API_ENTRY_MODES,
  checkUpdateTargets,
  filterStores,
  getEntryUpdatedLabel,
  getFallbackOrder,
  getStoreAttention,
  previewStoreNames,
  pruneStoreSelection,
  summarizeStores,
  summarizeTargets,
  toggleStoreSelection,
  type PosApiEntryStoreItem,
  type StoreAttention,
} from "@/modules/device-management/pos-api-entry-logic";
import type { PosApiEntryMode } from "@/modules/device-management/runtime-presentation";
import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";

const EMPTY_ITEMS: PosApiEntryStoreItem[] = [];

interface ConfirmState {
  storeGuids: string[];
  mode: PosApiEntryMode;
}

function getBatchLabel(mode: PosApiEntryMode, t: Translate) {
  if (mode === "aws") return t("deviceManagement:apiEntry.batch.setAws");
  if (mode === "direct") return t("deviceManagement:apiEntry.batch.setDirect");
  return t("deviceManagement:apiEntry.batch.setEdge");
}

function getModeDescription(mode: PosApiEntryMode, t: Translate) {
  if (mode === "aws") return t("deviceManagement:apiEntry.modeDescriptions.aws");
  if (mode === "direct") return t("deviceManagement:apiEntry.modeDescriptions.direct");
  return t("deviceManagement:apiEntry.modeDescriptions.edge");
}

function AttentionTag({ entry, t }: { entry: StoreAttention; t: Translate }) {
  if (entry.kind === "fallback") {
    return <StatusTag tone="warn" label={t("deviceManagement:apiEntry.attention.fallback", { count: entry.count })} />;
  }
  if (entry.kind === "unsupported") {
    return <StatusTag tone="muted" label={t("deviceManagement:apiEntry.attention.unsupported", { count: entry.count })} />;
  }
  if (entry.kind === "offline") {
    return <StatusTag tone="muted" label={t("deviceManagement:apiEntry.attention.offline", { count: entry.count })} />;
  }
  return <StatusTag tone="info" label={t("deviceManagement:apiEntry.attention.pending")} />;
}

/** 一家分店：名称 / 台数、首选切换与备用顺序、设备实际线路分布、需要关注、最近修改。 */
function EntryStoreCard({
  store,
  canManage,
  selected,
  busy,
  onToggleSelected,
  onSelectMode,
  t,
}: {
  store: PosApiEntryStoreItem;
  canManage: boolean;
  selected: boolean;
  busy: boolean;
  onToggleSelected: () => void;
  onSelectMode: (mode: PosApiEntryMode) => void;
  t: Translate;
}) {
  const name = store.storeName || store.storeCode;
  const attention = getStoreAttention(store, Date.now());
  const updated = getEntryUpdatedLabel(store.updatedAt);
  const updatedText = updated
    ? updated.kind === "today"
      ? t("deviceManagement:apiEntry.updatedToday", { time: updated.time })
      : updated.text
    : null;

  return (
    <View style={[styles.card, selected && styles.cardSelected]}>
      <View style={styles.cardHead}>
        {canManage ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={t("deviceManagement:apiEntry.selectRowAria", { store: name })}
            hitSlop={10}
            onPress={onToggleSelected}
            style={styles.checkbox}
          >
            <Icon
              source={selected ? "checkbox-marked" : "checkbox-blank-outline"}
              size={24}
              color={selected ? HB_COLORS.action : HB_COLORS.textSecondary}
            />
          </Pressable>
        ) : null}
        <View style={styles.cardTitleWrap}>
          <View style={styles.cardTitleRow}>
            <Text style={styles.cardTitle} numberOfLines={1}>{name}</Text>
            {store.mode === null ? <StatusTag tone="muted" label={t("deviceManagement:apiEntry.defaultTag")} /> : null}
          </View>
          <Text style={styles.cardSub} numberOfLines={1}>
            {`${store.storeCode} · ${t("deviceManagement:apiEntry.storeSub", { count: store.devices.total, online: store.devices.online })}`}
          </Text>
        </View>
      </View>

      <View style={styles.block}>
        <FieldLabel>{t("deviceManagement:apiEntry.columns.preferred")}</FieldLabel>
        <RouteSwitch
          value={store.effectiveMode}
          disabled={busy}
          accessibilityLabel={t("deviceManagement:apiEntry.radioGroupAria", { store: name })}
          // 只读账号不传回调：切换渲染成纯展示，没有可触发修改的控件
          onSelect={canManage ? onSelectMode : undefined}
          t={t}
        />
        <FallbackOrderLine order={getFallbackOrder(store.effectiveMode)} t={t} />
      </View>

      <View style={styles.block}>
        <FieldLabel>{t("deviceManagement:apiEntry.columns.actual")}</FieldLabel>
        <EntryDistribution store={store} t={t} />
      </View>

      {attention.length > 0 ? (
        <View style={styles.block}>
          <FieldLabel>{t("deviceManagement:apiEntry.columns.attention")}</FieldLabel>
          <View style={styles.tagRow}>
            {attention.map((entry) => <AttentionTag key={entry.kind} entry={entry} t={t} />)}
          </View>
        </View>
      ) : null}

      {updatedText ? (
        <Text style={styles.cardSub}>
          {`${t("deviceManagement:apiEntry.columns.updated")} · ${updatedText}${store.updatedBy ? ` · ${store.updatedBy}` : ""}`}
        </Text>
      ) : null}
    </View>
  );
}

/** 确认弹层里的一个线路选项：名称（EdgeOne 带「默认」）、域名、备用顺序、说明。 */
function ModeChoice({
  mode,
  selected,
  disabled,
  onPress,
  t,
}: {
  mode: PosApiEntryMode;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
  t: Translate;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.choice, selected && { borderColor: ROUTE_COLORS[mode].solid, backgroundColor: ROUTE_COLORS[mode].soft }]}
    >
      <Icon
        source={selected ? "radiobox-marked" : "radiobox-blank"}
        size={22}
        color={selected ? ROUTE_COLORS[mode].solid : HB_COLORS.textSecondary}
      />
      <View style={styles.choiceMain}>
        <Text style={styles.choiceTitle}>
          {getEntryModeLabel(mode, t)}
          {mode === "edge" ? t("deviceManagement:apiEntry.modal.defaultSuffix") : ""}
        </Text>
        <Text style={styles.choiceHost}>{POS_API_ENTRY_HOSTS[mode]}</Text>
        <FallbackOrderLine order={getFallbackOrder(mode)} t={t} />
        <Text style={styles.choiceDesc}>{getModeDescription(mode, t)}</Text>
      </View>
    </Pressable>
  );
}

export function PosApiEntryPanel({
  header,
  canManage,
  language,
  t,
  onMessage,
}: {
  /** 页面标题与页签，由页面渲染后传入，跟随列表一起滚动。 */
  header: ReactNode;
  /** 有设备管理的 Manage 权限才能修改；只读账号只能看。 */
  canManage: boolean;
  language: string;
  t: Translate;
  onMessage: (message: string) => void;
}) {
  const storesQuery = usePosApiEntryStores();
  const updateMutation = useUpdatePosApiEntryStores();
  const items = storesQuery.data ?? EMPTY_ITEMS;
  const submitting = updateMutation.isPending;

  const [keyword, setKeyword] = useState("");
  const [modeFilter, setModeFilter] = useState<PosApiEntryMode | undefined>(undefined);
  const [onlyFallback, setOnlyFallback] = useState(false);
  const [selectedGuids, setSelectedGuids] = useState<readonly string[]>([]);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [confirmError, setConfirmError] = useState("");
  // 下拉 / 点刷新按钮才转圈；每 30 秒的自动刷新在后台静默进行
  const [manualRefreshing, setManualRefreshing] = useState(false);

  // 筛选变化清空勾选，避免批量操作作用到已被筛掉、当前看不见的分店
  useEffect(() => {
    setSelectedGuids((current) => (current.length ? [] : current));
  }, [keyword, modeFilter, onlyFallback]);

  // 自动刷新后剔除已不存在的勾选
  useEffect(() => {
    setSelectedGuids((current) => pruneStoreSelection(current, items));
  }, [items]);

  // 管理权限被收回：立刻收起确认弹层并清空勾选，只读状态下不保留任何能提交修改的入口
  useEffect(() => {
    if (!canManage) {
      setConfirm(null);
      setSelectedGuids((current) => (current.length ? [] : current));
    }
  }, [canManage]);

  const summary = useMemo(() => summarizeStores(items), [items]);
  const visibleItems = useMemo(
    () => filterStores(items, { keyword, mode: modeFilter, onlyFallback }),
    [items, keyword, modeFilter, onlyFallback],
  );
  const hasFilter = Boolean(keyword.trim() || modeFilter || onlyFallback);
  const selectedSet = useMemo(() => new Set(selectedGuids), [selectedGuids]);
  const allVisibleSelected = visibleItems.length > 0 && visibleItems.every((item) => selectedSet.has(item.storeGuid));

  const refresh = useCallback(async () => {
    setManualRefreshing(true);
    try {
      const result = await storesQuery.refetch();
      if (result.isError) {
        console.warn("[device-management] pos api entry refresh failed", result.error);
        onMessage(resolveLocalizedErrorMessage(result.error, { t, language, fallbackKey: "deviceManagement:apiEntry.messages.loadFailed" }));
      }
    } finally {
      setManualRefreshing(false);
    }
  }, [language, onMessage, storesQuery, t]);

  // 行内切换与批量按钮共用：不直接保存，先校验再打开确认弹层
  const openConfirm = useCallback(
    (storeGuids: readonly string[], mode: PosApiEntryMode) => {
      if (!canManage || submitting) return;
      const problem = checkUpdateTargets(storeGuids);
      if (problem === "empty") return;
      if (problem === "tooMany") {
        onMessage(t("deviceManagement:apiEntry.messages.tooMany", { max: POS_API_ENTRY_MAX_STORES_PER_UPDATE }));
        return;
      }
      setConfirmError("");
      setConfirm({ storeGuids: [...storeGuids], mode });
    },
    [canManage, onMessage, submitting, t],
  );

  // 弹层展示的是打开时选中的分店，但台数取最新一次拉取的数据（自动刷新期间设备数可能变化）
  const confirmTargets = useMemo(() => {
    if (!confirm) return EMPTY_ITEMS;
    const guids = new Set(confirm.storeGuids);
    return items.filter((item) => guids.has(item.storeGuid));
  }, [confirm, items]);
  const confirmSummary = summarizeTargets(confirmTargets);
  const namePreview = previewStoreNames(confirmTargets);

  const submitConfirm = async () => {
    if (!confirm || submitting || !canManage) return;
    setConfirmError("");
    try {
      const result = await updateMutation.mutateAsync({ storeGuids: confirm.storeGuids, mode: confirm.mode });
      setConfirm(null);
      setSelectedGuids([]);
      onMessage(
        t("deviceManagement:apiEntry.messages.updateSuccess", { count: result.updated }) +
          (result.skipped > 0 ? t("deviceManagement:apiEntry.messages.updateSkipped", { count: result.skipped }) : ""),
      );
    } catch (error) {
      console.warn("[device-management] pos api entry update failed", error);
      // 弹层是原生 Modal，页面底部的提示条会被它盖住，失败原因直接写在弹层里
      setConfirmError(resolveLocalizedErrorMessage(error, { t, language, fallbackKey: "deviceManagement:apiEntry.messages.updateFailed" }));
    }
  };

  const renderStore = useCallback(
    ({ item }: { item: PosApiEntryStoreItem }) => (
      <EntryStoreCard
        store={item}
        canManage={canManage}
        selected={selectedSet.has(item.storeGuid)}
        busy={submitting}
        onToggleSelected={() => setSelectedGuids((current) => toggleStoreSelection(current, item.storeGuid))}
        onSelectMode={(mode) => {
          // 点的就是当前首选：没有变化，不弹确认
          if (mode !== item.effectiveMode) openConfirm([item.storeGuid], mode);
        }}
        t={t}
      />
    ),
    [canManage, openConfirm, selectedSet, submitting, t],
  );

  const showError = storesQuery.isError && storesQuery.data === undefined;

  return (
    <View style={styles.root}>
      <FlatList<PosApiEntryStoreItem>
        data={visibleItems}
        keyExtractor={(item) => item.storeGuid}
        renderItem={renderStore}
        refreshControl={<RefreshControl refreshing={manualRefreshing} onRefresh={() => void refresh()} />}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={styles.headerWrap}>
            {header}
            <EntryNote text={t("deviceManagement:apiEntry.intro")} />

            <View style={styles.preferredCard}>
              <Text style={styles.sectionLabel}>{t("deviceManagement:apiEntry.summary.preferred")}</Text>
              <View style={styles.preferredRow}>
                {POS_API_ENTRY_MODES.map((mode, index) => (
                  <View key={mode} style={[styles.preferredCell, index > 0 && styles.preferredCellBorder]}>
                    <Text style={styles.preferredValue}>{summary.preferred[mode]}</Text>
                    <View style={styles.preferredLabelRow}>
                      <RouteDot color={mode} />
                      <Text style={styles.preferredLabel} numberOfLines={1}>{getEntryModeLabel(mode, t)}</Text>
                    </View>
                  </View>
                ))}
              </View>
            </View>

            <View style={styles.statGrid}>
              {POS_API_ENTRY_MODES.map((mode) => (
                <StatTile
                  key={mode}
                  dot={mode}
                  label={t("deviceManagement:apiEntry.summary.actualOn", { route: getEntryModeLabel(mode, t) })}
                  value={String(summary.actual[mode])}
                  unit={t("deviceManagement:apiEntry.summary.deviceUnit")}
                  hint={summary.fallbackOn[mode] > 0 ? t("deviceManagement:apiEntry.summary.fallbackHint", { count: summary.fallbackOn[mode] }) : undefined}
                />
              ))}
              <StatTile
                dot="neutral"
                label={t("deviceManagement:apiEntry.summary.unsupported")}
                value={String(summary.unsupportedTotal)}
                unit={t("deviceManagement:apiEntry.summary.deviceUnit")}
                hint={t("deviceManagement:apiEntry.summary.unsupportedHint")}
              />
            </View>

            <View style={styles.searchRow}>
              <Searchbar
                placeholder={t("deviceManagement:apiEntry.toolbar.searchPlaceholder")}
                value={keyword}
                onChangeText={setKeyword}
                style={styles.searchbar}
                inputStyle={styles.searchInput}
              />
              <IconButton
                mode="outlined"
                icon="refresh"
                size={22}
                accessibilityLabel={t("deviceManagement:actions.refresh")}
                disabled={manualRefreshing}
                onPress={() => void refresh()}
                style={styles.refreshButton}
              />
            </View>

            <View style={styles.chipRow}>
              <FilterChip
                label={t("deviceManagement:apiEntry.toolbar.preferredPlaceholder")}
                selected={!modeFilter}
                onPress={() => setModeFilter(undefined)}
              />
              {POS_API_ENTRY_MODES.map((mode) => (
                <FilterChip
                  key={mode}
                  label={getEntryModeLabel(mode, t)}
                  count={summary.preferred[mode]}
                  selected={modeFilter === mode}
                  // 再点一次已选中的线路等于取消
                  onPress={() => setModeFilter((current) => (current === mode ? undefined : mode))}
                />
              ))}
              <FilterChip
                icon="swap-horizontal"
                label={t("deviceManagement:apiEntry.toolbar.onlyFallback")}
                selected={onlyFallback}
                onPress={() => setOnlyFallback((current) => !current)}
              />
            </View>

            {!canManage ? <Text style={styles.readOnly}>{t("deviceManagement:apiEntry.readOnly")}</Text> : null}

            {canManage && visibleItems.length > 0 ? (
              <View style={styles.listToolbar}>
                <Text style={styles.listCount}>{t("deviceManagement:apiEntry.listCount", { count: visibleItems.length })}</Text>
                <Pressable
                  accessibilityRole="button"
                  hitSlop={8}
                  onPress={() => setSelectedGuids(allVisibleSelected ? [] : visibleItems.map((item) => item.storeGuid))}
                  style={styles.linkButton}
                >
                  <Text style={styles.linkText}>
                    {allVisibleSelected ? t("deviceManagement:apiEntry.selection.clear") : t("deviceManagement:apiEntry.selection.selectAll")}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {showError ? (
              <EmptyState
                title={t("deviceManagement:apiEntry.messages.loadFailed")}
                description={resolveLocalizedErrorMessage(storesQuery.error, { t, language, fallbackKey: "deviceManagement:messages.loadFailedDescription" })}
                primaryAction={{ label: t("common:actions.retry"), icon: "refresh", onPress: () => void refresh() }}
              />
            ) : null}

            {!showError && !storesQuery.isLoading && visibleItems.length === 0 ? (
              <EmptyState title={hasFilter ? t("deviceManagement:apiEntry.emptyFiltered") : t("deviceManagement:apiEntry.empty")} />
            ) : null}
          </View>
        }
        ListFooterComponent={
          storesQuery.isLoading ? (
            <View style={styles.loadingWrap}>
              <ActivityIndicator />
            </View>
          ) : !showError ? (
            <Text style={styles.footerText}>{t("deviceManagement:apiEntry.footer", { count: items.length })}</Text>
          ) : undefined
        }
      />

      {canManage && selectedGuids.length > 0 ? (
        // 勾选后才出现；三个按钮对应三条线路，点击后进入统一的确认弹层
        <View style={styles.selectionBar}>
          <View style={styles.selectionHead}>
            <Text style={styles.selectionCount}>{t("deviceManagement:apiEntry.selection.count", { count: selectedGuids.length })}</Text>
            <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setSelectedGuids([])} style={styles.linkButton}>
              <Text style={styles.linkText}>{t("deviceManagement:apiEntry.selection.clear")}</Text>
            </Pressable>
          </View>
          <View style={styles.selectionActions}>
            {POS_API_ENTRY_MODES.map((mode) => (
              <Button
                key={mode}
                mode="outlined"
                compact
                disabled={submitting}
                onPress={() => openConfirm(selectedGuids, mode)}
                style={styles.selectionButton}
              >
                {getBatchLabel(mode, t)}
              </Button>
            ))}
          </View>
        </View>
      ) : null}

      <BusinessSheet
        visible={canManage && confirm !== null}
        title={t("deviceManagement:apiEntry.modal.title", { count: confirmTargets.length })}
        subtitle={t("deviceManagement:apiEntry.modal.subtitle", {
          names:
            namePreview.names.join(t("deviceManagement:apiEntry.modal.namesSeparator")) +
            (namePreview.rest > 0 ? t("deviceManagement:apiEntry.modal.namesMore", { count: namePreview.rest }) : ""),
          count: confirmSummary.total,
        })}
        onDismiss={() => setConfirm(null)}
        dismissable={!submitting}
        footer={
          <View style={styles.sheetFooter}>
            <Button mode="outlined" disabled={submitting} onPress={() => setConfirm(null)} style={styles.sheetButton} contentStyle={styles.sheetButtonContent}>
              {t("deviceManagement:actions.cancel")}
            </Button>
            <Button
              mode="contained"
              loading={submitting}
              disabled={submitting || confirmTargets.length === 0}
              onPress={() => void submitConfirm()}
              style={styles.sheetButton}
              contentStyle={styles.sheetButtonContent}
            >
              {t("deviceManagement:apiEntry.modal.confirm")}
            </Button>
          </View>
        }
      >
        {confirm ? (
          <>
            {confirmError ? <HelperText type="error" visible>{confirmError}</HelperText> : null}
            <View accessibilityRole="radiogroup" accessibilityLabel={t("deviceManagement:apiEntry.modal.choiceAria")} style={styles.choices}>
              {POS_API_ENTRY_MODES.map((mode) => (
                <ModeChoice
                  key={mode}
                  mode={mode}
                  selected={confirm.mode === mode}
                  disabled={submitting}
                  onPress={() => setConfirm((current) => (current ? { ...current, mode } : current))}
                  t={t}
                />
              ))}
            </View>
            <View style={styles.impact}>
              <Text style={styles.impactTitle}>{t("deviceManagement:apiEntry.modal.effectTitle")}</Text>
              <Text style={styles.impactLine}>{`• ${t("deviceManagement:apiEntry.modal.effectSpeed")}`}</Text>
              <Text style={styles.impactLine}>{`• ${t("deviceManagement:apiEntry.modal.effectIdentity")}`}</Text>
              {confirmSummary.unsupported > 0 ? (
                <Text style={[styles.impactLine, styles.impactWarn]}>
                  {`• ${t("deviceManagement:apiEntry.modal.effectPartlyUnsupported", { supported: confirmSummary.supported, count: confirmSummary.unsupported })}`}
                </Text>
              ) : (
                <Text style={styles.impactLine}>{`• ${t("deviceManagement:apiEntry.modal.effectAllSupported", { count: confirmSummary.total })}`}</Text>
              )}
            </View>
          </>
        ) : null}
      </BusinessSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  headerWrap: { gap: HB_SPACING.sm, marginBottom: HB_SPACING.xs },
  listContent: { gap: HB_SPACING.sm, padding: HB_SPACING.md, paddingBottom: 32 },
  loadingWrap: { alignItems: "center", paddingVertical: HB_SPACING.lg },
  sectionLabel: { fontSize: 11, lineHeight: 16, color: HB_COLORS.textSecondary },
  preferredCard: { gap: HB_SPACING.xs, padding: HB_SPACING.sm, backgroundColor: HB_COLORS.white, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, borderRadius: HB_RADIUS.surface },
  preferredRow: { flexDirection: "row" },
  preferredCell: { flex: 1, gap: 2, paddingHorizontal: HB_SPACING.xs },
  preferredCellBorder: { borderLeftWidth: 1, borderLeftColor: HB_COLORS.outlineMuted },
  preferredValue: { fontSize: 22, lineHeight: 28, fontWeight: "700", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  preferredLabelRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  preferredLabel: { flexShrink: 1, fontSize: 11, lineHeight: 16, color: HB_COLORS.textSecondary },
  statGrid: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  searchRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  searchbar: { flex: 1, height: 44, borderRadius: 10, backgroundColor: HB_COLORS.white, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, elevation: 0 },
  searchInput: { minHeight: 0, fontSize: 14 },
  refreshButton: { margin: 0, borderColor: HB_COLORS.outline },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  readOnly: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  listToolbar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: HB_SPACING.sm },
  listCount: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  linkButton: { minHeight: 32, justifyContent: "center" },
  linkText: { fontSize: 13, fontWeight: "700", color: HB_COLORS.action },
  footerText: { fontSize: 11.5, lineHeight: 17, color: HB_COLORS.textSecondary, paddingTop: HB_SPACING.xs },
  card: { ...CARD_STYLE },
  cardSelected: { borderColor: "#84ADFF", backgroundColor: "#F5F8FF" },
  cardHead: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm },
  checkbox: { minWidth: 28, minHeight: 28, alignItems: "center", justifyContent: "center" },
  cardTitleWrap: { flex: 1, minWidth: 0, gap: 2 },
  cardTitleRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  cardTitle: { flexShrink: 1, fontSize: 16, lineHeight: 22, fontWeight: "700", color: HB_COLORS.textPrimary },
  cardSub: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  block: { gap: 6 },
  tagRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  selectionBar: { gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.md, paddingVertical: HB_SPACING.sm, backgroundColor: HB_COLORS.white, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HB_COLORS.outline },
  selectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: HB_SPACING.sm },
  selectionCount: { fontSize: 14, fontWeight: "700", color: HB_COLORS.textPrimary },
  selectionActions: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  selectionButton: { borderColor: HB_COLORS.outline },
  sheetFooter: { flexDirection: "row", gap: HB_SPACING.xs, paddingBottom: HB_SPACING.xs },
  sheetButton: { flex: 1 },
  sheetButtonContent: { minHeight: 44 },
  choices: { gap: HB_SPACING.xs },
  choice: { flexDirection: "row", gap: HB_SPACING.sm, padding: HB_SPACING.sm, borderRadius: HB_RADIUS.surface, borderWidth: 1, borderColor: HB_COLORS.outline, backgroundColor: HB_COLORS.white },
  choiceMain: { flex: 1, minWidth: 0, gap: 4 },
  choiceTitle: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: HB_COLORS.textPrimary },
  choiceHost: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  choiceDesc: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  impact: { gap: 4, padding: HB_SPACING.sm, borderRadius: 10, backgroundColor: HB_COLORS.surfaceMuted },
  impactTitle: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: HB_COLORS.textPrimary },
  impactLine: { fontSize: 12.5, lineHeight: 19, color: HB_COLORS.textSecondary },
  impactWarn: { color: HB_COLORS.warning, fontWeight: "600" },
});
