import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, TextInput, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ActivityIndicator, Icon, Menu, Snackbar, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { EmptyState } from "@/components/ui/EmptyState";
import { PaginationBar } from "@/components/ui/pagination";
import { InvoiceDetailView, type InvoiceDetailInitialView } from "@/components/local-supplier-invoices/invoice-detail-view";
import { InvoiceFilterPill } from "@/components/local-supplier-invoices/list/invoice-filter-pill";
import {
  DEFAULT_LIST_SORT,
  InvoiceListFiltersSheet,
  LIST_PAGE_SIZES,
  type InvoiceListOptions,
} from "@/components/local-supplier-invoices/list/invoice-list-filters-sheet";
import { InvoiceListRow } from "@/components/local-supplier-invoices/list/invoice-list-row";
import { InvoiceStoreSheet } from "@/components/local-supplier-invoices/list/invoice-store-sheet";
import { InvoiceSupplierSheet } from "@/components/local-supplier-invoices/list/invoice-supplier-sheet";
import { fetchActiveLocalSuppliers, fetchInvoices } from "@/modules/local-supplier-invoices/api";
import {
  detectInvoiceDatePreset,
  getInvoiceSearchFilters,
  getInvoiceTodoTab,
  getInvoiceTodoTabFilters,
  getSupplierDisplayName,
  groupInvoicesByDate,
  hasActiveInvoiceFilters,
  isDefaultInvoiceDate,
  type InvoiceDateGroup,
  type InvoiceSearchField,
} from "@/modules/local-supplier-invoices/list-view";
import {
  buildLocalSupplierInvoicesReturnParams,
  decodeLocalSupplierInvoicesReturnParams,
} from "@/modules/local-supplier-invoices/navigation";
import { rememberRecentSupplierCode } from "@/modules/local-supplier-invoices/recent-suppliers";
import { formatInvoiceDateRangeDisplay, getDefaultInvoiceDateFilters } from "@/modules/local-supplier-invoices/date-range";
import {
  DEFAULT_INVOICE_DATE_FIELD,
  type InvoiceDetailPriceChangeFilter,
  type InvoiceGridFilters,
  type InvoiceGridSort,
  type InvoiceListPageSize,
  type LocalSupplierInvoice,
  type LocalSupplierInvoiceItem,
  type LocalSupplierOption,
} from "@/modules/local-supplier-invoices/types";
import { PERMISSIONS } from "@/shared/utils/access";
import { useAuthStore } from "@/store/auth-store";
import { bindDeviceStoreFilter, getDeviceBoundStoreCode } from "@/modules/shop/device-bound-store-filter";
import { useStores } from "@/modules/shop/use-stores";
import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";

type InvoiceReturnState = NonNullable<ReturnType<typeof decodeLocalSupplierInvoicesReturnParams>>;
type PendingInvoiceRestore = InvoiceReturnState & {
  listRequestKey: string;
  minimumListRequestId: number;
};
type CompletedListRequest = { id: number; key: string };

function getPageCount(total: number, pageSize: number) {
  return Math.max(1, Math.ceil(total / pageSize));
}

function buildInvoiceListRequestKey({
  filters,
  page,
  pageSize,
  sort,
}: {
  filters: InvoiceGridFilters;
  page: number;
  pageSize: InvoiceListPageSize;
  sort: InvoiceGridSort;
}) {
  return JSON.stringify([
    page,
    pageSize,
    filters.storeCode ?? "",
    filters.supplierCode ?? "",
    filters.invoiceNo ?? "",
    filters.inboundStatus ?? "",
    filters.dateField ?? DEFAULT_INVOICE_DATE_FIELD,
    filters.dateFrom ?? "",
    filters.dateTo ?? "",
    filters.productChecked ?? "",
    filters.hasUncreatedProducts ?? "",
    filters.productKeyword ?? "",
    sort.colId,
    sort.direction,
  ]);
}

/** 进货单列表默认只查最近 90 天（创建日期，与 Web 一致）；用户可在日期弹窗里清除区间看全部。 */
function buildDefaultInvoiceDateFilters(): Pick<InvoiceGridFilters, "dateField" | "dateFrom" | "dateTo"> {
  return getDefaultInvoiceDateFilters();
}

const SEARCH_FIELD_LABELS: Record<InvoiceSearchField, string> = {
  invoiceNo: "list.searchInvoiceNo",
  productKeyword: "list.searchProduct",
};
const TODO_TABS = [
  { tab: "all", labelKey: "list.tabAll" },
  { tab: "checkPending", labelKey: "filters.checkPending" },
  { tab: "uncreated", labelKey: "filters.hasUncreatedProducts" },
] as const;

