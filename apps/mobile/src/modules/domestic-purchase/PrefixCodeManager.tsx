// 前缀管理（对齐 Web）：
// - scope "all"：国内采购 → 前缀页签，对应 Web 的「前缀管理」页（新接口；可按供应商 / 状态筛选、看关联商品）；
// - scope "supplier"：创建向导里的「管理前缀」，对应 Web 创建页的前缀弹窗（旧接口；供应商固定为当前所选）。
// 列表与表单在同一块区域内切换，不另开弹层：向导是原生 Modal，Portal 弹层会被盖住。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, FlatList, Platform, RefreshControl, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Chip, IconButton, SegmentedButtons, Switch, Text, TextInput } from "react-native-paper";
import { OptionPickerSheet } from "@/components/ui/OptionPickerSheet";
import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";
import { sortSuppliersByName } from "@/shared/utils/name-sort";
import { fetchDomesticSuppliers } from "./api";
import { createRequestScope } from "./create-batch-draft";
import { PrefixCodeForm } from "./PrefixCodeForm";
import { fetchPrefixOverview, fetchPrefixProducts, legacyPrefixCodeApi, reactPrefixCodeApi } from "./prefix-code-api";
import {
  appendPrefixPage,
  emptyPrefixForm,
  formatPrefixProductPrice,
  formatPrefixTimestamp,
  hasActivePrefixFilters,
  patchPrefixActive,
  prefixFormFromRecord,
  statusFilterToIsActive,
  type PrefixListQuery,
  type PrefixStatusFilter,
} from "./prefix-code-rules";
import { formatDomesticSupplierLabel } from "./supplier-label";
import type { DomesticSupplierOption, PrefixCodeProductItem, ProductPrefixCodeItem, SavePrefixCodePayload } from "./types";

const PAGE_SIZE = 20;
const MONO_FONT = Platform.select({ ios: "Menlo", default: "monospace" });
const PRODUCT_PAGE_SIZE = 10;

export type PrefixManagerScope =
  | { kind: "all" }
  | { kind: "supplier"; supplierCode: string; supplierName?: string | null };

type FormTarget = { mode: "create" } | { mode: "edit"; record: ProductPrefixCodeItem };

