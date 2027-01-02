// 入库：还没入完的单据在前，今天入过的跟在后面，最底下是没有单据的到货；另一个页签是全部入过库的。
import { memo, useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { Button, Searchbar, Snackbar, Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useRouter, type Href } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { PACK_COLORS, packStyles, SectionTitle, Segmented, Tag } from "@/modules/packing/components/pack-ui";
import { packRoutes } from "@/modules/packing/pack-routes";
import { useAppNavigationAccess } from "@/modules/navigation/access-context";
import {
  documentDateLabel,
  documentLine,
  documentTitle,
  documentTypeLabel,
  receiptActionLabel,
  receiptHint,
  receiptStatusLabel,
  receivedCardLine,
  undoneLabel,
} from "./labels";
import { formatQuantity, mergePages, openReceiptCount, receiptAction } from "./logic";
import { adjustHref, receiptHref } from "./routes";
import type { InventoryStore, ReceiptDocument } from "./types";
import { UndoReceiptSheet } from "./undo-receipt-sheet";
import { InventoryFrame, InventoryStoreGate, ListTail, LoadFailed, useInventoryText } from "./ui";
import { fetchMore, useInventoryRefresh, useReceipts, useReceiptSummary } from "./use-store-inventory";

const SEARCH_DELAY_MS = 300;

type ReceiptTab = "open" | "received";

const documentKey = (document: ReceiptDocument) => `${document.documentType}/${document.documentGuid}`;

export function ReceiptsScreen() {
  const { t } = useInventoryText();
  return <InventoryStoreGate title={t("receipts.title")}>{(store) => <ReceiptsView store={store} />}</InventoryStoreGate>;
}

function ReceiptsView({ store }: { store: InventoryStore }) {
  const { t } = useInventoryText();
  const router = useRouter();
  const [tab, setTab] = useState<ReceiptTab>("open");
  const [undoing, setUndoing] = useState<ReceiptDocument | null>(null);
  const [snackbar, setSnackbar] = useState("");
  const openCount = openReceiptCount(useReceiptSummary(store.storeCode).data);
  const openDocument = useCallback(
    (document: ReceiptDocument) =>
      router.push(receiptHref(store.storeCode, document.documentType, document.documentGuid) as Href),
    [router, store.storeCode],
  );

  return (
    <InventoryFrame title={t("receipts.title")} subtitle={store.storeName}>
      <View style={styles.tabs}>
        <Segmented<ReceiptTab>
          label={t("receipts.tabsLabel")}
          value={tab}
          onChange={setTab}
          options={[
            { key: "open", label: openCount > 0 ? t("receipts.openTabCount", { total: openCount }) : t("receipts.openTab") },
            { key: "received", label: t("receipts.receivedTab") },
          ]}
        />
      </View>
      {tab === "open"
        ? <OpenReceipts store={store} onOpen={openDocument} onUndo={setUndoing} onViewAll={() => setTab("received")} />
        : <ReceivedReceipts store={store} onOpen={openDocument} onUndo={setUndoing} />}
      {undoing ? (
        <UndoReceiptSheet
          document={undoing}
          storeName={store.storeName}
          onClose={() => setUndoing(null)}
          onDone={(message) => {
            setUndoing(null);
            setSnackbar(message);
          }}
        />
      ) : null}
      <Snackbar visible={Boolean(snackbar)} onDismiss={() => setSnackbar("")} duration={3000}>{snackbar}</Snackbar>
    </InventoryFrame>
  );
}

interface CardListProps {
  store: InventoryStore;
  onOpen: (document: ReceiptDocument) => void;
  onUndo: (document: ReceiptDocument) => void;
}

function OpenReceipts({ store, onOpen, onUndo, onViewAll }: CardListProps & { onViewAll: () => void }) {
  const { t } = useInventoryText();
  const router = useRouter();
  // 签收在「分店打包」里做；没有这个入口的账号点「去签收」会被弹回来，就只让看。
  const canSign = useAppNavigationAccess().orderedVisibleRouteNames.includes("packing");
  const query = useReceipts(store.storeCode, "open", "");
  const goSign = useCallback(
    (document: ReceiptDocument) => router.push(packRoutes("store").receiveOrder(document.documentGuid)),
    [router],
  );
  const renderItem = useCallback(
    ({ item }: { item: ReceiptDocument }) => (
      <OpenCard document={item} store={store} canSign={canSign} onOpen={onOpen} onSign={goSign} />
    ),
    [canSign, goSign, onOpen, store],
  );
  return (
    <ReceiptFeed
      query={query}
      renderItem={renderItem}
      empty={<EmptyState title={t("receipts.emptyOpen")} />}
      // 没入完的都列出来了，才接着列今天入过的。
      tail={(
        <View style={styles.tail}>
          <ReceivedToday store={store} onOpen={onOpen} onUndo={onUndo} onViewAll={onViewAll} />
          {store.canAdjust ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push(adjustHref(store.storeCode, "other-in") as Href)}
              style={({ pressed }) => [styles.otherIn, pressed ? styles.pressed : null]}
            >
              <MaterialCommunityIcons name="plus" size={18} color={PACK_COLORS.action} />
              <Text style={[styles.link, styles.otherInText]}>{t("receipts.otherIn")}</Text>
            </Pressable>
          ) : null}
        </View>
      )}
    />
  );
}

