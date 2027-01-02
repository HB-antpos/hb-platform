import { useState } from "react";
import { Alert, ScrollView, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useRouter } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { playScanFeedbackSound } from "@/modules/scanner/scan-sound";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { undoDispatchCarton } from "../api";
import { printErrorDetail, undoErrorMessage } from "../packing-errors";
import { formatLocalTime, setChildSummary, type ViewMode } from "../packing-logic";
import { usePackPreferences } from "../pack-preferences";
import { printCartonLabel } from "../pack-print";
import { usePackRoutes } from "../use-pack-side";
import type { PackCartonDetail } from "../types";
import { PackProductRow } from "../components/ProductViews";
import { destinationText } from "../components/destination-text";
import { KeyValueRow, PACK_COLORS, SectionTitle, packStyles } from "../components/pack-ui";

/**
 * 只读的箱：已发出（等对方签收）、发给本店在路上（去签收）、对方已签收，以及其他看得到但不归你的箱。
 * 发出后发出方不能再改，后端也会拒绝。启用了库存的分店发错了可以「撤销发出」，箱回到本店存放。
 */
export function CartonReadOnlyView({
  carton,
  mode,
  canUndo,
  onApply,
  onMessage,
}: {
  carton: PackCartonDetail;
  mode: Exclude<ViewMode, "editable">;
  /** 在这只箱所属的地点有没有撤销的权限（和重新开箱同一档）；能不能撤销还要看箱详情里的 canUndoDispatch。 */
  canUndo: boolean;
  onApply: (carton: PackCartonDetail) => void;
  onMessage: (message: string) => void;
}) {
  const { t, language } = useAppTranslation("packing");
  const router = useRouter();
  // 跳转留在当前入口（仓库打包 / 分店打包）的路由栈里。
  const routes = usePackRoutes();
  const smallLabel = usePackPreferences((state) => state.smallLabel);
  const [printing, setPrinting] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const target = destinationText(carton.destination, t, carton.ownerCode);
  // 只认服务端给的标记：没启用库存的分店、托盘上的箱、旧后端都没有，按钮不出现。
  const showUndoDispatch = mode === "outgoing" && carton.canUndoDispatch && canUndo;

  const undoDispatch = () =>
    Alert.alert(t("undo.dispatch"), t("undo.dispatchCartonBody"), [
      { text: t("actions.cancel"), style: "cancel" },
      {
        text: t("undo.dispatch"),
        style: "destructive",
        onPress: () => {
          if (undoing) return;
          setUndoing(true);
          undoDispatchCarton(carton.cartonGuid)
            .then((updated) => {
              // 箱回到本店存放，页面按返回的状态自动切回「已封箱」。
              onApply(updated);
              playScanFeedbackSound("added");
              onMessage(t("undo.dispatchCartonDone"));
            })
            .catch((error: unknown) => onMessage(undoErrorMessage(error, t, language)))
            .finally(() => setUndoing(false));
        },
      },
    ]);

  const reprint = async () => {
    if (printing) return;
    setPrinting(true);
    try {
      await printCartonLabel(carton, 1, smallLabel);
      onMessage(t("sealed.reprinted"));
    } catch (error) {
      onMessage(t("print.failed", { detail: printErrorDetail(error) }));
    } finally {
      setPrinting(false);
    }
  };

  const banner =
    mode === "outgoing"
      ? t("readonly.outgoing", { target })
      : mode === "incoming"
        ? t("readonly.incoming", { origin: carton.originName || carton.originCode })
        : mode === "received"
          ? t("readonly.received", { owner: carton.ownerName || carton.ownerCode, time: formatLocalTime(carton.receivedAtUtc) })
          : t("readonly.other");

  return (
    <ScrollView contentContainerStyle={packStyles.body}>
      <View style={[packStyles.card, mode === "received" ? styles.doneCard : styles.infoCard]}>
        <MaterialCommunityIcons
          name={mode === "received" ? "truck-check-outline" : "truck-delivery-outline"}
          size={22}
          color={mode === "received" ? PACK_COLORS.success : PACK_COLORS.action}
        />
        <Text style={styles.bannerText}>{banner}</Text>
      </View>

      <View style={packStyles.cardList}>
        <KeyValueRow first label={t("fields.origin")} value={carton.originName || carton.originCode} />
        <KeyValueRow label={t("fields.destination")} value={target} />
        {carton.remark ? <KeyValueRow multiline label={t("remark.label")} value={carton.remark} /> : null}
        {carton.palletNo && carton.palletGuid ? (
          <KeyValueRow
            label={t("fields.pallet")}
            value={carton.palletNo}
            onPress={() => router.push(routes.pallet(carton.palletGuid as string))}
          />
        ) : null}
        {carton.dispatchedAtUtc ? (
          <KeyValueRow
            label={t("fields.dispatchedBy")}
            value={[carton.dispatchedByName, formatLocalTime(carton.dispatchedAtUtc)].filter(Boolean).join(" · ")}
          />
        ) : null}
        {carton.receivedAtUtc ? (
          <KeyValueRow
            label={t("fields.receivedBy")}
            value={[carton.receivedByName, formatLocalTime(carton.receivedAtUtc)].filter(Boolean).join(" · ")}
          />
        ) : null}
      </View>

      <SectionTitle title={t("pack.items")} right={t("counts.skuPieces", { sku: carton.skuCount, pieces: carton.pieceCount })} />
      <View style={packStyles.cardList}>
        {carton.items.map((item, index) => (
          <PackProductRow
            key={item.productCode}
            product={item}
            quantity={item.quantity}
            note={setChildSummary(item, t("setChild.whole"))}
            divider={index > 0}
          />
        ))}
      </View>

      {mode === "incoming" ? (
        <Button
          mode="contained"
          icon="package-down"
          onPress={() => router.push(routes.receive(carton.cartonNo))}
          style={packStyles.button}
          contentStyle={packStyles.buttonContent}
        >
          {t("readonly.goReceive")}
        </Button>
      ) : null}
      {mode === "outgoing" ? (
        <Button
          mode="outlined"
          icon="printer"
          loading={printing}
          disabled={printing || undoing}
          onPress={() => void reprint()}
          style={packStyles.button}
          contentStyle={packStyles.buttonContent}
        >
          {t("sealed.reprint")}
        </Button>
      ) : null}
      {showUndoDispatch ? (
        <Button
          mode="outlined"
          icon="undo-variant"
          textColor={PACK_COLORS.danger}
          loading={undoing}
          disabled={undoing || printing}
          onPress={undoDispatch}
          style={packStyles.button}
          contentStyle={packStyles.buttonContent}
        >
          {t("undo.dispatch")}
        </Button>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  infoCard: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: PACK_COLORS.infoBg, borderColor: PACK_COLORS.infoBorder },
  doneCard: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: PACK_COLORS.successBg, borderColor: PACK_COLORS.successBorder },
  bannerText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink },
});