export function PrefixCodeManager({ scope, onChanged, onOverview }: {
  scope: PrefixManagerScope;
  /** 新增 / 编辑 / 启停 / 删除成功后通知外层（向导据此重新加载可选前缀）。 */
  onChanged?: () => void;
  /** 页签抬头显示「共 N 个 · 启用 M」。 */
  onOverview?: (overview: { total: number; enabled: number } | null) => void;
}) {
  const { t, language } = useAppTranslation(["domesticPurchase", "common"]);
  const isAll = scope.kind === "all";
  const fixedSupplierCode = scope.kind === "supplier" ? scope.supplierCode : undefined;
  const fixedSupplierName = scope.kind === "supplier" ? scope.supplierName : undefined;
  const api = isAll ? reactPrefixCodeApi : legacyPrefixCodeApi;

  const [items, setItems] = useState<ProductPrefixCodeItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  // keyword 是输入框文本，search 是已提交（回车 / 清空）真正参与查询的关键词。
  const [keyword, setKeyword] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<PrefixStatusFilter>("all");
  const [supplierFilter, setSupplierFilter] = useState<DomesticSupplierOption | null>(null);
  const [suppliers, setSuppliers] = useState<DomesticSupplierOption[]>([]);
  const [supplierPicker, setSupplierPicker] = useState<"filter" | "form" | null>(null);
  const [formSupplier, setFormSupplier] = useState<DomesticSupplierOption | null>(null);
  const [formTarget, setFormTarget] = useState<FormTarget | null>(null);
  const [toggling, setToggling] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState<string | null>(null);
  const [listScope] = useState(createRequestScope);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; listScope.invalidate(); }, [listScope]);

  const resolveError = useCallback((error: unknown, fallbackKey = "prefix.messages.saveFailed") => (
    resolveLocalizedErrorMessage(error, { language, t, fallbackKey })
  ), [language, t]);

  const query = useMemo<Omit<PrefixListQuery, "page" | "pageSize">>(() => ({
    search: search || undefined,
    supplierCode: fixedSupplierCode ?? supplierFilter?.supplierCode,
    isActive: isAll ? statusFilterToIsActive(statusFilter) : undefined,
  }), [fixedSupplierCode, isAll, search, statusFilter, supplierFilter]);

  // 只认最后一次请求：快速改筛选 / 下拉刷新时，旧响应不能覆盖新结果。
  const load = useCallback(async (nextPage: number) => {
    const current = listScope.begin();
    setLoading(true);
    if (nextPage === 1) setLoadError("");
    try {
      const result = await api.list({ ...query, page: nextPage, pageSize: PAGE_SIZE });
      if (!current()) return;
      setItems((existing) => nextPage === 1 ? result.items : appendPrefixPage(existing, result.items));
      setTotal(result.total);
      setPage(nextPage);
    } catch (error) {
      if (!current()) return;
      const message = resolveError(error, "prefix.messages.loadListFailed");
      if (nextPage === 1) setLoadError(message); else setNotice(message);
    } finally {
      if (current()) { setLoading(false); setRefreshing(false); }
    }
  }, [api, listScope, query, resolveError]);

  const loadOverview = useCallback(async () => {
    if (!isAll || !onOverview) return;
    try { onOverview(await fetchPrefixOverview()); } catch { onOverview(null); }
  }, [isAll, onOverview]);

  useEffect(() => { void load(1); }, [load]);
  useEffect(() => { void loadOverview(); }, [loadOverview]);
  useEffect(() => {
    if (!isAll) return;
    // 供应商只用于筛选与新增时选择；加载失败不挡列表，选择器里会是空的。
    fetchDomesticSuppliers().then((list) => { if (alive.current) setSuppliers(list); }).catch(() => {
      if (alive.current) setNotice(t("prefix.messages.loadSuppliersFailed"));
    });
  }, [isAll, t]);

  const sortedSuppliers = useMemo(() => sortSuppliersByName(suppliers, language), [suppliers, language]);
  const supplierOptions = useMemo(() => [
    ...(supplierPicker === "filter" ? [{ value: "", label: t("prefix.filters.allSuppliers") }] : []),
    ...sortedSuppliers.map((item) => ({ value: item.supplierCode, label: formatDomesticSupplierLabel(item.supplierCode, item.supplierName, " · ") })),
  ], [sortedSuppliers, supplierPicker, t]);

  const afterChange = (message: string, reloadFirstPage = true) => {
    setNotice(message);
    if (reloadFirstPage) void load(1);
    void loadOverview();
    onChanged?.();
  };

  const submitForm = async (payload: SavePrefixCodePayload) => {
    if (!formTarget) return;
    // 请求失败向外抛，表单就地提示并保持打开；成功后才切回列表。
    if (formTarget.mode === "create") {
      await api.create(payload);
      if (!alive.current) return;
      setFormTarget(null);
      afterChange(t("prefix.messages.createSuccess"));
    } else {
      await api.update(formTarget.record.prefixCode, payload);
      if (!alive.current) return;
      setFormTarget(null);
      afterChange(t("prefix.messages.updateSuccess"));
    }
  };

  // 卡片上直接切换启用状态：先乐观更新，失败回滚。
  const toggle = async (record: ProductPrefixCodeItem, next: boolean) => {
    if (toggling.has(record.prefixCode)) return;
    setToggling((current) => new Set(current).add(record.prefixCode));
    setItems((current) => patchPrefixActive(current, record.prefixCode, next));
    try {
      await api.setActive(record, next);
      // 有状态筛选时，切换后的行可能已不属于当前筛选，重新拉第一页；否则保留滚动位置。
      if (alive.current) afterChange(t("prefix.messages.statusUpdated"), statusFilter !== "all");
    } catch (error) {
      if (!alive.current) return;
      setItems((current) => patchPrefixActive(current, record.prefixCode, record.isActive));
      setNotice(resolveError(error, "prefix.messages.statusUpdateFailed"));
    } finally {
      if (alive.current) setToggling((current) => { const copy = new Set(current); copy.delete(record.prefixCode); return copy; });
    }
  };

  const remove = (record: ProductPrefixCodeItem) => {
    Alert.alert(t("prefix.delete.title", { name: record.prefixName }), t("prefix.delete.description"), [
      { text: t("prefix.actions.cancel"), style: "cancel" },
      {
        text: t("prefix.actions.delete"), style: "destructive", onPress: async () => {
          try {
            await api.remove(record.prefixCode);
            if (!alive.current) return;
            if (expanded === record.prefixCode) setExpanded(null);
            afterChange(t("prefix.messages.deleteSuccess"));
          } catch (error) {
            // 已被商品使用的前缀后端会拒绝（PREFIX_IN_USE），它的 message 已说明原因，直接展示。
            if (alive.current) setNotice(resolveError(error, "prefix.messages.deleteFailed"));
          }
        },
      },
    ]);
  };

  const commitSearch = (value: string) => { const next = value.trim(); setKeyword(next); setSearch(next); };

  if (formTarget) {
    const editing = formTarget.mode === "edit" ? formTarget.record : null;
    const supplierText = (code?: string, name?: string | null) => code ? formatDomesticSupplierLabel(code, name ?? "", " · ") : "";
    return <>
      <PrefixCodeForm
        key={editing?.prefixCode ?? "create"}
        mode={formTarget.mode}
        initialValues={editing ? prefixFormFromRecord(editing) : emptyPrefixForm(fixedSupplierCode)}
        fixedSupplierLabel={editing ? supplierText(editing.supplierCode, editing.supplierName ?? fixedSupplierName) : supplierText(fixedSupplierCode, fixedSupplierName)}
        supplierPicker={isAll && !editing ? {
          supplierCode: formSupplier?.supplierCode ?? "",
          label: formSupplier ? supplierText(formSupplier.supplierCode, formSupplier.supplierName) : t("prefix.filters.selectSupplier"),
          open: () => setSupplierPicker("form"),
        } : undefined}
        onSubmit={submitForm}
        onCancel={() => setFormTarget(null)}
        resolveError={(error) => resolveError(error)}
      />
      {isAll ? <OptionPickerSheet
        visible={supplierPicker === "form"}
        title={t("prefix.fields.supplier")}
        cancelLabel={t("prefix.actions.cancel")}
        options={supplierOptions}
        selectedValue={formSupplier?.supplierCode ?? null}
        searchable
        searchPlaceholder={t("prefix.filters.supplierSearch")}
        onSelect={(code) => { setFormSupplier(suppliers.find((item) => item.supplierCode === code) ?? null); setSupplierPicker(null); }}
        onDismiss={() => setSupplierPicker(null)}
      /> : null}
    </>;
  }

  const filtersActive = hasActivePrefixFilters(query) && !(fixedSupplierCode && !search);
  const hasMore = items.length < total;

  return <View style={styles.root}>
    <FlatList
      data={items}
      keyExtractor={(item) => item.prefixCode}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(1); void loadOverview(); }} />}
      ListHeaderComponent={<View style={styles.toolbar}>
        {!isAll ? <Text style={styles.muted}>{t("prefix.supplierScopeHint", { name: formatDomesticSupplierLabel(fixedSupplierCode ?? "", fixedSupplierName ?? "", " · ") })}</Text> : null}
        <View style={styles.searchRow}>
          <TextInput
            mode="outlined" dense
            style={styles.search}
            label={t("prefix.searchPlaceholder")}
            value={keyword}
            onChangeText={(value) => { setKeyword(value); if (!value && search) commitSearch(""); }}
            onSubmitEditing={() => commitSearch(keyword)}
            returnKeyType="search"
            autoCapitalize="characters"
            autoCorrect={false}
            right={<TextInput.Icon icon="magnify" onPress={() => commitSearch(keyword)} />}
          />
          <Button mode="contained" icon="plus" compact onPress={() => { setFormSupplier(supplierFilter); setFormTarget({ mode: "create" }); }} testID="prefix-add">
            {t("prefix.add")}
          </Button>
        </View>
        {isAll ? <>
          <View style={styles.filterRow}>
            <Chip icon="store-outline" selected={Boolean(supplierFilter)} onPress={() => setSupplierPicker("filter")}
              onClose={supplierFilter ? () => setSupplierFilter(null) : undefined} style={styles.chip}>
              {supplierFilter ? formatDomesticSupplierLabel(supplierFilter.supplierCode, supplierFilter.supplierName, " · ") : t("prefix.filters.allSuppliers")}
            </Chip>
          </View>
          <SegmentedButtons
            value={statusFilter}
            onValueChange={(value) => setStatusFilter(value as PrefixStatusFilter)}
            density="small"
            buttons={[
              { value: "all", label: t("prefix.status.all") },
              { value: "active", label: t("prefix.status.active") },
              { value: "inactive", label: t("prefix.status.inactive") },
            ]}
          />
        </> : null}
        {notice ? <Text accessibilityRole="alert" style={styles.notice} onPress={() => setNotice("")}>{notice}</Text> : null}
        {total > 0 ? <Text variant="bodySmall" style={styles.muted}>{t("prefix.shown", { shown: items.length, total })}</Text> : null}
      </View>}
      ListEmptyComponent={loading ? <ActivityIndicator style={styles.feedback} />
        : loadError ? <View style={styles.feedback}>
          <Text style={styles.error}>{loadError}</Text>
          <Button onPress={() => void load(1)}>{t("common:actions.retry")}</Button>
        </View>
          : <Text style={[styles.muted, styles.feedback]}>{t(filtersActive ? "prefix.emptyFiltered" : "prefix.empty")}</Text>}
      renderItem={({ item }) => <PrefixCard
        item={item}
        showSupplier={isAll}
        toggling={toggling.has(item.prefixCode)}
        expanded={expanded === item.prefixCode}
        onToggle={(next) => void toggle(item, next)}
        onEdit={() => setFormTarget({ mode: "edit", record: item })}
        onDelete={() => remove(item)}
        onExpand={isAll ? () => setExpanded((current) => current === item.prefixCode ? null : item.prefixCode) : undefined}
      />}
      ListFooterComponent={hasMore && items.length ? <Button mode="outlined" loading={loading} disabled={loading} onPress={() => void load(page + 1)} style={styles.more}>
        {t("prefix.actions.loadMore")}
      </Button> : undefined}
    />
    {isAll ? <OptionPickerSheet
      visible={supplierPicker === "filter"}
      title={t("prefix.filters.supplierTitle")}
      cancelLabel={t("prefix.actions.cancel")}
      options={supplierOptions}
      selectedValue={supplierFilter?.supplierCode ?? ""}
      searchable
      searchPlaceholder={t("prefix.filters.supplierSearch")}
      onSelect={(code) => { setSupplierFilter(suppliers.find((item) => item.supplierCode === code) ?? null); setSupplierPicker(null); }}
      onDismiss={() => setSupplierPicker(null)}
    /> : null}
  </View>;
}

