import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { DateRangePickerModal } from "@/components/ui/DateRangePickerModal";
import { AdminBottomSheet } from "@/modules/identity-admin/admin-bottom-sheet";
import { formatInvoiceDateRangeDisplay, getDefaultInvoiceDateFilters } from "@/modules/local-supplier-invoices/date-range";
import { detectInvoiceDatePreset, getInvoiceDatePresetRange, INVOICE_DATE_PRESETS } from "@/modules/local-supplier-invoices/list-view";
import type { InvoiceDateField, InvoiceGridFilters, InvoiceGridSort, InvoiceListPageSize } from "@/modules/local-supplier-invoices/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";
import { SELECTED_TEXT, SELECTED_TINT } from "./list-colors";

export interface InvoiceListOptions {
  dateField: InvoiceDateField;
  dateFrom?: string;
  dateTo?: string;
  inboundStatus: InvoiceGridFilters["inboundStatus"];
  productChecked?: boolean;
  sort: InvoiceGridSort;
  pageSize: InvoiceListPageSize;
}

export const LIST_PAGE_SIZES: readonly InvoiceListPageSize[] = [20, 50, 100];
export const DEFAULT_LIST_SORT: InvoiceGridSort = { colId: "CreatedAt", direction: "desc" };
const SORT_OPTIONS: readonly (InvoiceGridSort & { labelKey: string })[] = [
  { ...DEFAULT_LIST_SORT, labelKey: "filters.createdAtDesc" },
  { colId: "CreatedAt", direction: "asc", labelKey: "filters.createdAtAsc" },
  { colId: "OrderDate", direction: "desc", labelKey: "filters.orderDateDesc" },
  { colId: "OrderDate", direction: "asc", labelKey: "filters.orderDateAsc" },
  { colId: "InvoiceNo", direction: "asc", labelKey: "filters.invoiceNoAsc" },
  { colId: "StoreName", direction: "asc", labelKey: "filters.storeNameAsc" },
  { colId: "SupplierName", direction: "asc", labelKey: "filters.supplierNameAsc" },
];

