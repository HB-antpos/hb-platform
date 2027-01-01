// 库存列表：按「还能卖几天」从少到多排，可以按来源和状态筛，搜货号、条码、名称；扫码直接打开那个商品。
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { Snackbar, Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useIsFocused, useLocalSearchParams, useRouter, type Href } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { OptionPickerSheet } from "@/components/ui/OptionPickerSheet";
import { Chip, PACK_COLORS, packStyles, ScanBar } from "@/modules/packing/components/pack-ui";
import { playScanFeedbackSound, preloadScanFeedbackSounds } from "@/modules/scanner/scan-sound";
import { useHidBarcodeScanner } from "@/modules/scanner/use-hid-barcode-scanner";
import { PickCameraSheet } from "@/modules/warehouse-picking/components/PickCameraSheet";
import { ProductThumb } from "@/modules/warehouse-picking/components/ProductThumb";
import { productThumbnailUri } from "@/shared/utils/product-image";
import { fetchStocks } from "./api";
import { asOfLabel, itemLine, joinParts, paceLine, stockFilterLabel, stockSortLabel } from "./labels";
import {
  coverOf,
  effectiveSort,
  formatQuantity,
  lookupStock,
  mergePages,
  parseStockFilter,
  STOCK_SORTS,
  toStockListQuery,
  visibleStockFilters,
  type StockListFilter,
  type StockListFilters,
} from "./logic";
import { firstParam, productHref } from "./routes";
import type { InventoryStore, StockItem, StockSort } from "./types";
import { InventoryFrame, InventoryStoreGate, ListTail, LoadFailed, NoteCard, SourceMark, StockNumber, useInventoryText } from "./ui";
import { fetchMore, useInventoryRefresh, useStockList, useStockSummary } from "./use-store-inventory";

const SEARCH_DELAY_MS = 300;

export function StocksScreen() {
  const { t } = useInventoryText();
  return <InventoryStoreGate title={t("stocks.title")}>{(store) => <StocksView store={store} />}</InventoryStoreGate>;
}

