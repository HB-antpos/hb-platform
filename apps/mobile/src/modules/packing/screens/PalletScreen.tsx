import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { ActivityIndicator, Button, Snackbar, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, useIsFocused } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { EmptyState } from "@/components/ui/EmptyState";
import { PickCameraSheet } from "@/modules/warehouse-picking/components/PickCameraSheet";
import { PickHeader } from "@/modules/warehouse-picking/components/PickHeader";
import { useHidBarcodeScanner } from "@/modules/scanner/use-hid-barcode-scanner";
import { playScanFeedbackSound, preloadScanFeedbackSounds } from "@/modules/scanner/scan-sound";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import {
  addCartonToPallet,
  dispatchPallet,
  fetchPallet,
  removeCartonFromPallet,
  reopenPallet,
  sealPallet,
  setPalletLocation,
  setPalletRemark,
  undoDispatchPallet,
  undoReceivePallet,
  updatePalletHeader,
  voidPallet,
} from "../api";
import { readPackingError } from "../api-normalization";
import { packingErrorMessage, printErrorDetail, undoErrorMessage } from "../packing-errors";
import {
  buildPalletLabelPayload,
  destinationFormOf,
  formatLocalTime,
  formatWeight,
  isShippableDestination,
  palletBlockReason,
  palletDisplayState,
  palletViewMode,
  palletLabelPreview,
  sumCartonWeight,
  toDestinationRequest,
  type PalletBlockReason,
} from "../packing-logic";
import { usePackPreferences } from "../pack-preferences";
import { printPalletLabel } from "../pack-print";
import { usePackRoutes } from "../use-pack-side";
import { usePackScope } from "../use-pack-scope";
import {
  DESTINATION_TYPE,
  PALLET_STATUS,
  type DestinationFormValue,
  type PackCartonSummary,
  type PackPalletDetail,
} from "../types";
import { DestinationSheet } from "../components/DestinationSheet";
import { LocationPickerSheet } from "../components/LocationPickerSheet";
import { RemarkSheet } from "../components/RemarkSheet";
import { SealSheet } from "../components/SealSheet";
import { destinationText } from "../components/destination-text";
import { PalletReadOnlyView } from "./PalletReadOnlyView";
import {
  Chevron,
  KeyValueRow,
  PACK_COLORS,
  ScanBar,
  SectionTitle,
  Tag,
  UnitRow,
  WarningCard,
  packStyles,
} from "../components/pack-ui";

const palletKey = (palletGuid: string) => ["packing", "pallet", palletGuid] as const;
/** 托盘标签默认打 2 张，贴相邻两侧。 */
const DEFAULT_PALLET_COPIES = 2;

interface BlockedScan {
  /** managerOnly：已带「仍然加入」再次被拒，说明当前账号不是仓库经理。 */
  reason: PalletBlockReason | "managerOnly";
  code: string;
  carton: PackCartonSummary | null;
}