function PrefixCard({ item, showSupplier, toggling, expanded, onToggle, onEdit, onDelete, onExpand }: {
  item: ProductPrefixCodeItem; showSupplier: boolean; toggling: boolean; expanded: boolean;
  onToggle: (next: boolean) => void; onEdit: () => void; onDelete: () => void; onExpand?: () => void;
}) {
  const { t } = useAppTranslation("domesticPurchase");
  return <View style={[styles.card, !item.isActive && styles.cardInactive]} testID={`prefix-card-${item.prefixName}`}>
    <View style={styles.cardHeader}>
      <Text style={styles.tag}>{item.prefixName}</Text>
      <View style={styles.grow}>
        {showSupplier ? <Text variant="bodySmall" style={styles.muted} numberOfLines={1}>{formatDomesticSupplierLabel(item.supplierCode, item.supplierName ?? "", " · ")}</Text> : null}
      </View>
      {toggling ? <ActivityIndicator size="small" /> : null}
      <Switch value={item.isActive} disabled={toggling} onValueChange={onToggle} accessibilityLabel={`${item.prefixName} ${t("prefix.fields.status")}`} />
    </View>
    <Text style={item.prefixDescription ? undefined : styles.faint}>{item.prefixDescription || "--"}</Text>
    <Text variant="bodySmall" style={styles.muted}>
      {t("prefix.fields.sortValue", { value: item.sortOrder ?? "--" })} · {t("prefix.fields.updatedAt", { value: formatPrefixTimestamp(item.updatedAt ?? item.createdAt) })}
      {item.isActive ? "" : ` · ${t("prefix.status.inactive")}`}
    </Text>
    <View style={styles.actions}>
      {onExpand ? <Button compact icon={expanded ? "chevron-up" : "chevron-down"} onPress={onExpand}>{t("prefix.products.toggle")}</Button> : null}
      <View style={styles.grow} />
      <Button compact onPress={onEdit}>{t("prefix.actions.edit")}</Button>
      <IconButton icon="delete-outline" iconColor={HB_COLORS.danger} size={20} onPress={onDelete} accessibilityLabel={`${t("prefix.actions.delete")} ${item.prefixName}`} />
    </View>
    {expanded ? <PrefixProducts prefixCode={item.prefixCode} prefixName={item.prefixName} /> : null}
  </View>;
}

