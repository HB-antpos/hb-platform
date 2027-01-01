// 核对实收：实收默认填好单据上的数，少收多收的改一下再确认；已经入过的只能看，入错了在这里撤。
import { memo, useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { Button, Snackbar, Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { receiveReceipt } from "./api";
import { isChangedElsewhere } from "./errors";
import {
  cartonsLabel,
  childName,
  documentDateLabel,
  documentTitle,
  joinParts,
  receiptStatusLabel,
  receivedLine,
  sizeLabel,
  undoneLabel,
} from "./labels";
import {
  barcodeTail,
  buildReceiveLines,
  buildReceiveRows,
  createReceiveDraft,
  draftOf,
  EMPTY_CELL,
  formatQuantity,
  isDraftChanged,
  isReceivedOnSign,
  isSetLine,
  parseReceived,
  receivedSetsText,
  shortfallOf,
  slotsOf,
  summarizeReceive,
  type EditedDraft,
  type ReceiveDraft,
  type ReceiveRow,
  type ReceiveSummary,
} from "./logic";
import { firstParam, parseDocumentType } from "./routes";
import type { InventoryStore, ReceiptDetail, ReceiptDocument } from "./types";
import { UndoReceiptSheet } from "./undo-receipt-sheet";
import { InventoryFrame, InventoryStoreGate, LoadFailed, NoteCard, useInventoryText } from "./ui";
import { useLeaveGuard } from "./use-leave-guard";
import { refreshInventory, useReceipt } from "./use-store-inventory";

export function ReceiptScreen() {
  const { t } = useInventoryText();
  return (
    <InventoryStoreGate title={t("receipts.title")} fullScreen>
      {(store) => <ReceiptView store={store} />}
    </InventoryStoreGate>
  );
}

function ReceiptView({ store }: { store: InventoryStore }) {
  const { t, errorText } = useInventoryText();
  const params = useLocalSearchParams<{ documentType?: string; documentGuid?: string }>();
  const documentType = parseDocumentType(params.documentType);
  const documentGuid = firstParam(params.documentGuid);
  const query = useReceipt(documentType, documentGuid);
  const queryClient = useQueryClient();
  const { busy, run } = useSubmitLock();
  const [isUndoing, setIsUndoing] = useState(false);
  const [snackbar, setSnackbar] = useState("");

  // 入库、撤销之后没能重新取到的，不能留着旧的那份让人再填一遍。
  const detail = query.isError ? undefined : query.data;
  const initialDraft = useMemo(() => (detail ? createReceiveDraft(detail) : {}), [detail]);
  const [edited, setEdited] = useState<EditedDraft | null>(null);
  const draft = useMemo(() => (detail ? draftOf(detail, edited) : initialDraft), [detail, edited, initialDraft]);
  const fill = useCallback(
    (keys: readonly string[], text: string) => {
      if (!detail) return;
      setEdited((current) => ({
        detail,
        draft: { ...draftOf(detail, current), ...Object.fromEntries(keys.map((key) => [key, text])) },
      }));
    },
    [detail],
  );

  const summary = useMemo(() => (detail ? summarizeReceive(detail, draft) : null), [detail, draft]);
  const isOpen = Boolean(detail?.document.canReceive && summary);
  const isEditable = isOpen && summary!.lineCount > 0;
  // 没有一行要入、也没有没匹配的（全是无码商品，或者剩下的行后来删掉了）：确认一下就算入完，不然一直挂在待入库里。
  const isNothingLeft = isOpen && summary!.lineCount === 0 && summary!.unmatchedCount === 0;
  useLeaveGuard({ dirty: isEditable && isDraftChanged(initialDraft, draft), busy });

  const submit = () => run(async () => {
    if (!detail) return;
    Keyboard.dismiss();
    const { document } = detail;
    try {
      // 没改过的行不提交、由后端按单据入，所以要带上核对的是哪一版：单据变过就不入，免得入进去的不是屏幕上的数。
      const outcome = await receiveReceipt(
        document.documentType,
        document.documentGuid,
        detail.version,
        buildReceiveLines(detail, draft),
      );
      setSnackbar(outcome.lineCount > 0
        ? t("receive.done", { count: outcome.lineCount, quantity: formatQuantity(outcome.quantity) })
        : t("receive.marked"));
      await refreshInventory(queryClient);
      // 填的数已经入了；撤销之后再入，从单据上的数重新开始。
      setEdited(null);
    } catch (submitError) {
      setSnackbar(errorText(submitError));
      if (isChangedElsewhere(submitError)) await refreshInventory(queryClient);
    }
  });

  if (!detail || !summary) {
    return (
      <InventoryFrame title={t("receipts.title")} subtitle={store.storeName} fullScreen>
        {!documentType || !documentGuid
          ? <EmptyState title={t("errors.documentNotFound")} />
          : query.isError
            ? <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
            : <ActivityIndicator style={packStyles.loading} />}
        <Snackbar visible={Boolean(snackbar)} onDismiss={() => setSnackbar("")} duration={3000}>{snackbar}</Snackbar>
      </InventoryFrame>
    );
  }

  const { document } = detail;
  return (
    <InventoryFrame
      fullScreen
      title={documentTitle(document, t)}
      // 页头只有一行：供应商名长的时候，单号跟在后面会被截掉，放到下面这行的最前面。
      subtitle={joinParts(
        document.documentType === "invoice" && document.documentNo,
        documentDateLabel(document, store.today, t),
        sizeLabel(document.lineCount, document.quantity, t),
        cartonsLabel(document, t),
      )}
    >
      <KeyboardAvoidingView style={packStyles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ReceiptLines
          detail={detail}
          store={store}
          draft={draft}
          isEditable={isEditable}
          isBusy={busy}
          summary={summary}
          onFill={fill}
          onUndo={() => setIsUndoing(true)}
        />
        {isEditable || isNothingLeft ? (
          <ConfirmBar summary={summary} isNothingLeft={isNothingLeft} isBusy={busy} onSubmit={() => void submit()} />
        ) : null}
      </KeyboardAvoidingView>
      {isUndoing ? (
        <UndoReceiptSheet
          document={document}
          storeName={store.storeName}
          onClose={() => setIsUndoing(false)}
          onDone={(message) => {
            setIsUndoing(false);
            setEdited(null);
            setSnackbar(message);
          }}
        />
      ) : null}
      <Snackbar
        visible={Boolean(snackbar)}
        onDismiss={() => setSnackbar("")}
        duration={3000}
        wrapperStyle={isEditable || isNothingLeft ? styles.aboveBar : undefined}
      >
        {snackbar}
      </Snackbar>
    </InventoryFrame>
  );
}

function ReceiptLines({ detail, store, draft, isEditable, isBusy, summary, onFill, onUndo }: {
  detail: ReceiptDetail;
  store: InventoryStore;
  draft: ReceiveDraft;
  isEditable: boolean;
  isBusy: boolean;
  summary: ReceiveSummary;
  onFill: (keys: readonly string[], text: string) => void;
  onUndo: () => void;
}) {
  const { t } = useInventoryText();
  const { document, lines } = detail;
  const rows = useMemo(() => buildReceiveRows(lines), [lines]);
  const { unmatchedCount } = summary;
  const undone = undoneLabel(document, store.today, t);
  const renderItem = useCallback(
    ({ item, index }: { item: ReceiveRow; index: number }) => (
      <LineRow
        row={item}
        // 一行只认自己那格的字，改一个数不用把几百行都重画一遍。
        text={item.child || item.line.children.length === 0 ? draft[item.key] : receivedSetsText(slotsOf(item.line), draft)}
        isEditable={isEditable}
        isBusy={isBusy}
        isFirst={index === 0}
        isLast={index === rows.length - 1}
        onFill={onFill}
      />
    ),
    [draft, isBusy, isEditable, onFill, rows.length],
  );
  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => row.key}
      renderItem={renderItem}
      contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      initialNumToRender={12}
      ListHeaderComponent={(
        <View style={styles.head}>
          {document.status !== "pending" ? (
            <ReceivedSummary
              document={document}
              hasSets={lines.some((line) => isSetLine(line) && line.receivedQuantity !== 0)}
              today={store.today}
              isBusy={isBusy}
              onUndo={onUndo}
            />
          ) : null}
          {undone ? <NoteCard>{undone}</NoteCard> : null}
          {isEditable && isReceivedOnSign(document, store) ? <NoteCard>{t("receipts.signHint")}</NoteCard> : null}
          {document.canReceive && unmatchedCount > 0
            ? <NoteCard tone="warning">{t("receive.unmatchedHint", { count: unmatchedCount })}</NoteCard>
            : null}
          {isEditable && summary.hasSets ? <NoteCard>{t("receive.setHint")}</NoteCard> : null}
          <View style={styles.columns}>
            <Text style={packStyles.muted}>{t("receive.product")}</Text>
            <Text style={packStyles.muted}>{isEditable ? t("receive.actual") : t("receive.received")}</Text>
          </View>
        </View>
      )}
    />
  );
}

/** 已入库的：什么时候、谁、入了多少，入错了从这里撤。 */
function ReceivedSummary({ document, hasSets, today, isBusy, onUndo }: {
  document: ReceiptDocument;
  hasSets: boolean;
  today: string;
  isBusy: boolean;
  onUndo: () => void;
}) {
  const { t } = useInventoryText();
  const isPartial = document.status === "partial";
  return (
    <View style={[packStyles.card, styles.received]}>
      <View style={[styles.receivedIcon, isPartial ? styles.partialIcon : null]}>
        <MaterialCommunityIcons
          name={isPartial ? "progress-check" : "check-circle-outline"}
          size={22}
          color={isPartial ? PACK_COLORS.warning : PACK_COLORS.success}
        />
      </View>
      <View style={packStyles.flex}>
        <Text style={styles.receivedText}>{receiptStatusLabel(document.status, t)}</Text>
        <Text style={styles.receivedLine}>{joinParts(receivedLine(document, today, t), hasSets && t("receive.setPieces"))}</Text>
      </View>
      {document.canUndo ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("undo.confirm")}
          disabled={isBusy}
          onPress={onUndo}
          style={styles.undo}
        >
          <Text style={styles.undoText}>{t("receipts.undo")}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const LineRow = memo(function LineRow({ row, text, isEditable, isBusy, isFirst, isLast, onFill }: {
  row: ReceiveRow;
  text: string | undefined;
  isEditable: boolean;
  isBusy: boolean;
  isFirst: boolean;
  isLast: boolean;
  onFill: (keys: readonly string[], text: string) => void;
}) {
  const { t } = useInventoryText();
  const { line, child, isNested } = row;
  const isSet = !child && isSetLine(line);
  const slots = slotsOf(line);
  const canFill = isEditable && (child ? child.remainingQuantity !== 0 : slots.length > 0);
  const isSkipped = line.state === "unmatched" || line.state === "ignored";
  const received = child?.receivedQuantity ?? line.receivedQuantity;
  const childNo = child ? childName(child) : null;
  const code = line.itemNumber || line.barcode;
  const name = isNested && childNo ? childNo : line.productName || code || EMPTY_CELL;
  const tail = barcodeTail(child?.barcode);
  const details = joinParts(
    !isNested && code !== childNo && code,
    // 单据上写的就是某一个子项的码：标题是整个商品的名字，要写清楚进的是哪个子项。
    !isNested && childNo && t("product.childItemNumber", { itemNumber: childNo }),
    tail && t("stocks.barcodeTail", { digits: tail }),
    isSet && t("stocks.setChildren", { count: line.children.length }),
    line.state === "unmatched" && t("receive.unmatchedNote"),
    // 仓库订单一箱一箱入的，这一行可能已经入过一部分。
    canFill && received !== 0 && `${t("receive.received")} ${formatQuantity(received)}`,
  );
  const listed = child?.documentQuantity ?? line.documentQuantity;
  return (
    <View style={[styles.row, isFirst ? styles.rowFirst : null, isLast ? styles.rowLast : null, isNested ? styles.rowChild : null]}>
      {isNested ? <MaterialCommunityIcons name="subdirectory-arrow-right" size={16} color={PACK_COLORS.inkMuted} /> : null}
      <View style={packStyles.flex}>
        <Text numberOfLines={2} style={[isNested ? styles.childName : styles.name, isSkipped ? styles.skipped : null]}>{name}</Text>
        {details ? <Text style={packStyles.muted}>{details}</Text> : null}
      </View>
      <View style={styles.listed}>
        <Text style={packStyles.muted}>{t("receive.listed")}</Text>
        <Text style={styles.listedText}>
          {isSet ? t("receive.setQuantity", { count: listed, quantity: formatQuantity(listed) }) : formatQuantity(listed)}
        </Text>
      </View>
      <View style={styles.actual}>
        {canFill ? (
          <QuantityBox
            text={text ?? ""}
            remaining={isSet ? slots[0].remaining : child?.remainingQuantity ?? line.remainingQuantity}
            isSet={isSet}
            isBusy={isBusy}
            label={t("receive.inputLabel", { name })}
            onChange={(next) => onFill(isSet ? slots.map((slot) => slot.key) : [row.key], next)}
          />
        ) : isSkipped ? (
          <Text numberOfLines={2} style={styles.skippedText}>
            {line.state === "unmatched" ? t("receive.unmatched") : t("receive.ignored")}
          </Text>
        ) : (
          <Text style={styles.receivedQuantity}>{received !== 0 ? formatQuantity(received) : EMPTY_CELL}</Text>
        )}
      </View>
    </View>
  );
});

/** 实收的格子。和单据不一样就变橙、角上写少几件多几件；套装那一格写几套，改它等于所有子项一起改。 */
function QuantityBox({ text, remaining, isSet, isBusy, label, onChange }: {
  text: string;
  remaining: number;
  isSet: boolean;
  isBusy: boolean;
  label: string;
  onChange: (text: string) => void;
}) {
  const { t } = useInventoryText();
  const difference = shortfallOf(remaining, text);
  const isChanged = difference !== 0 || text.trim() === "";
  const badge = isSet || difference === 0
    ? null
    : difference < 0
      ? t("receive.fewer", { quantity: formatQuantity(-difference) })
      : t("receive.extra", { quantity: formatQuantity(difference) });
  return (
    <View style={styles.box}>
      {/* 退货行只填退了几件，负号固定在前面：手机的数字键盘上没有负号。 */}
      {remaining < 0 ? <Text style={styles.minus}>−</Text> : null}
      <TextInput
        accessibilityLabel={joinParts(label, badge)}
        value={text}
        onChangeText={onChange}
        editable={!isBusy}
        keyboardType="decimal-pad"
        returnKeyType="done"
        selectTextOnFocus
        maxLength={10}
        placeholder={isSet ? t("receive.uneven") : undefined}
        placeholderTextColor={PACK_COLORS.textSecondary}
        style={[styles.input, isSet && !text ? styles.inputUneven : null, isChanged ? styles.inputChanged : null]}
      />
      {isSet ? <Text style={styles.unit}>{t("receive.sets", { count: parseReceived(text) ?? 0 })}</Text> : null}
      {badge ? <View pointerEvents="none" style={styles.badge}><Text style={styles.badgeText}>{badge}</Text></View> : null}
    </View>
  );
}

function ConfirmBar({ summary, isNothingLeft, isBusy, onSubmit }: {
  summary: ReceiveSummary;
  isNothingLeft: boolean;
  isBusy: boolean;
  onSubmit: () => void;
}) {
  const { t } = useInventoryText();
  const { lineCount, quantity, short, over, blankCount, unmatchedCount, hasSets } = summary;
  const notes = joinParts(
    blankCount > 0 && t("receive.blank", { total: blankCount }),
    short > 0 && t("receive.less", { quantity: formatQuantity(short) }),
    over > 0 && t("receive.more", { quantity: formatQuantity(over) }),
    unmatchedCount > 0 && t("receive.unmatchedLines", { count: unmatchedCount }),
  );
  return (
    <View style={packStyles.bar}>
      <View style={packStyles.barRow}>
        <View style={packStyles.flex}>
          <Text style={styles.total}>
            {isNothingLeft ? t("receive.nothingLeft") : t("receive.total", { count: lineCount, quantity: formatQuantity(quantity) })}
          </Text>
          {isNothingLeft ? null : (
            <Text style={[packStyles.muted, blankCount > 0 ? styles.blank : null]}>
              {joinParts(notes || t("receive.asListed"), hasSets && t("receive.setPieces"))}
            </Text>
          )}
        </View>
        <Button
          mode="contained"
          loading={isBusy}
          disabled={isBusy || blankCount > 0}
          onPress={onSubmit}
          style={packStyles.button}
          contentStyle={packStyles.buttonContent}
        >
          {isNothingLeft ? t("receive.markReceived") : t("receive.confirm")}
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  aboveBar: { bottom: 76 },
  list: { padding: 12 },
  head: { gap: 10 },
  columns: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 13, paddingBottom: 6 },
  received: { flexDirection: "row", alignItems: "center", gap: 11 },
  receivedIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: PACK_COLORS.successBg,
  },
  partialIcon: { backgroundColor: PACK_COLORS.warningBg },
  receivedText: { fontSize: 16, lineHeight: 22, fontWeight: "700", color: PACK_COLORS.ink },
  receivedLine: { fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  undo: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  undoText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.danger },
  row: {
    minHeight: 62,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: PACK_COLORS.outlineMuted,
    backgroundColor: PACK_COLORS.white,
  },
  rowFirst: { borderTopWidth: 1, borderTopLeftRadius: 12, borderTopRightRadius: 12 },
  rowLast: { borderBottomWidth: 1, borderBottomLeftRadius: 12, borderBottomRightRadius: 12 },
  rowChild: { gap: 6, backgroundColor: PACK_COLORS.cellBg },
  name: { fontSize: 14, lineHeight: 19, fontWeight: "600", color: PACK_COLORS.ink },
  childName: { fontSize: 13.5, lineHeight: 19, color: PACK_COLORS.ink },
  skipped: { color: PACK_COLORS.textSecondary, fontWeight: "400" },
  skippedText: { fontSize: 12, lineHeight: 16, color: PACK_COLORS.textSecondary, textAlign: "center" },
  listed: { minWidth: 34, alignItems: "flex-end" },
  listedText: { fontSize: 15, lineHeight: 20, color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  actual: { minWidth: 64, alignItems: "center" },
  receivedQuantity: { fontSize: 17, lineHeight: 24, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  box: { flexDirection: "row", alignItems: "center", gap: 3 },
  minus: { fontSize: 17, lineHeight: 24, fontWeight: "700", color: PACK_COLORS.ink },
  input: {
    width: 64,
    height: 42,
    paddingHorizontal: 4,
    paddingVertical: 0,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: PACK_COLORS.outline,
    backgroundColor: PACK_COLORS.white,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "700",
    color: PACK_COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  inputUneven: { fontSize: 12, fontWeight: "400" },
  inputChanged: { borderColor: PACK_COLORS.warningStrong, backgroundColor: PACK_COLORS.warningBg, color: PACK_COLORS.warning },
  unit: { fontSize: 12, lineHeight: 16, color: PACK_COLORS.textSecondary },
  badge: {
    position: "absolute",
    top: -8,
    right: -6,
    paddingHorizontal: 5,
    borderRadius: 8,
    backgroundColor: PACK_COLORS.warning,
  },
  badgeText: { fontSize: 10.5, lineHeight: 15, fontWeight: "700", color: PACK_COLORS.white, fontVariant: ["tabular-nums"] },
  total: { fontSize: 15, lineHeight: 21, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  blank: { color: PACK_COLORS.warning },
});