/** 今天入过的：刚入错的在这里马上能撤。 */
function ReceivedToday({ store, onOpen, onUndo, onViewAll }: CardListProps & { onViewAll: () => void }) {
  const { t } = useInventoryText();
  const summary = useReceiptSummary(store.storeCode).data;
  const query = useReceipts(store.storeCode, "today", "");
  const items = query.data?.pages[0]?.items ?? [];
  if (query.isError && !query.data) return <LoadFailed error={query.error} onRetry={() => void query.refetch()} />;
  if (items.length === 0) return null;
  const count = summary ? summary.receivedTodayInvoiceCount + summary.receivedTodayOrderCount : 0;
  return (
    <View style={styles.today}>
      <SectionTitle
        title={t("receipts.today")}
        right={summary && count > 0
          ? t("receipts.todayTotal", { count, quantity: formatQuantity(summary.receivedTodayQuantity) })
          : null}
        action={(
          <Pressable accessibilityRole="button" hitSlop={12} onPress={onViewAll}>
            <Text style={styles.link}>{t("receipts.viewAll")}</Text>
          </Pressable>
        )}
      />
      {items.map((document) => (
        <ReceivedCard key={document.documentGuid} document={document} today={store.today} onOpen={onOpen} onUndo={onUndo} />
      ))}
    </View>
  );
}

