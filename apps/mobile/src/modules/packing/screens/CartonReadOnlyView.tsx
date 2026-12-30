import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useRouter } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { printErrorDetail } from "../packing-errors";
import { formatLocalTime, type ViewMode } from "../packing-logic";
import { usePackPreferences } from "../pack-preferences";
import { printCartonLabel } from "../pack-print";
import { usePackRoutes } from "../use-pack-side";
import type { PackCartonDetail } from "../types";
import { PackProductRow } from "../components/ProductViews";
import { destinationText } from "../components/destination-text";
import { KeyValueRow, PACK_COLORS, SectionTitle, packStyles } from "../components/pack-ui";

/**
 * 只读的箱：已发出（等对方签收）、发给本店在路上（去签收）、对方已签收，以及其他看得到但不归你的箱。
 * 发出后发出方不能再改，后端也会拒绝。
 */
export function CartonReadOnlyView({
  carton,
  mode,
  onMessage,
}: {
  carton: PackCartonDetail;
  mode: Exclude<ViewMode, "editable">;
  onMessage: (message: string) => void;
}) {
  const { t } = useAppTranslation("packing");
  const router = useRouter();
  // 跳转留在当前入口（仓库打包 / 分店打包）的路由栈里。
  const routes = usePackRoutes();
  const smallLabel = usePackPreferences((state) => state.smallLabel);
  const [printing, setPrinting] = useState(false);
  const target = destinationText(carton.destination, t, carton.ownerCode);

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
          <PackProductRow key={item.productCode} product={item} quantity={item.quantity} divider={index > 0} />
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
          disabled={printing}
          onPress={() => void reprint()}
          style={packStyles.button}
          contentStyle={packStyles.buttonContent}
        >
          {t("sealed.reprint")}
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
