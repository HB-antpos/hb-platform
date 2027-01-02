// 没在录某一个商品的时候列出来的：要人处理的、上次在这里盘到还没盘的、刚盘的、系统不认识的码。
import { useMemo, useState, type ReactElement } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { Chevron, InlineAction, PACK_COLORS, Tag } from "@/modules/packing/components/pack-ui";
import { formatQuantity } from "../logic";
import {
  problemEntries,
  refusedUnclaimed,
  remainingExpected,
  waitingUnclaimed,
  type CountSlot,
  type DraftLine,
  type PendingEntry,
  type PendingUnclaimed,
} from "./draft";
import { countedTime, problemLabel, unclaimedDetail, unclaimedLabel } from "./labels";
import type { CountState } from "./session";
import { SlotRow } from "./slot-row";
import { useStocktakeText } from "./text";
import type { Unclaimed } from "./types";

/** 「上次盘到还没盘的」可能有两百多个，先露几个，不把「刚盘的」挤到看不见。 */
const EXPECTED_PREVIEW = 5;

type Item =
  | { kind: "title"; key: string; text: string }
  | { kind: "problem"; key: string; entry: PendingEntry }
  | { kind: "refused"; key: string; item: PendingUnclaimed }
  | { kind: "expected"; key: string; slot: CountSlot }
  | { kind: "more"; key: string; hidden: number }
  | { kind: "line"; key: string; line: DraftLine }
  | { kind: "waiting-unclaimed"; key: string; item: PendingUnclaimed }
  | { kind: "unclaimed"; key: string; item: Unclaimed };

export interface CountListActions {
  onPick: (slot: CountSlot) => void;
  onRecount: (line: DraftLine) => void;
  onRemove: (line: DraftLine) => void;
  /** 服务器没收下的一条，人来选或者转成待认领 */
  onSettle: (entry: PendingEntry) => void;
  onDiscard: (entryId: string) => void;
}

export function CountList({ count, lines, today, header, actions }: {
  count: CountState;
  lines: readonly DraftLine[];
  today: string;
  header: ReactElement;
  actions: CountListActions;
}) {
  const { t } = useStocktakeText();
  const [isExpanded, setExpanded] = useState(false);
  const [openKey, setOpenKey] = useState("");
  const { sheet, draft } = count;

  const items = useMemo<Item[]>(() => {
    const title = (key: string, text: string, total: number): Item[] => [{ kind: "title", key, text: `${text} ${total}` }];
    const problems = problemEntries(draft);
    const refused = refusedUnclaimed(draft);
    const expected = remainingExpected(sheet, lines);
    const shown = isExpanded ? expected : expected.slice(0, EXPECTED_PREVIEW);
    const waiting = waitingUnclaimed(draft);
    const unclaimed = sheet?.unclaimed ?? [];
    return [
      ...(problems.length + refused.length > 0 ? title("problems", t("problem.section"), problems.length + refused.length) : []),
      ...problems.map((entry): Item => ({ kind: "problem", key: entry.entryId, entry })),
      ...refused.map((item): Item => ({ kind: "refused", key: item.entryId, item })),
      ...(expected.length > 0 ? title("expected", t("count.expected"), expected.length) : []),
      ...shown.map(({ slot }): Item => ({ kind: "expected", key: `expected-${slot.productCode}/${slot.setCodeId}`, slot })),
      ...(shown.length < expected.length ? [{ kind: "more", key: "more", hidden: expected.length - shown.length } as const] : []),
      ...(lines.length > 0 ? title("lines", t("count.counted"), lines.length) : []),
      ...lines.map((line): Item => ({ kind: "line", key: line.key, line })),
      ...(waiting.length + unclaimed.length > 0 ? title("unclaimed", t("unknown.section"), waiting.length + unclaimed.length) : []),
      ...waiting.map((item): Item => ({ kind: "waiting-unclaimed", key: item.entryId, item })),
      ...unclaimed.map((item): Item => ({ kind: "unclaimed", key: item.unclaimedGuid, item })),
    ];
  }, [draft, isExpanded, lines, sheet, t]);

  const renderItem = ({ item }: { item: Item }) => {
    switch (item.kind) {
      case "title":
        return <Text style={styles.title}>{item.text}</Text>;
      case "problem":
        return <ProblemRow entry={item.entry} actions={actions} />;
      case "refused":
        return <RefusedRow item={item.item} onDiscard={actions.onDiscard} />;
      case "expected":
        return <View style={styles.cell}><SlotRow showImage slot={item.slot} right={<Chevron />} onPress={() => actions.onPick(item.slot)} /></View>;
      case "more":
        return (
          <Pressable accessibilityRole="button" onPress={() => setExpanded(true)} style={[styles.cell, styles.more]}>
            <Text style={styles.moreText}>{t("count.showAll", { total: item.hidden })}</Text>
          </Pressable>
        );
      case "line":
        return (
          <LineRow
            line={item.line}
            today={today}
            isOpen={openKey === item.key}
            onToggle={() => setOpenKey(openKey === item.key ? "" : item.key)}
            actions={actions}
          />
        );
      case "waiting-unclaimed":
        return (
          <View style={styles.cell}>
            <SlotRow
              code={item.item.code}
              notes={[item.item.quantity !== undefined && t("pieces", { quantity: formatQuantity(item.item.quantity) })]}
              right={<Tag tone="orange" label={t("count.pending")} />}
            />
          </View>
        );
      case "unclaimed":
        return (
          <View style={styles.cell}>
            <SlotRow
              code={item.item.code}
              notes={[unclaimedDetail(item.item, t)]}
              right={<Tag tone={item.item.status === "pending" ? "orange" : "gray"} label={unclaimedLabel(item.item, t)} />}
            />
          </View>
        );
    }
  };

  return (
    <FlatList
      data={items}
      keyExtractor={(item) => item.key}
      renderItem={renderItem}
      ListHeaderComponent={header}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      initialNumToRender={16}
      contentContainerStyle={styles.list}
    />
  );
}

