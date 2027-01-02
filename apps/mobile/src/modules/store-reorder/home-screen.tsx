// 订货推荐首页：这家店今天哪几家供应商该订了。点一家进去看商品、改数量、下单。
// 只看数，不在这里重新计算：推荐每天早上自动算一次，下拉只是重新取。
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useRouter, type Href } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { StorePickerModal } from "@/components/ui/StorePickerModal";
import { Chevron, ChipRow, PACK_COLORS, packStyles, Tag } from "@/modules/packing/components/pack-ui";
import { InventoryFrame, NoteCard } from "@/modules/store-inventory/ui";
import { useCartStore } from "@/store/cart-store";
import {
  dueLine,
  emptyFilterLabel,
  lastReceivedLabel,
  noStockLabel,
  openPlacedLabel,
  supplierFilterLabel,
  supplierTitle,
  tightestLabel,
  updatedLabel,
} from "./labels";
import {
  countSuppliers,
  defaultSupplierFilter,
  filterSuppliers,
  pickReorderStore,
  SUPPLIER_FILTERS,
  type SupplierFilter,
} from "./logic";
import { supplierHref } from "./routes";
import type { ReorderStore, ReorderSupplier } from "./types";
import { CardLine, LoadFailed, reorderStyles, useReorderText } from "./ui";
import { useHasOrderCartMenu, useReorderOverview, useReorderRefresh, useReorderStores } from "./use-store-reorder";

export function ReorderHomeScreen() {
  const { t } = useReorderText();
  const selectedStoreCode = useCartStore((state) => state.selectedStore?.storeCode);
  const storesQuery = useReorderStores();
  const [requested, setRequested] = useState<string | null>(null);
  const [pickerVisible, setPickerVisible] = useState(false);
  // 只列启用了库存的店：没启用的店没有库存数，算不出该订多少。
  const stores = useMemo(() => (storesQuery.data?.stores ?? []).filter((item) => item.isEnabled), [storesQuery.data]);
  const store = pickReorderStore(stores, requested, selectedStoreCode);
  const canSwitch = stores.length > 1;

  return (
    <InventoryFrame
      title={t("title")}
      right={store ? (
        <Pressable
          accessibilityRole={canSwitch ? "button" : undefined}
          accessibilityLabel={canSwitch ? t("switchStore", { store: store.storeName }) : store.storeName}
          disabled={!canSwitch}
          onPress={() => setPickerVisible(true)}
          hitSlop={4}
          style={styles.storeChip}
        >
          <MaterialCommunityIcons name="store-outline" size={18} color={PACK_COLORS.textSecondary} />
          <Text numberOfLines={1} style={styles.storeName}>{store.storeName}</Text>
          {canSwitch ? <MaterialCommunityIcons name="chevron-down" size={18} color={PACK_COLORS.textSecondary} /> : null}
        </Pressable>
      ) : null}
    >
      {store ? (
        // key：换了分店整块重来，筛选回到默认，也不会把上一家店的供应商留在屏幕上。
        <HomeBody key={store.storeCode} store={store} />
      ) : storesQuery.data ? (
        // 一家启用的店都没有：到这里为止，不再发别的请求。
        <EmptyState title={storesQuery.data.canManage ? t("noStoreForManager") : t("noStore")} />
      ) : storesQuery.isError ? (
        <LoadFailed error={storesQuery.error} onRetry={() => void storesQuery.refetch()} />
      ) : (
        <ActivityIndicator style={packStyles.loading} />
      )}
      <StorePickerModal
        visible={pickerVisible}
        presentation="sheet"
        stores={stores}
        selectedStoreCode={store?.storeCode}
        title={t("common:labels.selectStore")}
        cancelLabel={t("common:actions.cancel")}
        onDismiss={() => setPickerVisible(false)}
        onSelectStore={(picked) => {
          setPickerVisible(false);
          if (picked) setRequested(picked.storeCode);
        }}
      />
    </InventoryFrame>
  );
}