/** 某前缀下的国内商品（对应 Web 的展开行 PrefixProductsPanel）。 */
function PrefixProducts({ prefixCode, prefixName }: { prefixCode: string; prefixName: string }) {
  const { t, language } = useAppTranslation(["domesticPurchase", "common"]);
  const [rows, setRows] = useState<PrefixCodeProductItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [scope] = useState(createRequestScope);
  useEffect(() => () => scope.invalidate(), [scope]);

  const load = useCallback(async (nextPage: number) => {
    const current = scope.begin();
    setLoading(true); setError("");
    try {
      const result = await fetchPrefixProducts(prefixCode, nextPage, PRODUCT_PAGE_SIZE);
      if (!current()) return;
      setRows((existing) => nextPage === 1 ? result.items : [...existing, ...result.items]);
      setTotal(result.total); setPage(nextPage);
    } catch (reason) {
      if (current()) setError(resolveLocalizedErrorMessage(reason, { language, t, fallbackKey: "prefix.products.loadFailed" }));
    } finally { if (current()) setLoading(false); }
  }, [language, prefixCode, scope, t]);
  useEffect(() => { void load(1); }, [load]);

  const typeLabel = (type: number) => t(type === 1 ? "productList.productTypes.set" : type === 2 ? "productList.productTypes.multi" : "productList.productTypes.normal");

  return <View style={styles.products}>
    {error ? <View style={styles.productsError}><Text style={[styles.error, styles.grow]}>{error}</Text><Button compact onPress={() => void load(1)}>{t("common:actions.retry")}</Button></View>
      : <Text variant="bodySmall" style={styles.muted}>{t("prefix.products.summary", { prefix: prefixName, total })}</Text>}
    {!loading && !error && rows.length === 0 ? <Text style={styles.faint}>{t("prefix.products.empty")}</Text> : null}
    {rows.map((row) => <View key={row.productCode} style={styles.productRow}>
      <View style={styles.grow}>
        <Text style={styles.productNo} selectable>{row.hbProductNo || "--"}</Text>
        <Text variant="bodySmall" numberOfLines={1}>{row.productName || "--"}</Text>
        <Text variant="bodySmall" style={styles.muted} selectable>{row.barcode || "--"}</Text>
      </View>
      <View style={styles.productMeta}>
        <Text variant="bodySmall">{typeLabel(row.productType)}</Text>
        <Text variant="bodySmall">{formatPrefixProductPrice(row.domesticPrice)}</Text>
        <Text variant="bodySmall" style={row.isActive ? styles.muted : styles.error}>{t(row.isActive ? "prefix.status.active" : "prefix.status.inactive")}</Text>
      </View>
    </View>)}
    {loading ? <ActivityIndicator size="small" /> : rows.length < total ? <Button compact onPress={() => void load(page + 1)}>{t("prefix.actions.loadMore")}</Button> : null}
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: 16, gap: 10, paddingBottom: 32 },
  toolbar: { gap: 10, marginBottom: 2 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  search: { flex: 1, backgroundColor: HB_COLORS.white },
  filterRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { maxWidth: "100%" },
  grow: { flex: 1, gap: 2 },
  muted: { color: "#667085", lineHeight: 20 },
  faint: { color: "#98A2B3" },
  notice: { color: "#344054", backgroundColor: "#EAF2FF", borderRadius: 8, padding: 10, lineHeight: 20 },
  error: { color: HB_COLORS.danger, lineHeight: 20 },
  feedback: { padding: 24, alignItems: "center", gap: 8, textAlign: "center" },
  card: { gap: 6, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, backgroundColor: HB_COLORS.white },
  cardInactive: { backgroundColor: "#FAFAFB" },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 10 },
  // 前缀是写进货号的文本，用等宽、加字距的标签突出显示（对应 Web 的 prefix-code-tag）。
  tag: { fontFamily: MONO_FONT, fontWeight: "700", letterSpacing: 1, color: HB_COLORS.action, backgroundColor: "#EAF2FF", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, overflow: "hidden" },
  actions: { flexDirection: "row", alignItems: "center", marginBottom: -6 },
  more: { marginTop: 4 },
  products: { gap: 8, padding: 10, borderRadius: 8, backgroundColor: "#F8FAFC", borderLeftWidth: 3, borderLeftColor: HB_COLORS.brand },
  productsError: { flexDirection: "row", alignItems: "center", gap: 8 },
  productRow: { flexDirection: "row", gap: 10, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#EAECF0" },
  productNo: { fontFamily: MONO_FONT, fontWeight: "600" },
  productMeta: { alignItems: "flex-end", gap: 2 },
});
