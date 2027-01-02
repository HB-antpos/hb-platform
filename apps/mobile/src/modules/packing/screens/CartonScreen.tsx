import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { ActivityIndicator, Button, Snackbar, Switch, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, useIsFocused } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { EmptyState } from "@/components/ui/EmptyState";
import { ScanResultPicker } from "@/components/ui/ScanResultPicker";
import { PickCameraSheet } from "@/modules/warehouse-picking/components/PickCameraSheet";
import { PickHeader } from "@/modules/warehouse-picking/components/PickHeader";
import { ProductThumb } from "@/modules/warehouse-picking/components/ProductThumb";
import { useHidBarcodeScanner } from "@/modules/scanner/use-hid-barcode-scanner";
import { playScanFeedbackSound, preloadScanFeedbackSounds } from "@/modules/scanner/scan-sound";
import { looksLikeCaseCode } from "@/modules/case-code/quantity-pad";
import type { StoreOrderProductItem } from "@/modules/shop/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import {
  clearCartonItems,
  fetchCarton,
  lookupForCarton,
  scanIntoCarton,
  sealCarton,
  setCartonItemQuantity,
  setCartonRemark,
  updateCartonHeader,
  voidCarton,
} from "../api";
import { readPackingError } from "../api-normalization";
import { packingErrorMessage, printErrorDetail, setChildErrorMessage } from "../packing-errors";
import {
  adjustScanSession,
  buildCartonLabelPayload,
  cartonDisplayState,
  cartonLabelPreview,
  cartonViewMode,
  destinationFormOf,
  findCartonItemByCode,
  formatLocalTime,
  lookupPartQuantity,
  middlePackOf,
  nextScanSession,
  orderCartonItems,
  orderProgress,
  packTopUp,
  reconcileScanSession,
  resolveScanQuantity,
  scannedPartOf,
  scanSessionTotal,
  setChildSummary,
  setPartQuantity,
  setPartQuantityRequest,
  toDestinationRequest,
  type PackSetPart,
  type ScanSession,
} from "../packing-logic";
import { hydratePackPreferences, usePackPreferences } from "../pack-preferences";
import { printCartonLabel } from "../pack-print";
import { usePackRoutes } from "../use-pack-side";
import {
  CARTON_STATUS,
  type DestinationFormValue,
  type ExistingItemMode,
  type PackCartonDetail,
  type PackCartonItem,
  type PackProductCandidate,
  type ScanCountMode,
} from "../types";
import { DestinationSheet } from "../components/DestinationSheet";
import { QuantitySheet } from "../components/EntrySheets";
import { RemarkSheet } from "../components/RemarkSheet";
import { ScanConfirmSheet, type ScanConfirmChoice, type ScanConfirmRequest } from "../components/ScanConfirmSheet";
import { SealSheet } from "../components/SealSheet";
import { SetPartRows } from "../components/SetChildViews";
import { destinationText } from "../components/destination-text";
import {
  ChipRow,
  InlineAction,
  PACK_COLORS,
  ScanBar,
  SectionTitle,
  Segmented,
  Stepper,
  Tag,
  packStyles,
} from "../components/pack-ui";
import { usePackScope } from "../use-pack-scope";
import { CartonReadOnlyView } from "./CartonReadOnlyView";
import { CartonSealedView } from "./CartonSealedView";

const cartonKey = (cartonGuid: string) => ["packing", "carton", cartonGuid] as const;

/**
 * 箱页：装箱中显示扫码装箱，已封箱显示封箱完成与下一步（放位置 / 放上托盘 / 发出）；
 * 已发出、发给本店在路上、对方已签收的箱只读。箱号不变，各状态共用一个路由。
 */
