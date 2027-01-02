import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { useRouter, type Href } from "expo-router";
import { PACK_COLORS, packStyles, SectionTitle } from "@/modules/packing/components/pack-ui";
import { joinParts, momentLabel } from "../labels";
import { countHref } from "../routes";
import { replay, waitingCount } from "./draft";
import { countName } from "./labels";
import { offlineStoreOf } from "./logic";
import type { CountState } from "./session";
import { useStocktakeText } from "./text";

/** 这台手机上没盘完的单：断网打不开区域列表、分店列表的时候，也能点进去接着录。 */
export function PhoneCounts({ counts }: { counts: readonly CountState[] }) {
  const { t, tr } = useStocktakeText();
  const router = useRouter();
  return (
    <>
      <SectionTitle title={t("areas.onPhone")} />
      <View style={packStyles.cardList}>
        {counts.map(({ local, sheet, draft }, index) => {
          const waiting = waitingCount(draft);
          const total = replay(sheet?.lines ?? [], draft.entries).length;
          // 分店取不到时手边没有「今天」，按手机的日期写。
          const startedAt = momentLabel(local.startedAt, offlineStoreOf(local.storeCode).today, tr);
          return (
            <Pressable
              key={local.countGuid}
              accessibilityRole="button"
              onPress={() => router.push(countHref(local.storeCode, local.countGuid) as Href)}
              style={({ pressed }) => [styles.row, index > 0 ? styles.divider : null, pressed ? styles.pressed : null]}
            >
              <View style={styles.text}>
                <Text numberOfLines={2} style={styles.title}>{countName(local, t, tr)}</Text>
                <Text style={packStyles.muted}>
                  {joinParts(startedAt, t("areas.counting", { count: total }), waiting > 0 && t("waiting", { count: waiting }))}
                </Text>
              </View>
              <Text style={styles.link}>{t("areas.continue")}</Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PACK_COLORS.outlineMuted },
  pressed: { opacity: 0.6 },
  text: { flex: 1, minWidth: 0 },
  title: { fontSize: 15, lineHeight: 21, fontWeight: "600", color: PACK_COLORS.ink },
  link: { fontSize: 14, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.action },
});