/** 组托盘：扫箱标签加入；三种拦截当场说明原因；封托并打印托盘标签。已封托时显示补打 / 重新开托 / 放货位。 */
export function PalletScreen({ palletGuid }: { palletGuid: string }) {
  const { t, language } = useAppTranslation("packing");
  const router = useRouter();
  // 跳转留在当前入口（仓库打包 / 分店打包）的路由栈里。
  const routes = usePackRoutes();
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const scope = usePackScope();
  const smallLabel = usePackPreferences((state) => state.smallLabel);
  const toggleSmallLabel = usePackPreferences((state) => state.toggleSmallLabel);
  const [scanText, setScanText] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [cameraVisible, setCameraVisible] = useState(false);
  const [pending, setPending] = useState(0);
  const [blocked, setBlocked] = useState<BlockedScan | null>(null);
  const [lastAdded, setLastAdded] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"destination" | "seal" | "location" | "remark" | null>(null);
  const returnToSealRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [sheetError, setSheetError] = useState("");
  const [snackbar, setSnackbar] = useState("");
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    preloadScanFeedbackSounds();
  }, []);

  const query = useQuery({
    queryKey: palletKey(palletGuid),
    queryFn: ({ signal }) => fetchPallet(palletGuid, signal),
    enabled: focused && Boolean(palletGuid),
    staleTime: 5_000,
  });
  const pallet = query.data ?? null;
  const palletRef = useRef(pallet);
  palletRef.current = pallet;
  const apply = useCallback(
    (next: PackPalletDetail) => {
      palletRef.current = next;
      queryClient.setQueryData(palletKey(palletGuid), next);
      void queryClient.invalidateQueries({ queryKey: ["packing", "pallets"] });
      void queryClient.invalidateQueries({ queryKey: ["packing", "cartons"] });
      void queryClient.invalidateQueries({ queryKey: ["packing", "incoming"] });
    },
    [palletGuid, queryClient],
  );

  const goBack = () => (router.canGoBack() ? router.back() : router.replace(routes.home));

  // 扫码串行执行：连扫多只箱时不丢码。
  const enqueue = useCallback((task: () => Promise<void>) => {
    setPending((count) => count + 1);
    queueRef.current = queueRef.current
      .then(task)
      .catch(() => undefined)
      .finally(() => setPending((count) => Math.max(0, count - 1)));
  }, []);

  const addCarton = useCallback(
    async (code: string, allowMismatch: boolean) => {
      const before = new Set((palletRef.current?.cartons ?? []).map((carton) => carton.cartonGuid));
      try {
        const next = await addCartonToPallet(palletGuid, code, allowMismatch);
        apply(next);
        setBlocked(null);
        const added = next.cartons.find((carton) => !before.has(carton.cartonGuid));
        if (added) {
          setLastAdded(added.cartonGuid);
          playScanFeedbackSound("added");
        } else {
          // 同一只箱重复扫：后端按成功处理，这里只提示。
          playScanFeedbackSound("found");
          setSnackbar(t("pallet.alreadyOn"));
        }
      } catch (error) {
        const info = readPackingError(error);
        const reason = palletBlockReason(info.code);
        if (reason) {
          playScanFeedbackSound("blocked");
          setBlocked({
            reason: reason === "DESTINATION_MISMATCH" && allowMismatch ? "managerOnly" : reason,
            code,
            carton: info.blockedCarton,
          });
          return;
        }
        playScanFeedbackSound(info.code === "CARTON_NOT_FOUND" ? "not_found" : "error");
        setSnackbar(info.code === "CARTON_NOT_FOUND" ? t("pallet.unknownCarton", { code }) : packingErrorMessage(error, t, language));
      }
    },
    [apply, language, palletGuid, t],
  );

  const handleScan = useCallback(
    (raw: string) => {
      const code = raw.trim();
      if (!code) return;
      setScanText("");
      enqueue(() => addCarton(code, false));
    },
    [addCarton, enqueue],
  );

  // 账号的地点范围还没加载出来时先转圈：能不能改这个托盘要靠它判断。
  const mode = pallet && scope.scope ? palletViewMode(pallet, scope.ownerCodes) : null;
  const building = mode === "editable" && pallet?.status === PALLET_STATUS.building;
  const sealed = mode === "editable" && pallet?.status === PALLET_STATUS.sealed;
  const hid = useHidBarcodeScanner({
    enabled: focused && Boolean(building) && !inputFocused && !cameraVisible && sheet === null,
    onScan: handleScan,
  });

  const runSaving = async (task: () => Promise<void>) => {
    if (saving) return;
    setSaving(true);
    setSheetError("");
    try {
      await task();
    } catch (error) {
      const message = packingErrorMessage(error, t, language);
      setSheetError(message);
      if (sheet === null) setSnackbar(message);
    } finally {
      setSaving(false);
    }
  };

  const closeDestination = () => {
    if (returnToSealRef.current) {
      returnToSealRef.current = false;
      setSheet("seal");
    } else {
      setSheet(null);
    }
  };
  const saveDestination = (value: DestinationFormValue) =>
    runSaving(async () => {
      if (!pallet) return;
      // 托盘头整体覆盖：重量、备注带回现值（备注在这个弹层里不显示，单独改）。
      apply(
        await updatePalletHeader(pallet.palletGuid, {
          ...toDestinationRequest(value),
          consignmentNo: value.consignmentNo.trim() || null,
          weightKg: pallet.weightKg,
          remark: pallet.remark,
        }),
      );
      closeDestination();
    });

  const confirmSeal = (input: { weightKg: number | null; copies: number; print: boolean }) =>
    runSaving(async () => {
      if (!pallet) return;
      const sealedPallet = await sealPallet(pallet.palletGuid, input.weightKg);
      apply(sealedPallet);
      setSheet(null);
      if (!input.print) {
        setSnackbar(t("seal.pallet.done"));
        return;
      }
      try {
        await printPalletLabel(sealedPallet, input.copies, smallLabel);
        setSnackbar(t("seal.printed", { count: input.copies }));
      } catch (error) {
        // 封托已成功，打印失败不回滚，可在本页补打。
        setSnackbar(t("print.sealedButFailed", { detail: printErrorDetail(error) }));
      }
    });

  const reprint = () =>
    runSaving(async () => {
      if (!pallet) return;
      try {
        await printPalletLabel(pallet, DEFAULT_PALLET_COPIES, smallLabel);
        setSnackbar(t("seal.printed", { count: DEFAULT_PALLET_COPIES }));
      } catch (error) {
        setSnackbar(t("print.failed", { detail: printErrorDetail(error) }));
      }
    });

  const reopen = () =>
    Alert.alert(t("palletSealed.reopenTitle"), t("palletSealed.reopenBody"), [
      { text: t("actions.cancel"), style: "cancel" },
      {
        text: t("palletSealed.reopen"),
        onPress: () => {
          if (!pallet || saving) return;
          setSaving(true);
          reopenPallet(pallet.palletGuid)
            .then(apply)
            .catch((error: unknown) => {
              // 403：打开页面以后权限被收回了；按钮本来只对有权限的人显示。
              const info = readPackingError(error);
              setSnackbar(
                info.status === 403 || info.code === "PACKING_NOT_ALLOWED"
                  ? t("palletSealed.reopenDenied")
                  : packingErrorMessage(error, t, language),
              );
            })
            .finally(() => setSaving(false));
        },
      },
    ]);

  /**
   * 撤销发出 / 撤销签收（整托）。只有启用了库存的分店有，入口只认托盘详情里服务端给的标记，权限和重新开托同一档。
   * 撤销发出：整托回到本店存放；撤销签收：整托退回「在路上」、还给发出方。两样都把当时记的库存一并冲回。
   */
  const undo = (kind: "dispatch" | "receive") => {
    if (!pallet) return;
    Alert.alert(t(`undo.${kind}`), t(kind === "dispatch" ? "undo.dispatchPalletBody" : "undo.receivePalletBody"), [
      { text: t("actions.cancel"), style: "cancel" },
      {
        text: t(`undo.${kind}`),
        style: "destructive",
        onPress: () => {
          if (saving) return;
          setSaving(true);
          (kind === "dispatch" ? undoDispatchPallet(pallet.palletGuid) : undoReceivePallet(pallet.palletGuid))
            .then((updated) => {
              // 页面按返回的状态自动切换：撤销发出回到「已封托」，撤销签收变成「发给你、还没签收」。
              apply(updated);
              playScanFeedbackSound("added");
              setSnackbar(t(kind === "dispatch" ? "undo.dispatchPalletDone" : "undo.receivePalletDone"));
            })
            .catch((error: unknown) => setSnackbar(undoErrorMessage(error, t, language)))
            .finally(() => setSaving(false));
        },
      },
    ]);
  };

  const removeCarton = (carton: PackCartonSummary) =>
    Alert.alert(t("pallet.removeTitle"), t("pallet.removeBody", { cartonNo: carton.cartonNo }), [
      { text: t("actions.cancel"), style: "cancel" },
      {
        text: t("pallet.remove"),
        style: "destructive",
        onPress: () =>
          enqueue(async () => {
            try {
              apply(await removeCartonFromPallet(palletGuid, carton.cartonGuid));
            } catch (error) {
              setSnackbar(packingErrorMessage(error, t, language));
            }
          }),
      },
    ]);

  const confirmVoid = () =>
    Alert.alert(t("pallet.voidTitle"), t("pallet.voidBody", { palletNo: pallet?.palletNo ?? "" }), [
      { text: t("actions.cancel"), style: "cancel" },
      {
        text: t("pallet.void"),
        style: "destructive",
        onPress: () =>
          enqueue(async () => {
            try {
              apply(await voidPallet(palletGuid));
              goBack();
            } catch (error) {
              setSnackbar(packingErrorMessage(error, t, language));
            }
          }),
      },
    ]);

  const dispatch = () => {
    if (!pallet) return;
    Alert.alert(
      t("palletSealed.dispatchTitle"),
      t("palletSealed.dispatchBody", {
        palletNo: pallet.palletNo,
        cartons: pallet.cartonCount,
        target: destinationText(pallet.destination, t, pallet.ownerCode),
      }),
      [
        { text: t("actions.cancel"), style: "cancel" },
        {
          text: t("palletSealed.dispatch"),
          onPress: () =>
            void runSaving(async () => {
              // 发出后托盘和箱一起变成在路上，页面按返回的状态自动切到只读。
              apply(await dispatchPallet(pallet.palletGuid));
              playScanFeedbackSound("added");
              setSnackbar(t("palletSealed.dispatched"));
            }),
        },
      ],
    );
  };

  const openDestination = (fromSeal: boolean) => {
    returnToSealRef.current = fromSeal;
    setSheetError("");
    setSheet("destination");
  };

  const stateKey =
    !pallet || !mode
      ? null
      : mode === "editable"
        ? palletDisplayState(pallet, pallet.ownerCode)
        : mode === "incoming"
          ? "incoming"
          : mode;
  const totalWeight = pallet ? sumCartonWeight(pallet.cartons) : null;
  const summary = pallet
    ? t("counts.palletSummary", { cartons: pallet.cartonCount, sku: pallet.skuCount, pieces: pallet.pieceCount })
    : "";

  return (
    <SafeAreaView edges={["top", "bottom", "left", "right"]} style={packStyles.screen}>
      <PickHeader showBleScanner
        title={sealed ? t("palletSealed.title") : building ? t("pallet.title") : t("pallet.titleReadonly")}
        subtitle={pallet?.palletNo}
        onBack={goBack}
        backLabel={t("actions.back")}
        right={
          pallet && stateKey ? (
            <Tag
              tone={
                stateKey === "building" || stateKey === "toDispatch"
                  ? "blue"
                  : stateKey === "stored"
                    ? "green"
                    : stateKey === "outgoing" || stateKey === "incoming"
                      ? "orange"
                      : "gray"
              }
              label={t(`palletState.${stateKey}`)}
            />
          ) : null
        }
      />
      {!pallet || !mode ? (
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
      ) : pallet.status === PALLET_STATUS.voided ? (
        <EmptyState title={t("pallet.voided")} actionLabel={t("actions.back")} onAction={goBack} />
      ) : !building && !sealed ? (
        <PalletReadOnlyView
          pallet={pallet}
          mode={mode === "editable" ? "readonly" : mode}
          saving={saving}
          onReprint={() => void reprint()}
          onOpenCarton={(cartonGuid) => router.push(routes.carton(cartonGuid))}
          onReceive={() => router.push(routes.receive(pallet.palletNo))}
          onUndoDispatch={pallet.canUndoDispatch && scope.canReopenAt(pallet.ownerCode) ? () => undo("dispatch") : undefined}
        />
      ) : (
        <>
          <ScrollView contentContainerStyle={packStyles.body} keyboardShouldPersistTaps="handled">
            <View style={packStyles.cardList}>
              <UnitRow
                icon={
                  pallet.destination.carrierName
                    ? "truck-outline"
                    : pallet.destination.destinationType === DESTINATION_TYPE.warehouse
                      ? "warehouse"
                      : pallet.destination.destinationType === DESTINATION_TYPE.store
                        ? "storefront-outline"
                        : pallet.destination.destinationType === DESTINATION_TYPE.local
                          ? "archive-outline"
                          : "map-marker-question-outline"
                }
                tone="blue"
                title={destinationText(pallet.destination, t, pallet.ownerCode)}
                subtitle={
                  [
                    t("fields.destination"),
                    pallet.consignmentNo ? t("pallet.consignment", { no: pallet.consignmentNo }) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                }
                right={
                  <Button compact mode="contained-tonal" onPress={() => openDestination(false)}>
                    {t("pallet.change")}
                  </Button>
                }
              />
              <KeyValueRow
                multiline
                label={t("remark.label")}
                value={pallet.remark}
                placeholder={t("remark.add")}
                onPress={() => {
                  setSheetError("");
                  setSheet("remark");
                }}
              />
            </View>

            {building ? (
              <ScanBar
                value={scanText}
                onChangeText={setScanText}
                onSubmit={handleScan}
                placeholder={t("pallet.scanPlaceholder")}
                inputLabel={t("pallet.scanPlaceholder")}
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
            ) : (
              <View style={packStyles.cardList}>
                {isShippableDestination(pallet.destination) ? (
                  <UnitRow
                    icon="truck-delivery-outline"
                    tone="orange"
                    title={t("palletSealed.dispatch")}
                    subtitle={t("palletSealed.dispatchHint", { target: destinationText(pallet.destination, t, pallet.ownerCode) })}
                    right={<Chevron />}
                    onPress={dispatch}
                  />
                ) : null}
                <KeyValueRow
                  first={!isShippableDestination(pallet.destination)}
                  label={t("fields.location")}
                  value={pallet.locationCode}
                  placeholder={t("sealed.noLocation")}
                  onPress={() => {
                    setSheetError("");
                    setSheet("location");
                  }}
                />
                <KeyValueRow
                  label={t("fields.sealedBy")}
                  value={[pallet.sealedByName, formatLocalTime(pallet.sealedAtUtc)].filter(Boolean).join(" · ") || "—"}
                />
                {pallet.weightKg != null ? (
                  <KeyValueRow label={t("seal.weight")} value={`${formatWeight(pallet.weightKg)} kg`} />
                ) : null}
                {pallet.canUndoReceive && scope.canReopenAt(pallet.ownerCode) ? (
                  // 只认服务端给的标记：没启用库存的分店、签收后动过的托盘、旧后端都没有，这一行不出现。
                  <UnitRow
                    divider
                    icon="undo-variant"
                    tone="orange"
                    title={t("undo.receive")}
                    subtitle={t("undo.receiveHint", { origin: pallet.originName || pallet.originCode })}
                    right={<Chevron />}
                    onPress={() => undo("receive")}
                  />
                ) : null}
              </View>
            )}

            {blocked ? (
              <BlockedBanner
                blocked={blocked}
                palletDestination={destinationText(pallet.destination, t, pallet.ownerCode)}
                busy={pending > 0}
                onDismiss={() => setBlocked(null)}
                onAddAnyway={() => {
                  const code = blocked.code;
                  enqueue(() => addCarton(code, true));
                }}
                onOpenCarton={(cartonGuid) => router.push(routes.carton(cartonGuid))}
              />
            ) : null}

            <SectionTitle title={t("pallet.cartons")} right={summary} />
            {pallet.cartons.length === 0 ? (
              <EmptyState title={t("pallet.emptyTitle")} description={t("pallet.emptyHint")} />
            ) : (
              <View style={packStyles.cardList}>
                {pallet.cartons.map((carton, index) => (
                  <UnitRow
                    key={carton.cartonGuid}
                    divider={index > 0}
                    icon="package-variant-closed"
                    tone={carton.cartonGuid === lastAdded ? "green" : "gray"}
                    title={carton.cartonNo}
                    monoTitle
                    subtitle={[
                      t("counts.skuPieces", { sku: carton.skuCount, pieces: carton.pieceCount }),
                      carton.weightKg != null ? `${formatWeight(carton.weightKg)} kg` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    note={carton.remark ? t("remark.inline", { text: carton.remark }) : null}
                    onPress={() => router.push(routes.carton(carton.cartonGuid))}
                    right={
                      <>
                        {carton.cartonGuid === lastAdded ? <Tag tone="green" icon="check" label={t("pallet.justAdded")} /> : null}
                        {building ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t("pallet.removeLabel", { cartonNo: carton.cartonNo })}
                            onPress={() => removeCarton(carton)}
                            hitSlop={8}
                            style={styles.removeButton}
                          >
                            <MaterialCommunityIcons name="close" size={20} color={PACK_COLORS.inkMuted} />
                          </Pressable>
                        ) : null}
                      </>
                    }
                  />
                ))}
              </View>
            )}
            {building && pallet.cartons.length === 0 ? (
              <Pressable accessibilityRole="button" onPress={confirmVoid} style={styles.voidLink}>
                <Text style={styles.voidText}>{t("pallet.void")}</Text>
              </Pressable>
            ) : null}
          </ScrollView>

          <View style={packStyles.bar}>
            <View style={packStyles.barRow}>
              <Text style={packStyles.muted}>
                {t("pack.total")}{" "}
                <Text style={packStyles.strong}>
                  {t("counts.cartonPieces", { cartons: pallet.cartonCount, pieces: pallet.pieceCount })}
                </Text>
              </Text>
              {totalWeight != null ? <Text style={packStyles.muted}>{t("pallet.totalWeight", { weight: formatWeight(totalWeight) })}</Text> : null}
            </View>
            {building ? (
              <View style={packStyles.buttons}>
                <Button mode="outlined" onPress={goBack} style={[packStyles.button, packStyles.flexSmall]} contentStyle={packStyles.buttonContent}>
                  {t("pack.leave")}
                </Button>
                <Button
                  mode="contained"
                  icon="printer"
                  disabled={pallet.cartons.length === 0 || pending > 0}
                  onPress={() => {
                    setSheetError("");
                    setSheet("seal");
                  }}
                  style={[packStyles.button, packStyles.flex]}
                  contentStyle={packStyles.buttonContent}
                >
                  {t("pallet.seal")}
                </Button>
              </View>
            ) : (
              <View style={packStyles.buttons}>
                <Button
                  mode="outlined"
                  icon="printer"
                  disabled={saving}
                  onPress={() => void reprint()}
                  style={[packStyles.button, packStyles.flex]}
                  contentStyle={packStyles.buttonContent}
                >
                  {t("sealed.reprint")}
                </Button>
                {scope.canReopenAt(pallet.ownerCode) ? (
                  <Button
                    mode="outlined"
                    icon="lock-open-variant-outline"
                    disabled={saving}
                    onPress={reopen}
                    style={[packStyles.button, packStyles.flex]}
                    contentStyle={packStyles.buttonContent}
                  >
                    {t("palletSealed.reopen")}
                  </Button>
                ) : null}
              </View>
            )}
          </View>

          <DestinationSheet
            visible={sheet === "destination"}
            kind="pallet"
            ownerCode={pallet.ownerCode}
            title={t("destination.palletTitle")}
            confirmLabel={t("actions.confirm")}
            initial={destinationFormOf(pallet.destination, { consignmentNo: pallet.consignmentNo ?? "" })}
            saving={saving}
            errorMessage={sheetError}
            onDismiss={closeDestination}
            onConfirm={(value) => void saveDestination(value)}
          />
          <RemarkSheet
            visible={sheet === "remark"}
            title={t("remark.palletTitle")}
            subtitle={pallet.palletNo}
            hint={t("remark.palletHint")}
            initial={pallet.remark}
            saving={saving}
            errorMessage={sheetError}
            onDismiss={() => setSheet(null)}
            onSave={(remark) =>
              void runSaving(async () => {
                apply(await setPalletRemark(pallet.palletGuid, remark));
                setSheet(null);
                setSnackbar(remark ? t("remark.saved") : t("remark.removed"));
              })
            }
          />
          <SealSheet
            visible={sheet === "seal"}
            kind="pallet"
            preview={(copies) => palletLabelPreview(buildPalletLabelPayload(pallet, new Date()), copies)}
            destinationText={destinationText(pallet.destination, t, pallet.ownerCode)}
            initialWeightKg={pallet.weightKg ?? totalWeight}
            defaultCopies={DEFAULT_PALLET_COPIES}
            smallLabel={smallLabel}
            onToggleSmallLabel={toggleSmallLabel}
            saving={saving}
            errorMessage={sheetError}
            onDismiss={() => setSheet(null)}
            onChangeDestination={() => openDestination(true)}
            onConfirm={(input) => void confirmSeal(input)}
          />
          <LocationPickerSheet
            visible={sheet === "location"}
            ownerCode={pallet.ownerCode}
            isManager={scope.isManager}
            title={t("palletSealed.putToLocation")}
            subtitle={t("sealed.locationSheetHint")}
            selected={pallet.locationCode}
            allowClear={Boolean(pallet.locationCode)}
            saving={saving}
            errorMessage={sheetError}
            onDismiss={() => setSheet(null)}
            onSelect={(code) =>
              void runSaving(async () => {
                const next = await setPalletLocation(pallet.palletGuid, code);
                apply(next);
                setSheet(null);
                setSnackbar(next.locationCode ? t("sealed.locationSaved", { location: next.locationCode }) : t("sealed.locationCleared"));
              })
            }
          />
        </>
      )}

      <PickCameraSheet
        visible={cameraVisible}
        title={t("pallet.cameraTitle")}
        onDismiss={() => setCameraVisible(false)}
        onBarcode={handleScan}
      />
      <Snackbar visible={Boolean(snackbar)} onDismiss={() => setSnackbar("")} duration={3500}>
        {snackbar}
      </Snackbar>
      {hid.textInputProps ? (
        <TextInput {...hid.textInputProps} style={packStyles.hiddenInput} accessible={false} importantForAccessibility="no-hide-descendants" />
      ) : null}
    </SafeAreaView>
  );
}

