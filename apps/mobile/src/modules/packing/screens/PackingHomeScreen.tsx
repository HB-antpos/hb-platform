import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, TextInput, View } from "react-native";
import { ActivityIndicator, Button, Snackbar, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, useIsFocused } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { EmptyState } from "@/components/ui/EmptyState";
import { PickCameraSheet } from "@/modules/warehouse-picking/components/PickCameraSheet";
import { PickHeader } from "@/modules/warehouse-picking/components/PickHeader";
import { usePrinterStore } from "@/modules/printer/state";
import { useHidBarcodeScanner } from "@/modules/scanner/use-hid-barcode-scanner";
import { playScanFeedbackSound, preloadScanFeedbackSounds } from "@/modules/scanner/scan-sound";
import { useAuthStore } from "@/store/auth-store";
import { clauseSeparator } from "@/shared/i18n/punctuation";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import {
  activateCarton,
  createCarton,
  createPallet,
  fetchCarton,
  fetchCartons,
  fetchIncoming,
  fetchPallets,
  locateProduct,
  lookupForReceive,
  reportLabelsPrinted,
  resolvePackCode,
  updatePalletHeader,
  voidBlankCartons,
} from "../api";
import { readPackingError } from "../api-normalization";
import {
  runLabelQueue,
  selectedCartons,
  splitSelection,
  summarizeVoidResult,
  toggleSelectAll,
  toggleSelected,
} from "../batch-logic";
import { locateKey } from "../locate-key";
import { packingErrorMessage, printErrorDetail } from "../packing-errors";
import {
  CARTON_PAGE_SIZE,
  MAX_CARTON_TAKE,
  canLoadMoreCartons,
  cartonDisplayState,
  cartonPlace,
  destinationLabel,
  formatLocalTime,
  isUnusedBlank,
  looksLikePackCode,
  newUnitDestinationForm,
  normalizeRemark,
  palletDisplayState,
  productCodesText,
  sameCode,
  toDestinationRequest,
  type CartonDisplayState,
  type PalletDisplayState,
} from "../packing-logic";
import { usePackPreferences } from "../pack-preferences";
import { printCartonLabel } from "../pack-print";
import { usePackRoutes, usePackSide } from "../use-pack-side";
import { usePackScope } from "../use-pack-scope";
import {
  WAREHOUSE_OWNER_CODE,
  type CartonFilter,
  type DestinationFormValue,
  type PackCartonSummary,
  type PackIncomingItem,
  type PackPalletSummary,
  type PackProductCandidate,
  type PalletFilter,
} from "../types";
import { CartonGallerySheet } from "../components/CartonGallerySheet";
import { DestinationSheet } from "../components/DestinationSheet";
import { OwnerBar } from "../components/OwnerBar";
import { ProductPickSheet } from "../components/ProductPickList";
import { PackThumb } from "../components/ProductViews";
import { UnitMeta } from "../components/UnitMeta";
import { destinationText } from "../components/destination-text";
import { Chip, ChipRow, MONO_FONT, PACK_COLORS, ScanBar, Segmented, Tag, UnitRow, packStyles, type Tone } from "../components/pack-ui";

type HomeTab = "cartons" | "pallets" | "incoming";

/**
 * 打包首页（分店 / 总仓共用）：当前地点与切换、扫箱标 / 托盘标直接打开、扫商品条码或输货号查它在哪些箱和托盘、
 * 三个入口（新建箱、组托盘、查位置）、
 * 签收到货入口，以及 箱 / 托盘 / 待签收 三个列表。打包接口只接受登录账号（要记操作人），纯设备会话和审核模式不提供。
 */