/** 今天 / 昨天组写「12月23日 周三」；按月的组写「11月」，跨年时带年份。中文自己拼：Intl 单独取月份会写成「十一月」。 */
function getGroupHeading(group: InvoiceDateGroup, language: string) {
  if (group.kind === "none") return "";
  const [year, month, day = 1] = group.date.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const isCurrentYear = year === new Date().getFullYear();
  if (language === "zh") {
    return group.kind === "month"
      ? `${isCurrentYear ? "" : `${year}年`}${month}月`
      : `${month}月${day}日 周${"日一二三四五六"[date.getDay()]}`;
  }
  const options: Intl.DateTimeFormatOptions = group.kind === "month"
    ? { month: "long", ...(isCurrentYear ? {} : { year: "numeric" }) }
    : { month: "long", day: "numeric", weekday: "short" };
  return new Intl.DateTimeFormat("en-AU", options).format(date);
}

export default function LocalSupplierInvoicesScreen() {
  const { t, language } = useAppTranslation(["localSupplierInvoices", "common"]);
  const getErrorMessage = useCallback((error: unknown, fallbackKey: string) => (
    resolveLocalizedErrorMessage(error, {
      language,
      t,
      fallbackKey,
    })
  ), [language, t]);
  const router = useRouter();
  const {
    stores,
    selectedStoreCode,
    isSelectedStoreAuto,
    isDeviceMode,
    isStoreSelectionReady,
  } = useStores();
  const searchParams = useLocalSearchParams<{
    source?: string | string[];
    returnInvoiceGuid?: string | string[];
    returnDetailGuid?: string | string[];
    returnDetailsPage?: string | string[];
    returnDetailsPageSize?: string | string[];
    returnDetailPriceChangeFilter?: string | string[];
    returnDetailSearch?: string | string[];
    returnListPage?: string | string[];
    returnListPageSize?: string | string[];
    returnFilterStoreCode?: string | string[];
    returnFilterSupplierCode?: string | string[];
    returnFilterInvoiceNo?: string | string[];
    returnFilterInboundStatus?: string | string[];
    returnFilterDateField?: string | string[];
    returnFilterDateFrom?: string | string[];
    returnFilterDateTo?: string | string[];
    returnFilterProductChecked?: string | string[];
    returnFilterHasUncreatedProducts?: string | string[];
    returnFilterProductKeyword?: string | string[];
    returnSortColId?: string | string[];
    returnSortDirection?: string | string[];
  }>();
  // 搜索框里还没提交的文字也记在 draftFilters；其余筛选都是点了立即生效，两份保持一致。
  const [draftFilters, setDraftFilters] = useState<InvoiceGridFilters>(buildDefaultInvoiceDateFilters);
  const [filters, setFilters] = useState<InvoiceGridFilters>(buildDefaultInvoiceDateFilters);
  const [sort, setSort] = useState<InvoiceGridSort>(DEFAULT_LIST_SORT);
  const [pickedSearchField, setPickedSearchField] = useState<InvoiceSearchField>("invoiceNo");
  const [searchMenuVisible, setSearchMenuVisible] = useState(false);
  const [openSheet, setOpenSheet] = useState<"store" | "supplier" | "options" | null>(null);
  const [suppliers, setSuppliers] = useState<LocalSupplierOption[]>([]);
  const [suppliersLoading, setSuppliersLoading] = useState(false);
  const [suppliersLoaded, setSuppliersLoaded] = useState(false);
  const [pageSize, setPageSize] = useState<InvoiceListPageSize>(20);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<LocalSupplierInvoice[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState<LocalSupplierInvoice | null>(null);
  // 明细页做了商品检测等会改变列表汇总（待检测 / 新品）的操作后置位，关闭详情时据此静默重查一次列表。
  const listStaleRef = useRef(false);
  // 从商品编辑返回时要恢复的明细视图（筛选 / 搜索 / 滚动到的那一行）；点开新单据时清空。
  const [detailInitialView, setDetailInitialView] = useState<InvoiceDetailInitialView | null>(null);
  const [snackbar, setSnackbar] = useState("");
  const [initialStoreScopeReady, setInitialStoreScopeReady] = useState(false);
  const pendingRestoreRef = useRef<PendingInvoiceRestore | null>(null);
  const handledRestoreKeyRef = useRef<string | null>(null);
  const initialStoreScopeAppliedRef = useRef(false);
  const suppliersLoadingRef = useRef(false);
  const listRequestIdRef = useRef(0);
  const [completedListRequest, setCompletedListRequest] = useState<CompletedListRequest | null>(null);
  // 与 Web 一致：表头 / 进度 / 匹配看 LocalPurchase.Edit；明细行编辑只开给管理员（Web 的 canEditDetailRows = isAdmin）。
  const access = useAuthStore((state) => state.access);
  const canEditHeader = access.hasPermission(PERMISSIONS.LocalPurchase.Edit);
  const canEditRows = canEditHeader && access.isAdmin;
  const deviceBoundStoreCode = getDeviceBoundStoreCode({ isDeviceMode, selectedStoreCode });

  const restoreState = useMemo(
    () => decodeLocalSupplierInvoicesReturnParams({
      source: searchParams.source,
      returnInvoiceGuid: searchParams.returnInvoiceGuid,
      returnDetailGuid: searchParams.returnDetailGuid,
      returnDetailsPage: searchParams.returnDetailsPage,
      returnDetailsPageSize: searchParams.returnDetailsPageSize,
      returnDetailPriceChangeFilter: searchParams.returnDetailPriceChangeFilter,
      returnDetailSearch: searchParams.returnDetailSearch,
      returnListPage: searchParams.returnListPage,
      returnListPageSize: searchParams.returnListPageSize,
      returnFilterStoreCode: searchParams.returnFilterStoreCode,
      returnFilterSupplierCode: searchParams.returnFilterSupplierCode,
      returnFilterInvoiceNo: searchParams.returnFilterInvoiceNo,
      returnFilterInboundStatus: searchParams.returnFilterInboundStatus,
      returnFilterDateField: searchParams.returnFilterDateField,
      returnFilterDateFrom: searchParams.returnFilterDateFrom,
      returnFilterDateTo: searchParams.returnFilterDateTo,
      returnFilterProductChecked: searchParams.returnFilterProductChecked,
      returnFilterHasUncreatedProducts: searchParams.returnFilterHasUncreatedProducts,
      returnFilterProductKeyword: searchParams.returnFilterProductKeyword,
      returnSortColId: searchParams.returnSortColId,
      returnSortDirection: searchParams.returnSortDirection,
    }),
    [
      searchParams.returnDetailsPage,
      searchParams.returnDetailsPageSize,
      searchParams.returnDetailGuid,
      searchParams.returnDetailPriceChangeFilter,
      searchParams.returnDetailSearch,
      searchParams.returnFilterInvoiceNo,
      searchParams.returnFilterInboundStatus,
      searchParams.returnFilterDateField,
      searchParams.returnFilterDateFrom,
      searchParams.returnFilterDateTo,
      searchParams.returnFilterProductChecked,
      searchParams.returnFilterHasUncreatedProducts,
      searchParams.returnFilterProductKeyword,
      searchParams.returnFilterStoreCode,
      searchParams.returnFilterSupplierCode,
      searchParams.returnInvoiceGuid,
      searchParams.returnListPage,
      searchParams.returnListPageSize,
      searchParams.returnSortColId,
      searchParams.returnSortDirection,
      searchParams.source,
    ]
  );

  const listPageCount = getPageCount(total, pageSize);
  // 已生效的搜索决定当前类型（从商品编辑返回时也能对上）；没有生效的搜索时用刚选的类型。
  const searchField: InvoiceSearchField = filters.productKeyword ? "productKeyword" : filters.invoiceNo ? "invoiceNo" : pickedSearchField;
  const searchText = draftFilters[searchField] ?? "";
  const searchApplied = Boolean(filters[searchField]) && searchText.trim() === filters[searchField];
  const dateField = filters.dateField ?? DEFAULT_INVOICE_DATE_FIELD;
  const datePreset = detectInvoiceDatePreset(filters);
  const dateRangeText = datePreset === "all"
    ? t("filters.allDates")
    : datePreset === "custom"
      ? formatInvoiceDateRangeDisplay({ from: filters.dateFrom, to: filters.dateTo }, {
        formatFrom: (date) => t("filters.dateRangeFrom", { date }),
        formatTo: (date) => t("filters.dateRangeTo", { date }),
      }).text.replaceAll(`${new Date().getFullYear()}-`, "")
      : t("list.lastDays", { count: datePreset });
  const dateLabel = dateField === "orderDate" ? t("list.orderedOn", { date: dateRangeText }) : dateRangeText;
  const filtered = hasActiveInvoiceFilters(filters, deviceBoundStoreCode);
  // 只提示那些顶部看不出来的条件；日期、分店、供应商和待办页签本身就写在外面。
  const optionsActive = filters.inboundStatus !== undefined
    || filters.productChecked === true
    || sort.colId !== DEFAULT_LIST_SORT.colId
    || sort.direction !== DEFAULT_LIST_SORT.direction;
  const storeLabel = filters.storeCode
    ? stores.find((store) => store.storeCode === filters.storeCode)?.storeName || filters.storeCode
    : t("filters.storeCode");
  const appliedSupplier = suppliers.find((supplier) => supplier.supplierCode === filters.supplierCode)
    ?? items.find((invoice) => invoice.supplierCode === filters.supplierCode);
  const supplierLabel = filters.supplierCode
    ? appliedSupplier ? getSupplierDisplayName(appliedSupplier) : filters.supplierCode
    : t("filters.supplierCode");
  const sections = useMemo(() => groupInvoicesByDate(items, sort.colId), [items, sort.colId]);

  const bindDeviceStore = useCallback(
    (nextFilters: InvoiceGridFilters) =>
      bindDeviceStoreFilter(nextFilters, {
        isDeviceMode,
        selectedStoreCode,
        storeField: "storeCode",
      }),
    [isDeviceMode, selectedStoreCode]
  );

  const loadInvoices = useCallback(
    async (refresh = false) => {
      const requestId = ++listRequestIdRef.current;
      if (!initialStoreScopeReady || !isStoreSelectionReady || (isDeviceMode && !selectedStoreCode)) {
        setLoading(false);
        setRefreshing(false);
        return;
      }

      const requestFilters = bindDeviceStore(filters);
      const requestKey = buildInvoiceListRequestKey({
        filters: requestFilters,
        page,
        pageSize,
        sort,
      });

      if (refresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const result = await fetchInvoices({ page, pageSize, filters: requestFilters, sort });
        if (requestId !== listRequestIdRef.current) {
          return;
        }
        setItems(result.items);
        setTotal(result.total);
        setLoadFailed(false);
        setCompletedListRequest({ id: requestId, key: requestKey });
      } catch (error) {
        if (requestId === listRequestIdRef.current) {
          setSnackbar(getErrorMessage(error, "messages.loadFailed"));
          if (!refresh) {
            // 换条件后没查到结果：不能把上一次的列表留在新条件下面，否则会被当成筛选结果。
            setItems([]);
            setTotal(0);
            setLoadFailed(true);
          }
        }
      } finally {
        if (requestId === listRequestIdRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [bindDeviceStore, filters, getErrorMessage, initialStoreScopeReady, isDeviceMode, isStoreSelectionReady, page, pageSize, selectedStoreCode, sort]
  );

  const loadSuppliers = useCallback(async () => {
    if (suppliersLoadingRef.current) {
      return;
    }

    setSuppliersLoading(true);
    suppliersLoadingRef.current = true;
    try {
      setSuppliers(await fetchActiveLocalSuppliers());
      setSuppliersLoaded(true);
    } catch (error) {
      setSnackbar(getErrorMessage(error, "messages.suppliersLoadFailed"));
    } finally {
      suppliersLoadingRef.current = false;
      setSuppliersLoading(false);
    }
  }, [getErrorMessage]);

  useEffect(() => {
    void loadInvoices();
  }, [loadInvoices]);

  // 带着供应商条件回到本页时补查名称，按钮上才不会只显示编码。
  useEffect(() => {
    if (filters.supplierCode && !suppliersLoaded) void loadSuppliers();
  }, [filters.supplierCode, loadSuppliers, suppliersLoaded]);

  useEffect(() => {
    if (!restoreState) {
      return;
    }

    const restoreKey = JSON.stringify(
      buildLocalSupplierInvoicesReturnParams({
        returnInvoiceGuid: restoreState.returnInvoiceGuid,
        returnDetailGuid: restoreState.returnDetailGuid,
        returnDetailsPage: restoreState.returnDetailsPage,
        returnDetailsPageSize: restoreState.returnDetailsPageSize,
        returnDetailPriceChangeFilter: restoreState.returnDetailPriceChangeFilter,
        returnDetailSearch: restoreState.returnDetailSearch,
        returnListPage: restoreState.returnListPage,
        returnListPageSize: restoreState.returnListPageSize,
        filters: restoreState.filters,
        sort: restoreState.sort,
      })
    );

    if (handledRestoreKeyRef.current === restoreKey) {
      return;
    }

    handledRestoreKeyRef.current = restoreKey;
    const restoredFilters = bindDeviceStore(restoreState.filters);
    const listRequestKey = buildInvoiceListRequestKey({
      filters: restoredFilters,
      page: restoreState.returnListPage,
      pageSize: restoreState.returnListPageSize,
      sort: restoreState.sort,
    });
    pendingRestoreRef.current = {
      ...restoreState,
      filters: restoredFilters,
      listRequestKey,
      minimumListRequestId: listRequestIdRef.current + 1,
    };
    setDraftFilters(restoredFilters);
    setFilters(restoredFilters);
    setSort(restoreState.sort);
    setPageSize(restoreState.returnListPageSize);
    setPage(restoreState.returnListPage);
    setSelectedInvoice(null);
    setDetailInitialView(null);
    initialStoreScopeAppliedRef.current = true;
    setInitialStoreScopeReady(true);
  }, [bindDeviceStore, restoreState]);

  useEffect(() => {
    if (
      initialStoreScopeAppliedRef.current ||
      !isStoreSelectionReady ||
      restoreState ||
      isDeviceMode
    ) {
      return;
    }

    // 全局自动默认的分店不算用户选择，筛选仍默认全部分店
    const initialStoreCode = selectedStoreCode && !isSelectedStoreAuto && stores.some(
      (store) => store.storeCode === selectedStoreCode,
    )
      ? selectedStoreCode
      : undefined;
    const initialFilters: InvoiceGridFilters = {
      ...buildDefaultInvoiceDateFilters(),
      ...(initialStoreCode ? { storeCode: initialStoreCode } : {}),
    };
    setDraftFilters(initialFilters);
    setFilters(initialFilters);
    initialStoreScopeAppliedRef.current = true;
    setInitialStoreScopeReady(true);
  }, [isDeviceMode, isSelectedStoreAuto, isStoreSelectionReady, restoreState, selectedStoreCode, stores]);

  useEffect(() => {
    if (!deviceBoundStoreCode) {
      return;
    }

    setDraftFilters((current) =>
      current.storeCode === deviceBoundStoreCode
        ? current
        : { ...current, storeCode: deviceBoundStoreCode }
    );
    setFilters((current) =>
      current.storeCode === deviceBoundStoreCode
        ? current
        : { ...current, storeCode: deviceBoundStoreCode }
    );
    initialStoreScopeAppliedRef.current = true;
    setInitialStoreScopeReady(true);
  }, [deviceBoundStoreCode]);

  useEffect(() => {
    const pendingRestore = pendingRestoreRef.current;
    if (
      !pendingRestore
      || !completedListRequest
      || completedListRequest.id < pendingRestore.minimumListRequestId
      || completedListRequest.key !== pendingRestore.listRequestKey
      || page !== pendingRestore.returnListPage
      || pageSize !== pendingRestore.returnListPageSize
      || JSON.stringify(filters) !== JSON.stringify(pendingRestore.filters)
      || JSON.stringify(sort) !== JSON.stringify(pendingRestore.sort)
    ) {
      return;
    }

    const matchedInvoice = items.find((item) => item.invoiceGuid === pendingRestore.returnInvoiceGuid);
    pendingRestoreRef.current = null;

    if (!matchedInvoice) {
      setSnackbar(t("messages.restoreInvoiceMissing"));
      return;
    }

    // 明细改为一次加载整张单，返回时只需恢复涨/降价筛选、搜索词与要回到的那一行。
    setDetailInitialView({
      detailGuid: pendingRestore.returnDetailGuid,
      priceChange: pendingRestore.returnDetailPriceChangeFilter,
      search: pendingRestore.returnDetailSearch,
    });
    setSelectedInvoice(matchedInvoice);
  }, [completedListRequest, filters, items, page, pageSize, sort, t]);

  /** 所有筛选共用的入口：立即生效并回到第 1 页，未提交的搜索文字保持不动。 */
  const applyFilterPatch = useCallback((patch: Partial<InvoiceGridFilters>) => {
    setFilters((current) => bindDeviceStore({ ...current, ...patch }));
    setDraftFilters((current) => bindDeviceStore({ ...current, ...patch }));
    setPage(1);
  }, [bindDeviceStore]);

  const changeSearchField = (field: InvoiceSearchField) => {
    setSearchMenuVisible(false);
    setPickedSearchField(field);
    if (field === searchField) return;
    if (filters[searchField]) {
      // 已经在搜：换类型就用同样的文字按新类型重查。
      applyFilterPatch(getInvoiceSearchFilters(field, searchText));
    } else {
      setDraftFilters((current) => ({ ...current, [searchField]: undefined, [field]: searchText }));
    }
  };

  const applyListOptions = ({ sort: nextSort, pageSize: nextPageSize, ...options }: InvoiceListOptions) => {
    setSort(nextSort);
    setPageSize(nextPageSize);
    applyFilterPatch({
      ...options,
      // 「有商品未创建」页签与检测状态互斥，在弹窗里选了检测状态就以它为准。
      ...(options.productChecked === undefined ? {} : { hasUncreatedProducts: undefined }),
    });
    setOpenSheet(null);
  };

  const clearFilters = useCallback(() => {
    // 「清除」回到默认条件（创建日期近 90 天），而不是全历史；要看全部日期请在更多筛选里选「全部日期」。
    const emptyFilters = bindDeviceStore(buildDefaultInvoiceDateFilters());
    setDraftFilters(emptyFilters);
    setFilters(emptyFilters);
    setPage(1);
  }, [bindDeviceStore]);

  const openDetails = useCallback((invoice: LocalSupplierInvoice) => {
    setDetailInitialView(null);
    setSelectedInvoice(invoice);
  }, []);

  const closeDetails = useCallback(() => {
    setSelectedInvoice(null);
    setDetailInitialView(null);
    if (listStaleRef.current) {
      listStaleRef.current = false;
      void loadInvoices(true);
    }
  }, [loadInvoices]);

  const handleDetailDataChanged = useCallback(() => {
    listStaleRef.current = true;
  }, []);

  /** 明细页保存、改表头后同步：列表卡片与详情头部共用同一份数据。 */
  const handleInvoiceUpdated = useCallback((updated: LocalSupplierInvoice) => {
    setSelectedInvoice(updated);
    setItems((current) => current.map((entry) => (entry.invoiceGuid === updated.invoiceGuid ? updated : entry)));
  }, []);

  const copyValue = useCallback(
    async (label: string, value: string) => {
      if (!value.trim()) {
        return;
      }

      try {
        await Clipboard.setStringAsync(value);
        setSnackbar(t("messages.copied", { label }));
      } catch {
        setSnackbar(t("messages.copyFailed"));
      }
    },
    [t]
  );

  const openProduct = useCallback(
    (detail: LocalSupplierInvoiceItem, view: { priceChange: InvoiceDetailPriceChangeFilter; search: string }) => {
      const keyword = detail.barcode || detail.itemNumber || detail.productCode;
      if (!keyword) {
        setSnackbar(t("messages.missingProductKeyword"));
        return;
      }

      try {
        const pushParams = {
          pathname: "/(shell)/product-query",
          params: {
            productCode: detail.productCode,
            keyword,
            storeCode: detail.storeCode || selectedInvoice?.storeCode || "",
            ...buildLocalSupplierInvoicesReturnParams({
              returnInvoiceGuid: detail.invoiceGuid || selectedInvoice?.invoiceGuid || "",
              returnDetailGuid: detail.detailGuid,
              // 明细不再分页：页码/每页条数仅为兼容既有回跳参数，恢复时忽略。
              returnDetailsPage: 1,
              returnDetailsPageSize: 50,
              returnDetailPriceChangeFilter: view.priceChange,
              returnDetailSearch: view.search,
              returnListPage: page,
              returnListPageSize: pageSize,
              filters,
              sort,
            }),
          },
        } as Parameters<typeof router.push>[0];

        setSelectedInvoice(null);
        setDetailInitialView(null);

        const navigate = () => {
          router.push(pushParams);
        };

        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(navigate);
        } else {
          setTimeout(navigate, 0);
        }
      } catch (error) {
        setSnackbar(getErrorMessage(error, "messages.productOpenFailed"));
      }
    },
    [filters, getErrorMessage, page, pageSize, router, selectedInvoice?.invoiceGuid, selectedInvoice?.storeCode, sort, t]
  );

  const handleCopyDetailValue = useCallback(
    (label: string, value: string) => void copyValue(label, value),
    [copyValue]
  );

  const openSupplierSheet = () => {
    setOpenSheet("supplier");
    if (!suppliersLoaded) {
      void loadSuppliers();
    }
  };

  const selectSupplier = (supplierCode?: string) => {
    applyFilterPatch({ supplierCode });
    setOpenSheet(null);
    if (supplierCode) void rememberRecentSupplierCode(supplierCode);
  };

  const renderSectionHeader = ({ section }: { section: InvoiceDateGroup }) => {
    const showsTotal = !filtered && section.key === sections[0]?.key;
    if (section.kind === "none" && !showsTotal) return null;
    const heading = getGroupHeading(section, language);
    return (
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionSecondary}>
          <Text style={styles.sectionTitle}>
            {section.kind === "today" ? t("list.today") : section.kind === "yesterday" ? t("list.yesterday") : heading}
          </Text>
          {section.kind === "today" || section.kind === "yesterday" ? `  ${heading}` : ""}
        </Text>
        {showsTotal ? <Text style={styles.sectionSecondary}>{t("list.totalCount", { total: total.toLocaleString("en-AU") })}</Text> : null}
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <Text accessibilityRole="header" style={styles.title}>{t("title")}</Text>

      <View style={styles.search}>
        <Menu
          visible={searchMenuVisible}
          onDismiss={() => setSearchMenuVisible(false)}
          anchorPosition="bottom"
          anchor={(
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("list.searchFieldLabel", { field: t(SEARCH_FIELD_LABELS[searchField]) })}
              onPress={() => setSearchMenuVisible(true)}
              style={styles.searchField}
            >
              <Text maxFontSizeMultiplier={1.3} style={styles.searchFieldText}>{t(SEARCH_FIELD_LABELS[searchField])}</Text>
              <Icon source="menu-down" size={20} color={HB_COLORS.textSecondary} />
            </Pressable>
          )}
        >
          {(["invoiceNo", "productKeyword"] as const).map((field) => (
            <Menu.Item
              key={field}
              title={t(SEARCH_FIELD_LABELS[field])}
              trailingIcon={field === searchField ? "check" : undefined}
              onPress={() => changeSearchField(field)}
            />
          ))}
        </Menu>
        <View style={styles.searchDivider} />
        <TextInput
          value={searchText}
          onChangeText={(value) => setDraftFilters((current) => ({ ...current, [searchField]: value }))}
          onSubmitEditing={() => applyFilterPatch(getInvoiceSearchFilters(searchField, searchText))}
          placeholder={t(searchField === "invoiceNo" ? "list.invoiceNoPlaceholder" : "list.productPlaceholder")}
          placeholderTextColor={HB_COLORS.textSecondary}
          accessibilityLabel={t(searchField === "invoiceNo" ? "list.invoiceNoPlaceholder" : "list.productPlaceholder")}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          maxFontSizeMultiplier={1.3}
          style={styles.searchInput}
        />
        {/* 已生效的搜索显示 ×（一键清除），还没提交的显示放大镜。 */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(searchApplied ? "list.clearSearch" : "common:actions.search")}
          onPress={() => applyFilterPatch(getInvoiceSearchFilters(searchField, searchApplied ? "" : searchText))}
          style={styles.searchAction}
        >
          <Icon source={searchApplied ? "close-circle" : "magnify"} size={21} color={HB_COLORS.textSecondary} />
        </Pressable>
      </View>

      <View style={styles.filterRow}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.flex} contentContainerStyle={styles.pills}>
          <InvoiceFilterPill
            label={storeLabel}
            active={Boolean(filters.storeCode)}
            locked={Boolean(deviceBoundStoreCode)}
            clearLabel={t("list.clearFilter", { name: storeLabel })}
            onPress={() => setOpenSheet("store")}
            onClear={() => applyFilterPatch({ storeCode: undefined })}
          />
          <InvoiceFilterPill
            label={supplierLabel}
            active={Boolean(filters.supplierCode)}
            clearLabel={t("list.clearFilter", { name: supplierLabel })}
            onPress={openSupplierSheet}
            onClear={() => applyFilterPatch({ supplierCode: undefined })}
          />
          <InvoiceFilterPill
            wide
            label={dateLabel}
            active={!isDefaultInvoiceDate(filters)}
            clearLabel={t("list.clearFilter", { name: dateLabel })}
            onPress={() => setOpenSheet("options")}
            onClear={() => applyFilterPatch(buildDefaultInvoiceDateFilters())}
          />
        </ScrollView>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("filters.moreFilters")}
          accessibilityState={{ selected: optionsActive }}
          onPress={() => setOpenSheet("options")}
          style={styles.moreFilters}
        >
          <Icon source="tune-variant" size={22} color={optionsActive ? HB_COLORS.brand : HB_COLORS.textSecondary} />
          {optionsActive ? <View style={styles.moreFiltersDot} /> : null}
        </Pressable>
      </View>

      <View style={styles.tabBar}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>
          {TODO_TABS.map(({ tab, labelKey }) => {
            const selected = getInvoiceTodoTab(filters) === tab;
            return (
              <Pressable
                key={tab}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                hitSlop={{ left: 8, right: 8 }}
                onPress={() => applyFilterPatch(getInvoiceTodoTabFilters(tab))}
                style={[styles.tab, selected && styles.tabSelected]}
              >
                <Text style={[styles.tabText, selected && styles.tabTextSelected]}>{t(labelKey)}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {filtered ? (
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>{loading || loadFailed ? " " : t("list.filteredCount", { total: total.toLocaleString("en-AU") })}</Text>
          <Pressable accessibilityRole="button" hitSlop={10} onPress={clearFilters}>
            <Text style={styles.clearAll}>{t("list.clearAll")}</Text>
          </Pressable>
        </View>
      ) : null}

      <SectionList
        style={styles.list}
        sections={loading ? [] : sections}
        keyExtractor={(invoice) => invoice.invoiceGuid}
        stickySectionHeadersEnabled
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void loadInvoices(true)} />}
        renderSectionHeader={renderSectionHeader}
        renderItem={({ item, section }) => (
          <InvoiceListRow
            invoice={item}
            dateBy={sort.colId === "OrderDate" ? "orderDate" : "createdAt"}
            timeOnly={section.kind === "today" || section.kind === "yesterday"}
            onPress={() => openDetails(item)}
          />
        )}
        ListEmptyComponent={loading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator />
            <Text variant="bodyMedium">{t("common:loading")}</Text>
          </View>
        ) : (
          <EmptyState
            title={t(loadFailed ? "messages.loadFailed" : "messages.empty")}
            primaryAction={{ label: t("common:actions.refresh"), icon: "refresh", onPress: () => void loadInvoices() }}
          />
        )}
        ListFooterComponent={!loading && listPageCount > 1 ? (
          <View style={styles.footer}>
            <PaginationBar
              compact
              page={page}
              pageCount={listPageCount}
              total={total}
              pageSize={pageSize}
              pageSizeOptions={LIST_PAGE_SIZES}
              onPageChange={setPage}
              onPageSizeChange={(value) => {
                setPageSize(value as InvoiceListPageSize);
                setPage(1);
              }}
            />
          </View>
        ) : undefined}
      />

      {selectedInvoice ? (
        <InvoiceDetailView
          key={selectedInvoice.invoiceGuid}
          invoice={selectedInvoice}
          initialView={detailInitialView}
          canEditHeader={canEditHeader}
          canEditRows={canEditRows}
          stores={stores}
          onClose={closeDetails}
          onInvoiceUpdated={handleInvoiceUpdated}
          onOpenProduct={openProduct}
          onCopy={handleCopyDetailValue}
          onDataChanged={handleDetailDataChanged}
        />
      ) : null}

      {openSheet === "store" ? (
        <InvoiceStoreSheet
          stores={stores}
          selectedStoreCode={filters.storeCode}
          onSelect={(storeCode) => {
            applyFilterPatch({ storeCode });
            setOpenSheet(null);
          }}
          onDismiss={() => setOpenSheet(null)}
        />
      ) : null}
      {openSheet === "supplier" ? (
        <InvoiceSupplierSheet
          suppliers={suppliers}
          loading={suppliersLoading}
          selectedSupplierCode={filters.supplierCode}
          onRetry={() => void loadSuppliers()}
          onSelect={selectSupplier}
          onDismiss={() => setOpenSheet(null)}
        />
      ) : null}
      {openSheet === "options" ? (
        <InvoiceListFiltersSheet
          value={{
            dateField,
            dateFrom: filters.dateFrom,
            dateTo: filters.dateTo,
            inboundStatus: filters.inboundStatus,
            productChecked: filters.productChecked,
            sort,
            pageSize,
          }}
          onApply={applyListOptions}
          onDismiss={() => setOpenSheet(null)}
        />
      ) : null}

      <Snackbar visible={Boolean(snackbar)} onDismiss={() => setSnackbar("")} duration={3500}>
        {snackbar}
      </Snackbar>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: HB_COLORS.white },
  flex: { flex: 1 },
  title: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10, fontSize: 23, lineHeight: 30, fontWeight: "700", color: HB_COLORS.textPrimary },
  search: { flexDirection: "row", alignItems: "center", minHeight: 44, marginHorizontal: 16, borderRadius: 10, backgroundColor: HB_COLORS.surfaceMuted },
  searchField: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 2, paddingLeft: 14, paddingRight: 8 },
  searchFieldText: { fontSize: 15, fontWeight: "600", color: HB_COLORS.textPrimary },
  searchDivider: { width: 1, height: 24, backgroundColor: HB_COLORS.outline },
  searchInput: { flex: 1, minWidth: 0, minHeight: 44, paddingHorizontal: 12, paddingVertical: 0, fontSize: 15, color: HB_COLORS.textPrimary },
  searchAction: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  filterRow: { flexDirection: "row", alignItems: "center" },
  pills: { gap: 8, paddingLeft: 16, paddingRight: 12, paddingVertical: 10 },
  moreFilters: { width: 52, height: 44, alignItems: "center", justifyContent: "center", borderLeftWidth: 1, borderLeftColor: HB_COLORS.outlineMuted },
  moreFiltersDot: { position: "absolute", top: 9, right: 12, width: 8, height: 8, borderRadius: 4, backgroundColor: HB_COLORS.brand, borderWidth: 1, borderColor: HB_COLORS.white },
  tabBar: { borderBottomWidth: 1, borderBottomColor: HB_COLORS.outlineMuted },
  tabs: { gap: 26, paddingHorizontal: 16 },
  tab: { minHeight: 44, justifyContent: "center", borderBottomWidth: 2.5, borderBottomColor: "transparent" },
  tabSelected: { borderBottomColor: HB_COLORS.brand },
  tabText: { fontSize: 15, color: HB_COLORS.textSecondary },
  tabTextSelected: { color: HB_COLORS.action, fontWeight: "600" },
  list: { flex: 1, backgroundColor: HB_COLORS.background },
  sectionHeader: { minHeight: 34, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 16, paddingVertical: 6, backgroundColor: HB_COLORS.background },
  sectionTitle: { fontSize: 13, fontWeight: "600", color: HB_COLORS.textPrimary },
  sectionSecondary: { fontSize: 13, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  clearAll: { fontSize: 13, fontWeight: "600", color: HB_COLORS.action },
  loadingBox: { alignItems: "center", gap: 10, paddingVertical: 32 },
  footer: { padding: 16 },
});