export function CartonScreen({ cartonGuid, justActivated = false }: { cartonGuid: string; justActivated?: boolean }) {
  const { t, language } = useAppTranslation("packing");
  const router = useRouter();
  // 跳转留在当前入口（仓库打包 / 分店打包）的路由栈里。
  const routes = usePackRoutes();
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const scope = usePackScope();
  const [snackbar, setSnackbar] = useState("");
  const [destinationVisible, setDestinationVisible] = useState(false);
  const [destinationSaving, setDestinationSaving] = useState(false);
  const [destinationError, setDestinationError] = useState("");
  const [remarkVisible, setRemarkVisible] = useState(false);
  const [remarkSaving, setRemarkSaving] = useState(false);
  const [remarkError, setRemarkError] = useState("");
  // 从封箱弹层点「去向」进来时，改完要回到封箱弹层。
  const [sealVisible, setSealVisible] = useState(false);
  const returnToSealRef = useRef(false);
  const [sealNotice, setSealNotice] = useState<string | null>(null);

  const query = useQuery({
    queryKey: cartonKey(cartonGuid),
    queryFn: ({ signal }) => fetchCarton(cartonGuid, signal),
    enabled: focused && Boolean(cartonGuid),
    staleTime: 5_000,
  });
  const carton = query.data ?? null;
  const apply = useCallback(
    (next: PackCartonDetail) => {
      queryClient.setQueryData(cartonKey(cartonGuid), next);
      // 首页列表与计数跟着变。
      void queryClient.invalidateQueries({ queryKey: ["packing", "cartons"] });
      void queryClient.invalidateQueries({ queryKey: ["packing", "incoming"] });
    },
    [cartonGuid, queryClient],
  );

  useEffect(() => {
    void hydratePackPreferences();
  }, []);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace(routes.home));

  const openRemark = () => {
    setRemarkError("");
    setRemarkVisible(true);
  };
  const saveRemark = async (remark: string | null) => {
    if (!carton || remarkSaving) return;
    setRemarkSaving(true);
    setRemarkError("");
    try {
      apply(await setCartonRemark(carton.cartonGuid, remark));
      setRemarkVisible(false);
      setSnackbar(remark ? t("remark.saved") : t("remark.removed"));
    } catch (error) {
      setRemarkError(packingErrorMessage(error, t, language));
    } finally {
      setRemarkSaving(false);
    }
  };

  const closeDestination = () => {
    setDestinationVisible(false);
    if (returnToSealRef.current) {
      returnToSealRef.current = false;
      setSealVisible(true);
    }
  };
  const saveDestination = async (value: DestinationFormValue) => {
    if (!carton || destinationSaving) return;
    setDestinationSaving(true);
    setDestinationError("");
    try {
      // 箱头整体覆盖：订货单、重量、备注带回现值，避免改去向时被清掉。
      apply(
        await updateCartonHeader(carton.cartonGuid, {
          ...toDestinationRequest(value),
          orderGuid: carton.orderGuid,
          weightKg: carton.weightKg,
          remark: carton.remark,
        }),
      );
      closeDestination();
    } catch (error) {
      setDestinationError(packingErrorMessage(error, t, language));
    } finally {
      setDestinationSaving(false);
    }
  };

  // 账号的地点范围还没加载出来时先转圈：决定这只箱能不能改要靠它。
  const mode = carton && scope.scope ? cartonViewMode(carton, scope.ownerCodes) : null;
  const packing = mode === "editable" && carton?.status === CARTON_STATUS.packing;
  const sealed = mode === "editable" && carton?.status === CARTON_STATUS.sealed;
  const stateKey =
    !carton || !mode
      ? null
      : mode === "editable"
        ? cartonDisplayState(carton, carton.ownerCode)
        : mode === "incoming"
          ? "incoming"
          : mode;

  return (
    <SafeAreaView edges={["top", "bottom", "left", "right"]} style={packStyles.screen}>
      <PickHeader showBleScanner
        title={sealed ? t("sealed.title") : packing ? t("pack.title") : t("carton.title")}
        subtitle={carton?.cartonNo}
        onBack={goBack}
        backLabel={t("actions.back")}
        right={
          carton && stateKey ? (
            <Tag
              tone={
                stateKey === "packing"
                  ? "blue"
                  : stateKey === "stored"
                    ? "green"
                    : stateKey === "toDispatch"
                      ? "blue"
                      : stateKey === "outgoing" || stateKey === "incoming"
                        ? "orange"
                        : "gray"
              }
              label={t(`cartonState.${stateKey}`)}
            />
          ) : null
        }
      />
      {!carton || !mode ? (
        query.isError || scope.error ? (
          <EmptyState
            title={packingErrorMessage(query.error ?? scope.error, t, language)}
            actionLabel={t("actions.retry")}
            onAction={() => {
              void query.refetch();
              scope.refetch();
            }}
          />
        ) : (
          <ActivityIndicator style={packStyles.loading} />
        )
      ) : packing ? (
        <CartonPackingView
          carton={carton}
          justActivated={justActivated}
          focused={focused && !destinationVisible && !remarkVisible}
          sealVisible={sealVisible}
          onSealVisibleChange={setSealVisible}
          onApply={apply}
          onMessage={setSnackbar}
          onEditDestination={(fromSeal) => {
            returnToSealRef.current = fromSeal;
            if (fromSeal) setSealVisible(false);
            setDestinationError("");
            setDestinationVisible(true);
          }}
          onEditRemark={openRemark}
          onSealed={setSealNotice}
          onLeave={goBack}
        />
      ) : sealed ? (
        <CartonSealedView
          carton={carton}
          focused={focused && !destinationVisible && !remarkVisible}
          notice={sealNotice}
          isManager={scope.isManager}
          canReopen={scope.canReopenAt(carton.ownerCode)}
          onApply={(next) => {
            setSealNotice(null);
            apply(next);
          }}
          onReload={() => void query.refetch()}
          onEditDestination={() => {
            returnToSealRef.current = false;
            setDestinationError("");
            setDestinationVisible(true);
          }}
          onEditRemark={openRemark}
          onMessage={setSnackbar}
        />
      ) : carton.status === CARTON_STATUS.voided ? (
        <EmptyState title={t("pack.voided")} actionLabel={t("actions.back")} onAction={goBack} />
      ) : (
        <CartonReadOnlyView
          carton={carton}
          mode={mode === "editable" ? "readonly" : mode}
          canUndo={scope.canReopenAt(carton.ownerCode)}
          onApply={apply}
          onMessage={setSnackbar}
        />
      )}

      {carton && (packing || sealed) ? (
        <DestinationSheet
          visible={destinationVisible}
          kind="carton"
          ownerCode={carton.ownerCode}
          title={t("destination.cartonTitle")}
          confirmLabel={t("actions.confirm")}
          initial={destinationFormOf(carton.destination)}
          saving={destinationSaving}
          errorMessage={destinationError}
          onDismiss={closeDestination}
          onConfirm={(value) => void saveDestination(value)}
        />
      ) : null}
      {carton && (packing || sealed) ? (
        <RemarkSheet
          visible={remarkVisible}
          title={t("remark.cartonTitle")}
          subtitle={carton.cartonNo}
          hint={t("remark.cartonHint")}
          initial={carton.remark}
          saving={remarkSaving}
          errorMessage={remarkError}
          onDismiss={() => setRemarkVisible(false)}
          onSave={(remark) => void saveRemark(remark)}
        />
      ) : null}
      <Snackbar visible={Boolean(snackbar)} onDismiss={() => setSnackbar("")} duration={3500}>
        {snackbar}
      </Snackbar>
    </SafeAreaView>
  );
}

interface AmbiguousScan {
  code: string;
  mode: ScanCountMode;
  /** 选定商品后接着做什么：直接装入，还是先弹出来确认数量。 */
  autoAdd: boolean;
  candidates: PackProductCandidate[];
}

/**
 * 装箱扫码：PDA 扫码枪 + 相机；每扫 +1 或按中包。
 * 「自动添加」开着时扫到就装入，刚扫入的商品置顶高亮，箱里原来就有的可以在卡片上改成累加 / 覆盖；
 * 关着、或扫到外箱箱码时先弹出数字键盘输本次件数，确认才写入。每次写入即时保存到服务端，换人换设备可以接着装。
 */