function ReceivedReceipts({ store, onOpen, onUndo }: CardListProps) {
  const { t } = useInventoryText();
  const [text, setText] = useState("");
  const [keyword, setKeyword] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setKeyword(text.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const query = useReceipts(store.storeCode, "received", keyword);
  const renderItem = useCallback(
    ({ item }: { item: ReceiptDocument }) => (
      <ReceivedCard document={item} today={store.today} onOpen={onOpen} onUndo={onUndo} />
    ),
    [onOpen, onUndo, store.today],
  );
  return (
    <>
      <View style={styles.search}>
        <Searchbar
          value={text}
          onChangeText={setText}
          placeholder={t("receipts.searchPlaceholder")}
          accessibilityLabel={t("receipts.searchPlaceholder")}
          autoCorrect={false}
          autoCapitalize="none"
          style={styles.searchBox}
          inputStyle={styles.searchInput}
        />
      </View>
      <ReceiptFeed
        query={query}
        renderItem={renderItem}
        empty={<EmptyState title={keyword ? t("receipts.empty") : t("receipts.emptyReceived")} />}
      />
    </>
  );
}

function ReceiptFeed({ query, renderItem, empty, tail }: {
  query: ReturnType<typeof useReceipts>;
  renderItem: (info: { item: ReceiptDocument }) => ReactElement;
  empty: ReactElement;
  tail?: ReactElement;
}) {
  const { refreshing, refresh } = useInventoryRefresh();
  const items = useMemo(() => mergePages(query.data, documentKey), [query.data]);
  if (!query.data) {
    return query.isError
      ? <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
      : <ActivityIndicator style={packStyles.loading} />;
  }
  return (
    <FlatList
      data={items}
      keyExtractor={documentKey}
      renderItem={renderItem}
      contentContainerStyle={packStyles.body}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      onEndReached={() => fetchMore(query)}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      ListEmptyComponent={empty}
      ListFooterComponent={<ListTail query={query}>{tail}</ListTail>}
    />
  );
}

/** 卡片第二行：没入完的先标出来，再写单号和件数。标签不放标题那行，免得把长的供应商名挤掉；后面的字放不下就整段换到下一行。 */
function DocumentLine({ document, text }: { document: ReceiptDocument; text: string }) {
  const { t } = useInventoryText();
  return (
    <View style={styles.cardMeta}>
      {document.status === "partial" ? <Tag tone="orange" label={receiptStatusLabel(document.status, t)} /> : null}
      <Text style={styles.cardMetaText}>{text}</Text>
    </View>
  );
}

const OpenCard = memo(function OpenCard({ document, store, canSign, onOpen, onSign }: {
  document: ReceiptDocument;
  store: InventoryStore;
  canSign: boolean;
  onOpen: (document: ReceiptDocument) => void;
  onSign: (document: ReceiptDocument) => void;
}) {
  const { t } = useInventoryText();
  const action = receiptAction(document, store, canSign);
  const isMain = action === "receive" || action === "receiveRest";
  const label = receiptActionLabel(action, t);
  const title = documentTitle(document, t);
  const undone = undoneLabel(document, store.today, t);
  const { cartonCount, signedCartonCount = 0 } = document;
  return (
    // 整张卡都能点进去看；朗读时不当成一个整体，里面的按钮才念得到。
    <Pressable accessible={false} onPress={() => onOpen(document)} style={({ pressed }) => [packStyles.card, pressed ? styles.pressed : null]}>
      <View style={styles.cardHead}>
        <Tag tone="gray" label={documentTypeLabel(document.documentType, t)} />
        <Text numberOfLines={2} style={styles.cardTitle}>{title}</Text>
        <Text style={packStyles.muted}>{documentDateLabel(document, store.today, t)}</Text>
      </View>
      <DocumentLine document={document} text={documentLine(document, t)} />
      {cartonCount ? (
        <View style={styles.progress} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <View style={[styles.progressDone, { width: `${Math.min(100, (signedCartonCount / cartonCount) * 100)}%` }]} />
        </View>
      ) : null}
      {document.unmatchedCount > 0 ? (
        <Text style={[styles.cardLine, styles.warning]}>{t("receipts.unmatched", { count: document.unmatchedCount })}</Text>
      ) : null}
      {undone ? <Text style={styles.cardLine}>{undone}</Text> : null}
      <View style={styles.cardFoot}>
        <Text style={[packStyles.muted, packStyles.flex]}>{receiptHint(document, store, t)}</Text>
        <Button
          compact
          mode={isMain ? "contained" : "outlined"}
          accessibilityLabel={`${label} ${title}`}
          onPress={() => (action === "sign" ? onSign(document) : onOpen(document))}
          style={packStyles.button}
          labelStyle={styles.buttonLabel}
        >
          {label}
        </Button>
      </View>
    </Pressable>
  );
});

const ReceivedCard = memo(function ReceivedCard({ document, today, onOpen, onUndo }: {
  document: ReceiptDocument;
  today: string;
  onOpen: (document: ReceiptDocument) => void;
  onUndo: (document: ReceiptDocument) => void;
}) {
  const { t } = useInventoryText();
  const title = documentTitle(document, t);
  return (
    <View style={[packStyles.card, styles.receivedCard]}>
      <Pressable
        accessibilityRole="button"
        onPress={() => onOpen(document)}
        style={({ pressed }) => [packStyles.flex, pressed ? styles.pressed : null]}
      >
        <View style={styles.cardHead}>
          <Tag tone="gray" label={documentTypeLabel(document.documentType, t)} />
          <Text numberOfLines={2} style={styles.cardTitle}>{title}</Text>
        </View>
        <DocumentLine document={document} text={receivedCardLine(document, today, t)} />
      </Pressable>
      {document.canUndo ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t("undo.confirm")} ${title}`}
          onPress={() => onUndo(document)}
          style={styles.undo}
        >
          <Text style={styles.undoText}>{t("receipts.undo")}</Text>
        </Pressable>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  tabs: { paddingHorizontal: 12, paddingTop: 10 },
  search: { paddingHorizontal: 12, paddingTop: 10 },
  searchBox: { borderRadius: 8, borderWidth: 1, borderColor: PACK_COLORS.outline, backgroundColor: PACK_COLORS.white },
  searchInput: { fontSize: 15, minHeight: 0 },
  tail: { gap: 10 },
  today: { gap: 10 },
  otherIn: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: PACK_COLORS.action,
  },
  otherInText: { flexShrink: 1, textAlign: "center" },
  link: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: PACK_COLORS.action },
  pressed: { opacity: 0.6 },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  cardTitle: { flex: 1, minWidth: 0, fontSize: 16, lineHeight: 22, fontWeight: "600", color: PACK_COLORS.ink },
  cardLine: { marginTop: 4, fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  cardMeta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2, marginTop: 4 },
  cardMetaText: { flexShrink: 1, fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  warning: { color: PACK_COLORS.warning },
  progress: { height: 4, marginTop: 8, borderRadius: 2, overflow: "hidden", backgroundColor: PACK_COLORS.outlineMuted },
  progressDone: { height: 4, backgroundColor: PACK_COLORS.action },
  cardFoot: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 8 },
  buttonLabel: { marginHorizontal: 12, fontSize: 14, fontWeight: "600" },
  receivedCard: { flexDirection: "row", alignItems: "center", gap: 10 },
  undo: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  undoText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.danger },
});