export function PackingHomeScreen() {
  const { t, language } = useAppTranslation("packing");
  const router = useRouter();
  // 跳转留在当前入口（仓库打包 / 分店打包）的路由栈里。
  const routes = usePackRoutes();
  // 两个入口共用这个首页：标题跟着入口走（仓库打包 / 分店打包）。
  const homeTitle = t(usePackSide() === "warehouse" ? "home.titleWarehouse" : "home.title");
  const queryClient = useQueryClient();
  const focused = useIsFocused();
  const user = useAuthStore((state) => state.user);
  const sessionKind = useAuthStore((state) => state.sessionKind);
  const review = useAuthStore((state) => state.iosReviewOfflineGuardActive);
  const printerStatus = usePrinterStore((state) => state.status);
  const smallLabel = usePackPreferences((state) => state.smallLabel);
  const [tab, setTab] = useState<HomeTab>("cartons");
  const [cartonFilter, setCartonFilter] = useState<CartonFilter>("all");
  const [palletFilter, setPalletFilter] = useState<PalletFilter>("all");
  const [mine, setMine] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [debouncedKeyword, setDebouncedKeyword] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [cameraVisible, setCameraVisible] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [creating, setCreating] = useState<"carton" | "pallet" | null>(null);
  const [saving, setSaving] = useState(false);
  const [sheetError, setSheetError] = useState("");
  const [snackbar, setSnackbar] = useState("");
  // 多选（长按进入）：补打标签、作废空箱标。
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [printProgress, setPrintProgress] = useState<{ done: number; total: number } | null>(null);
  const [voiding, setVoiding] = useState(false);
  // 点了一箱多款的图：看这只箱全部商品的图片。
  const [gallery, setGallery] = useState<PackCartonSummary | null>(null);
  // 扫到 / 输入的码对应多个商品，等人选。
  const [picking, setPicking] = useState<{ code: string; candidates: PackProductCandidate[] } | null>(null);
  // 「加载更多」加大的只数，跟着列表条件走：换了筛选、关键字或地点，条件对不上就回到一页。
  const [moreCartons, setMoreCartons] = useState<{ key: string; take: number } | null>(null);
  const resolvingRef = useRef(false);

  const allowed = !(review || sessionKind === "iosReview") && Boolean(user?.userGUID || user?.userGuid);
  const scope = usePackScope(allowed);
  const owner = scope.owner;
  const ownerCode = owner?.code ?? "";
  const ready = allowed && Boolean(owner);

  useEffect(() => {
    preloadScanFeedbackSounds();
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedKeyword(keyword.trim()), 300);
    return () => clearTimeout(timer);
  }, [keyword]);

  const cartonsKey = ["packing", "cartons", ownerCode, cartonFilter, mine, debouncedKeyword] as const;
  const cartonsKeyText = cartonsKey.join("|");
  const take = moreCartons?.key === cartonsKeyText ? moreCartons.take : CARTON_PAGE_SIZE;
  const cartonsQuery = useQuery({
    queryKey: [...cartonsKey, take],
    queryFn: ({ signal }) => fetchCartons(ownerCode, cartonFilter, debouncedKeyword, mine, signal, take),
    enabled: focused && ready,
    staleTime: 10_000,
    // 只是多取几只时先留着已显示的，免得列表清空、滚动位置跳回顶上；换了条件不能留，会看到别的条件的箱。
    placeholderData: (previous, previousQuery) =>
      previousQuery && previousQuery.queryKey.slice(0, cartonsKey.length).join("|") === cartonsKeyText ? previous : undefined,
    // 多人同时打包 / 对方发货：列表在前台时定期刷新。
    refetchInterval: focused && ready ? 30_000 : false,
  });
  const palletsQuery = useQuery({
    queryKey: ["packing", "pallets", ownerCode, palletFilter, debouncedKeyword],
    queryFn: ({ signal }) => fetchPallets(ownerCode, palletFilter, debouncedKeyword, signal),
    enabled: focused && ready,
    staleTime: 10_000,
    refetchInterval: focused && ready ? 30_000 : false,
  });
  const incomingQuery = useQuery({
    queryKey: ["packing", "incoming", ownerCode],
    queryFn: ({ signal }) => fetchIncoming(ownerCode, signal),
    enabled: focused && ready,
    staleTime: 10_000,
    refetchInterval: focused && ready ? 30_000 : false,
  });

  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/(shell)/workbench"));

  /**
   * 按商品查：找到一个就进商品位置页，一个码对应多个商品先让人选。返回 false 表示也不是商品，由调用方提示。
   * 查到的结果放进位置页的缓存，进去不用再等一次。
   */
  const openProduct = useCallback(
    async (code: string): Promise<boolean> => {
      if (!ownerCode) return false;
      try {
        const located = await locateProduct(ownerCode, code, false);
        setKeyword("");
        playScanFeedbackSound("found");
        if (located.candidates.length > 1) {
          setPicking({ code, candidates: located.candidates });
          return true;
        }
        queryClient.setQueryData(locateKey(ownerCode, code, null, false), located);
        router.push(routes.locateCode(code));
        return true;
      } catch (error) {
        if (readPackingError(error).code === "CODE_NOT_FOUND") return false;
        playScanFeedbackSound("error");
        setSnackbar(packingErrorMessage(error, t, language));
        return true;
      }
    },
    [language, ownerCode, queryClient, router, routes, t],
  );

  const handleScan = useCallback(
    async (raw: string) => {
      const code = raw.trim();
      if (!code || resolvingRef.current) return;
      resolvingRef.current = true;
      setResolving(true);
      try {
        const resolved = await resolvePackCode(code);
        // 发给本店、还在路上的托盘 / 箱（含托盘上的箱，托盘标签丢了的场景）直接进签收页；其余打开详情。
        const lookup = await lookupForReceive(code).catch(() => null);
        setKeyword("");
        if (lookup?.canReceive) {
          playScanFeedbackSound("found");
          router.push(routes.receive(code));
          return;
        }
        if (resolved.kind === "carton") {
          // 扫到还没启用的空箱标：先启用，再进入装箱页（顶部提示「已启用」）。
          const detail =
            lookup?.carton && lookup.carton.cartonGuid.toLowerCase() === resolved.guid.toLowerCase()
              ? lookup.carton
              : await fetchCarton(resolved.guid).catch(() => null);
          if (detail && isUnusedBlank(detail)) {
            try {
              await activateCarton(resolved.guid);
              playScanFeedbackSound("found");
              void queryClient.invalidateQueries({ queryKey: ["packing", "cartons"] });
              router.push(routes.carton(resolved.guid, { activated: true }));
              return;
            } catch (error) {
              // 已经被别人封箱 / 启用不了：照常打开这只箱，由箱页给出状态；其他错误提示后留在首页。
              if (readPackingError(error).code !== "CARTON_NOT_PACKING") {
                playScanFeedbackSound("error");
                setSnackbar(packingErrorMessage(error, t, language));
                return;
              }
            }
          }
        }
        playScanFeedbackSound("found");
        router.push(resolved.kind === "carton" ? routes.carton(resolved.guid) : routes.pallet(resolved.guid));
      } catch (error) {
        // 404：不是箱号也不是托盘号，按商品条码 / 箱码 / 货号查它在哪；长得像箱号的不用再查商品。
        if (readPackingError(error).code === "CODE_NOT_FOUND" && !looksLikePackCode(code) && (await openProduct(code))) return;
        playScanFeedbackSound("not_found");
        setSnackbar(
          readPackingError(error).code === "CODE_NOT_FOUND"
            ? t("home.unknownCode", { code })
            : packingErrorMessage(error, t, language),
        );
      } finally {
        resolvingRef.current = false;
        setResolving(false);
      }
    },
    [language, openProduct, queryClient, router, routes, t],
  );

  const hid = useHidBarcodeScanner({
    enabled: focused && ready && !inputFocused && !cameraVisible && !creating && !selectMode && !gallery && !picking,
    // 请求在途只暂停交付、不拆原生按键监听：拆掉后连扫的下一枪会丢前几位，残码被当成新条码。
    paused: resolving,
    onScan: handleScan,
  });

  const confirmCreate = async (value: DestinationFormValue) => {
    if (!creating || saving || !owner) return;
    setSaving(true);
    setSheetError("");
    try {
      if (creating === "carton") {
        const carton = await createCarton({
          ownerCode: owner.code,
          ...toDestinationRequest(value),
          remark: normalizeRemark(value.remark),
        });
        setCreating(null);
        router.push(routes.carton(carton.cartonGuid));
      } else {
        const remark = normalizeRemark(value.remark);
        const pallet = await createPallet({ ownerCode: owner.code, ...toDestinationRequest(value), remark });
        setCreating(null);
        router.push(routes.pallet(pallet.palletGuid));
        const consignmentNo = value.consignmentNo.trim();
        if (consignmentNo) {
          // 新建接口没有运单号字段：托盘建好后再补写表头（整体覆盖，备注要一起带上）；失败不影响已建好的托盘，只提示去托盘页补填。
          try {
            await updatePalletHeader(pallet.palletGuid, {
              ...toDestinationRequest(value),
              consignmentNo,
              weightKg: null,
              remark,
            });
          } catch {
            setSnackbar(t("home.palletHeaderNotSaved"));
          }
        }
      }
    } catch (error) {
      setSheetError(packingErrorMessage(error, t, language));
    } finally {
      setSaving(false);
    }
  };

  // ---- 多选：补打标签 / 作废空箱标 ----
  const listItems = cartonsQuery.data?.items;
  const chosen = selectedCartons(listItems ?? [], selected);
  const operatorName = user?.fullName?.trim() || user?.username || null;
  const exitSelect = () => {
    setSelectMode(false);
    setSelected(new Set());
  };
  const startSelect = (carton: PackCartonSummary) => {
    if (printProgress || voiding) return;
    setSelectMode(true);
    setSelected((current) => new Set(current).add(carton.cartonGuid));
  };
  const refreshCartonLists = () => void queryClient.invalidateQueries({ queryKey: ["packing", "cartons"] });

  /** 对选中的箱逐张打印（空箱标用空箱标样式，其余用内容标），每成功一张就上报并从选中里去掉。 */
  const printSelected = async () => {
    if (chosen.length === 0 || printProgress || printerStatus !== "connected") return;
    setPrintProgress({ done: 0, total: chosen.length });
    let done = 0;
    const result = await runLabelQueue(chosen, {
      print: (carton) => printCartonLabel(carton, 1, smallLabel, operatorName),
      report: (guids) => reportLabelsPrinted(guids),
      onPrinted: (carton) => {
        done += 1;
        setPrintProgress({ done, total: chosen.length });
        // 打好的从选中里去掉：失败后再点打印只补剩下的。
        setSelected((current) => {
          const next = new Set(current);
          next.delete(carton.cartonGuid);
          return next;
        });
      },
    });
    setPrintProgress(null);
    refreshCartonLists();
    const parts: string[] = [];
    if (result.failed) {
      parts.push(
        t("select.printStopped", {
          done: result.printed.length,
          left: chosen.length - result.printed.length,
          detail: printErrorDetail(result.failed.error),
        }),
      );
    } else {
      parts.push(t("select.printDone", { count: result.printed.length }));
    }
    if (result.unreported.length > 0) parts.push(t("select.unreported", { count: result.unreported.length }));
    setSnackbar(parts.join(clauseSeparator(language)));
    if (!result.failed && result.unreported.length === 0) exitSelect();
  };

  const confirmVoid = () => {
    if (voiding || printProgress) return;
    const { blanks } = splitSelection(chosen);
    if (blanks.length === 0) {
      setSnackbar(t("select.voidNone"));
      return;
    }
    Alert.alert(t("select.voidTitle", { count: blanks.length }), t("select.voidBody"), [
      { text: t("actions.cancel"), style: "cancel" },
      { text: t("select.void"), style: "destructive", onPress: () => void voidSelected(chosen.length, blanks) },
    ]);
  };
  const voidSelected = async (selectedCount: number, blanks: PackCartonSummary[]) => {
    setVoiding(true);
    try {
      const result = await voidBlankCartons(blanks.map((carton) => carton.cartonGuid));
      const summary = summarizeVoidResult(selectedCount, blanks.length, result);
      const parts = [t("select.voided", { count: summary.voided })];
      if (summary.notBlank > 0) parts.push(t("select.voidSkippedNotBlank", { count: summary.notBlank }));
      if (summary.otherSkipped > 0) parts.push(t("select.voidSkippedOther", { count: summary.otherSkipped }));
      setSnackbar(parts.join(clauseSeparator(language)));
      refreshCartonLists();
      exitSelect();
    } catch (error) {
      setSnackbar(t("select.voidFailed", { detail: packingErrorMessage(error, t, language) }));
    } finally {
      setVoiding(false);
    }
  };

  if (!allowed || (!scope.isLoading && !owner)) {
    const message = review || sessionKind === "iosReview"
      ? t("messages.reviewUnavailable")
      : !allowed
        ? t("messages.accountRequired")
        : scope.error
          ? packingErrorMessage(scope.error, t, language)
          : t("messages.noOwner");
    return (
      <SafeAreaView edges={["top", "bottom", "left", "right"]} style={styles.message}>
        <Text accessibilityLiveRegion="polite" style={styles.messageText}>
          {message}
        </Text>
        {scope.error ? <Button onPress={scope.refetch}>{t("actions.retry")}</Button> : null}
        <Button onPress={goBack}>{t("actions.back")}</Button>
      </SafeAreaView>
    );
  }

  if (!owner) {
    return (
      <SafeAreaView edges={["top", "bottom", "left", "right"]} style={packStyles.screen}>
        <PickHeader showBleScanner title={homeTitle} onBack={goBack} backLabel={t("actions.back")} />
        <ActivityIndicator style={packStyles.loading} />
      </SafeAreaView>
    );
  }

  const cartonCounts = cartonsQuery.data;
  const palletCounts = palletsQuery.data;
  const incoming = incomingQuery.data?.pending ?? [];
  const incomingCount = incomingQuery.data ? incoming.length : cartonCounts?.incomingCount ?? 0;
  const printerConnected = printerStatus === "connected";
  const activeQuery = tab === "cartons" ? cartonsQuery : tab === "pallets" ? palletsQuery : incomingQuery;
  const isWarehouse = owner.isWarehouse || sameCode(owner.code, WAREHOUSE_OWNER_CODE);
  const blankSupported = cartonCounts?.blankCount != null;
  const blankCount = cartonCounts?.blankCount ?? 0;
  const shownCartons = cartonCounts?.items.length ?? 0;
  const totalCartons = cartonCounts?.totalCount ?? null;

  const header = (
    <View style={styles.headerBlock}>
      <ScanBar
        value={keyword}
        onChangeText={setKeyword}
        onSubmit={(value) => void handleScan(value)}
        placeholder={t("home.scanPlaceholder")}
        inputLabel={t("home.scanPlaceholder")}
        cameraLabel={t("actions.openCamera")}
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
      <View style={styles.stats}>
        <Stat label={t("home.statPacking")} value={cartonCounts?.packingCount} />
        <Stat label={isWarehouse ? t("home.statStoredWarehouse") : t("home.statStored")} value={cartonCounts?.storedCount} unit={t("home.unitCarton")} />
        <Stat label={t("home.statIncoming")} value={incomingCount} highlight onPress={() => router.push(routes.receive())} />
      </View>
      <View style={packStyles.buttons}>
        <Button
          mode="contained"
          compact
          icon="package-variant-closed"
          onPress={() => {
            setSheetError("");
            setCreating("carton");
          }}
          style={[packStyles.button, styles.entryFill]}
          contentStyle={packStyles.buttonContent}
        >
          {t("home.newCarton")}
        </Button>
        <Button
          mode="contained-tonal"
          compact
          icon="layers-triple-outline"
          onPress={() => {
            setSheetError("");
            setCreating("pallet");
          }}
          style={[packStyles.button, styles.entryFill]}
          contentStyle={packStyles.buttonContent}
        >
          {t("home.newPallet")}
        </Button>
        <Button
          mode="outlined"
          compact
          icon="map-marker-question-outline"
          onPress={() => router.push(routes.locate)}
          style={[packStyles.button, styles.entryFill]}
          contentStyle={packStyles.buttonContent}
        >
          {t("home.locate")}
        </Button>
      </View>
      <View style={styles.entryRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("home.receive")}
          onPress={() => router.push(routes.receive())}
          style={styles.receiveRow}
        >
          <MaterialCommunityIcons name="package-down" size={20} color={PACK_COLORS.action} />
          <View style={styles.entryTextWrap}>
            <Text numberOfLines={1} style={styles.receiveText}>
              {t("home.receive")}
            </Text>
            {incomingCount > 0 ? (
              <Text numberOfLines={1} style={styles.entryHint}>
                {t("home.incomingBadge", { count: incomingCount })}
              </Text>
            ) : null}
          </View>
          <MaterialCommunityIcons name="chevron-right" size={20} color={PACK_COLORS.action} />
        </Pressable>
        {blankSupported ? (
          // 批量箱标入口：后端没有 blankCount（旧版本）时整个隐藏。
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("home.batch")}
            onPress={() => router.push(routes.batchList)}
            style={[styles.receiveRow, styles.batchRow]}
          >
            <MaterialCommunityIcons name="tag-multiple-outline" size={20} color={PACK_COLORS.action} />
            <View style={styles.entryTextWrap}>
              <Text numberOfLines={1} style={styles.receiveText}>
                {t("home.batch")}
              </Text>
              <Text numberOfLines={1} style={styles.entryHint}>
                {blankCount > 0 ? t("home.batchHint", { count: blankCount }) : t("home.batchHintEmpty")}
              </Text>
            </View>
          </Pressable>
        ) : null}
      </View>
      <Segmented
        label={t("home.tabLabel")}
        value={tab}
        onChange={(next) => {
          exitSelect();
          setTab(next);
        }}
        options={[
          { key: "cartons", label: t("home.tabCartons", { count: (cartonCounts?.packingCount ?? 0) + (cartonCounts?.storedCount ?? 0) + (cartonCounts?.outgoingCount ?? 0) }) },
          { key: "pallets", label: t("home.tabPallets", { count: (palletCounts?.buildingCount ?? 0) + (palletCounts?.storedCount ?? 0) }) },
          { key: "incoming", label: t("home.tabIncoming", { count: incomingCount }) },
        ]}
      />
      {tab === "cartons" ? (
        <View style={styles.filterRow}>
          <ChipRow
            label={t("home.filterLabel")}
            value={cartonFilter}
            onChange={setCartonFilter}
            options={[
              { key: "all", label: t("home.filterAll") },
              { key: "packing", label: t("home.filterPacking", { count: cartonCounts?.packingCount ?? 0 }) },
              ...(blankSupported ? [{ key: "blank" as const, label: t("home.filterBlank", { count: blankCount }) }] : []),
              { key: "stored", label: t("home.filterStored", { count: cartonCounts?.storedCount ?? 0 }) },
              { key: "outgoing", label: t("home.filterOutgoing", { count: cartonCounts?.outgoingCount ?? 0 }) },
            ]}
          />
          <Chip label={t("home.filterMine")} selected={mine} onPress={() => setMine((current) => !current)} />
        </View>
      ) : null}
      {tab === "pallets" ? (
        <ChipRow
          label={t("home.filterLabel")}
          value={palletFilter}
          onChange={setPalletFilter}
          options={[
            { key: "all", label: t("home.filterAll") },
            { key: "building", label: t("home.filterBuilding", { count: palletCounts?.buildingCount ?? 0 }) },
            { key: "stored", label: t("home.filterStored", { count: palletCounts?.storedCount ?? 0 }) },
            { key: "outgoing", label: t("home.filterPalletOutgoing") },
          ]}
        />
      ) : null}
    </View>
  );

  const empty = activeQuery.isLoading ? (
    <ActivityIndicator style={packStyles.loading} />
  ) : activeQuery.isError ? (
    <EmptyState
      title={packingErrorMessage(activeQuery.error, t, language)}
      actionLabel={t("actions.retry")}
      onAction={() => void activeQuery.refetch()}
    />
  ) : (
    <EmptyState
      title={tab === "cartons" ? t("home.emptyCartons") : tab === "pallets" ? t("home.emptyPallets") : t("home.emptyIncoming")}
      description={tab === "incoming" ? t("home.emptyIncomingHint") : t("home.emptyHint")}
    />
  );

  const listProps = {
    contentContainerStyle: packStyles.body,
    keyboardShouldPersistTaps: "handled" as const,
    ListHeaderComponent: header,
    ListEmptyComponent: empty,
    refreshControl: (
      <RefreshControl
        refreshing={cartonsQuery.isRefetching || palletsQuery.isRefetching || incomingQuery.isRefetching}
        onRefresh={() => {
          void cartonsQuery.refetch();
          void palletsQuery.refetch();
          void incomingQuery.refetch();
        }}
      />
    ),
  };

  return (
    <SafeAreaView edges={["top", "bottom", "left", "right"]} style={packStyles.screen}>
      <PickHeader showBleScanner
        title={selectMode ? t("select.title", { count: chosen.length }) : homeTitle}
        onBack={selectMode ? exitSelect : goBack}
        backLabel={selectMode ? t("select.exit") : t("actions.back")}
        right={
          selectMode ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setSelected(toggleSelectAll(listItems ?? [], selected))}
              style={styles.selectAll}
            >
              <Text style={styles.selectAllText}>
                {listItems && listItems.length > 0 && listItems.every((item) => selected.has(item.cartonGuid))
                  ? t("select.clearAll")
                  : t("select.selectAll")}
              </Text>
            </Pressable>
          ) : undefined
        }
      >
        <OwnerBar
          owners={scope.owners}
          owner={owner}
          onChange={scope.setOwner}
          right={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={printerConnected ? t("home.printerConnected") : t("home.printerDisconnected")}
              onPress={() => router.push("/(shell)/settings")}
              style={styles.printerTag}
            >
              <Tag
                tone={printerConnected ? "green" : "orange"}
                icon={printerConnected ? "printer-check" : "printer-alert"}
                label={printerConnected ? t("home.printerConnected") : t("home.printerDisconnected")}
              />
            </Pressable>
          }
        />
      </PickHeader>
      {tab === "cartons" ? (
        <FlatList
          {...listProps}
          data={cartonsQuery.data?.items ?? []}
          keyExtractor={(item) => item.cartonGuid}
          extraData={selectMode ? selected : null}
          ListFooterComponent={
            // 旧后端不返回总数（null）时不显示这一段，和原来一样最多看到一页。
            totalCartons != null && totalCartons > shownCartons && shownCartons > 0 ? (
              <View style={styles.more}>
                <Text style={[packStyles.muted, styles.moreText]}>
                  {t("home.shownCount", { shown: shownCartons, total: totalCartons })}
                </Text>
                {canLoadMoreCartons(cartonCounts, take) ? (
                  <Button
                    mode="outlined"
                    icon="chevron-down"
                    loading={cartonsQuery.isPlaceholderData}
                    disabled={cartonsQuery.isPlaceholderData}
                    onPress={() => setMoreCartons({ key: cartonsKeyText, take: Math.min(MAX_CARTON_TAKE, take + CARTON_PAGE_SIZE) })}
                    style={[packStyles.button, styles.moreButton]}
                    contentStyle={packStyles.buttonContent}
                  >
                    {t("home.loadMore")}
                  </Button>
                ) : cartonsQuery.isPlaceholderData ? null : (
                  <Text style={[packStyles.muted, styles.moreText]}>{t("home.loadMoreLimit")}</Text>
                )}
              </View>
            ) : undefined
          }
          renderItem={({ item }) => (
            <CartonCard
              carton={item}
              ownerCode={owner.code}
              isWarehouse={isWarehouse}
              selecting={selectMode}
              selected={selected.has(item.cartonGuid)}
              onPress={() =>
                selectMode ? setSelected((current) => toggleSelected(current, item.cartonGuid)) : router.push(routes.carton(item.cartonGuid))
              }
              onLongPress={() => startSelect(item)}
              onOpenGallery={() => setGallery(item)}
            />
          )}
        />
      ) : tab === "pallets" ? (
        <FlatList
          {...listProps}
          data={palletsQuery.data?.items ?? []}
          keyExtractor={(item) => item.palletGuid}
          renderItem={({ item }) => (
            <PalletCard pallet={item} ownerCode={owner.code} isWarehouse={isWarehouse} onPress={() => router.push(routes.pallet(item.palletGuid))} />
          )}
        />
      ) : (
        <FlatList
          {...listProps}
          data={incoming}
          keyExtractor={(item) => `${item.kind}:${item.guid}`}
          renderItem={({ item }) => <IncomingCard item={item} onPress={() => router.push(routes.receive(item.no))} />}
        />
      )}

      {selectMode ? (
        <View style={packStyles.bar}>
          {printerConnected ? null : <Text style={packStyles.muted}>{t("select.printerOffline")}</Text>}
          <View style={packStyles.buttons}>
            <Button
              mode="outlined"
              textColor={PACK_COLORS.danger}
              disabled={chosen.length === 0 || voiding || Boolean(printProgress)}
              loading={voiding}
              onPress={confirmVoid}
              style={[packStyles.button, packStyles.flexSmall, styles.voidButton]}
              contentStyle={packStyles.buttonContent}
            >
              {t("select.void")}
            </Button>
            <Button
              mode="contained"
              icon="printer"
              disabled={chosen.length === 0 || !printerConnected || voiding || Boolean(printProgress)}
              loading={Boolean(printProgress)}
              onPress={() => void printSelected()}
              style={[packStyles.button, packStyles.flex]}
              contentStyle={packStyles.buttonContent}
            >
              {printProgress
                ? t("select.printing", { done: printProgress.done, total: printProgress.total })
                : t("select.print", { count: chosen.length })}
            </Button>
          </View>
        </View>
      ) : null}

      <DestinationSheet
        visible={creating !== null}
        kind={creating === "pallet" ? "pallet" : "carton"}
        withRemark
        ownerCode={owner.code}
        title={creating === "pallet" ? t("home.newPalletTitle") : t("home.newCartonTitle")}
        confirmLabel={creating === "pallet" ? t("home.startPallet") : t("home.startCarton")}
        subtitle={isWarehouse ? undefined : t("destination.defaultLocalHint")}
        initial={newUnitDestinationForm(isWarehouse)}
        saving={saving}
        errorMessage={sheetError}
        onDismiss={() => setCreating(null)}
        onConfirm={(value) => void confirmCreate(value)}
      />
      <PickCameraSheet
        visible={cameraVisible}
        title={t("home.cameraTitle")}
        onDismiss={() => setCameraVisible(false)}
        onBarcode={(barcode) => void handleScan(barcode)}
      />
      <CartonGallerySheet carton={gallery} onDismiss={() => setGallery(null)} />
      <ProductPickSheet
        code={picking?.code ?? ""}
        candidates={picking?.candidates ?? []}
        onDismiss={() => setPicking(null)}
        onSelect={(product) => {
          const code = picking?.code ?? "";
          setPicking(null);
          router.push(routes.locateCode(code, product.productCode));
        }}
      />
      <Snackbar visible={Boolean(snackbar)} onDismiss={() => setSnackbar("")} duration={3000}>
        {snackbar}
      </Snackbar>
      {hid.textInputProps ? (
        <TextInput {...hid.textInputProps} style={packStyles.hiddenInput} accessible={false} importantForAccessibility="no-hide-descendants" />
      ) : null}
    </SafeAreaView>
  );
}

