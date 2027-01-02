// 一个商品（或套装里一个子项）半年内的全部进出：单据点进去看核对实收，盘点点进去看那张盘点单，销售点开看当天的小票。
import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { Chevron, PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { childName, joinParts } from "./labels";
import { isSaleMovement, mergePages } from "./logic";
import { MovementRow } from "./movement-row";
import { countRecordHref, firstParam, receiptHref } from "./routes";
import { TicketList } from "./ticket-list";
import type { InventoryStore, StockMovement } from "./types";
import { InventoryFrame, InventoryStoreGate, ListTail, LoadFailed, useInventoryText } from "./ui";
import { fetchMore, useInventoryRefresh, useStockDetail, useStockMovements } from "./use-store-inventory";

export function MovementsScreen() {
  const { t } = useInventoryText();
  return <InventoryStoreGate title={t("movements.title")}>{(store) => <MovementsView store={store} />}</InventoryStoreGate>;
}

function MovementsView({ store }: { store: InventoryStore }) {
  const { t } = useInventoryText();
  const router = useRouter();
  const params = useLocalSearchParams<{ productCode?: string; setCodeId?: string }>();
  const productCode = firstParam(params.productCode);
  const setCodeId = firstParam(params.setCodeId);
  const { storeCode, today } = store;
  const query = useStockMovements(storeCode, productCode, setCodeId);
  // 从商品页过来时已经在缓存里，只用来在标题下面写清楚是哪个商品。
  const product = useStockDetail(storeCode, productCode).data?.item;
  const child = product?.children.find((item) => item.setCodeId === setCodeId);
  const { refreshing, refresh } = useInventoryRefresh();
  const [openId, setOpenId] = useState<string | null>(null);
  const items = useMemo(() => mergePages(query.data, (item) => item.id), [query.data]);

  const renderItem = useCallback(
    ({ item }: { item: StockMovement }) => {
      const { documentType, documentGuid } = item;
      if (isSaleMovement(item)) {
        const isOpen = openId === item.id;
        return (
          <View style={styles.row}>
            <MovementRow
              movement={item}
              today={today}
              expanded={isOpen}
              right={<MaterialCommunityIcons name={isOpen ? "chevron-up" : "chevron-down"} size={20} color={PACK_COLORS.inkMuted} />}
              onPress={() => setOpenId(isOpen ? null : item.id)}
            />
            {isOpen ? <TicketList store={store} productCode={productCode} setCodeId={setCodeId} date={item.at.slice(0, 10)} /> : null}
          </View>
        );
      }
      // 单据后来删了就没有编号；启用前的单据没有入过库，没有核对实收可看。
      const href = !documentGuid || item.isBeforeEnabled
        ? null
        : item.kind === "count"
          ? countRecordHref(storeCode, documentGuid)
          : documentType ? receiptHref(storeCode, documentType, documentGuid) : null;
      return (
        <View style={styles.row}>
          <MovementRow
            movement={item}
            today={today}
            right={href ? <Chevron /> : <View style={styles.noChevron} />}
            onPress={href ? () => router.push(href as Href) : undefined}
          />
        </View>
      );
    },
    [openId, productCode, router, setCodeId, store, storeCode, today],
  );

  return (
    <InventoryFrame
      title={t("movements.title")}
      subtitle={joinParts(store.storeName, child ? childName(child) : product?.itemNumber, product?.productName)}
    >
      {!query.data ? (
        query.isError
          ? <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
          : <ActivityIndicator style={packStyles.loading} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          style={styles.list}
          ItemSeparatorComponent={Separator}
          onEndReached={() => fetchMore(query)}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
          ListEmptyComponent={<EmptyState title={t("movements.empty")} />}
          ListFooterComponent={<ListTail query={query} />}
        />
      )}
    </InventoryFrame>
  );
}

function Separator() {
  return <View style={styles.separator} />;
}

const styles = StyleSheet.create({
  list: { flex: 1, backgroundColor: PACK_COLORS.white },
  row: { paddingHorizontal: 12 },
  noChevron: { width: 20 },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: 12, backgroundColor: PACK_COLORS.outlineMuted },
});