/** 刚盘的一行：名称、合计、几点。点开可以重数、删掉。 */
export function LineRow({ line, today, isOpen = false, onToggle, actions }: {
  line: DraftLine;
  today: string;
  isOpen?: boolean;
  /** 不传就只看，不能点（正在录别的商品时列在下面对照用） */
  onToggle?: () => void;
  actions?: CountListActions;
}) {
  const { t, tr } = useStocktakeText();
  const { slot, code, shelfQuantity, boxQuantity, pendingAt } = line;
  const parts = boxQuantity !== 0 && t("count.parts", { shelf: formatQuantity(shelfQuantity), boxes: formatQuantity(boxQuantity) });
  return (
    <View style={styles.cell}>
      <SlotRow
        slot={slot}
        code={code}
        notes={[parts]}
        right={(
          <>
            {pendingAt === undefined ? null : <Tag tone="orange" label={t("count.pending")} />}
            <Text style={styles.quantity}>{formatQuantity(shelfQuantity + boxQuantity)}</Text>
            <Text style={styles.time}>{countedTime(line, today, tr)}</Text>
          </>
        )}
        onPress={onToggle}
        accessibilityState={onToggle ? { expanded: isOpen } : undefined}
        below={isOpen && actions ? (
          <View style={styles.actions}>
            <InlineAction icon="refresh" label={t("count.redo")} onPress={() => actions.onRecount(line)} />
            {/* 只有条码的，服务器还没认出是哪个商品，删不了；联网认出来之后再删。 */}
            {slot ? <InlineAction icon="delete-outline" danger label={t("count.removeLine")} onPress={() => actions.onRemove(line)} /> : null}
          </View>
        ) : null}
      />
    </View>
  );
}

/** 服务器没收下的一条：说清楚怎么回事，给下一步。 */
export function ProblemRow({ entry, actions }: { entry: PendingEntry; actions: Pick<CountListActions, "onSettle" | "onDiscard"> }) {
  const { t } = useStocktakeText();
  const status = entry.problem?.status;
  const settleLabel = status === "choose-child"
    ? t("problem.chooseChildAction")
    : status === "choose-product"
      ? t("problem.chooseProductAction")
      : status === "not-found" ? t("problem.claimAction") : null;
  return (
    <View style={[styles.cell, styles.problem]}>
      <SlotRow
        slot={entry.slot ?? entry.problem?.product}
        code={entry.code}
        warning={problemLabel(entry, t)}
        right={<Text style={styles.quantity}>{formatQuantity(entry.quantity)}</Text>}
        below={(
          <View style={styles.actions}>
            {settleLabel ? <InlineAction icon="gesture-tap" label={settleLabel} onPress={() => actions.onSettle(entry)} /> : null}
            <InlineAction icon="delete-outline" danger label={t("problem.discard")} onPress={() => actions.onDiscard(entry.entryId)} />
          </View>
        )}
      />
    </View>
  );
}

/** 服务器不收的一条待认领。 */
export function RefusedRow({ item, onDiscard }: { item: PendingUnclaimed; onDiscard: (entryId: string) => void }) {
  const { t } = useStocktakeText();
  return (
    <View style={[styles.cell, styles.problem]}>
      <SlotRow
        code={item.code}
        warning={t("problem.unclaimedInvalid")}
        right={<InlineAction icon="delete-outline" danger label={t("problem.discard")} onPress={() => onDiscard(item.entryId)} />}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: 24 },
  title: {
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 6,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
    color: PACK_COLORS.textSecondary,
    backgroundColor: PACK_COLORS.background,
    fontVariant: ["tabular-nums"],
  },
  cell: { paddingHorizontal: 12, backgroundColor: PACK_COLORS.white },
  problem: { backgroundColor: PACK_COLORS.warningBg },
  more: { minHeight: 44, justifyContent: "center", alignItems: "center" },
  moreText: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: PACK_COLORS.action, fontVariant: ["tabular-nums"] },
  quantity: { minWidth: 30, textAlign: "right", fontSize: 18, lineHeight: 24, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  time: { minWidth: 36, textAlign: "right", fontSize: 12, lineHeight: 16, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  // 扣掉下边的留白还有 44：安卓上按钮多收的触控区出不了这一行。
  actions: { minHeight: 50, flexDirection: "row", alignItems: "center", gap: 24, paddingBottom: 6 },
});