function StocksView({ store }: { store: InventoryStore }) {
  const { t, errorText } = useInventoryText();
  const router = useRouter();
  const focused = useIsFocused();
  const params = useLocalSearchParams<{ filter?: string }>();
  const { storeCode, today } = store;
  const [filter, setFilter] = useState<StockListFilter>(() => parseStockFilter(firstParam(params.filter)));
  const [sort, setSort] = useState<StockSort>("cover");
  const [text, setText] = useState("");
  const [keyword, setKeyword] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [cameraVisible, setCameraVisible] = useState(false);
  const [sortVisible, setSortVisible] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [snackbar, setSnackbar] = useState("");
  const resolvingRef = useRef(false);
  // 人还在不在这一页：扫完马上点进了别的页，晚到的结果不能再把人带走、再响一声。
  const focusedRef = useRef(focused);
  useEffect(() => {
    focusedRef.current = focused;
    return () => {
      focusedRef.current = false;
    };
  }, [focused]);

  const summaryQuery = useStockSummary(storeCode);
  const summary = summaryQuery.data;
  const isCalculating = Boolean(summary && !summary.stockDate);
  const filters = useMemo<StockListFilters>(
    () => ({ filter, keyword, sort: effectiveSort({ filter, sort }) }),
    [filter, keyword, sort],
  );

  useEffect(() => {
    preloadScanFeedbackSounds();
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => setKeyword(text.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);

  const openItem = useCallback(
    (item: StockItem) => router.push(productHref(storeCode, item.productCode) as Href),
    [router, storeCode],
  );

  /** 扫到的、或者输完按了搜索的：定得下来是哪个商品就直接打开，不然把搜到的列出来。 */
  const openByCode = useCallback(
    async (raw: string) => {
      const code = raw.trim();
      if (!code || resolvingRef.current) return;
      resolvingRef.current = true;
      setResolving(true);
      try {
        const found = await lookupStock(code, async (source, searched) =>
          (await fetchStocks(toStockListQuery(storeCode, { filter: source, keyword: searched, sort: "cover" }, 1))).items);
        if (!focusedRef.current) return;
        playScanFeedbackSound(found ? "found" : "not_found");
        if (!found) {
          setSnackbar(t("stocks.notFound", { code }));
        } else if (found.kind === "open") {
          setText("");
          setKeyword("");
          router.push(productHref(storeCode, found.target.productCode, found.target.setCodeId) as Href);
        } else {
          setFilter(found.filter);
          setText(found.keyword);
          setKeyword(found.keyword);
        }
      } catch (error) {
        if (!focusedRef.current) return;
        playScanFeedbackSound("error");
        setSnackbar(errorText(error));
      } finally {
        resolvingRef.current = false;
        setResolving(false);
      }
    },
    [errorText, router, storeCode, t],
  );

  const hid = useHidBarcodeScanner({
    enabled: focused && !inputFocused && !cameraVisible && !sortVisible,
    // 请求在途只暂停交付，不拆按键监听，不然连着扫的下一枪会丢前几位。
    paused: resolving,
    onScan: openByCode,
  });

  return (
    <InventoryFrame
      title={t("stocks.title")}
      subtitle={joinParts(store.storeName, asOfLabel(summary?.salesSyncedAt, today, t))}
      showBleScanner
    >
      <View style={styles.controls}>
        <View style={styles.search}>
          <ScanBar
            icon="magnify"
            value={text}
            onChangeText={setText}
            onSubmit={(value) => void openByCode(value)}
            placeholder={t("stocks.searchPlaceholder")}
            inputLabel={t("stocks.searchPlaceholder")}
            cameraLabel={t("stocks.camera")}
            onCamera={() => setCameraVisible(true)}
            onFocus={() => {
              setInputFocused(true);
              hid.pauseHiddenInputFocus();
            }}
            onBlur={() => {
              setInputFocused(false);
              hid.resumeHiddenInputFocus();
            }}
            busy={resolving}
          />
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          accessibilityRole="radiogroup"
          accessibilityLabel={t("stocks.filterLabel")}
          contentContainerStyle={styles.chips}
        >
          {visibleStockFilters(summary, filter).map((option) => (
            <Chip key={option} label={stockFilterLabel(option, t)} selected={option === filter} onPress={() => setFilter(option)} />
          ))}
        </ScrollView>
      </View>

      {isCalculating ? (
        <View style={packStyles.body}><NoteCard>{t("calculating")}</NoteCard></View>
      ) : (
        <StockList
          storeCode={storeCode}
          today={today}
          filters={filters}
          untrackedCount={summary?.untrackedCount ?? 0}
          onOpen={openItem}
          onFilter={setFilter}
          onPickSort={() => setSortVisible(true)}
        />
      )}

      <OptionPickerSheet
        visible={sortVisible}
        title={t("stocks.sortTitle")}
        cancelLabel={t("common:actions.cancel")}
        options={STOCK_SORTS.map((value) => ({ value, label: stockSortLabel(value, t) }))}
        selectedValue={sort}
        onSelect={(value) => {
          setSort(value as StockSort);
          setSortVisible(false);
        }}
        onDismiss={() => setSortVisible(false)}
      />
      <PickCameraSheet
        visible={cameraVisible}
        title={t("stocks.cameraTitle")}
        onDismiss={() => setCameraVisible(false)}
        onBarcode={(barcode) => void openByCode(barcode)}
      />
      <Snackbar visible={Boolean(snackbar)} onDismiss={() => setSnackbar("")} duration={3000}>{snackbar}</Snackbar>
      {hid.textInputProps ? (
        <TextInput {...hid.textInputProps} style={packStyles.hiddenInput} accessible={false} importantForAccessibility="no-hide-descendants" />
      ) : null}
    </InventoryFrame>
  );
}

function StockList({ storeCode, today, filters, untrackedCount, onOpen, onFilter, onPickSort }: {
  storeCode: string;
  today: string;
  filters: StockListFilters;
  untrackedCount: number;
  onOpen: (item: StockItem) => void;
  onFilter: (filter: StockListFilter) => void;
  onPickSort: () => void;
}) {
  const { t } = useInventoryText();
  const query = useStockList(storeCode, filters);
  const { refreshing, refresh } = useInventoryRefresh();
  const items = useMemo(() => mergePages(query.data, (item) => item.productCode), [query.data]);
  const total = query.data?.pages[0]?.total;
  // 没有库存数据的只有销量可排，这时候不给选。
  const canSort = filters.filter !== "none";

  const renderItem = useCallback(
    ({ item }: { item: StockItem }) => <StockRow item={item} today={today} onPress={onOpen} />,
    [onOpen, today],
  );

  return (
    <>
      <View style={styles.sortBar}>
        <Text style={styles.sortText}>
          {typeof total === "number" ? t("stocks.total", { count: total, total: formatQuantity(total) }) : " "}
        </Text>
        <Pressable
          accessibilityRole={canSort ? "button" : undefined}
          disabled={!canSort}
          onPress={onPickSort}
          hitSlop={8}
          style={styles.sortButton}
        >
          <Text numberOfLines={1} style={[styles.sortText, styles.sortLabel]}>{stockSortLabel(filters.sort, t)}</Text>
          {canSort ? <MaterialCommunityIcons name="chevron-down" size={18} color={PACK_COLORS.textSecondary} /> : null}
        </Pressable>
      </View>
      {!query.data ? (
        query.isError
          ? <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
          : <ActivityIndicator style={packStyles.loading} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => item.productCode}
          renderItem={renderItem}
          style={[styles.list, query.isPlaceholderData ? styles.listStale : null]}
          contentContainerStyle={items.length === 0 ? styles.listEmpty : null}
          ItemSeparatorComponent={Separator}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          initialNumToRender={12}
          onEndReached={() => fetchMore(query)}
          onEndReachedThreshold={0.6}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
          ListEmptyComponent={<NothingFound filters={filters} untrackedCount={untrackedCount} onFilter={onFilter} />}
          ListFooterComponent={<ListTail query={query} />}
        />
      )}
    </>
  );
}

/** 搜不到时说清楚在哪搜的，并给出下一步：先退回全部，再去没有库存数据的里找。 */
function NothingFound({ filters, untrackedCount, onFilter }: {
  filters: StockListFilters;
  untrackedCount: number;
  onFilter: (filter: StockListFilter) => void;
}) {
  const { t } = useInventoryText();
  const { filter, keyword } = filters;
  if (!keyword) return <EmptyState title={t("stocks.empty")} />;
  const title = t("stocks.emptySearch", { keyword });
  if (filter !== "all" && filter !== "none") {
    return <EmptyState title={title} actionLabel={t("stocks.searchAll")} onAction={() => onFilter("all")} />;
  }
  return filter === "all" && untrackedCount > 0
    ? <EmptyState title={title} actionLabel={t("stocks.searchUntracked")} onAction={() => onFilter("none")} />
    : <EmptyState title={title} />;
}

function Separator() {
  return <View style={styles.separator} />;
}

const StockRow = memo(function StockRow({ item, today, onPress }: {
  item: StockItem;
  today: string;
  onPress: (item: StockItem) => void;
}) {
  const { t } = useInventoryText();
  const cover = coverOf(item);
  const isUrgent = cover.kind === "out" || (cover.kind === "days" && cover.isLow);
  const problems = joinParts(
    item.outOfStockChildCount > 0 && t("stocks.childrenOut", { count: item.outOfStockChildCount }),
    item.unresolvedSalesQuantity !== 0 && t("stocks.unresolved", { quantity: formatQuantity(item.unresolvedSalesQuantity) }),
  );
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onPress(item)}
      style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
    >
      <ProductThumb uri={productThumbnailUri(item.productImage, 96)} size={48} />
      <View style={styles.rowText}>
        <Text numberOfLines={2} style={styles.name}>{item.productName || item.itemNumber || item.barcode}</Text>
        <Text numberOfLines={1} style={styles.code}>{itemLine(item, t)}</Text>
        <Text numberOfLines={2} style={[styles.pace, isUrgent ? styles.danger : null]}>
          {paceLine(item, t)}
          {problems ? <Text style={[styles.pace, styles.danger]}>{` · ${problems}`}</Text> : null}
        </Text>
      </View>
      <View style={styles.rowRight}>
        <StockNumber figures={item} size="row" />
        <SourceMark figures={item} today={today} />
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  controls: { backgroundColor: PACK_COLORS.white, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: PACK_COLORS.outlineMuted },
  search: { paddingHorizontal: 12, paddingTop: 10 },
  chips: { gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  sortBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: PACK_COLORS.background,
  },
  sortButton: { flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 2 },
  sortText: { fontSize: 12.5, lineHeight: 18, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  sortLabel: { flexShrink: 1 },
  list: { flex: 1, backgroundColor: PACK_COLORS.white },
  listStale: { opacity: 0.5 },
  listEmpty: { flexGrow: 1, justifyContent: "center" },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: PACK_COLORS.outlineMuted },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
  rowPressed: { backgroundColor: PACK_COLORS.cellBg },
  rowText: { flex: 1, minWidth: 0 },
  name: { fontSize: 14.5, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink },
  code: { fontSize: 12, lineHeight: 17, color: PACK_COLORS.textSecondary },
  pace: { fontSize: 12.5, lineHeight: 18, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  danger: { color: PACK_COLORS.danger },
  rowRight: { maxWidth: "42%", alignItems: "flex-end", gap: 3 },
});
