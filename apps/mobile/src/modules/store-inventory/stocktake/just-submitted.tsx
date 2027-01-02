// 单品盘点交完一张、回来扫下一个时，上面写明刚才把哪个改成了几件；交错了点进去作废。
import { StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { useRouter, type Href } from "expo-router";
import { InlineAction, PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { countRecordHref } from "../routes";
import type { InventoryStore } from "../types";
import { ResultRow } from "./result-row";
import { useStocktakeText } from "./text";
import { useCount } from "./use-stocktake";

export function JustSubmitted({ store, countGuid }: { store: InventoryStore; countGuid: string }) {
  const { t } = useStocktakeText();
  const router = useRouter();
  const detail = useCount(countGuid).data;
  // 点进去作废了再回来，库存已经退回去了，不能还说改好了。
  if (detail && detail.count.status !== "submitted") return null;
  return (
    <View style={styles.block}>
      <View style={styles.head}>
        <Text style={[styles.title, packStyles.flex]}>{t("count.submitted")}</Text>
        <InlineAction icon="clipboard-text-outline" label={t("count.openRecord")} onPress={() => router.push(countRecordHref(store.storeCode, countGuid) as Href)} />
      </View>
      {detail?.lines.map((line) => <ResultRow key={line.lineGuid} line={line} today={store.today} />)}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { paddingHorizontal: 12, backgroundColor: PACK_COLORS.white },
  head: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontSize: 14, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.success },
});
