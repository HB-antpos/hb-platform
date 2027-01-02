import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { PACK_COLORS, packStyles, SectionTitle, Tag } from "@/modules/packing/components/pack-ui";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { adjustKindLabel, adjustReasonLabel, joinParts } from "../labels";
import { formatQuantity, formatSigned, timeOf } from "../logic";
import { storeInventoryKeys } from "../query-keys";
import { slotCode, slotName } from "../stocktake/labels";
import type { AdjustmentKind, InventoryStore, StockItem } from "../types";
import { LoadFailed } from "../ui";
import { refreshInventory } from "../use-store-inventory";
import { fetchAdjustments, undoAdjustment } from "./api";
import { signOf } from "./form";
import { useAdjustText } from "./text";
import type { Adjustment } from "./types";

/** 一家店一天登记不了这么多笔，一次取完不用翻页。 */
const PAGE_SIZE = 100;

/** 今天登记的，撤销过的也列着；登记错了从这里撤。 */
export function TodayList({ store, kinds, since, onUndone, onMessage }: {
  store: InventoryStore;
  kinds: readonly AdjustmentKind[];
  /** 提交没收到回音的时刻：只认那之后取到的清单。旧的里当然没有那一笔，留着会让人以为没记上、又登记一遍 */
  since: number;
  /** 撤完之后这个商品的库存 */
  onUndone: (stock: StockItem | undefined) => void;
  onMessage: (message: string) => void;
}) {
  const { t, tr, errorText } = useAdjustText();
  const { storeCode, today } = store;
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const { busy, run } = useSubmitLock();
  const query = useQuery({
    queryKey: storeInventoryKeys.adjustments(storeCode, today, kinds),
    queryFn: ({ signal }) => fetchAdjustments({ storeCode, kinds, date: today, page: 1, pageSize: PAGE_SIZE }, signal),
    enabled: focused,
    // 别的手机也在登记，每次打开都重新取。
    staleTime: 0,
  });

  const undo = (adjustment: Adjustment) => run(async () => {
    try {
      onUndone((await undoAdjustment(adjustment.adjustmentGuid)).stock);
      onMessage(t("undo.done"));
    } catch (error) {
      onMessage(errorText(error));
    }
    void refreshInventory(queryClient);
  });
  const confirmUndo = (adjustment: Adjustment) => Alert.alert(
    t("undo.title"),
    t("undo.message", { product: slotName(adjustment), quantity: formatQuantity(adjustment.quantity) }),
    [
      { text: tr("common:actions.cancel"), style: "cancel" },
      { text: t("undo.button"), style: "destructive", onPress: () => void undo(adjustment) },
    ],
  );

  const page = query.dataUpdatedAt < since ? undefined : query.data;
  const items = page?.items ?? [];
  return (
    <>
      <SectionTitle title={t("today")} right={page && items.length > 0 ? t("todayTotal", { count: page.total }) : null} />
      {!page ? (
        query.isError && !query.isFetching ? <LoadFailed error={query.error} onRetry={() => void query.refetch()} /> : <ActivityIndicator />
      ) : items.length === 0 ? (
        <Text style={packStyles.muted}>{t("empty")}</Text>
      ) : (
        <View style={packStyles.cardList}>
          {items.map((item, index) => (
            <View key={item.adjustmentGuid} style={[styles.row, index > 0 ? styles.divider : null]}>
              <View style={packStyles.flex}>
                <View style={styles.head}>
                  <Tag tone="gray" label={adjustKindLabel(item.kind, tr)} />
                  <Text numberOfLines={2} style={[styles.name, item.isReversed ? styles.reversed : null]}>{slotName(item)}</Text>
                </View>
                {slotCode(item, tr) ? <Text style={styles.detail}>{slotCode(item, tr)}</Text> : null}
                <Text style={styles.detail}>
                  {joinParts(
                    formatSigned(signOf(item.kind) * item.quantity),
                    adjustReasonLabel(item.reason, tr),
                    timeOf(item.occurredAt),
                    item.operatorName,
                    item.photoUrls.length > 0 && t("photoCount", { count: item.photoUrls.length }),
                  )}
                </Text>
                {item.note ? <Text style={styles.detail}>{item.note}</Text> : null}
              </View>
              {item.isReversed ? <Text style={packStyles.muted}>{t("reversed")}</Text> : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("undo.label", { product: slotName(item) })}
                  disabled={busy}
                  onPress={() => confirmUndo(item)}
                  style={styles.undo}
                >
                  <Text style={[styles.undoText, busy ? styles.reversed : null]}>{t("undo.button")}</Text>
                </Pressable>
              )}
            </View>
          ))}
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PACK_COLORS.outlineMuted },
  head: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 14, lineHeight: 19, fontWeight: "600", color: PACK_COLORS.ink },
  reversed: { color: PACK_COLORS.inkMuted },
  detail: { marginTop: 2, fontSize: 12, lineHeight: 17, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  undo: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  undoText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.danger },
});
