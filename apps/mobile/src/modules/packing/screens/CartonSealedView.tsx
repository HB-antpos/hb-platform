import { useCallback, useState } from "react";
import { Alert, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useHidBarcodeScanner } from "@/modules/scanner/use-hid-barcode-scanner";
import { playScanFeedbackSound } from "@/modules/scanner/scan-sound";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import {
  addCartonToPallet,
  createCarton,
  createPallet,
  dispatchCarton,
  fetchPallets,
  reopenCarton,
  resolvePackCode,
  setCartonLocation,
  undoReceiveCarton,
} from "../api";
import { readPackingError } from "../api-normalization";
import { packingErrorMessage, printErrorDetail, undoErrorMessage } from "../packing-errors";
import {
  destinationLabel,
  destinationRequestOf,
  formatLocalTime,
  isShippableDestination,
  looksLikePackCode,
} from "../packing-logic";
import { usePackPreferences } from "../pack-preferences";
import { printCartonLabel } from "../pack-print";
import { usePackRoutes, usePackSide } from "../use-pack-side";
import { DESTINATION_TYPE, type PackCartonDetail } from "../types";
import { CopyCartonSheet } from "../components/CopyCartonSheet";
import { CodeEntrySheet } from "../components/EntrySheets";
import { LocationPickerSheet } from "../components/LocationPickerSheet";
import { CartonItemsCard } from "../components/ProductViews";
import { destinationText } from "../components/destination-text";
import { Chevron, KeyValueRow, PACK_COLORS, SectionTitle, UnitRow, packStyles } from "../components/pack-ui";

/**
 * 已封箱：箱里有什么（图、货号、条码、件数）、继续装下一箱（沿用去向）、发出（去向是其他分店 / 总仓）、
 * 放到存放位置（本店存放）、放上托盘；底部固定复制箱、补打标签、重新开箱。
 * 商品列表谁都能看；重新开箱只给有权限的人显示。发出后这只箱只读，等对方扫码签收。
 */