function Stat({
  label,
  value,
  unit,
  highlight = false,
  onPress,
}: {
  label: string;
  value: number | undefined;
  unit?: string;
  highlight?: boolean;
  onPress?: () => void;
}) {
  const body = (
    <View style={[packStyles.card, styles.stat, highlight ? styles.statHighlight : null]}>
      <Text numberOfLines={1} style={[packStyles.muted, highlight ? styles.statLabelHighlight : null]}>
        {label}
      </Text>
      <Text style={[styles.statValue, highlight ? styles.statLabelHighlight : null]}>
        {value ?? "—"}
        {unit ? <Text style={styles.statUnit}>{` ${unit}`}</Text> : null}
      </Text>
    </View>
  );
  return onPress ? (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label} ${value ?? 0}`} onPress={onPress} style={styles.statWrap}>
      {body}
    </Pressable>
  ) : (
    <View style={styles.statWrap}>{body}</View>
  );
}

const CARTON_TONE: Record<CartonDisplayState, Tone> = {
  packing: "blue",
  stored: "green",
  toDispatch: "blue",
  onPallet: "gray",
  outgoing: "orange",
  received: "gray",
  voided: "gray",
};

const ICON_TONE: Record<Tone, { background: string; color: string }> = {
  blue: { background: PACK_COLORS.infoBg, color: PACK_COLORS.action },
  green: { background: PACK_COLORS.successBg, color: PACK_COLORS.success },
  gray: { background: PACK_COLORS.neutralChipBg, color: PACK_COLORS.neutralChipText },
  orange: { background: PACK_COLORS.warningBg, color: PACK_COLORS.warning },
};

/** 箱卡片：左边商品图（多款带款数，点开看图片合集），右边箱号和状态、品名、货号或在哪 / 去哪、件数。 */
function CartonCard({
  carton,
  ownerCode,
  isWarehouse,
  selecting,
  selected,
  onPress,
  onLongPress,
  onOpenGallery,
}: {
  carton: PackCartonSummary;
  ownerCode: string;
  isWarehouse: boolean;
  selecting: boolean;
  selected: boolean;
  onPress: () => void;
  onLongPress: () => void;
  onOpenGallery: () => void;
}) {
  const { t } = useAppTranslation("packing");
  const state = cartonDisplayState(carton, ownerCode);
  // 还没启用的空箱标：没有商品，副标题显示打印情况，右侧灰色「未启用」。
  const unusedBlank = isUnusedBlank(carton);
  const place = cartonPlace(carton, state);
  const where =
    place === "pallet"
      ? t("cartonList.onPallet", { palletNo: carton.palletNo ?? "" })
      : place === "location"
        ? t("cartonList.atLocation", { location: carton.locationCode ?? "" })
        : place === "receivedBy"
          ? t("cartonList.receivedBy", { name: carton.ownerName || destinationLabel(carton.destination) || "—" })
          : place === "sendTo"
            ? t("cartonList.sendTo", { target: destinationText(carton.destination, t, carton.ownerCode) })
            : place === "destination"
              ? destinationText(carton.destination, t, carton.ownerCode)
              : null;
  const label = unusedBlank
    ? t("cartonList.blankUnused")
    : state === "stored" && isWarehouse
      ? t("cartonState.storedWarehouse")
      : t(`cartonState.${state}`);
  const icon = unusedBlank
    ? "tag-outline"
    : state === "outgoing" ? "truck-delivery-outline" : state === "received" ? "truck-check-outline" : state === "onPallet" ? "layers-triple-outline" : state === "stored" ? "archive-outline" : "package-variant-closed";
  const printedAt = formatLocalTime(carton.labelPrintedAtUtc);
  // 有商品时直接显示商品；空箱标、还没装东西的箱、旧后端不带商品的列表仍用图标加一行说明。
  const cover = unusedBlank ? null : carton.coverProduct;
  const many = carton.skuCount > 1;
  const destination = destinationText(carton.destination, t, carton.ownerCode);
  const subtitle = unusedBlank
    ? carton.labelPrintCount > 0
      ? printedAt
        ? t("cartonList.blankPrinted", { count: carton.labelPrintCount, time: printedAt })
        : t("cartonList.blankPrintedNoTime", { count: carton.labelPrintCount })
      : t("cartonList.blankNotPrinted")
    : carton.pieceCount === 0
      ? t("cartonList.empty", { destination: where ?? destination })
      : `${t("counts.skuPieces", { sku: carton.skuCount, pieces: carton.pieceCount })} · ${where ?? destination}`;
  const tone: Tone = unusedBlank ? "gray" : CARTON_TONE[state];
  const coverName = cover ? cover.productName || cover.productCode : "";
  // 一箱一款写货号；一箱多款货号有好几个，只写在哪 / 去哪。
  const codeText = cover && !many ? cover.itemNumber || cover.productCode : null;
  const accessibilityLabel = selecting
    ? t("cartonList.selectCarton", { cartonNo: carton.cartonNo })
    : [carton.cartonNo, label, coverName, cover ? t("counts.pieces", { count: carton.pieceCount }) : null].filter(Boolean).join(" ");
  return (
    <View style={[packStyles.cardList, selecting && selected ? styles.cardSelected : null]}>
      <Pressable
        accessibilityRole={selecting ? "checkbox" : "button"}
        accessibilityState={selecting ? { checked: selected } : undefined}
        accessibilityLabel={accessibilityLabel}
        // 整张卡片对读屏软件是一个按钮，里面的图点不到，另给一个「看图片」的操作。
        accessibilityActions={!selecting && many ? [{ name: "gallery", label: t("gallery.open", { count: carton.skuCount }) }] : undefined}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "gallery") onOpenGallery();
        }}
        onPress={onPress}
        onLongPress={onLongPress}
        delayLongPress={350}
        style={styles.cardPress}
      >
        {selecting ? (
          <MaterialCommunityIcons
            name={selected ? "checkbox-marked" : "checkbox-blank-outline"}
            size={24}
            color={selected ? PACK_COLORS.action : PACK_COLORS.inkMuted}
          />
        ) : null}
        <View style={styles.cardRow}>
          <View style={styles.cartonRow}>
            {cover ? (
              <PackThumb
                uri={cover.productImage}
                size={56}
                label={coverName}
                caption={`${productCodesText(cover)} · ${t("counts.pieces", { count: carton.pieceCount })}`}
                gallery={many ? { count: carton.skuCount, onOpen: onOpenGallery } : undefined}
                // 多选时点图也是选中这只箱。
                interactive={!selecting}
                onLongPress={onLongPress}
              />
            ) : (
              <View style={[styles.cartonIcon, { backgroundColor: ICON_TONE[tone].background }]}>
                <MaterialCommunityIcons name={icon} size={24} color={ICON_TONE[tone].color} />
              </View>
            )}
            <View style={styles.cartonMid}>
              <View style={styles.cartonLine}>
                <Text numberOfLines={1} style={styles.cartonNo}>
                  {carton.cartonNo}
                </Text>
                <Tag tone={tone} label={label} />
              </View>
              {cover ? (
                <>
                  <View style={styles.nameLine}>
                    <Text numberOfLines={1} style={styles.coverName}>
                      {coverName}
                    </Text>
                    {/* 款数单独一段：品名再长也只截品名，不会把「等 10 款」截掉。 */}
                    {many ? <Text style={styles.moreItems}>{t("cartonList.itemsMore", { count: carton.skuCount })}</Text> : null}
                  </View>
                  <View style={styles.cartonLine}>
                    <Text numberOfLines={1} style={styles.cartonSub}>
                      {codeText ? <Text style={styles.cartonCode}>{codeText}</Text> : null}
                      {codeText && where ? " · " : ""}
                      {where ?? ""}
                    </Text>
                    <Text style={styles.cartonQty}>
                      {carton.pieceCount}
                      <Text style={styles.cartonUnit}>{` ${t("counts.unitPcs")}`}</Text>
                    </Text>
                  </View>
                </>
              ) : (
                <Text numberOfLines={2} style={styles.cartonSub}>
                  {subtitle}
                </Text>
              )}
            </View>
          </View>
          <UnitMeta unit={carton} />
        </View>
      </Pressable>
    </View>
  );
}

const PALLET_TONE: Record<PalletDisplayState, Tone> = {
  building: "blue",
  stored: "green",
  toDispatch: "blue",
  outgoing: "orange",
  received: "gray",
  voided: "gray",
};

function PalletCard({
  pallet,
  ownerCode,
  isWarehouse,
  onPress,
}: {
  pallet: PackPalletSummary;
  ownerCode: string;
  isWarehouse: boolean;
  onPress: () => void;
}) {
  const { t } = useAppTranslation("packing");
  const state = palletDisplayState(pallet, ownerCode);
  const partial = state === "outgoing" && pallet.inTransitCartonCount < pallet.cartonCount;
  const label = partial
    ? t("palletState.partlyReceived", { received: pallet.cartonCount - pallet.inTransitCartonCount, total: pallet.cartonCount })
    : state === "stored" && isWarehouse
      ? t("palletState.storedWarehouse")
      : t(`palletState.${state}`);
  const where =
    state === "received"
      ? t("cartonList.receivedBy", { name: pallet.ownerName || "—" })
      : state === "outgoing" || state === "toDispatch"
        ? t("cartonList.sendTo", { target: destinationText(pallet.destination, t, pallet.ownerCode) })
        : state === "stored" && pallet.locationCode
          ? t("cartonList.atLocation", { location: pallet.locationCode })
          : destinationText(pallet.destination, t, pallet.ownerCode);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${pallet.palletNo} ${label}`} onPress={onPress} style={packStyles.cardList}>
      <UnitRow
        icon="layers-triple-outline"
        tone={PALLET_TONE[state]}
        title={pallet.palletNo}
        monoTitle
        subtitle={`${t("counts.cartonPieces", { cartons: pallet.cartonCount, pieces: pallet.pieceCount })} · ${where}`}
        right={<Tag tone={PALLET_TONE[state]} label={label} />}
      />
      <UnitMeta unit={pallet} />
    </Pressable>
  );
}

