import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, useWindowDimensions, View, type GestureResponderEvent } from "react-native";
import { ActivityIndicator, Button, Icon, Text } from "react-native-paper";
import { AdminBottomSheet } from "@/modules/identity-admin/admin-bottom-sheet";
import { SearchField } from "@/modules/identity-admin/ui";
import { buildSupplierRows, getSupplierDisplayName, searchSuppliers, type SupplierListRow } from "@/modules/local-supplier-invoices/list-view";
import { loadRecentSupplierCodes } from "@/modules/local-supplier-invoices/recent-suppliers";
import type { LocalSupplierOption } from "@/modules/local-supplier-invoices/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS } from "@/shared/theme/tokens";
import { sortSuppliersByName } from "@/shared/utils/name-sort";
import { SELECTED_TEXT, SELECTED_TINT } from "./list-colors";

// 行高固定：字母索引要能跳到还没渲染的位置，必须提前算得出每一行的偏移。
const ROW_HEIGHT = 48;
const LETTER_HEIGHT = 28;

/** 供应商选择：上百家，所以有搜索、最近选过和右侧字母索引；点一下立即生效，没有确认按钮。 */
export function InvoiceSupplierSheet({ suppliers, loading, selectedSupplierCode, onRetry, onSelect, onDismiss }: {
  suppliers: LocalSupplierOption[];
  loading: boolean;
  selectedSupplierCode?: string;
  onRetry: () => void;
  onSelect: (supplierCode?: string) => void;
  onDismiss: () => void;
}) {
  const { t, language } = useAppTranslation(["localSupplierInvoices", "common"]);
  const { height } = useWindowDimensions();
  const [keyword, setKeyword] = useState("");
  const [recentCodes, setRecentCodes] = useState<string[]>([]);
  const [headerHeight, setHeaderHeight] = useState(0);
  const listRef = useRef<FlatList<SupplierListRow>>(null);
  const searching = keyword.trim().length > 0;

  useEffect(() => {
    let active = true;
    void loadRecentSupplierCodes().then((codes) => { if (active) setRecentCodes(codes); });
    return () => { active = false; };
  }, []);

  const { letters, rows } = useMemo(() => buildSupplierRows(suppliers, language), [language, suppliers]);
  const results = useMemo<SupplierListRow[]>(() => (
    searchSuppliers(sortSuppliersByName(suppliers, language), keyword)
      .map((supplier) => ({ type: "supplier", key: supplier.supplierCode, supplier }))
  ), [keyword, language, suppliers]);
  // 已停用、不在可选列表里的供应商不出现在「最近选过」。
  const recents = useMemo(() => recentCodes.flatMap((code) => suppliers.find((supplier) => supplier.supplierCode === code) ?? []), [recentCodes, suppliers]);
  const offsets = useMemo(() => {
    const values: number[] = [];
    let offset = 0;
    for (const row of rows) {
      values.push(offset);
      offset += row.type === "letter" ? LETTER_HEIGHT : ROW_HEIGHT;
    }
    return values;
  }, [rows]);

  const jumpTo = (letter: string) => {
    const index = rows.findIndex((row) => row.type === "letter" && row.letter === letter);
    if (index >= 0) listRef.current?.scrollToOffset({ offset: headerHeight + offsets[index], animated: false });
  };

  return (
    <AdminBottomSheet
      title={t("filters.supplierPickerTitle")}
      closeLabel={t("common:actions.close")}
      onDismiss={onDismiss}
      fullHeight
      scroll={false}
      header={<SearchField value={keyword} onChange={setKeyword} placeholder={t("list.supplierSearchPlaceholder")} />}
    >
      {/* 先按整屏高度撑开，再由弹层收缩到剩余空间，与商品报告的供应商弹层同一做法。 */}
      <View style={[styles.body, { height }]}>
        {loading ? (
          <View style={styles.state}><ActivityIndicator /><Text>{t("messages.suppliersLoading")}</Text></View>
        ) : !suppliers.length ? (
          <View style={styles.state}>
            <Text style={styles.secondary}>{t("messages.suppliersEmpty")}</Text>
            <Button icon="refresh" mode="outlined" onPress={onRetry}>{t("common:actions.retry")}</Button>
          </View>
        ) : (
          <>
            <FlatList
              // 搜索结果与完整列表各用一个实例：滚动位置不互相带，行偏移也只对完整列表成立。
              key={searching ? "search" : "all"}
              ref={listRef}
              style={styles.list}
              data={searching ? results : rows}
              keyExtractor={(row) => row.key}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              showsVerticalScrollIndicator={searching}
              getItemLayout={searching ? undefined : (_, index) => ({
                index,
                offset: headerHeight + offsets[index],
                length: rows[index].type === "letter" ? LETTER_HEIGHT : ROW_HEIGHT,
              })}
              ListHeaderComponent={searching ? (
                <Text style={styles.resultCount}>{t("list.supplierResultCount", { count: results.length })}</Text>
              ) : (
                <View onLayout={(event) => setHeaderHeight(event.nativeEvent.layout.height)}>
                  {recents.length ? (
                    <View style={styles.recent}>
                      <Text style={styles.recentTitle}>{t("list.recentSuppliers")}</Text>
                      <View style={styles.recentRow}>
                        {recents.map((supplier) => {
                          const selected = supplier.supplierCode === selectedSupplierCode;
                          return (
                            <Pressable
                              key={supplier.supplierCode}
                              accessibilityRole="button"
                              accessibilityState={{ selected }}
                              onPress={() => onSelect(supplier.supplierCode)}
                              style={[styles.chip, selected && styles.chipSelected]}
                            >
                              <Text numberOfLines={1} style={[styles.chipText, selected && styles.textSelected]}>{getSupplierDisplayName(supplier)}</Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                  ) : null}
                  <SupplierRow name={t("filters.allSuppliers")} trailing={t("list.supplierCount", { count: suppliers.length })} selected={!selectedSupplierCode} onPress={() => onSelect()} />
                </View>
              )}
              renderItem={({ item }) => item.type === "letter" ? (
                <View style={styles.letter}><Text maxFontSizeMultiplier={1.2} style={styles.letterText}>{item.letter}</Text></View>
              ) : (
                <SupplierRow
                  name={getSupplierDisplayName(item.supplier)}
                  highlight={keyword}
                  trailing={item.supplier.supplierCode}
                  wide={searching}
                  selected={item.supplier.supplierCode === selectedSupplierCode}
                  onPress={() => onSelect(item.supplier.supplierCode)}
                />
              )}
            />
            {searching ? null : <LetterIndex letters={letters} onLetter={jumpTo} />}
          </>
        )}
      </View>
    </AdminBottomSheet>
  );
}

function SupplierRow({ name, trailing, highlight = "", selected, wide = false, onPress }: {
  name: string;
  trailing: string;
  highlight?: string;
  selected: boolean;
  wide?: boolean;
  onPress: () => void;
}) {
  const needle = highlight.replace(/\s+/g, " ").trim();
  const at = needle ? name.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={`${name} ${trailing}`}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, wide && styles.rowWide, selected && styles.rowSelected, pressed && !selected && styles.rowPressed]}
    >
      <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.name, selected && styles.textSelected]}>
        {at < 0 ? name : <>{name.slice(0, at)}<Text style={styles.match}>{name.slice(at, at + needle.length)}</Text>{name.slice(at + needle.length)}</>}
      </Text>
      <Text maxFontSizeMultiplier={1.3} style={styles.secondary}>{trailing}</Text>
      {selected ? <Icon source="check" size={20} color={HB_COLORS.brand} /> : null}
    </Pressable>
  );
}