/** 加入托盘被拦下：用后端带回的那只箱说明原因；去向不一致可「仍然加入」，非经理会再次被拒并照实提示。 */
function BlockedBanner({
  blocked,
  palletDestination,
  busy,
  onDismiss,
  onAddAnyway,
  onOpenCarton,
}: {
  blocked: BlockedScan;
  palletDestination: string;
  busy: boolean;
  onDismiss: () => void;
  onAddAnyway: () => void;
  onOpenCarton: (cartonGuid: string) => void;
}) {
  const { t } = useAppTranslation("packing");
  const carton = blocked.carton;
  const cartonNo = carton?.cartonNo ?? blocked.code.toUpperCase();
  const message =
    blocked.reason === "CARTON_NOT_SEALED"
      ? t("pallet.blockedNotSealed", { cartonNo })
      : blocked.reason === "CARTON_ON_OTHER_PALLET"
        ? t("pallet.blockedOtherPallet", { cartonNo, palletNo: carton?.palletNo ?? "—" })
        : blocked.reason === "managerOnly"
          ? t("pallet.blockedManagerOnly", { cartonNo })
          : t("pallet.blockedMismatch", {
              cartonNo,
              cartonDestination: carton ? destinationText(carton.destination, t, carton.ownerCode) : "—",
              palletDestination,
            });
  return (
    <WarningCard>
      <View style={styles.bannerRow} accessibilityLiveRegion="assertive">
        <MaterialCommunityIcons name="alert-outline" size={18} color={PACK_COLORS.warning} />
        <Text style={styles.bannerText}>{message}</Text>
      </View>
      <View style={packStyles.buttons}>
        <Button compact mode="outlined" onPress={onDismiss} style={packStyles.flex}>
          {blocked.reason === "DESTINATION_MISMATCH" ? t("pallet.skip") : t("pallet.dismiss")}
        </Button>
        {blocked.reason === "DESTINATION_MISMATCH" ? (
          <Button compact mode="outlined" textColor={PACK_COLORS.warning} disabled={busy} onPress={onAddAnyway} style={packStyles.flex}>
            {t("pallet.addAnywayManager")}
          </Button>
        ) : null}
        {blocked.reason === "CARTON_NOT_SEALED" && carton ? (
          <Button compact mode="outlined" onPress={() => onOpenCarton(carton.cartonGuid)} style={packStyles.flex}>
            {t("pallet.openCarton")}
          </Button>
        ) : null}
      </View>
    </WarningCard>
  );
}

const styles = StyleSheet.create({
  removeButton: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  bannerRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 19, color: PACK_COLORS.warningText },
  voidLink: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  voidText: { fontSize: 13, color: PACK_COLORS.danger },
});
