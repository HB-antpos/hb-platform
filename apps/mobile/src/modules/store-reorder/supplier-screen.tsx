// 供应商明细：这家供应商哪些商品该订、各订几个；别店好卖的要不要进；订完标「已下单」，仓库的货加进购物车。
// 数量只改在本机，离开页面就丢；底部的合计按改过的数量现算。
import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, FlatList, RefreshControl, StyleSheet, View } from "react-native";
import { Button, Snackbar, Text } from "react-native-paper";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { EmptyState } from "@/components/ui/EmptyState";
import { ChipRow, PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { firstParam } from "@/modules/store-inventory/routes";
import { InventoryFrame, NoteCard } from "@/modules/store-inventory/ui";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { addReorderOpportunity, addToOrderCart, fetchOrderCartQuantities, placeReorder, removeReorderOpportunity } from "./api";
import { DismissSheet } from "./dismiss-sheet";
import { isRefused } from "./errors";
import { ReorderItemCard } from "./item-card";
import {
  dateText,
  emptyTabLabel,
  minOrderAmountLabel,
  parametersLabel,
  supplierTitle,
  tabLabel,
  totalLabel,
} from "./labels";
import {
  buildOrderLines,
  buildOrderListText,
  cartQuantityOf,
  EMPTY_CART,
  firstTab,
  hiddenOpportunityCount,
  opportunityQuantityOf,
  orderLineName,
  orderModeOf,
  orderTotals,
  planCartAdds,
  quantityOf,
  REORDER_TABS,
  splitItems,
  toOrderLineInputs,
  type CartAdd,
  type CartQuantities,
  type OrderMode,
  type OrderTotals,
  type QuantityEdits,
  type ReorderTab,
} from "./logic";
import { OpportunityCard } from "./opportunity-card";
import { PlacedOrdersBlock } from "./placed-orders-block";
import type { ReorderItem, ReorderOpportunity, ReorderOpportunityList, ReorderStore, ReorderSupplier } from "./types";
import { LoadFailed, ReorderStoreGate, useReorderText } from "./ui";
import {
  refreshOrderCart,
  refreshReorder,
  useHasOrderCartMenu,
  useOrderCart,
  useReorderItems,
  useReorderOpportunities,
  useReorderOverview,
  useReorderRefresh,
} from "./use-store-reorder";
import { WhySheet } from "./why-sheet";

export function ReorderSupplierScreen() {
  const { t } = useReorderText();
  const params = useLocalSearchParams<{ supplierCode?: string }>();
  const supplierCode = firstParam(params.supplierCode);
  return (
    <ReorderStoreGate title={t("title")}>
      {/* key：换了分店或供应商整块重来，上一家改过的数量、列着的商品都不留。 */}
      {(store) => <SupplierBody key={`${store.storeCode}|${supplierCode}`} store={store} supplierCode={supplierCode} />}
    </ReorderStoreGate>
  );
}

/** 先从总览里找到这家供应商：订货周期、起订金额、是不是仓库都在那里。 */
function SupplierBody({ store, supplierCode }: { store: ReorderStore; supplierCode: string }) {
  const { t } = useReorderText();
  const overviewQuery = useReorderOverview(store.storeCode);
  // 提示条放在这一层：最后一个商品处理完、这家供应商从总览里消失时，「已去掉」那句还要说完。
  const [snackbar, setSnackbar] = useState("");
  const overview = overviewQuery.data;
  const supplier = overview?.suppliers.find((item) => item.supplierCode === supplierCode);

  return (
    <InventoryFrame title={supplier ? supplierTitle(supplier, t) : t("title")} subtitle={store.storeName} fullScreen>
      {!overview ? (
        overviewQuery.isError
          ? <LoadFailed error={overviewQuery.error} onRetry={() => void overviewQuery.refetch()} />
          : <ActivityIndicator style={packStyles.loading} />
      ) : supplier ? (
        <SupplierLoader store={store} supplier={supplier} today={overview.today} onMessage={setSnackbar} />
      ) : (
        <EmptyState title={t("detail.notFound")} />
      )}
      <Snackbar
        visible={Boolean(snackbar)}
        onDismiss={() => setSnackbar("")}
        // 有几句比较长（加进购物车之后什么时候算已订未到、标记没做成怎么办），留够读完的时间。
        duration={4500}
        wrapperStyle={supplier ? styles.aboveBar : undefined}
      >
        {snackbar}
      </Snackbar>
    </InventoryFrame>
  );
}

/** 取这家供应商的推荐行、别店好卖，仓库的货再取购物车；都到齐了才画里面的页面。 */
function SupplierLoader({ store, supplier, today, onMessage }: {
  store: ReorderStore;
  supplier: ReorderSupplier;
  today: string;
  onMessage: (message: string) => void;
}) {
  const { errorText } = useReorderText();
  const hasCartMenu = useHasOrderCartMenu();
  const itemsQuery = useReorderItems(store.storeCode, supplier.supplierCode);
  const opportunitiesQuery = useReorderOpportunities(store.storeCode, supplier.supplierCode);
  // 只留最新的那一份，见 useReorderOpportunities。
  const opportunityList = opportunitiesQuery.data?.pages[0];
  const wantsCart = supplier.isWarehouse && hasCartMenu;
  const cartQuery = useOrderCart(store.storeCode, wantsCart);
  // 菜单里有购物车、但这家店的购物车不给这个账号用：和没有购物车一样，只给复制。
  const usesCart = wantsCart && !(cartQuery.isError && isRefused(cartQuery.error));
  const required = usesCart ? [itemsQuery, opportunitiesQuery, cartQuery] : [itemsQuery, opportunitiesQuery];
  const failed = required.filter((query) => query.isError && !query.data);

  const showAll = async () => {
    const result = await opportunitiesQuery.fetchNextPage();
    // 没取成：已经列出来的、改过的数量都还在，说明原因，再点一次就是重试。
    if (result.isFetchNextPageError) onMessage(errorText(result.error));
  };

  if (itemsQuery.data && opportunityList && (!usesCart || cartQuery.data)) {
    return (
      <SupplierOrder
        store={store}
        supplier={supplier}
        today={today}
        items={itemsQuery.data.items}
        opportunityList={opportunityList}
        cart={usesCart ? cartQuery.data ?? EMPTY_CART : EMPTY_CART}
        mode={orderModeOf(supplier.isWarehouse, usesCart)}
        hiddenCount={opportunitiesQuery.hasNextPage ? hiddenOpportunityCount(opportunityList) : 0}
        isLoadingMore={opportunitiesQuery.isFetchingNextPage}
        onShowAll={() => void showAll()}
        onMessage={onMessage}
      />
    );
  }
  return failed.length > 0
    ? <LoadFailed error={failed[0].error} onRetry={() => failed.forEach((query) => void query.refetch())} />
    : <ActivityIndicator style={packStyles.loading} />;
}

type Row = { kind: "item"; item: ReorderItem } | { kind: "opportunity"; opportunity: ReorderOpportunity };

function SupplierOrder({ store, supplier, today, items, opportunityList, cart, mode, hiddenCount, isLoadingMore, onShowAll, onMessage }: {
  store: ReorderStore;
  supplier: ReorderSupplier;
  today: string;
  items: ReorderItem[];
  opportunityList: ReorderOpportunityList;
  cart: CartQuantities;
  mode: OrderMode;
  /** 「别店好卖」还有几个没列出来 */
  hiddenCount: number;
  isLoadingMore: boolean;
  onShowAll: () => void;
  onMessage: (message: string) => void;
}) {
  const { t, errorText } = useReorderText();
  const queryClient = useQueryClient();
  const { refreshing, refresh } = useReorderRefresh();
  const submit = useSubmitLock();
  const storeCode = store.storeCode;
  const supplierName = supplierTitle(supplier, t);
  const opportunities = opportunityList.items;

  const tabs = useMemo(() => splitItems(items), [items]);
  const counts: Record<ReorderTab, number> = {
    order: tabs.order.length,
    "no-stock": tabs["no-stock"].length,
    wait: tabs.wait.length,
    opportunity: opportunityList.total,
  };
  // 一进来停在第一个有东西的页签；之后数量变了也不自己跳。
  const [tab, setTab] = useState<ReorderTab>(() => firstTab(counts));
  // 推荐行改过的数量、别店好卖改过的首批数量。只在本机，不存服务器。
  const [edits, setEdits] = useState<QuantityEdits>({});
  const [firstOrderEdits, setFirstOrderEdits] = useState<QuantityEdits>({});
  const [whyItem, setWhyItem] = useState<ReorderItem | null>(null);
  const [dismissing, setDismissing] = useState<ReorderOpportunity | null>(null);
  const [cartProgress, setCartProgress] = useState<{ done: number; total: number } | null>(null);
  // 别店好卖里正在提交的商品：各点各的，互不挡住；同一个商品不能连点两下。
  const pendingRef = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());

  // 定数量的那一刻购物车里有几个。加购物车时按「那时看到的 + 这次要加的」补差额，见 planCartAdds。
  const cartBases = useRef<Record<string, number>>({});
  // 因为标了「已下单」归了零的商品。取消那笔之后要恢复成建议量；自己又改过数量的不算。
  const placedZero = useRef(new Set<string>());

  const changeQuantity = useCallback((productCode: string, quantity: number) => {
    cartBases.current = { ...cartBases.current, [productCode]: cartQuantityOf(cart, productCode) };
    placedZero.current.delete(productCode);
    setEdits((current) => ({ ...current, [productCode]: quantity }));
  }, [cart]);
  /** 取消了一笔「已下单」：这一笔里下单时归零的数量不再留着，各行按重新取回来的建议量显示。 */
  const restorePlaced = useCallback((productCodes: readonly string[]) => {
    const restored = productCodes.filter((productCode) => placedZero.current.delete(productCode));
    if (restored.length > 0) setEdits((current) => Object.fromEntries(Object.entries(current).filter(([productCode]) => !restored.includes(productCode))));
  }, []);
  const changeFirstOrder = useCallback((productCode: string, quantity: number) => {
    setFirstOrderEdits((current) => ({ ...current, [productCode]: quantity }));
  }, []);

  // 仓库的「别店好卖」是加一个进一个购物车，不等底下一起提交，所以不进这份清单。
  const lines = useMemo(
    () => buildOrderLines(items, edits, cart, mode === "local" ? opportunities : []),
    [cart, edits, items, mode, opportunities],
  );
  const totals = orderTotals(lines);
  // 仓库的货：标成已加入、后来又从购物车里拿掉的，不算「已加进购物车」。
  const addedCount = opportunities.filter((opportunity) => opportunity.status === "added"
    && (mode !== "warehouse-cart" || cartQuantityOf(cart, opportunity.productCode) > 0)).length;

  const copyList = async () => {
    try {
      await Clipboard.setStringAsync(buildOrderListText({ supplierName, storeName: store.storeName, date: today, lines }));
      onMessage(t("bar.copied", { count: lines.length }));
    } catch (error) {
      onMessage(errorText(error));
    }
  };

  const place = () => submit.run(async () => {
    const placed = lines.map((line) => line.productCode);
    try {
      const order = await placeReorder(storeCode, supplier.supplierCode, toOrderLineInputs(lines));
      // 下过单的数量当场归零，不等重新取数：万一没取回来、数量还留着，再点一次就记了两笔。
      // 这次没下单的行（特意减到 0 的）改过的数量照留，不会又按建议量回到合计里。
      placed.forEach((productCode) => placedZero.current.add(productCode));
      setEdits((current) => ({ ...current, ...Object.fromEntries(placed.map((productCode) => [productCode, 0])) }));
      await refreshReorder(queryClient);
      onMessage(t("bar.placed", { date: dateText(order.expiresDate, today, t) }));
    } catch (error) {
      onMessage(errorText(error));
      // 没收到回应不等于没记上：重新取一次，记上了的话各行会换成「已订够了」、上面多一笔在等货的。
      await refreshReorder(queryClient);
    }
  });

  const confirmPlace = () => {
    Alert.alert(t("bar.placeTitle", { supplier: supplierName }), t("bar.placeMessage", { count: lines.length }), [
      { text: t("common:actions.cancel"), style: "cancel" },
      { text: t("bar.placeConfirm"), onPress: () => void place() },
    ]);
  };

  const addAllToCart = () => submit.run(async () => {
    let adds: CartAdd[];
    // 已经在购物车里的商品编码：这次加进去的，和购物车里本来就够数、不用再加的。
    const settled: string[] = [];
    try {
      // 先看购物车现在有多少，只补差额：上一次没收到回应其实加进去了、或者同事刚加过，都不会订两份。
      const plan = planCartAdds(lines, cartBases.current, await fetchOrderCartQuantities(storeCode));
      adds = plan.adds;
      settled.push(...plan.enough.map((line) => line.productCode));
    } catch (error) {
      // 购物车都读不到就先不加：数量留着，稍后再试。
      onMessage(errorText(error));
      return;
    }
    let failed: CartAdd[] = [];
    let firstError: unknown = null;
    if (adds.length > 0) setCartProgress({ done: 0, total: adds.length });
    // 一个一个加：购物车接口一次只收一个商品；按顺序发，哪几个没加进去才说得清，也不会一下子压过去几十个请求。
    for (let index = 0; index < adds.length; index += 1) {
      const add = adds[index];
      try {
        await addToOrderCart(storeCode, add.line.productCode, add.quantity);
        settled.push(add.line.productCode);
      } catch (error) {
        firstError ??= error;
        failed.push(add);
        // 账号没权限：后面的也一样加不进去，不用再一个个试。
        if (isRefused(error)) {
          failed.push(...adds.slice(index + 1));
          break;
        }
      }
      setCartProgress({ done: index + 1, total: adds.length });
    }
    if (failed.length > 0) {
      // 没收到回应不等于没加进去：再看一眼购物车，数量已经够了的不算失败，不然会报「没加进去」、其实已经在里面了。
      try {
        const cartNow = await fetchOrderCartQuantities(storeCode);
        const arrived = failed.filter((add) => cartQuantityOf(cartNow, add.line.productCode) >= add.cartAfter);
        settled.push(...arrived.map((add) => add.line.productCode));
        failed = failed.filter((add) => !arrived.includes(add));
      } catch {
        // 购物车读不到就照没成报：数量留着，再试时还是先读购物车，其实已经进去了的不会加第二遍。
      }
    }
    // 已经在购物车里的数量归零。不等重新取购物车再归零：万一没取回来、数量还留着，看着像还没加。
    // 没加进去的留着，方便再试；再试时还是先读购物车，其实已经进去了的不会加第二遍。
    if (settled.length > 0) setEdits((current) => ({ ...current, ...Object.fromEntries(settled.map((productCode) => [productCode, 0])) }));
    await Promise.all([refreshReorder(queryClient), refreshOrderCart(queryClient, storeCode)]);
    setCartProgress(null);
    if (failed.length === 0) {
      onMessage(adds.length > 0 ? t("bar.cartDone") : t("bar.cartAlreadyThere"));
      return;
    }
    Alert.alert(
      t("bar.cartFailedTitle", { count: failed.length }),
      [
        settled.length > 0 ? t("bar.cartPartlyAdded", { count: settled.length }) : null,
        ...failed.map((add) => orderLineName(add.line)),
        errorText(firstError),
      ].filter(Boolean).join("\n"),
      [{ text: t("common:actions.close") }],
    );
  });

  /** 别店好卖的一次操作：同一个商品在途时不重复发；做完重新取数，出错说明原因。 */
  const runFor = useCallback(async (productCode: string, task: () => Promise<void>) => {
    if (pendingRef.current.has(productCode)) return;
    pendingRef.current.add(productCode);
    setPending(new Set(pendingRef.current));
    try {
      await task();
      await refreshReorder(queryClient);
    } catch (error) {
      onMessage(errorText(error));
      // 换成新的列表：这个商品可能已经不在推荐里了（别人先处理过、或刚重算过）；
      // 也可能只是没收到回应、其实已经做成了（加进购物车的那一步尤其要紧，卡片上「购物车里已有」要对得上）。
      await refreshReorder(queryClient);
    } finally {
      pendingRef.current.delete(productCode);
      setPending(new Set(pendingRef.current));
    }
  }, [errorText, onMessage, queryClient]);

  const addOpportunity = useCallback((opportunity: ReorderOpportunity, quantity: number) => {
    void runFor(opportunity.productCode, async () => {
      if (mode !== "warehouse-cart") {
        await addReorderOpportunity(storeCode, opportunity.productCode, quantity);
        onMessage(t("opportunity.addedDone"));
        return;
      }
      // 仓库的货：先进购物车，进去了再标「已加入」。标记只管这张卡片怎么显示，货已经在购物车里了，
      // 所以标记没做成不算失败，只提醒一句列表里还会看到它。
      // 首批数量是购物车里一共要有的数：先看购物车，只补差额。上一次没收到回应其实加进去了、
      // 或者同事刚加过，再点也不会订两份。
      try {
        const inCartNow = cartQuantityOf(await fetchOrderCartQuantities(storeCode), opportunity.productCode);
        if (quantity > inCartNow) await addToOrderCart(storeCode, opportunity.productCode, quantity - inCartNow);
      } finally {
        // 没收到回应也可能已经加进去了：不管成没成，订货前台的购物车角标都跟上。
        // 这一页自己的购物车数量由 runFor 重新取（成没成都会取）。
        void refreshOrderCart(queryClient, storeCode);
      }
      try {
        await addReorderOpportunity(storeCode, opportunity.productCode, quantity);
        onMessage(t("bar.cartDone"));
      } catch {
        onMessage(t("opportunity.cartMarkFailed"));
      }
    });
  }, [mode, onMessage, queryClient, runFor, storeCode, t]);

  const removeOpportunity = useCallback((opportunity: ReorderOpportunity) => {
    void runFor(opportunity.productCode, async () => {
      await removeReorderOpportunity(storeCode, opportunity.productCode);
      onMessage(t("opportunity.removedDone"));
    });
  }, [onMessage, runFor, storeCode, t]);

  const rows = useMemo<Row[]>(
    () => (tab === "opportunity"
      ? opportunities.map((opportunity) => ({ kind: "opportunity", opportunity }))
      : tabs[tab].map((item) => ({ kind: "item", item }))),
    [opportunities, tab, tabs],
  );

  const renderRow = ({ item: row }: { item: Row }) => (row.kind === "item" ? (
    <ReorderItemCard
      item={row.item}
      today={today}
      quantity={quantityOf(row.item, edits, cartQuantityOf(cart, row.item.productCode))}
      inCart={cartQuantityOf(cart, row.item.productCode)}
      disabled={submit.busy}
      onChange={changeQuantity}
      onWhy={setWhyItem}
    />
  ) : (
    <OpportunityCard
      opportunity={row.opportunity}
      quantity={opportunityQuantityOf(row.opportunity, firstOrderEdits)}
      mode={mode}
      inCart={cartQuantityOf(cart, row.opportunity.productCode)}
      busy={pending.has(row.opportunity.productCode)}
      onChange={changeFirstOrder}
      onAdd={addOpportunity}
      onRemove={removeOpportunity}
      onDismiss={setDismissing}
    />
  ));

  const note = tab === "no-stock" ? t("detail.noStockNote")
    : tab === "wait" ? t("detail.waitNote")
    : tab === "opportunity" ? t("detail.opportunityNote")
    // 分店自己提交的仓库订单，这里的建议量当场减掉；总部直接配的货、仓库后来改的数量要等下次重算才算进来：常驻说明一句。
    : supplier.isWarehouse ? t("detail.warehouseOrderNote")
    : null;

  return (
    <>
      <FlatList
        data={rows}
        keyExtractor={(row) => (row.kind === "item" ? row.item.productCode : row.opportunity.productCode)}
        renderItem={renderRow}
        contentContainerStyle={packStyles.body}
        initialNumToRender={8}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        ListHeaderComponent={(
          <View style={styles.head}>
            <Text style={styles.parameters}>{parametersLabel(supplier, t)}</Text>
            {/* 仓库的货走购物车，没有「已下单」。 */}
            {supplier.isWarehouse ? null : (
              <PlacedOrdersBlock storeCode={storeCode} supplier={supplier} today={today} onMessage={onMessage} onCancelled={restorePlaced} />
            )}
            <ChipRow
              label={t("detail.tabsLabel")}
              options={REORDER_TABS.map((key) => ({ key, label: tabLabel(key, counts[key], t) }))}
              value={tab}
              onChange={setTab}
            />
            {note && rows.length > 0 ? <NoteCard>{note}</NoteCard> : null}
          </View>
        )}
        ListEmptyComponent={<Text style={styles.empty}>{emptyTabLabel(tab, t)}</Text>}
        ListFooterComponent={tab === "opportunity" && hiddenCount > 0 ? (
          <Button mode="outlined" loading={isLoadingMore} disabled={isLoadingMore} onPress={onShowAll} style={packStyles.button} contentStyle={styles.moreContent}>
            {t("opportunity.more", { total: hiddenCount })}
          </Button>
        ) : undefined}
      />
      <OrderBar
        mode={mode}
        totals={totals}
        minOrderAmount={supplier.minOrderAmount}
        addedCount={addedCount}
        busy={submit.busy}
        cartProgress={cartProgress}
        onCopy={() => void copyList()}
        onPlace={confirmPlace}
        onAddToCart={() => void addAllToCart()}
      />
      {whyItem ? (
        <WhySheet item={whyItem} supplier={supplier} storeCode={storeCode} today={today} onClose={() => setWhyItem(null)} />
      ) : null}
      {dismissing ? (
        <DismissSheet
          opportunity={dismissing}
          storeCode={storeCode}
          today={today}
          onClose={() => setDismissing(null)}
          onDone={(message) => {
            setDismissing(null);
            onMessage(message);
          }}
        />
      ) : null}
    </>
  );
}