function HomeBody({ store }: { store: ReorderStore }) {
  const { t } = useReorderText();
  const router = useRouter();
  const overviewQuery = useReorderOverview(store.storeCode);
  const { refreshing, refresh } = useReorderRefresh();
  const hasCartMenu = useHasOrderCartMenu();
  // 没点过筛选的时候用默认的：有该订的先看该订的。
  const [picked, setPicked] = useState<SupplierFilter | null>(null);
  const overview = overviewQuery.data;

  if (!overview) {
    return overviewQuery.isError
      ? <LoadFailed error={overviewQuery.error} onRetry={() => void overviewQuery.refetch()} />
      : <ActivityIndicator style={packStyles.loading} />;
  }

  const filter = picked ?? defaultSupplierFilter(overview.suppliers);
  const counts = countSuppliers(overview.suppliers);
  const suppliers = filterSuppliers(overview.suppliers, filter);

  return (
    <ScrollView
      contentContainerStyle={packStyles.body}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
    >
      <NoteCard>{updatedLabel(overview, t)}</NoteCard>
      {overview.suppliers.length > 0 ? (
        <ChipRow
          label={t("home.filterLabel")}
          options={SUPPLIER_FILTERS.map((key) => ({ key, label: supplierFilterLabel(key, counts[key], t) }))}
          value={filter}
          onChange={setPicked}
        />
      ) : null}
      {suppliers.map((supplier) => (
        <SupplierCard
          key={supplier.supplierCode}
          supplier={supplier}
          today={overview.today}
          showCart={hasCartMenu}
          onPress={() => router.push(supplierHref(store.storeCode, supplier.supplierCode) as Href)}
        />
      ))}
      {/* 还没算过的店上面已经说了什么时候会算，不再重复一句「没有」。 */}
      {suppliers.length === 0 && overview.runDate ? <EmptyState title={emptyFilterLabel(filter, t)} /> : null}
    </ScrollView>
  );
}

function SupplierCard({ supplier, today, showCart, onPress }: {
  supplier: ReorderSupplier;
  today: string;
  /** 这个账号用得了订货购物车：仓库的货才写「可加进购物车」 */
  showCart: boolean;
  onPress: () => void;
}) {
  const { t } = useReorderText();
  const name = supplierTitle(supplier, t);
  const tightest = tightestLabel(supplier, t);
  const noStock = noStockLabel(supplier, t);
  const placed = openPlacedLabel(supplier, today, t);
  const lastReceived = lastReceivedLabel(supplier, today, t);
  const canUseCart = supplier.isWarehouse && showCart;

  return (
    <Pressable
      accessibilityRole="button"
      // 读屏把整张卡片当一个按钮念：名称之外，该订几个、最紧的还能卖几天也要念出来。
      accessibilityLabel={[name, dueLine(supplier, t), tightest?.text].filter(Boolean).join(", ")}
      onPress={onPress}
      style={({ pressed }) => [packStyles.card, reorderStyles.cardBody, pressed ? reorderStyles.pressed : null]}
    >
      <View style={reorderStyles.titleRow}>
        <Text numberOfLines={2} style={reorderStyles.title}>{name}</Text>
        <Chevron />
      </View>
      <Text style={[styles.due, supplier.dueCount > 0 ? null : styles.dueNone]}>{dueLine(supplier, t)}</Text>
      {tightest ? <CardLine isLow={tightest.isLow}>{tightest.text}</CardLine> : null}
      {supplier.opportunityCount > 0 || canUseCart ? (
        <View style={reorderStyles.marks}>
          {supplier.opportunityCount > 0
            ? <Tag tone="blue" label={t("card.opportunity", { total: supplier.opportunityCount })} />
            : null}
          {canUseCart ? <Tag tone="gray" icon="cart-outline" label={t("card.cart")} /> : null}
        </View>
      ) : null}
      {noStock ? <CardLine>{noStock}</CardLine> : null}
      {placed ? <CardLine>{placed}</CardLine> : null}
      {lastReceived ? <CardLine>{lastReceived}</CardLine> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  storeChip: {
    minHeight: 36,
    maxWidth: 180,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: PACK_COLORS.outline,
    backgroundColor: PACK_COLORS.white,
  },
  storeName: { flexShrink: 1, fontSize: 14, lineHeight: 20, color: PACK_COLORS.neutralChipText },
  due: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  dueNone: { fontWeight: "400", color: PACK_COLORS.textSecondary },
});