function CartonPackingView({
  carton,
  justActivated,
  focused,
  sealVisible,
  onSealVisibleChange,
  onApply,
  onMessage,
  onEditDestination,
  onEditRemark,
  onSealed,
  onLeave,
}: {
  carton: PackCartonDetail;
  /** 刚扫空箱标启用后进入：顶部提示「已启用这张空箱标」。 */
  justActivated: boolean;
  focused: boolean;
  sealVisible: boolean;
  onSealVisibleChange: (visible: boolean) => void;
  onApply: (carton: PackCartonDetail) => void;
  onMessage: (message: string) => void;
  onEditDestination: (fromSeal: boolean) => void;
  onEditRemark: () => void;
  onSealed: (notice: string | null) => void;
  onLeave: () => void;
}) {
  const { t, language } = useAppTranslation("packing");
  const mode = usePackPreferences((state) => state.scanMode);
  const setMode = usePackPreferences((state) => state.setScanMode);
  const autoAdd = usePackPreferences((state) => state.autoAdd);
  const setAutoAdd = usePackPreferences((state) => state.setAutoAdd);
  const smallLabel = usePackPreferences((state) => state.smallLabel);
  const toggleSmallLabel = usePackPreferences((state) => state.toggleSmallLabel);
  const [scanText, setScanText] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [cameraVisible, setCameraVisible] = useState(false);
  const [highlightCode, setHighlightCode] = useState<string | null>(carton.changedProductCode);
  const [justScanned, setJustScanned] = useState(false);
  const [pending, setPending] = useState(0);
  // 等待输入本次件数的商品；ref 供队列里的任务判断「上一个还没确认」。
  const [confirming, setConfirming] = useState<ScanConfirmRequest | null>(null);
  const confirmingRef = useRef(false);
  const confirmIdRef = useRef(0);
  const [confirmSaving, setConfirmSaving] = useState(false);
  const [confirmError, setConfirmError] = useState("");
  // 「箱里原有 x 件，本次扫入 y 件」；ref 供队列里的任务读到上一枪之后的最新值。
  const [session, setSession] = useState<ScanSession | null>(null);
  const sessionRef = useRef<ScanSession | null>(null);
  const [editItem, setEditItem] = useState<PackCartonItem | null>(null);
  // 套装记了子项时：刚扫入的那一枪进了哪个子项（卡片上标出来，接着输件数默认还是它）；正在改哪一部分的件数。
  const [lastChild, setLastChild] = useState<{ productCode: string; setCodeId: string | null } | null>(null);
  const [editPart, setEditPart] = useState<{ item: PackCartonItem; part: PackSetPart } | null>(null);
  const [ambiguous, setAmbiguous] = useState<AmbiguousScan | null>(null);
  const [sealing, setSealing] = useState(false);
  const [sealError, setSealError] = useState("");
  const cartonRef = useRef(carton);
  cartonRef.current = carton;
  // 扫码和改数量串行执行：扫码枪连扫时不丢码，也不会用过期数量互相覆盖。
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    preloadScanFeedbackSounds();
  }, []);

  const updateSession = useCallback((next: ScanSession | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  // 箱的数据刷新后核对：别的设备改过这个商品的数量，「原有 / 本次」就不成立了，收起累加 / 覆盖。
  useEffect(() => {
    const next = reconcileScanSession(sessionRef.current, carton.items);
    if (next !== sessionRef.current) updateSession(next);
  }, [carton, updateSession]);

  const enqueue = useCallback((task: () => Promise<void>) => {
    setPending((count) => count + 1);
    queueRef.current = queueRef.current
      .then(task)
      .catch(() => undefined)
      .finally(() => setPending((count) => Math.max(0, count - 1)));
  }, []);

  const failScan = useCallback(
    // describe 不传就是平时的提示；按子项改件数时换成说子项的那一句。
    (error: unknown, describe: typeof packingErrorMessage = packingErrorMessage) => {
      const info = readPackingError(error);
      playScanFeedbackSound(info.code === "CODE_NOT_FOUND" ? "not_found" : "error");
      onMessage(describe(error, t, language));
    },
    [language, onMessage, t],
  );

  /**
   * 装入成功后统一处理：刷新箱、置顶高亮、记下「原有 / 本次」，订货单外的商品照常装入只提示。
   * before 是装入前箱里的这一行：套装记了子项时，和装入后比一下就知道这一枪进了哪个子项。
   */
  const showScanned = useCallback(
    (detail: PackCartonDetail, productCode: string, nextSession: ScanSession | null, before?: PackCartonItem | null) => {
      cartonRef.current = detail;
      onApply(detail);
      updateSession(nextSession);
      setHighlightCode(productCode);
      setJustScanned(true);
      const changed = detail.items.find((item) => item.productCode === productCode);
      // 没给装入前的那一行（改的是这一次的总件数）就不比，也不标。
      const part = before === undefined ? null : scannedPartOf(before, changed);
      setLastChild(part ? { productCode, setCodeId: part.setCodeId } : null);
      if (detail.orderGuid && changed && changed.orderQuantity == null) {
        playScanFeedbackSound("blocked");
        onMessage(t("pack.outsideOrderNotice"));
      } else {
        playScanFeedbackSound("added");
      }
    },
    [onApply, onMessage, t, updateSession],
  );

  /**
   * 提交一次扫码；productCode 有值表示一码多品时用户已选定商品。
   * setCodeId 只在先查过、知道扫到的是套装哪个子项的码时带（这时提交不带码，服务端没法自己认）；
   * 平时不带，服务端按扫到的码认子项，认不出就按整套。
   */
  const submitScan = useCallback(
    async (input: { code: string; productCode?: string | null; mode: ScanCountMode; setCodeId?: string | null }) => {
      const current = cartonRef.current;
      const known = input.productCode
        ? current.items.find((item) => item.productCode === input.productCode) ?? null
        : findCartonItemByCode(current.items, input.code);
      const quantity = resolveScanQuantity(input.mode, known);
      let added = quantity;
      // 装入前箱里的这一行（没有就是 null）：用来看这一枪进了套装的哪个子项。
      const before = (productCode: string) => current.items.find((item) => item.productCode === productCode) ?? null;
      try {
        let detail = await scanIntoCarton(current.cartonGuid, {
          code: input.productCode ? null : input.code,
          productCode: input.productCode ?? null,
          quantity,
          setCodeId: input.setCodeId,
        });
        if (input.mode === "pack" && !middlePackOf(known)) {
          // 商品第一次进这只箱：扫码前不知道中包数，先加 1 件拿到资料，再把这一行补到整中包。
          const changed = detail.items.find((item) => item.productCode === detail.changedProductCode);
          const target = packTopUp(changed, quantity);
          if (changed && target != null) {
            const extra = target - changed.quantity;
            added += extra;
            // 套装记了子项：第一件记在哪个子项上，补的这几件也记在它上面，不然补的会算成没分子项的整套。
            const child = scannedPartOf(before(changed.productCode), changed)?.setCodeId ?? null;
            detail = child
              ? await setCartonItemQuantity(current.cartonGuid, changed.productCode, setPartQuantity(changed, child) + extra, child)
              : await setCartonItemQuantity(current.cartonGuid, changed.productCode, target);
          }
        }
        const changed = detail.items.find((item) => item.productCode === detail.changedProductCode);
        if (!changed) {
          cartonRef.current = detail;
          onApply(detail);
          return;
        }
        showScanned(
          detail,
          changed.productCode,
          nextScanSession(sessionRef.current, { productCode: changed.productCode, added, totalAfter: changed.quantity }),
          before(changed.productCode),
        );
      } catch (error) {
        const info = readPackingError(error);
        if (info.code === "CODE_AMBIGUOUS" && info.candidates.length > 0 && !input.productCode) {
          playScanFeedbackSound("multiple");
          setAmbiguous({ code: input.code, mode: input.mode, autoAdd: true, candidates: info.candidates });
          return;
        }
        failScan(error);
      }
    },
    [failScan, onApply, showScanned],
  );

  const closeConfirm = useCallback(() => {
    confirmingRef.current = false;
    setConfirming(null);
    setConfirmError("");
  }, []);

  const openConfirm = useCallback((request: Omit<ScanConfirmRequest, "id">) => {
    confirmingRef.current = true;
    confirmIdRef.current += 1;
    setConfirmError("");
    setConfirming({ ...request, id: confirmIdRef.current });
  }, []);

  /**
   * 处理一次扫码。开着「自动添加」直接装入；关着、或扫到外箱箱码时只查商品和箱里已有件数，
   * 弹出来等用户输件数，不写入。箱码上没有件数，开着「自动添加」也不能按 1 件算。
   */
  const processScan = useCallback(
    async (input: { code: string; productCode?: string | null; mode: ScanCountMode; autoAdd: boolean }) => {
      if (confirmingRef.current) {
        // 上一个还没确认又扫了一枪：不能把它顶掉，也不能悄悄丢掉，响一声提示。
        playScanFeedbackSound("blocked");
        onMessage(t("scanConfirm.finishFirst"));
        return;
      }
      if (input.autoAdd && !looksLikeCaseCode(input.code)) {
        await submitScan(input);
        return;
      }
      try {
        const lookup = await lookupForCarton(cartonRef.current.cartonGuid, {
          code: input.code,
          productCode: input.productCode ?? null,
        });
        if (input.autoAdd && !lookup.isCaseCode) {
          // 这 14 位码本身就是商品登记的条码：和普通条码一样直接装入。
          // 提交时只带商品不带码，服务端认不出子项：查的时候认出来的子项要一起带上（不是套装子项的码时没有，和原来一样）。
          await submitScan({ ...input, productCode: lookup.product.productCode, setCodeId: lookup.matchedSetCodeId ?? undefined });
          return;
        }
        playScanFeedbackSound("found");
        openConfirm({
          lookup,
          caseCode: lookup.isCaseCode ? input.code : null,
          quantity: lookup.isCaseCode ? null : resolveScanQuantity(input.mode, lookup),
          editing: null,
        });
      } catch (error) {
        const info = readPackingError(error);
        if (info.code === "CODE_AMBIGUOUS" && info.candidates.length > 0 && !input.productCode) {
          playScanFeedbackSound("multiple");
          setAmbiguous({ code: input.code, mode: input.mode, autoAdd: input.autoAdd, candidates: info.candidates });
          return;
        }
        failScan(error);
      }
    },
    [failScan, onMessage, openConfirm, submitScan, t],
  );

  /**
   * 卡片上点「输入本次数量」：刚扫入的那次重新输总件数；从列表点出来的商品则再加几件。
   * 记了子项的套装没有「重新输这一次的总件数」（合计是各子项加出来的），一律当成再装几件：弹层里选记在哪个子项上，
   * 默认是刚扫入的那个子项，那个子项箱里已有的话可以选累加还是覆盖。
   */
  const editSessionQuantity = (item: PackCartonItem) => {
    const tracked = item.children.length > 0;
    const current = !tracked && sessionRef.current?.productCode === item.productCode ? sessionRef.current : null;
    openConfirm({
      lookup: {
        cartonGuid: carton.cartonGuid,
        product: item,
        middlePackageQuantity: item.middlePackageQuantity,
        quantityInCarton: current ? current.original : item.quantity,
        isCaseCode: false,
        children: item.children,
        matchedSetCodeId: lastChild?.productCode === item.productCode ? lastChild.setCodeId : null,
      },
      caseCode: null,
      quantity: current?.added ?? null,
      editing: current ? { mode: current.mode } : null,
    });
  };

  /**
   * 改「刚扫入」那次的件数：已经装进去的算在内，所以直接设成新的总数，不能再加一遍。
   * 期间别处改过这个商品（原有 / 本次已作废）就不写，让用户看新数量再输。
   */
  const saveSessionQuantity = async (productCode: string, choice: { mode: ExistingItemMode; quantity: number }) => {
    const current = sessionRef.current;
    if (!current || current.productCode !== productCode) {
      closeConfirm();
      playScanFeedbackSound("blocked");
      onMessage(t("scanConfirm.changedElsewhere"));
      return;
    }
    const next: ScanSession = { ...current, added: choice.quantity, mode: choice.mode };
    const detail = await setCartonItemQuantity(cartonRef.current.cartonGuid, productCode, scanSessionTotal(next, next.mode));
    closeConfirm();
    showScanned(detail, productCode, next);
  };

  /**
   * 确认装入：累加走扫码接口（服务端在最新数量上加），覆盖直接设总数；失败留在弹层里，可以重试。
   * 记了子项的套装（choice.setCodeId 不是 undefined）累加 / 覆盖都只动选中的那一部分：某个子项，或没分子项的整套。
   */
  const confirmAdd = (choice: ScanConfirmChoice) => {
    if (!confirming || confirmSaving) return;
    const { lookup, editing } = confirming;
    const productCode = lookup.product.productCode;
    setConfirmSaving(true);
    setConfirmError("");
    enqueue(async () => {
      try {
        if (editing) {
          await saveSessionQuantity(productCode, choice);
          return;
        }
        const { cartonGuid } = cartonRef.current;
        const before = cartonRef.current.items.find((item) => item.productCode === productCode) ?? null;
        const part = choice.setCodeId;
        const tracked = part !== undefined;
        // 覆盖的是箱里已有的商品；新商品没有「覆盖」，一律按累加装入。
        const replace = choice.mode === "replace" && (tracked ? lookupPartQuantity(lookup, part) : lookup.quantityInCarton) > 0;
        let detail: PackCartonDetail;
        if (!tracked) {
          detail = replace
            ? await setCartonItemQuantity(cartonGuid, productCode, choice.quantity)
            : await scanIntoCarton(cartonGuid, { productCode, quantity: choice.quantity });
        } else if (replace) {
          // 只把选中的那一部分改成这个数；整套那一部分没有编号，改的是合计（按箱里最新的分布算）。
          const request = setPartQuantityRequest(
            before ?? { quantity: lookup.quantityInCarton, children: lookup.children, unassignedQuantity: null },
            part,
            choice.quantity,
          );
          detail = await setCartonItemQuantity(cartonGuid, productCode, request.quantity, request.setCodeId);
        } else {
          // 选了整套要带空串：不带的话服务端会按扫到的码自己认子项，而这里提交的是商品、没有码。
          detail = await scanIntoCarton(cartonGuid, { productCode, quantity: choice.quantity, setCodeId: part ?? "" });
        }
        const totalAfter = detail.items.find((item) => item.productCode === productCode)?.quantity ?? choice.quantity;
        const totalBefore = before?.quantity ?? 0;
        closeConfirm();
        showScanned(
          detail,
          productCode,
          tracked
            ? // 套装按子项装：「原有 / 本次」只按合计说一句，覆盖把合计改少了就不说了。
              totalAfter > totalBefore
              ? nextScanSession(null, { productCode, added: totalAfter - totalBefore, totalAfter })
              : null
            : replace
              ? { productCode, original: lookup.quantityInCarton, added: choice.quantity, mode: "replace" }
              : nextScanSession(null, { productCode, added: choice.quantity, totalAfter }),
          before,
        );
      } catch (error) {
        playScanFeedbackSound("error");
        // 按子项装（选了记在哪一部分）时，子项对不上的说明用服务端那一句；其余和平时一样。
        const describe = choice.setCodeId !== undefined ? setChildErrorMessage : packingErrorMessage;
        setConfirmError(describe(error, t, language));
      } finally {
        setConfirmSaving(false);
      }
    });
  };

  /** 卡片上切换累加 / 覆盖：只改这个商品的总数，点错可以切回来。 */
  const switchExistingMode = (next: ExistingItemMode) =>
    enqueue(async () => {
      const current = sessionRef.current;
      if (!current || current.mode === next) return;
      try {
        const detail = await setCartonItemQuantity(cartonRef.current.cartonGuid, current.productCode, scanSessionTotal(current, next));
        cartonRef.current = detail;
        onApply(detail);
        updateSession({ ...current, mode: next });
      } catch (error) {
        failScan(error);
      }
    });

  const handleScan = useCallback(
    (raw: string) => {
      const code = raw.trim();
      if (!code) return;
      setScanText("");
      enqueue(() => processScan({ code, mode, autoAdd }));
    },
    [autoAdd, enqueue, mode, processScan],
  );

  const setQuantity = useCallback(
    (item: PackCartonItem, quantity: number) => {
      enqueue(async () => {
        try {
          const detail = await setCartonItemQuantity(cartonRef.current.cartonGuid, item.productCode, quantity);
          cartonRef.current = detail;
          onApply(detail);
          if (quantity > 0) {
            setHighlightCode(item.productCode);
          } else {
            setHighlightCode((current) => (current === item.productCode ? null : current));
            // 删的是列表里别的商品：上面「刚扫入」的卡片和它的累加 / 覆盖不受影响。
            if (sessionRef.current && sessionRef.current.productCode !== item.productCode) return;
          }
          const next = adjustScanSession(sessionRef.current, item.productCode, quantity);
          updateSession(next);
          setJustScanned(next !== null);
        } catch (error) {
          failScan(error);
        }
      });
    },
    [enqueue, failScan, onApply, updateSession],
  );

  /**
   * 卡片上改套装某一部分的件数：某个子项，或没分子项的整套。子项带着编号设它自己的件数，合计由服务端跟着算。
   * 改完这一行一件不剩时等于删除这个商品，先问一句。
   * 件数放在排队的任务里算：前一次改动（可能是别的行）还没返回时，这一次等它回来、按箱里最新的分布算。
   * 整套那一行提交的是合计，拿旧的分布算会把别的行刚改的件数抵消掉，或者多算一遍。
   */
  const changePart = (item: PackCartonItem, part: PackSetPart, change: { quantity: number } | { delta: number }) =>
    enqueue(async () => {
      const latest = cartonRef.current.items.find((entry) => entry.productCode === item.productCode);
      // 排队期间这个商品已经从箱里删掉了：这一下不再把它补回去。
      if (!latest) return;
      const quantity = "delta" in change ? setPartQuantity(latest, part.setCodeId) + change.delta : change.quantity;
      const request = setPartQuantityRequest(latest, part.setCodeId, Math.max(0, quantity));
      if (request.totalAfter <= 0) {
        confirmRemove(latest);
        return;
      }
      try {
        const detail = await setCartonItemQuantity(cartonRef.current.cartonGuid, item.productCode, request.quantity, request.setCodeId);
        cartonRef.current = detail;
        onApply(detail);
        setHighlightCode(item.productCode);
        const total = detail.items.find((entry) => entry.productCode === item.productCode)?.quantity ?? 0;
        const next = adjustScanSession(sessionRef.current, item.productCode, total);
        updateSession(next);
        setJustScanned(next !== null);
      } catch (error) {
        failScan(error, setChildErrorMessage);
      }
    });

  /** 删除一个商品：先确认，写明商品名和件数。 */
  const confirmRemove = (item: PackCartonItem) => {
    const latest = cartonRef.current.items.find((entry) => entry.productCode === item.productCode) ?? item;
    Alert.alert(
      t("pack.removeTitle"),
      t("pack.removeBody", { name: item.productName || item.itemNumber || item.productCode, count: latest.quantity }),
      [
        { text: t("actions.cancel"), style: "cancel" },
        { text: t("pack.remove"), style: "destructive", onPress: () => setQuantity(item, 0) },
      ],
    );
  };

  /** 清空箱内商品：箱号和标签保留，可以接着装；和「作废这只箱」是两回事。 */
  const confirmClear = () =>
    Alert.alert(
      t("pack.clearTitle"),
      t("pack.clearBody", { sku: carton.skuCount, pieces: carton.pieceCount, cartonNo: carton.cartonNo }),
      [
        { text: t("actions.cancel"), style: "cancel" },
        {
          text: t("pack.clear"),
          style: "destructive",
          onPress: () =>
            enqueue(async () => {
              try {
                const detail = await clearCartonItems(cartonRef.current.cartonGuid);
                cartonRef.current = detail;
                onApply(detail);
                updateSession(null);
                setHighlightCode(null);
                setJustScanned(false);
                setLastChild(null);
              } catch (error) {
                failScan(error);
              }
            }),
        },
      ],
    );

  const changeBy = (item: PackCartonItem, delta: number) => {
    // 以服务端最新数量为准：连续点击时前一次还没返回也不会少算。
    const latest = cartonRef.current.items.find((entry) => entry.productCode === item.productCode) ?? item;
    const next = latest.quantity + delta;
    if (next <= 0) {
      confirmRemove(item);
      return;
    }
    setQuantity(item, next);
  };

  const confirmVoid = () =>
    Alert.alert(t("pack.voidTitle"), t("pack.voidBody", { cartonNo: carton.cartonNo }), [
      { text: t("actions.cancel"), style: "cancel" },
      {
        text: t("pack.void"),
        style: "destructive",
        onPress: () =>
          enqueue(async () => {
            try {
              onApply(await voidCarton(carton.cartonGuid));
              onLeave();
            } catch (error) {
              onMessage(packingErrorMessage(error, t, language));
            }
          }),
      },
    ]);

  const confirmSeal = async (input: { weightKg: number | null; copies: number; print: boolean }) => {
    if (sealing) return;
    setSealing(true);
    setSealError("");
    try {
      const sealedCarton = await sealCarton(carton.cartonGuid, input.weightKg);
      let notice: string | null = carton.isBlank ? t("seal.blank.done") : t("seal.notPrinted");
      if (input.print) {
        try {
          await printCartonLabel(sealedCarton, input.copies, smallLabel);
          notice = t("seal.printed", { count: input.copies });
        } catch (error) {
          // 封箱已成功，打印失败不回滚：在完成页提示并可补打。
          notice = t("seal.printFailedShort");
          onMessage(t("print.sealedButFailed", { detail: printErrorDetail(error) }));
        }
      }
      onSealVisibleChange(false);
      onSealed(notice);
      onApply(sealedCarton);
    } catch (error) {
      setSealError(packingErrorMessage(error, t, language));
    } finally {
      setSealing(false);
    }
  };

  const sheetsOpen =
    sealVisible || Boolean(confirming) || Boolean(editItem) || Boolean(editPart) || Boolean(ambiguous) || cameraVisible;
  const hid = useHidBarcodeScanner({ enabled: focused && !inputFocused && !sheetsOpen, onScan: handleScan });

  const { highlighted, rest } = orderCartonItems(carton.items, highlightCode);
  const totals = t("counts.skuPieces", { sku: carton.skuCount, pieces: carton.pieceCount });
  const scopeText = [
    destinationText(carton.destination, t, carton.ownerCode),
    carton.orderNo ? t("pack.orderScope", { orderNo: carton.orderNo }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // 按中包时胶囊上带出当前商品的中包数。
  const highlightedPack = middlePackOf(highlighted);

  return (
    <>
      {justActivated && carton.isBlank ? (
        <View accessibilityLiveRegion="polite" style={styles.activated}>
          <MaterialCommunityIcons name="check-circle" size={18} color={PACK_COLORS.success} />
          <Text style={styles.activatedText}>{t("blank.activatedNotice")}</Text>
        </View>
      ) : null}
      <View style={styles.scopeRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t("fields.destination")} ${scopeText}`}
          onPress={() => onEditDestination(false)}
          style={styles.scope}
        >
          <MaterialCommunityIcons name="map-marker-outline" size={16} color={PACK_COLORS.textSecondary} />
          <Text numberOfLines={1} style={styles.scopeText}>
            {scopeText}
          </Text>
          <MaterialCommunityIcons name="chevron-right" size={18} color={PACK_COLORS.inkMuted} />
        </Pressable>
        {carton.remark ? null : (
          // 没有备注时入口放在去向右边，不多占一行。
          <View style={styles.addRemark}>
            <InlineAction icon="note-plus-outline" label={t("remark.add")} onPress={onEditRemark} />
          </View>
        )}
      </View>
      {carton.remark ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t("remark.edit")} ${carton.remark}`}
          onPress={onEditRemark}
          style={styles.remarkRow}
        >
          <MaterialCommunityIcons name="note-text-outline" size={16} color={PACK_COLORS.textSecondary} />
          <Text style={styles.remarkText}>{carton.remark}</Text>
          <MaterialCommunityIcons name="pencil-outline" size={18} color={PACK_COLORS.action} />
        </Pressable>
      ) : null}

      <ScrollView contentContainerStyle={packStyles.body} keyboardShouldPersistTaps="handled">
        <ScanBar
          value={scanText}
          onChangeText={setScanText}
          onSubmit={handleScan}
          placeholder={t("pack.scanPlaceholder")}
          inputLabel={t("pack.scanPlaceholder")}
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
          busy={pending > 0}
        />
        <View style={styles.modeRow}>
          <ChipRow
            label={t("pack.modeLabel")}
            value={mode}
            onChange={setMode}
            options={[
              { key: "each", label: t("pack.modeEach") },
              { key: "pack", label: highlightedPack ? t("pack.modePackWith", { count: highlightedPack }) : t("pack.modePack") },
            ]}
          />
          <Pressable accessible={false} onPress={() => setAutoAdd(!autoAdd)} style={styles.autoAdd}>
            <Text style={styles.autoAddText}>{t("pack.autoAdd")}</Text>
            <Switch
              accessibilityLabel={t("pack.autoAdd")}
              accessibilityHint={t("pack.autoAddHint")}
              value={autoAdd}
              onValueChange={setAutoAdd}
            />
          </Pressable>
        </View>

        {highlighted ? (
          <HighlightCard
            item={highlighted}
            justScanned={justScanned}
            session={session?.productCode === highlighted.productCode ? session : null}
            linked={Boolean(carton.orderGuid)}
            lastSetCodeId={justScanned && lastChild?.productCode === highlighted.productCode ? lastChild.setCodeId : undefined}
            onStepPart={(part, delta) => changePart(highlighted, part, { delta })}
            onPressPart={(part) => setEditPart({ item: highlighted, part })}
            onChangeMode={switchExistingMode}
            onRemove={() => confirmRemove(highlighted)}
            onDecrease={() => changeBy(highlighted, -1)}
            onIncrease={() => changeBy(highlighted, 1)}
            onPressValue={() => setEditItem(highlighted)}
            onEnterQuantity={() => editSessionQuantity(highlighted)}
            enterDisabled={pending > 0}
          />
        ) : null}

        <SectionTitle
          title={t("pack.items")}
          right={totals}
          action={
            carton.items.length > 0 ? (
              <InlineAction danger icon="delete-sweep-outline" label={t("pack.clear")} disabled={pending > 0} onPress={confirmClear} />
            ) : null
          }
        />
        {carton.items.length === 0 ? (
          <EmptyState title={t("pack.emptyTitle")} description={t("pack.emptyHint")} />
        ) : rest.length > 0 ? (
          <View style={packStyles.cardList}>
            {rest.map((item, index) => (
              <ItemRow
                key={item.productCode}
                item={item}
                linked={Boolean(carton.orderGuid)}
                divider={index > 0}
                onPress={() => {
                  setHighlightCode(item.productCode);
                  setJustScanned(false);
                  updateSession(null);
                  setLastChild(null);
                }}
                onRemove={() => confirmRemove(item)}
              />
            ))}
          </View>
        ) : null}
        {carton.isBlank ? (
          // 预打印的箱：提醒箱上已经有标签，封箱默认不再打印。
          <View style={styles.preprinted}>
            <MaterialCommunityIcons name="tag-outline" size={18} color={PACK_COLORS.action} />
            <Text style={styles.preprintedText}>{t("blank.preprintedHint")}</Text>
          </View>
        ) : null}
        <Pressable accessibilityRole="button" onPress={confirmVoid} style={styles.voidLink}>
          <Text style={styles.voidText}>{t("pack.void")}</Text>
        </Pressable>
      </ScrollView>

      <View style={packStyles.bar}>
        <View style={packStyles.barRow}>
          <Text style={packStyles.muted}>
            {t("pack.total")} <Text style={packStyles.strong}>{totals}</Text>
          </Text>
          <Text style={packStyles.muted}>{t("pack.savedAt", { time: formatLocalTime(carton.updatedAtUtc) })}</Text>
        </View>
        <View style={packStyles.buttons}>
          <Button mode="outlined" onPress={onLeave} style={[packStyles.button, packStyles.flexSmall]} contentStyle={packStyles.buttonContent}>
            {t("pack.leave")}
          </Button>
          {carton.isBlank ? (
            <>
              <Button
                mode="outlined"
                icon="printer"
                disabled={carton.items.length === 0 || pending > 0}
                onPress={() => onSealVisibleChange(true)}
                style={[packStyles.button, packStyles.flex]}
                contentStyle={packStyles.buttonContent}
              >
                {t("blank.sealAndReprint")}
              </Button>
              <Button
                mode="contained"
                icon="lock-outline"
                disabled={carton.items.length === 0 || pending > 0}
                onPress={() => onSealVisibleChange(true)}
                style={[packStyles.button, packStyles.flex]}
                contentStyle={packStyles.buttonContent}
              >
                {t("blank.seal")}
              </Button>
            </>
          ) : (
            <Button
              mode="contained"
              icon="printer"
              disabled={carton.items.length === 0 || pending > 0}
              onPress={() => onSealVisibleChange(true)}
              style={[packStyles.button, packStyles.flex]}
              contentStyle={packStyles.buttonContent}
            >
              {t("pack.seal")}
            </Button>
          )}
        </View>
      </View>

      <SealSheet
        visible={sealVisible}
        kind="carton"
        preprinted={carton.isBlank}
        preview={() => cartonLabelPreview(buildCartonLabelPayload(carton, new Date()))}
        destinationText={destinationText(carton.destination, t, carton.ownerCode)}
        initialWeightKg={carton.weightKg}
        defaultCopies={1}
        smallLabel={smallLabel}
        onToggleSmallLabel={toggleSmallLabel}
        saving={sealing}
        errorMessage={sealError}
        onDismiss={() => onSealVisibleChange(false)}
        onChangeDestination={() => onEditDestination(true)}
        onConfirm={(input) => void confirmSeal(input)}
      />
      <ScanConfirmSheet
        request={confirming}
        saving={confirmSaving}
        errorMessage={confirmError}
        onDismiss={closeConfirm}
        onConfirm={confirmAdd}
      />
      <QuantitySheet
        visible={Boolean(editItem)}
        title={t("quantity.editTitle")}
        productName={editItem?.productName ?? editItem?.itemNumber}
        hint={t("quantity.editHint")}
        initial={editItem?.quantity ?? 0}
        allowZero
        saving={false}
        onDismiss={() => setEditItem(null)}
        onConfirm={(quantity) => {
          const item = editItem;
          setEditItem(null);
          if (item) setQuantity(item, quantity);
        }}
      />
      <QuantitySheet
        visible={Boolean(editPart)}
        title={t("setChild.editTitle")}
        productName={editPart ? editPart.part.label ?? t("setChild.wholeRow") : null}
        hint={t("setChild.editHint")}
        initial={editPart?.part.quantity ?? 0}
        allowZero
        // 这一项归 0 之后别的部分还有件数，商品还在箱里：按钮写「确定 0 件」；
        // 整件商品都归 0（和 changePart 同一个算法，下一步会弹删除确认）才沿用「删除这个商品」。
        zeroLabel={
          editPart && setPartQuantityRequest(editPart.item, editPart.part.setCodeId, 0).totalAfter > 0
            ? t("quantity.confirm", { count: 0 })
            : undefined
        }
        saving={false}
        onDismiss={() => setEditPart(null)}
        onConfirm={(quantity) => {
          const target = editPart;
          setEditPart(null);
          if (target) changePart(target.item, target.part, { quantity });
        }}
      />
      <ScanResultPicker
        visible={Boolean(ambiguous)}
        barcode={ambiguous?.code}
        hideOrderMeta
        title={t("pack.ambiguousTitle")}
        tip={t("pack.ambiguousTip", { code: ambiguous?.code ?? "" })}
        items={(ambiguous?.candidates ?? []).map(toPickerItem)}
        onDismiss={() => setAmbiguous(null)}
        onSelect={(product) => {
          const scan = ambiguous;
          setAmbiguous(null);
          if (scan) {
            enqueue(() => processScan({ code: scan.code, productCode: product.productCode, mode: scan.mode, autoAdd: scan.autoAdd }));
          }
        }}
      />
      <PickCameraSheet
        visible={cameraVisible}
        title={t("pack.cameraTitle")}
        onDismiss={() => setCameraVisible(false)}
        onBarcode={(barcode) => {
          // 要弹数量键盘时先收起相机（连续扫也一样）：两个弹层同时开，iOS 上后一个出不来。
          if (!autoAdd || looksLikeCaseCode(barcode)) setCameraVisible(false);
          handleScan(barcode);
        }}
      />
      {hid.textInputProps ? (
        <TextInput {...hid.textInputProps} style={packStyles.hiddenInput} accessible={false} importantForAccessibility="no-hide-descendants" />
      ) : null}
    </>
  );
}

