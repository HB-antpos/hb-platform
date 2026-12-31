import { StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { formatStamp, lastModification } from "../packing-logic";
import type { PackCartonSummary } from "../types";
import { PACK_COLORS } from "./pack-ui";

/** 列表卡片底部：备注（有才显示）、创建人和最近修改人，各带日期时间。箱和托盘共用；建好后没改过只显示创建。 */
export function UnitMeta({
  unit,
}: {
  unit: Pick<PackCartonSummary, "remark" | "createdByName" | "createdAtUtc" | "updatedByName" | "updatedAtUtc">;
}) {
  const { t, language } = useAppTranslation("packing");
  const modified = lastModification(unit);
  // 三行的标签列对齐：英文单词比中文宽。
  const labelStyle = [styles.label, language.startsWith("zh") ? styles.labelZh : styles.labelEn];
  return (
    <View style={styles.wrap}>
      {unit.remark ? (
        <View style={styles.row}>
          <Text style={labelStyle}>{t("remark.label")}</Text>
          <Text numberOfLines={2} style={styles.remark}>
            {unit.remark}
          </Text>
        </View>
      ) : null}
      <View style={styles.row}>
        <Text style={labelStyle}>{t("meta.created")}</Text>
        <Text numberOfLines={1} style={styles.name}>
          {unit.createdByName || t("meta.unknown")}
        </Text>
        <Text style={styles.time}>{formatStamp(unit.createdAtUtc)}</Text>
      </View>
      {modified ? (
        <View style={styles.row}>
          <Text style={labelStyle}>{t("meta.updated")}</Text>
          <Text numberOfLines={1} style={[styles.name, modified.name ? null : styles.unknown]}>
            {modified.name || t("meta.unknown")}
          </Text>
          <Text style={styles.time}>{formatStamp(modified.at)}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: 2,
    paddingTop: 8,
    paddingBottom: 8,
    marginTop: 2,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: PACK_COLORS.outlineMuted,
  },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  label: { fontSize: 12, lineHeight: 18, color: PACK_COLORS.textSecondary },
  labelZh: { minWidth: 24 },
  labelEn: { minWidth: 50 },
  remark: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: PACK_COLORS.ink },
  name: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 18, fontWeight: "600", color: PACK_COLORS.ink },
  unknown: { fontWeight: "400", color: PACK_COLORS.textSecondary },
  time: { fontSize: 12, lineHeight: 18, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
});