/** 按住上下滑动即跳转。读屏用户用搜索框，这条索引对读屏隐藏。 */
function LetterIndex({ letters, onLetter }: { letters: string[]; onLetter: (letter: string) => void }) {
  const heightRef = useRef(1);
  const lastRef = useRef("");
  const move = (event: GestureResponderEvent) => {
    const index = Math.floor((event.nativeEvent.locationY / heightRef.current) * letters.length);
    const letter = letters[Math.min(letters.length - 1, Math.max(0, index))];
    if (letter && letter !== lastRef.current) {
      lastRef.current = letter;
      onLetter(letter);
    }
  };
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(event) => { heightRef.current = Math.max(1, event.nativeEvent.layout.height); }}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => { lastRef.current = ""; move(event); }}
      onResponderMove={move}
      style={styles.index}
    >
      {/* 子元素不接触摸，locationY 才始终相对整条索引。 */}
      {letters.map((letter) => (
        <View key={letter} pointerEvents="none" style={styles.indexCell}>
          <Text allowFontScaling={false} style={styles.indexText}>{letter}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { flexShrink: 1, minHeight: 0 },
  list: { flex: 1 },
  state: { alignItems: "center", gap: 12, padding: 32 },
  recent: { gap: 8, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: HB_COLORS.outline },
  recentTitle: { fontSize: 13, fontWeight: "600", color: HB_COLORS.textSecondary },
  recentRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { minHeight: 40, maxWidth: "100%", justifyContent: "center", paddingHorizontal: 13, borderRadius: 20, borderWidth: 1, borderColor: HB_COLORS.outline },
  chipSelected: { borderColor: HB_COLORS.brand, backgroundColor: SELECTED_TINT },
  chipText: { fontSize: 14, color: HB_COLORS.textPrimary },
  textSelected: { color: SELECTED_TEXT, fontWeight: "600" },
  letter: { height: LETTER_HEIGHT, justifyContent: "center", paddingHorizontal: 16, backgroundColor: HB_COLORS.background },
  letterText: { fontSize: 13, fontWeight: "600", color: HB_COLORS.textSecondary },
  row: { height: ROW_HEIGHT, flexDirection: "row", alignItems: "center", gap: 10, marginLeft: 6, marginRight: 28, paddingHorizontal: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: HB_COLORS.outlineMuted },
  rowWide: { marginRight: 6 },
  rowSelected: { backgroundColor: SELECTED_TINT, borderRadius: HB_RADIUS.control, borderBottomColor: "transparent" },
  rowPressed: { backgroundColor: HB_COLORS.surfaceMuted },
  name: { flex: 1, fontSize: 16, color: HB_COLORS.textPrimary },
  match: { fontSize: 16, color: HB_COLORS.action, fontWeight: "700" },
  secondary: { fontSize: 13, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  resultCount: { paddingHorizontal: 16, paddingVertical: 8, fontSize: 13, color: HB_COLORS.textSecondary },
  index: { position: "absolute", top: 4, bottom: 8, right: 0, width: 28 },
  indexCell: { flex: 1, alignItems: "center", justifyContent: "center" },
  indexText: { fontSize: 11, lineHeight: 13, fontWeight: "600", color: HB_COLORS.action },
});
