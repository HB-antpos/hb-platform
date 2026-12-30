import { StyleSheet, View, useWindowDimensions } from "react-native";
import { ActivityIndicator, Button, Text } from "react-native-paper";
import { useQuery } from "@tanstack/react-query";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_SPACING } from "@/shared/theme/tokens";
import { fetchCarton } from "../api";
import { packingErrorMessage } from "../packing-errors";
import { itemsByQuantity, productCodesText } from "../packing-logic";
import type { PackCartonSummary } from "../types";
import { PackThumb } from "./ProductViews";
import { MONO_FONT, PACK_COLORS, packStyles } from "./pack-ui";

const GRID_GAP = 8;
/** BusinessSheet 在大屏上的最大宽度。 */
const SHEET_MAX_WIDTH = 680;

/**
 * 箱内商品图片合集：首页点一箱多款的图时弹出，每款一张，点一张再全屏看大图，关掉回到合集。
 * 列表接口只带件数最多的那款，全部商品在打开时才取，和箱页共用同一份缓存。
 */
export function CartonGallerySheet({ carton, onDismiss }: { carton: PackCartonSummary | null; onDismiss: () => void }) {
  const { t, language } = useAppTranslation("packing");
  const { width } = useWindowDimensions();
  const cartonGuid = carton?.cartonGuid ?? "";
  const query = useQuery({
    queryKey: ["packing", "carton", cartonGuid],
    queryFn: ({ signal }) => fetchCarton(cartonGuid, signal),
    enabled: Boolean(cartonGuid),
    staleTime: 5_000,
  });
  const items = itemsByQuantity(query.data?.items ?? []);

  const inner = Math.min(width, SHEET_MAX_WIDTH) - HB_SPACING.md * 2;
  const columns = inner >= 520 ? 5 : 3;
  const cell = Math.floor((inner - GRID_GAP * (columns - 1)) / columns);

  return (
    <BusinessSheet
      visible={carton !== null}
      title={t("gallery.title")}
      subtitle={
        carton
          ? t("gallery.subtitle", {
              cartonNo: carton.cartonNo,
              // 打开时重新取过明细就用最新的数，避免别人刚改过箱里的商品。
              sku: query.data?.skuCount ?? carton.skuCount,
              pieces: query.data?.pieceCount ?? carton.pieceCount,
            })
          : undefined
      }
      onDismiss={onDismiss}
    >
      {query.isError && !query.data ? (
        <View style={styles.center}>
          <Text style={packStyles.errorText}>{packingErrorMessage(query.error, t, language)}</Text>
          <Button onPress={() => void query.refetch()}>{t("actions.retry")}</Button>
        </View>
      ) : !query.data ? (
        <ActivityIndicator style={styles.loading} />
      ) : (
        <View style={styles.grid}>
          {items.map((item) => {
            const name = item.productName || item.productCode;
            const pieces = t("counts.pieces", { count: item.quantity });
            return (
              <View key={item.productCode} style={{ width: cell }}>
                <View>
                  <PackThumb
                    uri={item.productImage}
                    size={cell}
                    label={name}
                    caption={`${productCodesText(item)} · ${pieces}`}
                    style={styles.tile}
                  />
                  <View style={styles.pieces} pointerEvents="none">
                    <Text style={styles.piecesText}>{pieces}</Text>
                  </View>
                </View>
                <Text numberOfLines={1} style={styles.name}>
                  {name}
                </Text>
                <Text numberOfLines={1} style={styles.code}>
                  {item.itemNumber || item.productCode}
                </Text>
              </View>
            );
          })}
        </View>
      )}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", gap: 8, paddingVertical: 24 },
  loading: { marginVertical: 48 },
  grid: { flexDirection: "row", flexWrap: "wrap", columnGap: GRID_GAP, rowGap: 14 },
  tile: { borderWidth: 1, borderColor: PACK_COLORS.outlineMuted },
  pieces: {
    position: "absolute",
    left: 4,
    top: 4,
    paddingHorizontal: 6,
    borderRadius: 6,
    backgroundColor: "rgba(255,255,255,0.88)",
  },
  piecesText: { fontSize: 12, lineHeight: 18, fontWeight: "600", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  name: { marginTop: 4, fontSize: 12.5, lineHeight: 17, fontWeight: "600", color: PACK_COLORS.ink },
  code: { fontFamily: MONO_FONT, fontSize: 11.5, lineHeight: 16, color: PACK_COLORS.textSecondary },
});
