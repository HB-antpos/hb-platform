// 一张盘点单：谁什么时候盘的、和当时的系统差多少，只读。提交过的单，结果以后还可能变，所以每次打开都重新取。
import { useState } from "react";
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { PACK_COLORS, packStyles, SectionTitle, Tag } from "@/modules/packing/components/pack-ui";
import { countHref, firstParam } from "../routes";
import type { InventoryStore } from "../types";
import { InventoryFrame, InventoryStoreGate, LoadFailed, NoteCard } from "../ui";
import { useInventoryRefresh } from "../use-store-inventory";
import { countHistory, countName, countStatusLabel, unclaimedDetail, unclaimedLabel } from "./labels";
import { statusTone } from "./records-screen";
import { ResultRow, TotalsCard } from "./result-row";
import { SlotRow } from "./slot-row";
import { useStocktakeText } from "./text";
import type { CountDetail } from "./types";
import { useCount, useStocktakeSession } from "./use-stocktake";
import { VoidCountSheet } from "./void-count-sheet";

export function RecordScreen() {
  const { t } = useStocktakeText();
  return <InventoryStoreGate title={t("record.title")}>{(store) => <RecordView store={store} />}</InventoryStoreGate>;
}

function RecordView({ store }: { store: InventoryStore }) {
  const { t, tr } = useStocktakeText();
  const params = useLocalSearchParams<{ countGuid?: string }>();
  const countGuid = firstParam(params.countGuid);
  const query = useCount(countGuid);
  const detail = query.data;
  return (
    <InventoryFrame title={detail ? countName(detail.count, t, tr) : t("record.title")} subtitle={store.storeName}>
      {!countGuid ? <EmptyState title={tr("errors.countNotFound")} /> : detail ? <Record store={store} detail={detail} /> : query.isError ? (
        <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <ActivityIndicator style={packStyles.loading} />
      )}
    </InventoryFrame>
  );
}

function Record({ store, detail }: { store: InventoryStore; detail: CountDetail }) {
  const { t, tr } = useStocktakeText();
  const router = useRouter();
  const { session } = useStocktakeSession();
  const { refreshing, refresh } = useInventoryRefresh();
  const [voidVisible, setVoidVisible] = useState(false);
  const { count, lines, unclaimed } = detail;
  const { status, totals } = count;
  const isOpen = status === "in-progress";
  const hint = isOpen ? t("record.openHint") : status === "submitted" ? null : totals ? t("record.voidedHint") : t("record.voidedOpenHint");

  return (
    <>
      <FlatList
        data={lines}
        keyExtractor={(line) => line.lineGuid}
        renderItem={({ item }) => <View style={styles.cell}><ResultRow line={item} today={store.today} /></View>}
        initialNumToRender={16}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        ListHeaderComponent={(
          <View style={styles.header}>
            <View style={[packStyles.card, styles.history]}>
              <Tag tone={statusTone(status)} label={countStatusLabel(status, t)} />
              {countHistory(count, store.today, t, tr).map((line) => <Text key={line} style={styles.historyText}>{line}</Text>)}
            </View>
            {hint ? <NoteCard>{hint}</NoteCard> : null}
            {totals ? <TotalsCard totals={totals} /> : null}
            {lines.length > 0 ? <SectionTitle title={t("record.lines")} right={totals ? t("record.largestFirst") : null} /> : null}
          </View>
        )}
        ListEmptyComponent={<EmptyState title={t("record.empty")} />}
        ListFooterComponent={(
          <View style={styles.footer}>
            {unclaimed.length > 0 ? (
              <>
                <SectionTitle title={t("unknown.section")} />
                <View style={packStyles.cardList}>
                  {unclaimed.map((entry) => (
                    <SlotRow
                      key={entry.unclaimedGuid}
                      code={entry.code}
                      notes={[unclaimedDetail(entry, t)]}
                      right={<Tag tone={entry.status === "pending" ? "orange" : "gray"} label={unclaimedLabel(entry, t)} />}
                    />
                  ))}
                </View>
              </>
            ) : null}
            {store.canCount && status !== "voided" ? (
              <Button
                mode="text"
                textColor={PACK_COLORS.danger}
                onPress={() => setVoidVisible(true)}
                style={packStyles.button}
                contentStyle={packStyles.buttonContent}
              >
                {t("record.void")}
              </Button>
            ) : null}
          </View>
        )}
      />
      {store.canCount && isOpen ? (
        <View style={packStyles.bar}>
          <Button
            mode="contained"
            onPress={() => router.push(countHref(store.storeCode, count.countGuid) as Href)}
            style={packStyles.button}
            contentStyle={packStyles.buttonContent}
          >
            {t("record.continue")}
          </Button>
        </View>
      ) : null}
      {voidVisible ? (
        <VoidCountSheet
          count={count}
          title={countName(count, t, tr)}
          onClose={() => setVoidVisible(false)}
          onDone={() => {
            setVoidVisible(false);
            // 这台手机上可能正盘着这张，录的跟着不算数了。
            void session.forget(count.countGuid);
          }}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: 16 },
  header: { gap: 10, padding: 12 },
  history: { gap: 4, alignItems: "flex-start" },
  historyText: { fontSize: 13, lineHeight: 19, color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  cell: { paddingHorizontal: 12, backgroundColor: PACK_COLORS.white },
  footer: { gap: 10, padding: 12 },
});