/** 候选商品转成 ScanResultPicker 的条目；订货相关字段在打包场景不用（已隐藏）。 */
function toPickerItem(candidate: PackProductCandidate): StoreOrderProductItem {
  return {
    productCode: candidate.productCode,
    itemNumber: candidate.itemNumber ?? undefined,
    barcode: candidate.barcode ?? undefined,
    productName: candidate.productName ?? undefined,
    productImage: candidate.productImage ?? undefined,
    minOrderQuantity: 1,
    stockQuantity: 0,
    isInStock: true,
  };
}

function itemCodes(item: PackCartonItem) {
  return [item.itemNumber, item.barcode].filter(Boolean).join(" · ") || item.productCode;
}

/** 一句话里的数字加粗（「箱里原有 12 件，本次扫入 6 件」），中英文通用。 */
function EmphasizedNumbers({ text }: { text: string }) {
  return (
    <Text style={styles.sessionText}>
      {text.split(/(\d+)/).map((part, index) =>
        /^\d+$/.test(part) ? (
          <Text key={index} style={styles.sessionNumber}>
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  );
}

function HighlightCard({
  item,
  justScanned,
  session,
  linked,
  lastSetCodeId,
  onStepPart,
  onPressPart,
  onChangeMode,
  onRemove,
  onDecrease,
  onIncrease,
  onPressValue,
  onEnterQuantity,
  enterDisabled,
}: {
  item: PackCartonItem;
  justScanned: boolean;
  /** 这一次扫入的「原有 / 本次」；点列表行选中的、或别处改过数量的为 null。 */
  session: ScanSession | null;
  linked: boolean;
  /** 刚扫入的那一枪记在了套装的哪个子项上（null = 整套）；undefined = 不标。 */
  lastSetCodeId?: string | null;
  onStepPart: (part: PackSetPart, delta: number) => void;
  onPressPart: (part: PackSetPart) => void;
  onChangeMode: (mode: ExistingItemMode) => void;
  onRemove: () => void;
  onDecrease: () => void;
  onIncrease: () => void;
  onPressValue: () => void;
  /** 装很多件时直接输本次件数，不用一枪一枪扫。 */
  onEnterQuantity: () => void;
  /** 前一次写入还没回来时不能输：「原有 / 本次」还不是最新的。 */
  enterDisabled: boolean;
}) {
  const { t } = useAppTranslation("packing");
  const progress = orderProgress(item);
  // 启用了库存的分店装套装：件数分到各子项上，卡片按子项逐行改；别的商品没有子项，卡片和原来一样。
  const tracked = item.children.length > 0;
  const packInfo = [
    middlePackOf(item) ? t("pack.packInfo", { count: middlePackOf(item) }) : null,
    item.packingQuantity && item.packingQuantity > 1 ? t("pack.cartonSpec", { count: item.packingQuantity }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View style={[packStyles.card, styles.highlight]}>
      <View style={styles.highlightTop}>
        <ProductThumb uri={item.productImage} size={52} />
        <View style={styles.highlightMid}>
          <Text numberOfLines={2} style={styles.highlightName}>
            {item.productName || item.productCode}
          </Text>
          <Text numberOfLines={1} style={styles.codes}>
            {itemCodes(item)}
          </Text>
        </View>
        {justScanned ? <Tag tone="green" icon="check" label={t("pack.justScanned")} /> : null}
      </View>
      {session && session.original > 0 ? (
        // 箱里原来就有：写明之前的数量，默认累加，可以改成只算本次。
        <View style={styles.session}>
          <EmphasizedNumbers text={t("pack.sessionSummary", { original: session.original, added: session.added })} />
          {tracked ? null : (
            // 套装记了子项时不给「覆盖」：覆盖是把合计改成本次的件数，会把别的子项一起冲掉。
            <Segmented
              label={t("pack.existingLabel")}
              value={session.mode}
              onChange={onChangeMode}
              options={[
                { key: "add", label: t("pack.addTotal", { count: scanSessionTotal(session, "add") }) },
                { key: "replace", label: t("pack.replaceTotal", { count: scanSessionTotal(session, "replace") }) },
              ]}
            />
          )}
        </View>
      ) : null}
      {tracked ? (
        <SetPartRows
          item={item}
          activeSetCodeId={lastSetCodeId}
          onStep={onStepPart}
          onPressValue={onPressPart}
        />
      ) : (
        <Stepper
          value={item.quantity}
          onDecrease={onDecrease}
          onIncrease={onIncrease}
          onPressValue={onPressValue}
          decreaseLabel={t("quantity.decrease")}
          increaseLabel={t("quantity.increase")}
          valueLabel={t("quantity.valueLabel", { count: item.quantity })}
        />
      )}
      <Button
        mode="outlined"
        icon="dialpad"
        disabled={enterDisabled}
        onPress={onEnterQuantity}
        style={[packStyles.button, styles.enterQuantity]}
        contentStyle={packStyles.buttonContent}
      >
        {t("pack.enterQuantity")}
      </Button>
      <View style={styles.highlightFoot}>
        <View style={styles.highlightMid}>
          {packInfo ? <Text style={packStyles.muted}>{packInfo}</Text> : null}
          {progress ? (
            <Text style={[packStyles.muted, progress.over > 0 ? styles.warn : null]}>
              {progress.over > 0
                ? t("pack.orderOver", { ordered: progress.ordered, packed: progress.packed, over: progress.over })
                : t("pack.orderProgress", { ordered: progress.ordered, packed: progress.packed, remaining: progress.remaining })}
            </Text>
          ) : linked ? (
            <Text style={[packStyles.muted, styles.warn]}>{t("pack.outsideOrder")}</Text>
          ) : null}
        </View>
        <InlineAction danger icon="trash-can-outline" label={t("pack.remove")} onPress={onRemove} />
      </View>
    </View>
  );
}

function ItemRow({
  item,
  linked,
  divider,
  onPress,
  onRemove,
}: {
  item: PackCartonItem;
  linked: boolean;
  divider: boolean;
  onPress: () => void;
  onRemove: () => void;
}) {
  const { t } = useAppTranslation("packing");
  const progress = orderProgress(item);
  const name = item.productName || item.productCode;
  // 套装分到各子项的件数；不记子项的商品为 null，这一行和原来一样。
  const childSummary = setChildSummary(item, t("setChild.whole"));
  // 删除按钮和行是并列的两个按钮，不套在一起：读屏能分别选中，点垃圾桶也不会顺带选中这一行。
  return (
    <View style={[styles.itemRow, divider ? styles.itemDivider : null]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name} ${t("quantity.valueLabel", { count: item.quantity })}`}
        onPress={onPress}
        style={styles.itemMain}
      >
        <ProductThumb uri={item.productImage} size={40} />
        <View style={styles.highlightMid}>
          <Text numberOfLines={1} style={styles.itemName}>
            {name}
          </Text>
          <Text numberOfLines={1} style={styles.codes}>
            {item.itemNumber || item.productCode}
            {progress ? ` · ${t("pack.ordered", { count: progress.ordered })}` : ""}
            {!progress && linked ? <Text style={styles.warn}>{` · ${t("pack.outsideOrder")}`}</Text> : null}
          </Text>
          {childSummary ? (
            <Text numberOfLines={2} style={styles.codes}>
              {t("setChild.summary", { parts: childSummary })}
            </Text>
          ) : null}
        </View>
        <Text style={styles.itemQty}>
          {item.quantity}
          <Text style={styles.itemUnit}>{` ${t("counts.unitPcs")}`}</Text>
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("pack.removeLabel", { name })}
        onPress={onRemove}
        style={styles.itemRemove}
      >
        <MaterialCommunityIcons name="trash-can-outline" size={20} color={PACK_COLORS.textSecondary} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  activated: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 12,
    marginTop: 10,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: PACK_COLORS.successBorder,
    backgroundColor: PACK_COLORS.successBg,
  },
  activatedText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.success },
  preprinted: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 4 },
  preprintedText: { flex: 1, fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary },
  scopeRow: {
    flexDirection: "row",
    backgroundColor: PACK_COLORS.white,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: PACK_COLORS.outlineMuted,
  },
  scope: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12 },
  addRemark: {
    justifyContent: "center",
    paddingHorizontal: 12,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: PACK_COLORS.outlineMuted,
  },
  remarkRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: PACK_COLORS.white,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: PACK_COLORS.outlineMuted,
  },
  remarkText: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink },
  modeRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 },
  autoAdd: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, marginLeft: "auto" },
  autoAddText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink },
  session: { gap: 6 },
  sessionText: { fontSize: 13, lineHeight: 20, color: PACK_COLORS.textSecondary },
  sessionNumber: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  scopeText: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: PACK_COLORS.textSecondary },
  highlight: { gap: 10, borderColor: PACK_COLORS.successBorder, backgroundColor: PACK_COLORS.successBg },
  highlightTop: { flexDirection: "row", alignItems: "center", gap: 10 },
  highlightMid: { flex: 1, minWidth: 0 },
  highlightName: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.ink },
  enterQuantity: { borderColor: PACK_COLORS.action, backgroundColor: PACK_COLORS.white },
  highlightFoot: { flexDirection: "row", alignItems: "center", gap: 12 },
  codes: { fontFamily: "monospace", fontSize: 12, lineHeight: 17, color: PACK_COLORS.textSecondary },
  warn: { color: PACK_COLORS.warning, fontWeight: "600" },
  itemRow: { flexDirection: "row", alignItems: "center" },
  itemMain: { flex: 1, minWidth: 0, minHeight: 56, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 },
  // 右边距抵掉卡片内边距，图标和上面的「清空」「删除」对齐，按下区域仍有 44。
  itemRemove: { width: 44, height: 44, alignItems: "center", justifyContent: "center", marginRight: -12 },
  itemDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PACK_COLORS.outlineMuted },
  itemName: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink },
  itemQty: { fontSize: 17, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  itemUnit: { fontSize: 12, fontWeight: "400", color: PACK_COLORS.textSecondary },
  voidLink: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  voidText: { fontSize: 13, color: PACK_COLORS.danger },
});
