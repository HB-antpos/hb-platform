// 盘点记录：新的在前，可以按状态筛。点开看一张单。
import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { useRouter, type Href } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { Chevron, PACK_COLORS, packStyles, Tag, type Tone } from "@/modules/packing/components/pack-ui";
import { joinParts, momentLabel } from "../labels";
import { formatQuantity, mergePages } from "../logic";
import { countRecordHref } from "../routes";
import type { InventoryStore } from "../types";
import { ChoiceChips, InventoryFrame, InventoryStoreGate, ListTail, LoadFailed } from "../ui";
import { fetchMore, useInventoryRefresh } from "../use-store-inventory";
import { countName, countStatusLabel } from "./labels";
import { useStocktakeText } from "./text";
import type { CountStatus, CountSummary } from "./types";
import { useCounts } from "./use-stocktake";

const STATUSES: readonly CountStatus[] = ["in-progress", "submitted", "voided"];
const STATUS_TONES: Partial<Record<CountStatus, Tone>> = { "in-progress": "blue", submitted: "green" };
/** 作废的、不认识的都是灰的。 */
export const statusTone = (status: CountStatus): Tone => STATUS_TONES[status] ?? "gray";

export function RecordsScreen() {
  const { t } = useStocktakeText();
  return <InventoryStoreGate title={t("records.title")}>{(store) => <RecordsView store={store} />}</InventoryStoreGate>;
}

function RecordsView({ store }: { store: InventoryStore }) {
  const { t } = useStocktakeText();
  const router = useRouter();
  const [status, setStatus] = useState<CountStatus | null>(null);
  const query = useCounts(store.storeCode, status);
  const { refreshing, refresh } = useInventoryRefresh();
  const counts = useMemo(() => mergePages(query.data, (count) => count.countGuid), [query.data]);

  return (
    <InventoryFrame title={t("records.title")} subtitle={store.storeName}>
      <View style={styles.filter}>
        <ChoiceChips
          label={t("records.filterLabel")}
          options={[{ key: "all" as const, label: t("records.all") }, ...STATUSES.map((key) => ({ key, label: countStatusLabel(key, t) }))]}
          value={status ?? "all"}
          onChange={(key) => setStatus(key === "all" ? null : key)}
        />
      </View>
      {!query.data ? (
        query.isError
          ? <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
          : <ActivityIndicator style={packStyles.loading} />
      ) : (
        <FlatList
          data={counts}
          keyExtractor={(count) => count.countGuid}
          renderItem={({ item }) => (
            <CountRow count={item} today={store.today} onPress={() => router.push(countRecordHref(store.storeCode, item.countGuid) as Href)} />
          )}
          contentContainerStyle={packStyles.body}
          onEndReached={() => fetchMore(query)}
          onEndReachedThreshold={0.6}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
          ListEmptyComponent={<EmptyState title={t("records.empty")} />}
          ListFooterComponent={<ListTail query={query} />}
        />
      )}
    </InventoryFrame>
  );
}

function CountRow({ count, today, onPress }: { count: CountSummary; today: string; onPress: () => void }) {
  const { t, tr } = useStocktakeText();
  const { totals } = count;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [packStyles.card, styles.card, pressed ? styles.pressed : null]}>
      <View style={styles.text}>
        <View style={styles.head}>
          <Text numberOfLines={1} style={styles.name}>{countName(count, t, tr)}</Text>
          <Tag tone={statusTone(count.status)} label={countStatusLabel(count.status, t)} />
        </View>
        <Text style={packStyles.muted}>
          {joinParts(momentLabel(count.startedAt, today, tr), count.counterName, t("products", { count: count.lineCount }))}
        </Text>
        {totals ? (
          <Text style={packStyles.muted}>
            {joinParts(
              `${t("result.matched")} ${formatQuantity(totals.matchedCount)}`,
              `${t("result.over")} ${formatQuantity(totals.overCount)}`,
              `${t("result.short")} ${formatQuantity(totals.shortCount)}`,
            )}
          </Text>
        ) : null}
      </View>
      <Chevron />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  filter: { paddingHorizontal: 12, paddingVertical: 6, backgroundColor: PACK_COLORS.white },
  card: { flexDirection: "row", alignItems: "center", gap: 8 },
  pressed: { opacity: 0.6 },
  text: { flex: 1, minWidth: 0, gap: 3 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flexShrink: 1, fontSize: 15, lineHeight: 21, fontWeight: "700", color: PACK_COLORS.ink },
});
