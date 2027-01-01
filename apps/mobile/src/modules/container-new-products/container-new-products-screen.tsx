import { useEffect, useMemo, useRef, useState } from "react";
import { Image, Keyboard, Pressable, RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View, type ScrollViewInstance } from "react-native";
import { ActivityIndicator, Button, Card, Dialog, Portal, SegmentedButtons, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { ContainerNumberRevealButton, useContainerNumberDisplay } from "@/components/container-number";
import { ProductBarcodeImage } from "@/components/product-maintenance/ProductBarcodeImage";
import { normalizePageSize } from "@/components/ui/pagination/pagination-logic";
import { PaginationBar } from "@/components/ui/pagination/PaginationBar";
import { ImagePreviewModal } from "@/components/ui/ImagePreviewModal";
import { StorePickerModal } from "@/components/ui/StorePickerModal";
import { PromotionScanSheet } from "@/modules/promotions/promotion-ui";
import { useStores } from "@/modules/shop/use-stores";
import { useAuthStore } from "@/store/auth-store";
import { listSeparator } from "@/shared/i18n/punctuation";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { canViewContainerNewProducts } from "./access";
import { ARRIVAL_RANGE_FILTERS, deviceLocalToday, matchesArrivalRange, type ArrivalRangeFilter } from "./arrival-range";
import { containerNewProductsQueryKey, getContainerNewProducts } from "./api";
import { ContainerFilterSheet, ProductFilterSheet } from "./container-new-products-sheets";
import { countActiveFilters, DEFAULT_CONTAINER_NEW_PRODUCT_FILTERS, formatContainerOptionLabel, matchesFilters, pruneSelectedContainers, summarizeContainers, type ContainerNewProductFilters } from "./filters";
import { findItemNumberMatch, hasItemNumberKeyword, matchesItemNumber, resolveScannedItemNumber } from "./item-number-filter";
import { ItemNumberEmpty, ItemNumberSearchBar } from "./item-number-search";
import { compareByArrivalThenProductNo } from "./ordering";
import { CONTAINER_NEW_PRODUCTS_PAGE_SIZE, CONTAINER_NEW_PRODUCTS_PAGE_SIZE_OPTIONS, paginate, type ContainerNewProductsPageSize } from "./pagination";
import { peekRememberedPageSize, readRememberedPageSize, rememberPageSize } from "./page-size-storage";
import { buildProductQueryParams, isAwaitingWarehouseCreation, PRODUCT_QUERY_PATH, resolveProductTap, resolveRecheck } from "./product-query-link";
import { countNewProductKinds } from "./summary";
import type { ContainerNewProductItem } from "./types";
import { getWarehouseDateColumn } from "./warehouse-date";

const ACCENT_SOFT = "#EAF2FF";
const SUCCESS_SOFT = "#ECFDF3";
const WARNING_SOFT = "#FFFAEB";
// 未建档卡片：灰底标签与置灰文字
const PENDING_SOFT = "#EAECF0";
const PENDING_TEXT = "#344054";
const PENDING_MUTED = "#667085";

type OpenSheet = "product" | "containers" | "stores" | "camera" | null;
type PendingCheck = "idle" | "checking" | "stillPending" | "failed";

function ScreenMessage({ message, onBack, retry }: { message: string; onBack: () => void; retry?: () => void }) {
  const { t } = useAppTranslation("containerNewProducts");
  return <SafeAreaView style={styles.message}><Text>{message}</Text>{retry ? <Button onPress={retry}>{t("actions.retry")}</Button> : null}<Button onPress={onBack}>{t("actions.back")}</Button></SafeAreaView>;
}

function formatPrice(value: number) {
  return value.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function FilterChip({ icon, label, active, onPress }: { icon: keyof typeof MaterialCommunityIcons.glyphMap; label: string; active: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={[styles.chip, active && styles.chipActive]}>
    <MaterialCommunityIcons name={icon} size={16} color={active ? HB_COLORS.action : HB_COLORS.textSecondary} />
    <Text style={[styles.chipText, active && styles.chipTextActive]} numberOfLines={1}>{label}</Text>
    <MaterialCommunityIcons name="chevron-down" size={16} color={active ? HB_COLORS.action : HB_COLORS.textSecondary} />
  </Pressable>;
}

// 门店 PDA 宽 360，一行放不下完整货号；搜货号时允许折成两行并在横杠后断开，免得命中的部分被省略号挡住
const breakAfterHyphen = (text: string) => text.replace(/-/g, "-\u200B");

function ProductCard({ item, itemNumberKeyword, imageSize, dateWidth, onPress }: { item: ContainerNewProductItem; itemNumberKeyword: string; imageSize: number; dateWidth: number; onPress: () => void }) {
  const { t } = useAppTranslation("containerNewProducts");
  // 货柜编号默认只显示后 4 位（门店账号后端已遮罩）；有权限的账号点筛选条旁眼睛按钮显示完整编号。
  const { format: formatContainerNumber } = useContainerNumberDisplay();
  const containerNumber = item.containerNumber?.trim();
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  // 没有图片或加载失败时只显示「暂无图片」，不可点
  const imageUrl = item.imageUrl && item.imageUrl !== failedImageUrl ? item.imageUrl : null;
  const openPreview = () => {
    // 大图是独立窗口，先收起搜货号的键盘，免得盖在大图上
    Keyboard.dismiss();
    setPreviewing(true);
  };
  const arrived = item.basis === "actual";
  // 仓库还没建档：卡片置灰并加「未创建」标签，点击弹出等待提示而不是跳转（见 resolveProductTap）
  const pending = isAwaitingWarehouseCreation(item);
  const displayCode = item.hbProductNo ?? item.productCode;
  const codeMatch = findItemNumberMatch(item.hbProductNo, itemNumberKeyword);
  // 右列显示货柜到仓库日期：已到仓 = 「到仓库」+ 实际到货日期，在途 = 「预计到仓库」+ 预计到岸日期；
  // 旧版后端没有该字段时整列不渲染（左侧详情自然撑满），也不回退去显示到店日期
  const warehouseColumn = getWarehouseDateColumn(item.basis, item.warehouseArrivalDate);
  return <><Card
    style={[styles.card, pending && styles.cardPending]}
    contentStyle={styles.cardContent}
    mode="contained"
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel={pending ? `${displayCode}, ${t("labels.notCreatedTag")}` : t("actions.openProductQuery", { code: displayCode })}
  >
    <View style={styles.cardRow}>
      {/* 点图片看大图（不跳转），点卡片其余位置才去商品查询；未建档的商品也能看图 */}
      {imageUrl ? <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={t("common:imagePreview.open", { name: displayCode })}
        onPress={openPreview}
        style={[styles.imageFrame, { width: imageSize, height: imageSize }, pending && styles.dimmed]}
      >
        <Image source={{ uri: imageUrl }} style={styles.image} resizeMode="contain" onError={() => setFailedImageUrl(imageUrl)} />
        <View style={styles.zoomBadge} pointerEvents="none"><MaterialCommunityIcons name="magnify-plus-outline" size={13} color={HB_COLORS.white} /></View>
      </Pressable> : <View style={[styles.imageFrame, { width: imageSize, height: imageSize }, pending && styles.dimmed]}><Text style={styles.imagePlaceholder}>{t("states.noImage")}</Text></View>}
      <View style={styles.details}>
        <View style={styles.codeRow}>
          <Text variant="titleMedium" style={[styles.productCode, pending && styles.pendingText]} numberOfLines={codeMatch ? 2 : 1}>
            {codeMatch ? <>{breakAfterHyphen(displayCode.slice(0, codeMatch.start))}<Text style={styles.codeMatch}>{breakAfterHyphen(displayCode.slice(codeMatch.start, codeMatch.end))}</Text>{breakAfterHyphen(displayCode.slice(codeMatch.end))}</> : displayCode}
          </Text>
          <MaterialCommunityIcons name="chevron-right" size={20} color={HB_COLORS.textSecondary} />
        </View>
        {item.retailPrice !== null ? <Text variant="titleSmall" style={[styles.retailPrice, pending && styles.pendingText]} numberOfLines={1}>{t("labels.retailPrice", { value: formatPrice(item.retailPrice) })}</Text> : null}
        <Text variant="bodyMedium" style={[styles.containerCode, pending && styles.pendingText]} numberOfLines={1}>{t("labels.container", { code: containerNumber ? formatContainerNumber(containerNumber) : item.containerCode })}</Text>
        {/* 不向门店展示到货数量：数量只在接口里保留，卡片上不显示 */}
        {/* 新品/已有 与到仓状态放同一行，不挤占货号；到仓状态即后端 basis：已到仓日期为实际到货日期，在途为预计到岸日期 */}
        <View style={styles.tagRow}>
          <Text style={[styles.typeTag, (!item.isNewProduct || pending) && styles.typeTagExisting]}>{t(item.isNewProduct ? "labels.newTag" : "labels.existingTag")}</Text>
          {pending ? <View style={[styles.statusPill, styles.statusPending]}>
            <MaterialCommunityIcons name="clock-outline" size={13} color={PENDING_TEXT} />
            <Text style={[styles.statusText, styles.pendingTagText]}>{t("labels.notCreatedTag")}</Text>
          </View> : null}
          <View style={[styles.statusPill, arrived ? styles.statusArrived : styles.statusTransit]}>
            <MaterialCommunityIcons name={arrived ? "check" : "truck-outline"} size={13} color={arrived ? HB_COLORS.success : HB_COLORS.warning} />
            <Text style={[styles.statusText, arrived ? styles.successText : styles.warningText]}>{t(arrived ? "labels.arrived" : "labels.transit")}</Text>
          </View>
        </View>
      </View>
      {warehouseColumn ? <View style={[styles.dateBlock, { width: dateWidth }]}>
        <Text variant="labelMedium" style={styles.dateLabel}>{t(warehouseColumn.labelKey)}</Text>
        <Text variant="titleLarge" style={styles.date}>{warehouseColumn.day}</Text>
        <Text variant="bodySmall" style={styles.dateYear}>{warehouseColumn.year}</Text>
      </View> : null}
    </View>
    {/* 条码放在卡片底部整宽显示，门店可直接对着屏幕扫码；没有条码不占位 */}
    {item.barcode ? <View style={[styles.barcode, pending && styles.dimmed]}><ProductBarcodeImage value={item.barcode} compact /></View> : null}
  </Card>
    {/* 放在卡片外面：弹窗里的点击会沿组件树往上传，写在卡片里可能误触发跳转 */}
    {previewing && imageUrl ? <ImagePreviewModal uri={imageUrl} title={displayCode} subtitle={item.barcode} onClose={() => setPreviewing(false)} /> : null}
  </>;
}

export function ContainerNewProductsScreen() {
  const { t } = useAppTranslation("containerNewProducts");
  const { format: formatContainerNumber } = useContainerNumberDisplay();
  const { width } = useWindowDimensions();
  const router = useRouter();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const hasPermission = useAuthStore((state) => state.access.hasPermission);
  const isReview = useAuthStore((state) => state.iosReviewOfflineGuardActive);
  const { stores, selectedStore, selectStore, isDeviceMode, isStoreSelectionReady, isLoading: storesLoading, error: storesError } = useStores();
  const canSwitchStore = !isDeviceMode && stores.length > 1;
  const storeCode = selectedStore?.storeCode ?? null;
  // 页面连同已有商品一起取（约千余行），筛选、分页都在前端做；工作台角标另用只含新商品的缓存
  const query = useQuery({
    queryKey: containerNewProductsQueryKey(storeCode, true),
    queryFn: () => getContainerNewProducts(storeCode as string, true),
    enabled: canViewContainerNewProducts(isAuthenticated, hasPermission, isReview) && isStoreSelectionReady && Boolean(storeCode),
  });
  const orderedItems = useMemo(() => [...(query.data?.items ?? [])].sort(compareByArrivalThenProductNo), [query.data?.items]);
  const [rangeFilter, setRangeFilter] = useState<ArrivalRangeFilter>("all");
  const [filters, setFilters] = useState<ContainerNewProductFilters>(DEFAULT_CONTAINER_NEW_PRODUCT_FILTERS);
  const [openSheet, setOpenSheet] = useState<OpenSheet>(null);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [noteExpanded, setNoteExpanded] = useState(false);
  const [pageSize, setPageSize] = useState<ContainerNewProductsPageSize>(() => peekRememberedPageSize() ?? CONTAINER_NEW_PRODUCTS_PAGE_SIZE);
  useEffect(() => {
    let cancelled = false;
    void readRememberedPageSize().then((value) => { if (!cancelled) setPageSize(value); });
    return () => { cancelled = true; };
  }, []);
  const containerOptions = useMemo(() => summarizeContainers(orderedItems), [orderedItems]);
  // 刷新或换店后已选货柜可能不在列表里了：只按仍存在的货柜筛，避免列表空了却看不到选中项
  const effectiveFilters = useMemo(() => ({ ...filters, containerCodes: pruneSelectedContainers(filters.containerCodes, containerOptions) }), [filters, containerOptions]);
  // 过去/未来以门店所在州的今天为界；旧版后端没有该字段时退回设备日期
  const localToday = query.data?.localToday ?? deviceLocalToday();
  const itemsMatchingFilters = useMemo(() => orderedItems.filter((item) => matchesFilters(item, effectiveFilters)), [orderedItems, effectiveFilters]);
  const rangeKinds = useMemo(() => Object.fromEntries(ARRIVAL_RANGE_FILTERS.map((filter) => [filter, countNewProductKinds(itemsMatchingFilters.filter((item) => matchesArrivalRange(item, filter, localToday)))])) as Record<ArrivalRangeFilter, number>, [itemsMatchingFilters, localToday]);
  const filteredItems = useMemo(() => itemsMatchingFilters.filter((item) => matchesArrivalRange(item, rangeFilter, localToday)), [itemsMatchingFilters, rangeFilter, localToday]);
  // 筛选面板的数量：按草稿里的商品类型/到仓状态 + 当前货柜和到仓库时间段统计品种数
  const countForProductSheet = (draft: Pick<ContainerNewProductFilters, "productType" | "warehouse">) =>
    countNewProductKinds(orderedItems.filter((item) => matchesFilters(item, { ...effectiveFilters, ...draft }) && matchesArrivalRange(item, rangeFilter, localToday)));
  const [requestedPage, setRequestedPage] = useState(1);
  const scrollRef = useRef<ScrollViewInstance>(null);
  // 换门店、切换筛选、改每页条数都回到第 1 页；刷新后条数变少由 paginate 夹回有效页
  useEffect(() => setRequestedPage(1), [storeCode, rangeFilter, filters, pageSize]);
  const pageSlice = useMemo(() => paginate(filteredItems, requestedPage, pageSize), [filteredItems, requestedPage, pageSize]);
  const goToPage = (page: number) => {
    setRequestedPage(page);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };
  // 改每页条数：记住选择（下次进入沿用），页码由上面的 effect 回到第 1 页
  const changePageSize = (value: number) => {
    const next = normalizePageSize(value, CONTAINER_NEW_PRODUCTS_PAGE_SIZE_OPTIONS, CONTAINER_NEW_PRODUCTS_PAGE_SIZE);
    rememberPageSize(next);
    setPageSize(next);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };
  // 按货号搜：改关键字后结果整个换掉，回到列表顶部（页码由上面的 effect 回到第 1 页）
  const itemNumberKeyword = filters.itemNumber.trim();
  const searchingItemNumber = hasItemNumberKeyword(itemNumberKeyword);
  const changeItemNumber = (itemNumber: string) => {
    setFilters((current) => ({ ...current, itemNumber }));
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };
  // 搜不到时，看看是不是被其他筛选或时间段挡住了（默认只看新商品，搜补货的货号常会这样）
  const hiddenItemNumberKinds = useMemo(
    () => (searchingItemNumber && filteredItems.length === 0 ? countNewProductKinds(orderedItems.filter((item) => matchesItemNumber(item, itemNumberKeyword))) : 0),
    [searchingItemNumber, filteredItems.length, orderedItems, itemNumberKeyword],
  );
  const showHiddenItemNumbers = () => {
    setFilters({ ...DEFAULT_CONTAINER_NEW_PRODUCT_FILTERS, productType: "all", itemNumber: filters.itemNumber });
    setRangeFilter("all");
  };
  // 扫到的条码只在本期列表里找，换成货号填进搜索框；没找到返回 false，相机保持打开可以接着扫
  const handleScannedBarcode = (barcode: string): boolean => {
    const result = resolveScannedItemNumber(orderedItems, barcode);
    if (result.kind === "found") {
      setScanMessage(null);
      changeItemNumber(result.itemNumber);
      return true;
    }
    setScanMessage(result.kind === "multiple"
      ? t("itemNumberSearch.scanMultiple", { itemNumbers: result.itemNumbers.join(listSeparator()) })
      : t(result.kind === "noItemNumber" ? "itemNumberSearch.scanNoItemNumber" : "itemNumberSearch.scanNotFound", { barcode }));
    return false;
  };
  // 弹层是独立窗口，先收起键盘，免得键盘盖在弹层上
  const showSheet = (sheet: Exclude<OpenSheet, null>) => {
    Keyboard.dismiss();
    setScanMessage(null);
    setOpenSheet(sheet);
  };
  const closeCamera = () => {
    setScanMessage(null);
    setOpenSheet(null);
  };
  // 扫到就关相机（连续模式也一样：一次只能按一个货号找）
  const handleCameraBarcode = async (barcode: string) => {
    const found = handleScannedBarcode(barcode);
    if (found) closeCamera();
    return found;
  };
  const activeFilterCount = countActiveFilters(effectiveFilters);
  const containerChipLabel = effectiveFilters.containerCodes.length === 0
    ? t("chips.containersAll", { count: containerOptions.length })
    : effectiveFilters.containerCodes.length === 1
      ? formatContainerOptionLabel(
        containerOptions.find((option) => option.containerCode.toUpperCase() === effectiveFilters.containerCodes[0].toUpperCase()),
        formatContainerNumber,
      ) ?? effectiveFilters.containerCodes[0]
      : t("chips.containersMany", { count: effectiveFilters.containerCodes.length });
  // 点击卡片：已建档（或旧后端未知）→ 打开商品查询页（本店缺分店价时由查询页补建）；未建档 → 弹窗提示等仓库创建
  const [pendingItem, setPendingItem] = useState<ContainerNewProductItem | null>(null);
  const [pendingCheck, setPendingCheck] = useState<PendingCheck>("idle");
  // 每次打开/关闭弹窗换一个序号：关掉弹窗或换了商品后，迟到的「重新检查」结果不再生效
  const pendingRequestRef = useRef(0);
  const handleProductTap = (item: ContainerNewProductItem) => {
    if (!storeCode) return;
    Keyboard.dismiss();
    const action = resolveProductTap(item, storeCode);
    if (action.type === "open") {
      router.push({ pathname: action.pathname, params: action.params });
      return;
    }
    pendingRequestRef.current += 1;
    setPendingCheck("idle");
    setPendingItem(item);
  };
  const closePendingDialog = () => {
    pendingRequestRef.current += 1;
    setPendingItem(null);
    setPendingCheck("idle");
  };
  // 重新检查：刷新整个列表再看这一行的 isCreated，不靠商品详情接口的报错文字区分「不存在」与其他错误
  const recheckPendingItem = async () => {
    if (!pendingItem || pendingCheck === "checking") return;
    const requestId = ++pendingRequestRef.current;
    const target = pendingItem;
    setPendingCheck("checking");
    const result = await query.refetch();
    if (pendingRequestRef.current !== requestId) return;
    const outcome = resolveRecheck(result.isSuccess ? result.data.items : null, target);
    if (outcome === "open") {
      closePendingDialog();
      if (storeCode) router.push({ pathname: PRODUCT_QUERY_PATH, params: buildProductQueryParams(target.productCode, storeCode) });
      return;
    }
    setPendingCheck(outcome);
  };
  const imageSize = width < 360 ? 72 : 88;
  const dateWidth = width < 360 ? 88 : 100;
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/(shell)/workbench"));

  if (!canViewContainerNewProducts(isAuthenticated, hasPermission, isReview)) return <ScreenMessage message={t("messages.notAllowed")} onBack={goBack} />;
  if (storesError) return <ScreenMessage message={t("messages.storesFailed")} onBack={goBack} />;
  if (storesLoading || !isStoreSelectionReady) return <ScreenMessage message={t("states.loading")} onBack={goBack} />;
  // 全局分店选择没有选中时会默认第一个；仍为空说明账号没有可用分店
  if (!selectedStore) return <ScreenMessage message={t(stores.length > 0 ? "messages.selectStore" : "messages.noStores")} onBack={goBack} />;

  const hasData = query.isSuccess && orderedItems.length > 0;
  // 搜货号时一页就放得下的结果不显示分页条（结果行已有数量）
  const showPager = hasData && filteredItems.length > 0 && (!searchingItemNumber || pageSlice.pageCount > 1);
  const clearAllButton = <Button compact textColor={HB_COLORS.danger} onPress={() => setFilters(DEFAULT_CONTAINER_NEW_PRODUCT_FILTERS)}>{t("chips.clearAll")}</Button>;
  // 分页条：列表上方放完整条（含总数、每页条数），底部只放翻页行，翻到底不用滚回顶部。
  // 总数按列表行数（与分页口径一致），不是去重后的品种数。
  const pager = (compact: boolean) => <PaginationBar
    compact={compact}
    testID={compact ? "container-new-products-pagination-bottom" : "container-new-products-pagination"}
    page={pageSlice.page}
    pageCount={pageSlice.pageCount}
    total={filteredItems.length}
    pageSize={pageSize}
    pageSizeOptions={CONTAINER_NEW_PRODUCTS_PAGE_SIZE_OPTIONS}
    pageSizeHint={t("pageSizeHint")}
    onPageChange={goToPage}
    onPageSizeChange={changePageSize}
  />;

  return <SafeAreaView style={styles.safe} edges={["top"]}>
    {/* 标题和货号搜索框固定在顶部，不随列表滚动 */}
    <View style={styles.top}>
      <View style={styles.header}><Button compact onPress={goBack} icon="chevron-left" labelStyle={styles.backLabel}>{t("actions.back")}</Button><Text variant="headlineSmall" style={styles.title}>{t("title")}</Text><View style={styles.headerSpacer} /></View>
      <ItemNumberSearchBar value={filters.itemNumber} onChange={changeItemNumber} onEdit={() => setScanMessage(null)} onOpenCamera={() => showSheet("camera")} onScannerInput={handleScannedBarcode} message={openSheet === "camera" ? null : scanMessage} />
    </View>
    <ScrollView ref={scrollRef} style={styles.body} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" refreshControl={<RefreshControl refreshing={query.isFetching} onRefresh={() => void query.refetch()} />}>
      {/* 搜货号时收起门店和日期说明，把首屏让给结果；清空后恢复。可选分店多于一个时门店卡片可点，打开分店列表切换 */}
      {searchingItemNumber ? null : <>
        <Pressable
          accessibilityRole={canSwitchStore ? "button" : undefined}
          accessibilityLabel={canSwitchStore ? t("actions.switchStoreLabel", { store: selectedStore.storeName }) : undefined}
          disabled={!canSwitchStore}
          onPress={() => showSheet("stores")}
          style={styles.storeCard}
        >
          <MaterialCommunityIcons name="store-outline" size={26} color={HB_COLORS.action} />
          <View style={styles.storeInfo}><Text variant="labelMedium" style={styles.muted}>{t("labels.currentStore")}</Text><Text variant="titleMedium" numberOfLines={1}>{selectedStore.storeName}</Text></View>
          {query.data?.stateCode ? <Text style={styles.state}>{query.data.stateCode}</Text> : null}
          {canSwitchStore ? <View style={styles.switchStore}><Text style={styles.switchStoreText}>{t("actions.switchStore")}</Text><MaterialCommunityIcons name="chevron-right" size={18} color={HB_COLORS.action} /></View> : null}
        </Pressable>
        {/* 日期说明默认收成一行，给列表让出首屏空间；点「说明」展开全文 */}
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: noteExpanded }} onPress={() => setNoteExpanded((value) => !value)} style={styles.note}>
          <MaterialCommunityIcons name="clock-outline" size={18} color={HB_COLORS.action} />
          <Text style={styles.noteText}>{noteExpanded ? t("messages.dateNotice") : t("messages.dateNoticeShort")}</Text>
          <Text style={styles.noteToggle}>{noteExpanded ? t("actions.hideDates") : t("actions.howDates")}</Text>
        </Pressable>
        <View style={styles.rangeRow}><Text style={styles.rangeText}>{t("labels.range")}</Text><Text style={styles.sortText}>{t("labels.sortByArrival")}</Text></View>
      </>}
      {hasData ? <SegmentedButtons value={rangeFilter} onValueChange={(value) => setRangeFilter(value as ArrivalRangeFilter)} density="small" buttons={ARRIVAL_RANGE_FILTERS.map((filter) => ({ value: filter, label: t(`filters.${filter}`, { count: rangeKinds[filter] }), labelStyle: styles.filterLabel }))} /> : null}
      {hasData ? <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} style={styles.chipsScroll} contentContainerStyle={styles.chips}>
        <FilterChip icon="star-four-points-outline" label={t(`chips.productType.${effectiveFilters.productType}`)} active={effectiveFilters.productType !== DEFAULT_CONTAINER_NEW_PRODUCT_FILTERS.productType} onPress={() => showSheet("product")} />
        <FilterChip icon="warehouse" label={t(`chips.warehouse.${effectiveFilters.warehouse}`)} active={effectiveFilters.warehouse !== "any"} onPress={() => showSheet("product")} />
        <FilterChip icon="train-car-container" label={containerChipLabel} active={effectiveFilters.containerCodes.length > 0} onPress={() => showSheet("containers")} />
        <ContainerNumberRevealButton />
        {activeFilterCount > 0 && !searchingItemNumber ? clearAllButton : null}
      </ScrollView> : null}
      {/* 搜货号时「清除全部」移到结果行右侧：筛选条选满后它会被挤出屏幕 */}
      {hasData && searchingItemNumber && filteredItems.length > 0 ? <View style={styles.resultRow}>
        <Text style={styles.resultText} numberOfLines={1} accessibilityLiveRegion="polite"><Text style={styles.resultCount}>{t("itemNumberSearch.resultCount", { count: rangeKinds[rangeFilter] })}</Text>{`  ${t("itemNumberSearch.resultKeyword", { keyword: itemNumberKeyword })}`}</Text>
        {activeFilterCount > 0 ? clearAllButton : null}
      </View> : null}
      {showPager ? pager(false) : null}
      {query.isLoading ? <View style={styles.center}><ActivityIndicator /><Text>{t("states.loading")}</Text></View>
        : query.isError ? <View style={styles.center}><Text>{(query.error as { code?: string })?.code === "STORE_STATE_UNKNOWN" ? t("states.stateUnknown") : t("states.loadFailed")}</Text><Button onPress={() => void query.refetch()}>{t("actions.retry")}</Button></View>
        : orderedItems.length === 0 ? <View style={styles.center}><Text>{t("states.empty")}</Text></View>
        : searchingItemNumber && filteredItems.length === 0 ? <ItemNumberEmpty keyword={itemNumberKeyword} hiddenCount={hiddenItemNumberKinds} onShowHidden={showHiddenItemNumbers} onClear={() => changeItemNumber("")} />
        : itemsMatchingFilters.length === 0 ? <View style={styles.center}><Text>{t("states.emptyFiltered")}</Text><Button onPress={() => setFilters(DEFAULT_CONTAINER_NEW_PRODUCT_FILTERS)}>{t("actions.clearFilters")}</Button></View>
        : filteredItems.length === 0 ? <View style={styles.center}><Text>{t(rangeFilter === "past" ? "states.emptyPast" : "states.emptyUpcoming")}</Text></View>
        : pageSlice.items.map((item, index) => <ProductCard key={`${item.containerCode}:${item.productCode}:${item.estimatedStoreArrivalDate}:${index}`} item={item} itemNumberKeyword={itemNumberKeyword} imageSize={imageSize} dateWidth={dateWidth} onPress={() => handleProductTap(item)} />)}
      {showPager ? pager(true) : null}
    </ScrollView>

    <ProductFilterSheet
      visible={openSheet === "product"}
      value={{ productType: effectiveFilters.productType, warehouse: effectiveFilters.warehouse }}
      countFor={countForProductSheet}
      onApply={(draft) => { setFilters((current) => ({ ...current, ...draft })); setOpenSheet(null); }}
      onDismiss={() => setOpenSheet(null)}
    />
    <ContainerFilterSheet
      visible={openSheet === "containers"}
      options={containerOptions}
      selected={effectiveFilters.containerCodes}
      localToday={localToday}
      onApply={(containerCodes) => { setFilters((current) => ({ ...current, containerCodes })); setOpenSheet(null); }}
      onDismiss={() => setOpenSheet(null)}
    />
    <PromotionScanSheet
      visible={openSheet === "camera"}
      title={t("itemNumberSearch.scanTitle")}
      subtitle={t("itemNumberSearch.scanSubtitle")}
      defaultMode="single"
      statusText={scanMessage ?? undefined}
      permissionTitle={t("itemNumberSearch.permissionTitle")}
      permissionDescription={t("itemNumberSearch.permissionDescription")}
      grantLabel={t("itemNumberSearch.grantPermission")}
      onDismiss={closeCamera}
      onBarcode={handleCameraBarcode}
    />
    <StorePickerModal
      visible={openSheet === "stores"}
      presentation="sheet"
      stores={stores}
      selectedStoreCode={selectedStore.storeCode}
      title={t("common:labels.selectStore")}
      cancelLabel={t("common:actions.cancel")}
      onDismiss={() => setOpenSheet(null)}
      onSelectStore={async (store) => {
        setOpenSheet(null);
        if (!store || store.storeCode === selectedStore.storeCode) return;
        await selectStore(store).catch(() => undefined);
      }}
    />
    <Portal>
      <Dialog visible={pendingItem !== null} onDismiss={closePendingDialog}>
        <Dialog.Title>{t("pendingDialog.title")}</Dialog.Title>
        <Dialog.Content>
          <Text variant="bodyMedium" style={styles.dialogMessage}>{t("pendingDialog.description", { code: pendingItem?.hbProductNo ?? pendingItem?.productCode ?? "" })}</Text>
          {pendingCheck === "stillPending" || pendingCheck === "failed"
            ? <Text variant="bodyMedium" style={styles.dialogNotice} accessibilityLiveRegion="polite">{t(pendingCheck === "stillPending" ? "pendingDialog.stillPending" : "pendingDialog.checkFailed")}</Text>
            : null}
        </Dialog.Content>
        <Dialog.Actions>
          <Button onPress={closePendingDialog}>{t("pendingDialog.close")}</Button>
          <Button mode="contained" loading={pendingCheck === "checking"} disabled={pendingCheck === "checking"} onPress={() => void recheckPendingItem()}>{t("pendingDialog.checkAgain")}</Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: HB_COLORS.background },
  top: { backgroundColor: HB_COLORS.white, borderBottomWidth: 1, borderBottomColor: HB_COLORS.outlineMuted },
  header: { minHeight: 64, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  backLabel: { color: HB_COLORS.action, fontSize: 16 },
  title: { color: HB_COLORS.textPrimary, fontWeight: "700" },
  headerSpacer: { width: 80 },
  body: { flex: 1 },
  content: { padding: HB_SPACING.md, gap: HB_SPACING.sm },
  storeCard: { backgroundColor: HB_COLORS.white, borderRadius: HB_RADIUS.sheet, paddingHorizontal: HB_SPACING.md, paddingVertical: HB_SPACING.sm, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: HB_SPACING.sm },
  storeInfo: { flex: 1, minWidth: 0 },
  switchStore: { flexDirection: "row", alignItems: "center", minHeight: 44, paddingLeft: HB_SPACING.xxs },
  switchStoreText: { color: HB_COLORS.action, fontWeight: "600", fontSize: 14 },
  muted: { color: HB_COLORS.textSecondary },
  state: { color: HB_COLORS.action, backgroundColor: ACCENT_SOFT, paddingHorizontal: 14, paddingVertical: 6, borderRadius: 16, fontWeight: "700", overflow: "hidden" },
  note: { backgroundColor: ACCENT_SOFT, borderRadius: HB_RADIUS.surface, paddingHorizontal: HB_SPACING.sm, paddingVertical: 10, flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  noteText: { color: HB_COLORS.textSecondary, flex: 1, minWidth: 0, fontSize: 13 },
  noteToggle: { color: HB_COLORS.action, fontWeight: "600", fontSize: 13 },
  rangeRow: { flexDirection: "row", alignItems: "center", paddingVertical: 2, gap: HB_SPACING.sm },
  rangeText: { color: HB_COLORS.textSecondary, flex: 1, minWidth: 0, flexShrink: 1 },
  sortText: { color: HB_COLORS.action, fontWeight: "700", flexShrink: 0 },
  chipsScroll: { marginHorizontal: -HB_SPACING.md, flexGrow: 0 },
  chips: { paddingHorizontal: HB_SPACING.md, gap: HB_SPACING.xs, alignItems: "center" },
  chip: { height: 38, paddingHorizontal: HB_SPACING.sm, borderRadius: 19, borderWidth: 1, borderColor: HB_COLORS.outline, backgroundColor: HB_COLORS.white, flexDirection: "row", alignItems: "center", gap: 6, maxWidth: 220 },
  chipActive: { borderColor: HB_COLORS.action, backgroundColor: ACCENT_SOFT },
  chipText: { color: HB_COLORS.textPrimary, fontSize: 14, flexShrink: 1 },
  chipTextActive: { color: HB_COLORS.action, fontWeight: "600" },
  resultRow: { minHeight: 24, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: HB_SPACING.xs },
  resultText: { flexShrink: 1, color: HB_COLORS.textSecondary },
  resultCount: { color: HB_COLORS.textPrimary, fontWeight: "700" },
  card: { backgroundColor: HB_COLORS.white, borderRadius: HB_RADIUS.surface },
  cardContent: { padding: HB_SPACING.sm, gap: HB_SPACING.sm },
  cardRow: { flexDirection: "row", alignItems: "center", minHeight: 96 },
  barcode: { paddingTop: HB_SPACING.sm, borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  filterLabel: { fontSize: 13, marginHorizontal: 0 },
  imageFrame: { width: 88, height: 88, borderRadius: 14, backgroundColor: HB_COLORS.surfaceMuted, justifyContent: "center", alignItems: "center", overflow: "hidden" },
  image: { width: "100%", height: "100%" },
  zoomBadge: { position: "absolute", right: 4, bottom: 4, width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(16,24,40,0.66)" },
  imagePlaceholder: { color: HB_COLORS.textSecondary, fontSize: 12 },
  details: { flex: 1, minWidth: 0, paddingHorizontal: HB_SPACING.sm, gap: 4 },
  codeRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 },
  productCode: { color: HB_COLORS.textPrimary, fontWeight: "700", flexShrink: 1 },
  // 搜货号时标出命中的部分；颜色和字重要写全，Paper 的嵌套 Text 不继承外层
  codeMatch: { color: HB_COLORS.action, backgroundColor: "#CFE1FF", fontWeight: "700" },
  cardPending: { backgroundColor: "#FAFAFB" },
  dimmed: { opacity: 0.55 },
  pendingText: { color: PENDING_MUTED },
  statusPending: { backgroundColor: PENDING_SOFT },
  pendingTagText: { color: PENDING_TEXT },
  dialogMessage: { color: HB_COLORS.textSecondary },
  dialogNotice: { marginTop: HB_SPACING.xs, color: HB_COLORS.warning },
  tagRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  typeTag: { color: HB_COLORS.action, backgroundColor: ACCENT_SOFT, fontSize: 12, fontWeight: "700", paddingHorizontal: 6, paddingVertical: 3, borderRadius: 6, overflow: "hidden" },
  typeTagExisting: { color: HB_COLORS.textSecondary, backgroundColor: HB_COLORS.surfaceMuted },
  containerCode: { color: HB_COLORS.textSecondary },
  retailPrice: { color: HB_COLORS.action, fontWeight: "700" },
  statusPill: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: HB_SPACING.xs, paddingVertical: 3, borderRadius: 10 },
  statusArrived: { backgroundColor: SUCCESS_SOFT },
  statusTransit: { backgroundColor: WARNING_SOFT },
  statusText: { fontSize: 12, fontWeight: "600" },
  successText: { color: HB_COLORS.success },
  warningText: { color: HB_COLORS.warning },
  dateBlock: { width: 100, borderLeftWidth: 1, borderLeftColor: HB_COLORS.outlineMuted, paddingLeft: HB_SPACING.sm },
  dateLabel: { color: HB_COLORS.textSecondary },
  date: { color: HB_COLORS.action, fontWeight: "700", marginTop: 4 },
  dateYear: { color: HB_COLORS.textSecondary, marginTop: 2 },
  center: { alignItems: "center", justifyContent: "center", padding: 48, gap: 12 },
  message: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
});