/** 日期、入库状态、检测状态、排序、每页张数：几项一起改完再按「应用」，中途关闭不改变列表。 */
export function InvoiceListFiltersSheet({ value, onApply, onDismiss }: {
  value: InvoiceListOptions;
  onApply: (next: InvoiceListOptions) => void;
  onDismiss: () => void;
}) {
  const { t, language } = useAppTranslation(["localSupplierInvoices", "common", "attendance"]);
  const [draft, setDraft] = useState(value);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const patch = (next: Partial<InvoiceListOptions>) => setDraft((current) => ({ ...current, ...next }));
  const preset = detectInvoiceDatePreset(draft);
  const customLabel = preset === "custom"
    ? formatInvoiceDateRangeDisplay({ from: draft.dateFrom, to: draft.dateTo }, {
      formatFrom: (date) => t("filters.dateRangeFrom", { date }),
      formatTo: (date) => t("filters.dateRangeTo", { date }),
    }).text
    : t("list.customDates");

  return (
    <>
      <AdminBottomSheet
        title={t("filters.moreFilters")}
        closeLabel={t("common:actions.close")}
        onDismiss={onDismiss}
        footer={(
          <>
            <Button
              mode="outlined"
              style={styles.reset}
              contentStyle={styles.button}
              onPress={() => setDraft({ ...getDefaultInvoiceDateFilters(), inboundStatus: undefined, productChecked: undefined, sort: DEFAULT_LIST_SORT, pageSize: 20 })}
            >
              {t("list.reset")}
            </Button>
            <Button mode="contained" style={styles.apply} contentStyle={styles.button} onPress={() => onApply(draft)}>{t("common:actions.apply")}</Button>
          </>
        )}
      >
        <Section title={t("list.date")}>
          <Segments
            options={[
              { key: "createdAt", label: t("filters.createdAtRange"), selected: draft.dateField === "createdAt", onPress: () => patch({ dateField: "createdAt" }) },
              { key: "orderDate", label: t("filters.orderDateRange"), selected: draft.dateField === "orderDate", onPress: () => patch({ dateField: "orderDate" }) },
            ]}
          />
          <View style={styles.options}>
            {INVOICE_DATE_PRESETS.map((option) => (
              <Choice
                key={option}
                label={option === "all" ? t("filters.allDates") : t("list.lastDays", { count: option })}
                selected={preset === option}
                // 先清空两端再写入：「全部日期」没有起止，不能留下旧的区间。
                onPress={() => patch({ dateFrom: undefined, dateTo: undefined, ...getInvoiceDatePresetRange(option) })}
              />
            ))}
            <Choice label={customLabel} selected={preset === "custom"} onPress={() => setCalendarOpen(true)} />
          </View>
        </Section>
        <Section title={t("labels.inboundStatus")}>
          <Segments
            options={([
              [undefined, t("filters.allInboundStatuses")],
              [0, t("labels.inboundStatusValues.notReceived")],
              [1, t("labels.inboundStatusValues.partial")],
              [2, t("labels.inboundStatusValues.received")],
            ] as const).map(([status, label]) => ({
              key: String(status), label, selected: draft.inboundStatus === status, onPress: () => patch({ inboundStatus: status }),
            }))}
          />
        </Section>
        <Section title={t("list.checkStatus")}>
          <Segments
            options={([
              [undefined, t("filters.allInboundStatuses")],
              [false, t("filters.checkPending")],
              [true, t("filters.checkDone")],
            ] as const).map(([checked, label]) => ({
              key: String(checked), label, selected: draft.productChecked === checked, onPress: () => patch({ productChecked: checked }),
            }))}
          />
        </Section>
        <Section title={t("filters.sort")}>
          <View style={styles.options}>
            {SORT_OPTIONS.map(({ colId, direction, labelKey }) => (
              <Choice
                key={labelKey}
                label={t(labelKey)}
                selected={draft.sort.colId === colId && draft.sort.direction === direction}
                onPress={() => patch({ sort: { colId, direction } })}
              />
            ))}
          </View>
        </Section>
        <Section title={t("filters.pageSize")}>
          <Segments options={LIST_PAGE_SIZES.map((size) => ({ key: String(size), label: String(size), selected: draft.pageSize === size, onPress: () => patch({ pageSize: size }) }))} />
        </Section>
      </AdminBottomSheet>
      {/* 用到时才挂载：后挂载的 Portal 在上层，日历才不会被本弹窗盖住。 */}
      {calendarOpen ? (
        <DateRangePickerModal
          visible
          title={t(draft.dateField === "orderDate" ? "filters.dateRangeTitleOrder" : "filters.dateRangeTitleCreated")}
          value={{ from: draft.dateFrom, to: draft.dateTo }}
          onApply={({ from, to }) => { patch({ dateFrom: from, dateTo: to }); setCalendarOpen(false); }}
          onCancel={() => setCalendarOpen(false)}
          cancelLabel={t("common:actions.cancel")}
          clearLabel={t("common:actions.clear")}
          applyLabel={t("filters.applyDateRange")}
          weekdayLabels={Array.from({ length: 7 }, (_, index) => t(`attendance:weekdays.${index}`))}
          localeTag={language === "zh" ? "zh-CN" : "en-AU"}
        />
      ) : null}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <View style={styles.section}><Text style={styles.sectionTitle}>{title}</Text>{children}</View>;
}

function Segments({ options }: { options: { key: string; label: string; selected: boolean; onPress: () => void }[] }) {
  return (
    <View accessibilityRole="radiogroup" style={styles.segments}>
      {options.map((option) => (
        <Pressable
          key={option.key}
          accessibilityRole="radio"
          accessibilityState={{ checked: option.selected }}
          onPress={option.onPress}
          style={[styles.segment, option.selected && styles.segmentSelected]}
        >
          <Text numberOfLines={2} maxFontSizeMultiplier={1.3} style={[styles.segmentText, option.selected && styles.segmentTextSelected]}>{option.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected }} onPress={onPress} style={[styles.choice, selected && styles.choiceSelected]}>
      <Text style={[styles.choiceText, selected && styles.choiceTextSelected]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: { gap: 9, paddingTop: 2, paddingBottom: 6 },
  sectionTitle: { fontSize: 14, fontWeight: "600", color: HB_COLORS.textPrimary },
  segments: { flexDirection: "row", padding: 3, borderRadius: 9, backgroundColor: HB_COLORS.surfaceMuted },
  segment: { flex: 1, minHeight: 40, alignItems: "center", justifyContent: "center", paddingHorizontal: 4, borderRadius: 7 },
  segmentSelected: { backgroundColor: HB_COLORS.white, boxShadow: "0 1px 2px rgba(16, 24, 40, 0.14)" },
  segmentText: { fontSize: 14, textAlign: "center", color: HB_COLORS.textSecondary },
  segmentTextSelected: { color: HB_COLORS.action, fontWeight: "600" },
  options: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choice: { minHeight: 40, justifyContent: "center", paddingHorizontal: 15, borderRadius: 20, borderWidth: 1, borderColor: HB_COLORS.outline },
  choiceSelected: { borderColor: HB_COLORS.brand, backgroundColor: SELECTED_TINT },
  choiceText: { fontSize: 14, color: HB_COLORS.textPrimary },
  choiceTextSelected: { color: SELECTED_TEXT, fontWeight: "600" },
  reset: { flex: 1 },
  apply: { flex: 2 },
  button: { minHeight: 46 },
});