/** 底部栏：这次一共订几个商品、约多少钱，和下一步（复制清单、标已下单，或加进购物车）。 */
function OrderBar({ mode, totals, minOrderAmount, addedCount, busy, cartProgress, onCopy, onPlace, onAddToCart }: {
  mode: OrderMode;
  totals: OrderTotals;
  minOrderAmount: number | undefined;
  /** 「别店好卖」里已加入订货（仓库的是已加进购物车）的有几个 */
  addedCount: number;
  busy: boolean;
  cartProgress: { done: number; total: number } | null;
  onCopy: () => void;
  onPlace: () => void;
  onAddToCart: () => void;
}) {
  const { t } = useReorderText();
  const isEmpty = totals.lineCount === 0;
  // 起订金额是整单的，只有自己向供应商下单的才有。
  const minimum = mode === "local" ? minOrderAmountLabel(totals.amount, minOrderAmount, t) : null;
  const addedNote = addedCount === 0 ? null
    : mode === "local" ? t("bar.includesOpportunities", { count: addedCount })
    : t("bar.cartAdded", { count: addedCount });

  return (
    <View style={packStyles.bar}>
      <View>
        <Text style={packStyles.strong}>{totalLabel(totals, t)}</Text>
        {minimum ? <Text style={[packStyles.muted, minimum.isLow ? styles.short : null]}>{minimum.text}</Text> : null}
        {addedNote ? <Text style={packStyles.muted}>{addedNote}</Text> : null}
        {mode === "warehouse-copy" ? <Text style={packStyles.muted}>{t("bar.cartCopyHint")}</Text> : null}
      </View>
      <View style={packStyles.buttons}>
        {mode === "warehouse-cart" ? (
          <Button
            mode="contained"
            icon="cart-plus"
            loading={busy}
            disabled={busy || isEmpty}
            onPress={onAddToCart}
            style={[packStyles.button, packStyles.flex]}
            contentStyle={packStyles.buttonContent}
          >
            {cartProgress ? t("bar.cartProgress", cartProgress) : t("bar.cart")}
          </Button>
        ) : (
          <Button
            mode={mode === "local" ? "outlined" : "contained"}
            icon="content-copy"
            disabled={busy || isEmpty}
            onPress={onCopy}
            style={[packStyles.button, packStyles.flex]}
            contentStyle={packStyles.buttonContent}
          >
            {t("bar.copy")}
          </Button>
        )}
        {mode === "local" ? (
          <Button
            mode="contained"
            loading={busy}
            disabled={busy || isEmpty}
            onPress={onPlace}
            style={[packStyles.button, packStyles.flex]}
            contentStyle={packStyles.buttonContent}
          >
            {t("bar.place")}
          </Button>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  aboveBar: { bottom: 124 },
  head: { gap: 10 },
  parameters: { fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  empty: { paddingVertical: 32, textAlign: "center", fontSize: 14, lineHeight: 20, color: PACK_COLORS.textSecondary },
  moreContent: { minHeight: 44 },
  short: { color: PACK_COLORS.warning, fontWeight: "600" },
});