function IncomingCard({ item, onPress }: { item: PackIncomingItem; onPress: () => void }) {
  const { t } = useAppTranslation("packing");
  const isPallet = item.kind === "pallet";
  const partial = isPallet && item.receivedCartonCount > 0;
  const detail = [
    t("incoming.from", { name: item.originName || item.originCode }),
    isPallet ? t("counts.cartonPieces", { cartons: item.cartonCount, pieces: item.pieceCount }) : t("counts.pieces", { count: item.pieceCount }),
    item.carrierName,
    item.dispatchedAtUtc ? t("incoming.dispatchedAt", { time: formatLocalTime(item.dispatchedAtUtc) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View style={packStyles.cardList}>
      <UnitRow
        icon={isPallet ? "layers-triple-outline" : "package-variant-closed"}
        tone="blue"
        title={item.no}
        monoTitle
        subtitle={detail}
        right={
          <Tag
            tone="orange"
            label={partial ? t("incoming.partly", { received: item.receivedCartonCount, total: item.cartonCount }) : t("incoming.inTransit")}
          />
        }
        onPress={onPress}
        accessibilityLabel={`${item.no} ${t("incoming.inTransit")}`}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  headerBlock: { gap: 10 },
  stats: { flexDirection: "row", gap: 8 },
  statWrap: { flex: 1 },
  stat: { paddingVertical: 8, paddingHorizontal: 10 },
  statHighlight: { backgroundColor: PACK_COLORS.infoBg, borderColor: PACK_COLORS.infoBorder },
  statLabelHighlight: { color: PACK_COLORS.action },
  statValue: { fontSize: 22, lineHeight: 28, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  statUnit: { fontSize: 12, fontWeight: "500", color: PACK_COLORS.textSecondary },
  entryRow: { flexDirection: "row", gap: 8 },
  // 首页入口按文字长短分宽度，不平分：英文「New carton」「Receive goods」比同排的长，平分会被截断；中文字数相同，看起来仍是等宽。
  entryFill: { flexGrow: 1, flexShrink: 1 },
  receiveRow: {
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    // 间距按 360 点宽的小屏手机收紧：再大「Receive goods」就放不下。
    gap: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: PACK_COLORS.infoBg,
  },
  batchRow: { backgroundColor: PACK_COLORS.white, borderWidth: 1, borderColor: PACK_COLORS.infoBorder },
  entryTextWrap: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  receiveText: { fontSize: 15, fontWeight: "700", color: PACK_COLORS.action },
  entryHint: { fontSize: 12, lineHeight: 16, color: PACK_COLORS.textSecondary },
  cardSelected: { borderColor: PACK_COLORS.infoBorder, backgroundColor: PACK_COLORS.infoBg },
  cardPress: { flexDirection: "row", alignItems: "center", gap: 10 },
  cardRow: { flex: 1, minWidth: 0 },
  cartonRow: { minHeight: 72, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  cartonIcon: { width: 56, height: 56, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  cartonMid: { flex: 1, minWidth: 0, gap: 1 },
  cartonLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  cartonNo: { flex: 1, minWidth: 0, fontFamily: MONO_FONT, fontSize: 15, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.ink },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  coverName: { flexShrink: 1, minWidth: 0, fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink },
  moreItems: { flexShrink: 0, fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink },
  cartonSub: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 17, color: PACK_COLORS.textSecondary },
  cartonCode: { fontFamily: MONO_FONT },
  cartonQty: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  cartonUnit: { fontSize: 12, fontWeight: "400", color: PACK_COLORS.textSecondary },
  more: { gap: 8, paddingTop: 4 },
  moreText: { textAlign: "center" },
  moreButton: { backgroundColor: PACK_COLORS.white },
  selectAll: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  selectAllText: { fontSize: 15, fontWeight: "700", color: PACK_COLORS.action },
  voidButton: { borderColor: PACK_COLORS.danger },
  filterRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  printerTag: { minHeight: 44, justifyContent: "center" },
  message: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24, backgroundColor: PACK_COLORS.background },
  messageText: { textAlign: "center", color: PACK_COLORS.ink },
});