export function CartonSealedView({
  carton,
  focused,
  notice,
  isManager,
  canReopen,
  onApply,
  onReload,
  onEditDestination,
  onEditRemark,
  onMessage,
}: {
  carton: PackCartonDetail;
  focused: boolean;
  /** 刚封箱时的打印结果提示；从列表进入已封的箱时为空。 */
  notice: string | null;
  /** 能不能新增存放位置（店长）。 */
  isManager: boolean;
  /** 在这只箱所属的地点能不能重新开箱；没有权限就不显示按钮。 */
  canReopen: boolean;
  onApply: (carton: PackCartonDetail) => void;
  onReload: () => void;
  onEditDestination: () => void;
  onEditRemark: () => void;
  onMessage: (message: string) => void;
}) {
  const { t, language } = useAppTranslation("packing");
  const router = useRouter();
  // 跳转留在当前入口（仓库打包 / 分店打包）的路由栈里。
  const routes = usePackRoutes();
  // 复制箱是给分店「同一款货连着装很多箱」用的；总仓的箱跟着订货单走，不提供。
  const canCopy = usePackSide() === "store";
  const smallLabel = usePackPreferences((state) => state.smallLabel);
  const [sheet, setSheet] = useState<"pallet" | "location" | "copy" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sheetError, setSheetError] = useState("");
  const onPallet = Boolean(carton.palletGuid);
  const shippable = isShippableDestination(carton.destination);
  const unassigned = carton.destination.destinationType === DESTINATION_TYPE.unassigned;

  const buildingPallets = useQuery({
    queryKey: ["packing", "pallets", carton.ownerCode, "building", ""],
    queryFn: ({ signal }) => fetchPallets(carton.ownerCode, "building", "", signal),
    enabled: sheet === "pallet",
    staleTime: 10_000,
  });

  const run = async (key: string, task: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await task();
    } finally {
      setBusy(null);
    }
  };

  /** 把这只箱放上指定托盘；去向不一致时先问，店长才能放行。 */
  const putOnPallet = useCallback(
    async (palletGuid: string, palletNo: string, allowMismatch = false): Promise<void> => {
      try {
        await addCartonToPallet(palletGuid, carton.cartonNo, allowMismatch);
        playScanFeedbackSound("added");
        setSheet(null);
        onMessage(t("sealed.addedToPallet", { palletNo }));
        onReload();
      } catch (error) {
        playScanFeedbackSound("blocked");
        const info = readPackingError(error);
        if (info.code === "DESTINATION_MISMATCH" && !allowMismatch) {
          Alert.alert(t("pallet.mismatchTitle"), t("sealed.mismatchBody", { palletNo }), [
            { text: t("pallet.skip"), style: "cancel" },
            { text: t("pallet.addAnyway"), onPress: () => void putOnPallet(palletGuid, palletNo, true) },
          ]);
          return;
        }
        const message =
          info.code === "DESTINATION_MISMATCH" ? t("pallet.managerOnly") : packingErrorMessage(error, t, language);
        setSheetError(message);
        onMessage(message);
      }
    },
    [carton.cartonNo, language, onMessage, onReload, t],
  );

  const submitPalletCode = (code: string) =>
    run("pallet", async () => {
      setSheetError("");
      try {
        const resolved = await resolvePackCode(code);
        if (resolved.kind !== "pallet") {
          setSheetError(t("sealed.notPallet"));
          return;
        }
        await putOnPallet(resolved.guid, resolved.no);
      } catch (error) {
        setSheetError(
          readPackingError(error).code === "CODE_NOT_FOUND" ? t("sealed.notPallet") : packingErrorMessage(error, t, language),
        );
      }
    });

  const createPalletAndAdd = () =>
    run("newPallet", async () => {
      setSheetError("");
      try {
        // 新托盘沿用这只箱的所属地点和去向，直接放上去并进入组托盘页继续扫别的箱。
        const pallet = await createPallet({ ownerCode: carton.ownerCode, ...destinationRequestOf(carton.destination) });
        await addCartonToPallet(pallet.palletGuid, carton.cartonNo);
        setSheet(null);
        onReload();
        router.push(routes.pallet(pallet.palletGuid));
      } catch (error) {
        setSheetError(packingErrorMessage(error, t, language));
      }
    });

  const submitLocation = (code: string | null) =>
    run("location", async () => {
      setSheetError("");
      try {
        const updated = await setCartonLocation(carton.cartonGuid, code);
        onApply(updated);
        setSheet(null);
        onMessage(updated.locationCode ? t("sealed.locationSaved", { location: updated.locationCode }) : t("sealed.locationCleared"));
      } catch (error) {
        setSheetError(packingErrorMessage(error, t, language));
      }
    });

  const continueNext = () =>
    run("next", async () => {
      try {
        const next = await createCarton({
          ownerCode: carton.ownerCode,
          ...destinationRequestOf(carton.destination),
          orderGuid: carton.orderGuid,
        });
        router.replace(routes.carton(next.cartonGuid));
      } catch (error) {
        onMessage(packingErrorMessage(error, t, language));
      }
    });

  const dispatch = () =>
    Alert.alert(
      t("sealed.dispatchTitle"),
      t("sealed.dispatchBody", { cartonNo: carton.cartonNo, target: destinationText(carton.destination, t, carton.ownerCode) }),
      [
        { text: t("actions.cancel"), style: "cancel" },
        {
          text: t("sealed.dispatch"),
          onPress: () =>
            void run("dispatch", async () => {
              try {
                // 发出后这只箱只读，页面会按返回的状态自动切到「已发出」。
                onApply(await dispatchCarton(carton.cartonGuid));
                playScanFeedbackSound("added");
                onMessage(t("sealed.dispatched", { target: destinationLabel(carton.destination) ?? "" }));
              } catch (error) {
                onMessage(packingErrorMessage(error, t, language));
              }
            }),
        },
      ],
    );

  const reprint = () =>
    run("print", async () => {
      try {
        await printCartonLabel(carton, 1, smallLabel);
        onMessage(t("sealed.reprinted"));
      } catch (error) {
        onMessage(t("print.failed", { detail: printErrorDetail(error) }));
      }
    });

  const reopen = () =>
    Alert.alert(t("sealed.reopenTitle"), t("sealed.reopenBody"), [
      { text: t("actions.cancel"), style: "cancel" },
      {
        text: t("sealed.reopen"),
        onPress: () =>
          void run("reopen", async () => {
            try {
              onApply(await reopenCarton(carton.cartonGuid));
            } catch (error) {
              // 403：打开页面以后权限被收回了；按钮本来只对有权限的人显示。
              const info = readPackingError(error);
              onMessage(
                info.status === 403 || info.code === "PACKING_NOT_ALLOWED"
                  ? t("sealed.reopenDenied")
                  : packingErrorMessage(error, t, language),
              );
            }
          }),
      },
    ]);

  /**
   * 撤销签收：签收后原样没动的箱退回「在路上」、还给发出方，这次签收记的库存一并冲回。
   * 只有启用了库存的分店有（箱详情的 canUndoReceive），权限和重新开箱同一档。
   */
  const undoReceive = () =>
    Alert.alert(t("undo.receive"), t("undo.receiveCartonBody"), [
      { text: t("actions.cancel"), style: "cancel" },
      {
        text: t("undo.receive"),
        style: "destructive",
        onPress: () =>
          void run("undoReceive", async () => {
            try {
              // 箱还给发出方后不再归本店，页面按返回的状态自动切到「发给你、还没签收」。
              onApply(await undoReceiveCarton(carton.cartonGuid));
              playScanFeedbackSound("added");
              onMessage(t("undo.receiveCartonDone"));
            } catch (error) {
              onMessage(undoErrorMessage(error, t, language));
            }
          }),
      },
    ]);

  // 页面上直接扫：托盘标签 = 放上那个托盘；箱标签 = 打开那只箱。
  const handleScan = useCallback(
    async (raw: string) => {
      const code = raw.trim();
      if (!code) return;
      const kind = looksLikePackCode(code);
      if (!kind) {
        playScanFeedbackSound("not_found");
        onMessage(t("sealed.scanHint"));
        return;
      }
      try {
        const resolved = await resolvePackCode(code);
        if (resolved.kind === "carton") {
          playScanFeedbackSound("found");
          if (resolved.guid !== carton.cartonGuid) router.push(routes.carton(resolved.guid));
          return;
        }
        if (onPallet) {
          playScanFeedbackSound("blocked");
          onMessage(t("errors.CARTON_ON_OTHER_PALLET"));
          return;
        }
        await putOnPallet(resolved.guid, resolved.no);
      } catch (error) {
        playScanFeedbackSound("not_found");
        onMessage(packingErrorMessage(error, t, language));
      }
    },
    [carton.cartonGuid, language, onMessage, onPallet, putOnPallet, router, routes, t],
  );
  const hid = useHidBarcodeScanner({
    enabled: focused && sheet === null,
    // 请求在途只暂停交付、不拆原生按键监听：拆掉后连扫的下一枪会丢前几位，残码被当成新条码。
    paused: Boolean(busy),
    onScan: handleScan,
  });

  const sealedAt = formatLocalTime(carton.sealedAtUtc);
  const where = onPallet
    ? t("sealed.onPallet", { palletNo: carton.palletNo ?? "" })
    : carton.locationCode || t("sealed.noLocation");
  const target = destinationText(carton.destination, t, carton.ownerCode);

  return (
    <>
      <ScrollView contentContainerStyle={packStyles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.hero}>
          <View style={styles.check}>
            <MaterialCommunityIcons name="check" size={30} color={PACK_COLORS.success} />
          </View>
          <Text style={styles.cartonNo}>{carton.cartonNo}</Text>
          <Text style={styles.heroSub}>
            {t("counts.skuPieces", { sku: carton.skuCount, pieces: carton.pieceCount })}
            {notice ? ` · ${notice}` : ""}
          </Text>
        </View>

        {carton.items.length > 0 ? (
          <>
            <SectionTitle title={t("sealed.items")} />
            <CartonItemsCard items={carton.items} />
          </>
        ) : null}

        <View style={packStyles.cardList}>
          <KeyValueRow first label={t("fields.destination")} value={target} onPress={onPallet ? undefined : onEditDestination} />
          <KeyValueRow
            label={t("fields.location")}
            value={where}
            onPress={
              onPallet && carton.palletGuid
                ? () => router.push(routes.pallet(carton.palletGuid as string))
                : () => {
                    setSheetError("");
                    setSheet("location");
                  }
            }
          />
          <KeyValueRow
            multiline
            label={t("remark.label")}
            value={carton.remark}
            placeholder={t("remark.add")}
            onPress={onEditRemark}
          />
          {carton.orderNo ? <KeyValueRow label={t("fields.order")} value={carton.orderNo} /> : null}
          <KeyValueRow label={t("fields.sealedBy")} value={[carton.sealedByName, sealedAt].filter(Boolean).join(" · ") || "—"} />
        </View>

        <SectionTitle title={t("sealed.next")} />
        <View style={packStyles.cardList}>
          <UnitRow
            icon="package-variant"
            tone="blue"
            title={t("sealed.continueNext")}
            subtitle={
              carton.orderNo
                ? t("sealed.continueNextWithOrder", { destination: target, orderNo: carton.orderNo })
                : t("sealed.continueNextHint", { destination: target })
            }
            right={<Chevron />}
            onPress={() => void continueNext()}
          />
          {onPallet ? (
            <UnitRow
              divider
              icon="layers-triple-outline"
              tone="blue"
              title={t("sealed.openPallet")}
              subtitle={t("sealed.openPalletHint", { palletNo: carton.palletNo ?? "" })}
              right={<Chevron />}
              onPress={() => router.push(routes.pallet(carton.palletGuid as string))}
            />
          ) : (
            <>
              {shippable ? (
                <UnitRow
                  divider
                  icon="truck-delivery-outline"
                  tone="orange"
                  title={t("sealed.dispatch")}
                  subtitle={t("sealed.dispatchHint", { target })}
                  right={<Chevron />}
                  onPress={dispatch}
                />
              ) : (
                <UnitRow
                  divider
                  icon="map-marker-outline"
                  tone="green"
                  title={t("sealed.putToLocation")}
                  subtitle={t("sealed.putToLocationHint")}
                  right={<Chevron />}
                  onPress={() => {
                    setSheetError("");
                    setSheet("location");
                  }}
                />
              )}
              {unassigned ? (
                <UnitRow
                  divider
                  icon="map-marker-path"
                  title={t("sealed.chooseDestination")}
                  subtitle={t("sealed.chooseDestinationHint")}
                  right={<Chevron />}
                  onPress={onEditDestination}
                />
              ) : null}
              <UnitRow
                divider
                icon="layers-triple-outline"
                tone="blue"
                title={t("sealed.putOnPallet")}
                subtitle={t("sealed.putOnPalletHint")}
                right={<Chevron />}
                onPress={() => {
                  setSheetError("");
                  setSheet("pallet");
                }}
              />
            </>
          )}
          {carton.canUndoReceive && canReopen ? (
            // 只认服务端给的标记：没启用库存的分店、签收后动过的箱、旧后端都没有，这一行不出现。
            <UnitRow
              divider
              icon="undo-variant"
              tone="orange"
              title={t("undo.receive")}
              subtitle={t("undo.receiveHint", { origin: carton.originName || carton.originCode })}
              right={<Chevron />}
              onPress={undoReceive}
            />
          ) : null}
        </View>
      </ScrollView>

      {/* 固定在底部：箱内商品展开后页面变长，常用的三个操作仍然随手点得到。 */}
      <View style={packStyles.bar}>
        {canReopen && onPallet ? <Text style={[packStyles.muted, styles.reopenHint]}>{t("sealed.reopenOnPalletHint")}</Text> : null}
        <View style={packStyles.buttons}>
          {canCopy ? (
            <BarButton icon="content-copy" label={t("sealed.barCopy")} disabled={Boolean(busy)} onPress={() => setSheet("copy")} />
          ) : null}
          <BarButton
            icon="printer"
            label={t("sealed.barReprint")}
            loading={busy === "print"}
            disabled={Boolean(busy)}
            onPress={() => void reprint()}
          />
          {canReopen ? (
            <BarButton
              icon="lock-open-variant-outline"
              label={t("sealed.barReopen")}
              loading={busy === "reopen"}
              disabled={Boolean(busy) || onPallet}
              onPress={reopen}
            />
          ) : null}
        </View>
      </View>

      <CodeEntrySheet
        visible={sheet === "pallet"}
        title={t("sealed.putOnPallet")}
        subtitle={t("sealed.palletSheetHint")}
        placeholder={t("sealed.palletPlaceholder")}
        confirmLabel={t("sealed.putOnPalletConfirm")}
        saving={busy === "pallet" || busy === "newPallet"}
        errorMessage={sheetError}
        onDismiss={() => setSheet(null)}
        onSubmit={(code) => void submitPalletCode(code)}
      >
        <Button
          mode="contained-tonal"
          icon="plus"
          disabled={Boolean(busy)}
          onPress={() => void createPalletAndAdd()}
          style={packStyles.button}
          contentStyle={packStyles.buttonContent}
        >
          {t("sealed.newPalletAndAdd")}
        </Button>
        {(buildingPallets.data?.items.length ?? 0) > 0 ? (
          <>
            <SectionTitle title={t("sealed.buildingPallets")} />
            <View style={packStyles.cardList}>
              {(buildingPallets.data?.items ?? []).slice(0, 10).map((pallet, index) => (
                <UnitRow
                  key={pallet.palletGuid}
                  divider={index > 0}
                  icon="layers-triple-outline"
                  tone="blue"
                  title={pallet.palletNo}
                  monoTitle
                  subtitle={`${t("counts.cartonPieces", { cartons: pallet.cartonCount, pieces: pallet.pieceCount })} · ${destinationText(pallet.destination, t, pallet.ownerCode)}`}
                  right={<Chevron />}
                  onPress={() =>
                    void run("pallet", async () => {
                      setSheetError("");
                      await putOnPallet(pallet.palletGuid, pallet.palletNo);
                    })
                  }
                />
              ))}
            </View>
          </>
        ) : null}
      </CodeEntrySheet>
      <LocationPickerSheet
        visible={sheet === "location"}
        ownerCode={carton.ownerCode}
        isManager={isManager}
        title={t("sealed.putToLocation")}
        subtitle={t("sealed.locationSheetHint")}
        selected={carton.locationCode}
        allowClear={Boolean(carton.locationCode)}
        saving={busy === "location"}
        errorMessage={sheetError}
        onDismiss={() => setSheet(null)}
        onSelect={(code) => void submitLocation(code)}
      />
      <CopyCartonSheet
        visible={sheet === "copy"}
        carton={carton}
        onDismiss={() => setSheet(null)}
        onOpenCarton={(guid) => {
          setSheet(null);
          router.push(routes.carton(guid));
        }}
      />
      {hid.textInputProps ? (
        <TextInput {...hid.textInputProps} style={packStyles.hiddenInput} accessible={false} importantForAccessibility="no-hide-descendants" />
      ) : null}
    </>
  );
}

/** 底栏按钮：一行最多三个，收窄图标和文字的边距，320 宽也放得下。 */
function BarButton({
  icon,
  label,
  loading = false,
  disabled,
  onPress,
}: {
  icon: string;
  label: string;
  loading?: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      compact
      mode="outlined"
      icon={icon}
      loading={loading}
      disabled={disabled}
      onPress={onPress}
      style={[packStyles.button, packStyles.flex]}
      labelStyle={styles.barLabel}
      contentStyle={packStyles.buttonContent}
    >
      {label}
    </Button>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: "center", gap: 4, paddingVertical: 12 },
  check: { width: 56, height: 56, borderRadius: 28, backgroundColor: PACK_COLORS.successBg, alignItems: "center", justifyContent: "center" },
  cartonNo: { fontFamily: "monospace", fontSize: 20, lineHeight: 28, fontWeight: "700", color: PACK_COLORS.ink, marginTop: 8 },
  heroSub: { fontSize: 13, lineHeight: 18, color: PACK_COLORS.textSecondary, textAlign: "center" },
  barLabel: { marginHorizontal: 8, fontSize: 14 },
  reopenHint: { textAlign: "center" },
});
