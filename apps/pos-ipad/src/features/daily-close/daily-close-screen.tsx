import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";

import {
  dailyCloseText,
  resolveDailyCloseLocale,
  type DailyCloseLocale,
} from "./daily-close-copy";
import {
  applyDailyCloseKeypadKey,
  type DailyCloseKeypadKey,
} from "./daily-close-domain";
import { DailyCloseKeypad } from "./daily-close-keypad";
import {
  type DailyClosePresenter,
  type DailyCloseState,
  type DailyCloseStatusCode,
} from "./daily-close-presenter";

import type {
  AudCashDenominationCents,
  DailyCloseArchive,
  DailyCloseTenderBreakdown,
} from "@/core/contracts";
import { PosButton } from "@/ui/controls/pos-button";
import { PosDatePickerField } from "@/ui/controls/pos-date-picker-field";
import { PosPill } from "@/ui/controls/pos-pill";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { PosPageHeader, PosScreenFrame } from "@/ui/shell/pos-screen-frame";
import { createPosStyles, posRadius, usePosThemeVersion } from "@/ui/theme";

export const DAILY_CLOSE_MIN_TOUCH_TARGET = 44;

/** 5 澳元及以上是纸币，以下是硬币（与归档小计口径一致）。 */
const NOTE_MIN_CENTS = 500;

export type DailyCloseScreenPresenter = Pick<
  DailyClosePresenter,
  | "cancelZeroCountSave"
  | "confirmZeroCountSave"
  | "getState"
  | "load"
  | "reprintSelected"
  | "saveAndPrint"
  | "selectArchive"
  | "setBusinessDate"
  | "setCount"
  | "subscribe"
> &
  Readonly<{ getState(): DailyCloseState }>;

type DailyCloseScreenProps = Readonly<{
  onBack?(): void;
  presenter: DailyCloseScreenPresenter;
}>;

export function DailyCloseScreen({ onBack, presenter }: DailyCloseScreenProps) {
  usePosThemeVersion();
  const state = useSyncExternalStore(
    presenter.subscribe,
    presenter.getState,
    presenter.getState,
  );
  const [businessDate, setBusinessDate] = useState(state.businessDate);
  // 日结保存并打印成功后，展示器请求退回收银页（随后终端被自动锁定）；只触发一次。
  const returnToSales = state.returnToSales === true;
  useEffect(() => {
    if (returnToSales) onBack?.();
    // onBack 每次渲染都是新函数：只在请求变为 true 时触发，不能因 onBack 变化重复跳转。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnToSales]);
  const { i18n } = useTranslation();
  const locale = resolveDailyCloseLocale(
    i18n.resolvedLanguage ?? i18n.language,
  );
  // 键盘当前对准的面额格；null 表示还没点过，默认落在第一个面额上。
  // replaceOnNext：刚选中某格时，第一次按数字是整体替换（等价于旧输入框「聚焦即全选」）。
  const [focus, setFocus] = useState<{
    cents: AudCashDenominationCents | null;
    replaceOnNext: boolean;
  }>({ cents: null, replaceOnNext: true });
  const activeIndex = Math.max(
    0,
    state.counts.findIndex((count) => count.denominationCents === focus.cents),
  );
  const activeCount = state.counts[activeIndex] ?? null;
  const nextCount =
    state.counts.length > 0
      ? (state.counts[(activeIndex + 1) % state.counts.length] ?? null)
      : null;
  const noteCounts = state.counts.filter(
    (count) => count.denominationCents >= NOTE_MIN_CENTS,
  );
  const coinCounts = state.counts.filter(
    (count) => count.denominationCents < NOTE_MIN_CENTS,
  );

  useEffect(() => {
    setBusinessDate(state.businessDate);
  }, [state.businessDate]);

  useEffect(() => {
    void presenter.load();
  }, [presenter]);

  const refresh = () => {
    if (!presenter.setBusinessDate(businessDate)) return;
    void presenter.load();
  };

  const selectDenomination = (cents: AudCashDenominationCents) => {
    setFocus({ cents, replaceOnNext: true });
  };

  const pressKey = (key: DailyCloseKeypadKey) => {
    if (!activeCount || state.busy) return;
    const next = applyDailyCloseKeypadKey({
      key,
      quantity: activeCount.quantity,
      replaceOnNext: focus.replaceOnNext,
    });
    if (next.quantity !== activeCount.quantity) {
      presenter.setCount(activeCount.denominationCents, next.quantity);
    }
    setFocus({
      cents: activeCount.denominationCents,
      replaceOnNext: next.replaceOnNext,
    });
  };

  const focusNext = () => {
    if (nextCount) selectDenomination(nextCount.denominationCents);
  };

  return (
    <PosScreenFrame
      active="daily-close"
      header={
        <PosPageHeader
          actions={
            <>
              <Text style={styles.dateLabel}>
                {dailyCloseText(locale, "businessDate.accessibility")}
              </Text>
              <PosDatePickerField
                accessibilityLabel={dailyCloseText(
                  locale,
                  "businessDate.accessibility",
                )}
                disabled={state.busy}
                locale={locale}
                onChange={(value) => {
                  if (value) setBusinessDate(value);
                }}
                testID="daily-close-business-date"
                value={businessDate}
              />
              <PosButton
                disabled={state.busy}
                icon="refresh"
                label={
                  state.kind === "loading"
                    ? dailyCloseText(locale, "action.refreshing")
                    : dailyCloseText(locale, "action.refresh")
                }
                onPress={refresh}
                size="medium"
                testID="daily-close-refresh"
                tone="quiet"
              />
            </>
          }
          backLabel={dailyCloseText(locale, "action.back")}
          backTestID="daily-close-back"
          onBack={onBack}
          subtitle={dailyCloseText(locale, "subtitle")}
          title={dailyCloseText(locale, "title")}
        />
      }
      testID="daily-close-screen"
    >
      <View style={styles.page}>
        {state.statusCode ? (
          <StatusBanner locale={locale} statusCode={state.statusCode} />
        ) : null}

        <View style={styles.workspace} testID="daily-close-workspace">
          <View style={styles.mainColumn}>
            <View style={styles.mainTop}>
              {/*
                汇总与点钞放在同一个纵向容器里：常规屏高下整页一屏放下、不用滚动；
                只有分期、现金存取把汇总撑得很高时才出现滚动，而不是把面额格挤出屏幕。
              */}
              <ScrollView
                contentContainerStyle={styles.mainScrollContent}
                style={styles.mainScroll}
                testID="daily-close-summary-scroll"
              >
                <SummaryCard locale={locale} state={state} />

                {state.access.canSave ? (
                  <View style={[styles.card, styles.countCard]}>
                    <View style={styles.countHeader}>
                      <Text style={styles.cardTitle}>
                        {dailyCloseText(locale, "count.title")}
                      </Text>
                      <PosPill
                        label={dailyCloseText(locale, "count.notes", {
                          amount: money(state.notesSubtotalCents),
                        })}
                        style={styles.countPill}
                      />
                      <PosPill
                        label={dailyCloseText(locale, "count.coins", {
                          amount: money(state.coinsSubtotalCents),
                        })}
                        style={styles.countPill}
                      />
                    </View>

                    <DenominationGroup
                      activeCents={activeCount?.denominationCents ?? null}
                      counts={noteCounts}
                      disabled={state.busy}
                      label={dailyCloseText(locale, "count.notesGroup")}
                      locale={locale}
                      onSelect={selectDenomination}
                    />
                    <DenominationGroup
                      activeCents={activeCount?.denominationCents ?? null}
                      counts={coinCounts}
                      disabled={state.busy}
                      label={dailyCloseText(locale, "count.coinsGroup")}
                      locale={locale}
                      onSelect={selectDenomination}
                    />
                  </View>
                ) : (
                  <View style={styles.permissionNote}>
                    <Text style={styles.permissionText}>
                      {dailyCloseText(locale, "permission.viewOnly")}
                    </Text>
                  </View>
                )}
              </ScrollView>

              {/* 应用内数字键盘：插着 USB 扫码枪时系统软键盘不弹，点钞全靠它。 */}
              {state.access.canSave ? (
                <DailyCloseKeypad
                  denominationLabel={
                    activeCount
                      ? denominationLabel(activeCount.denominationCents)
                      : null
                  }
                  disabled={state.busy}
                  locale={locale}
                  nextDenominationLabel={
                    nextCount
                      ? denominationLabel(nextCount.denominationCents)
                      : null
                  }
                  onKey={pressKey}
                  onNext={focusNext}
                  quantity={activeCount?.quantity ?? 0}
                />
              ) : null}
            </View>

            {/* 保存栏整宽固定在汇总、点钞和键盘下方，不随内容滚动。 */}
            {state.access.canSave ? (
              <View style={styles.saveBar}>
                <View>
                  <Text style={styles.saveLabel}>
                    {dailyCloseText(locale, "count.countedCash")}
                  </Text>
                  <Text
                    adjustsFontSizeToFit
                    numberOfLines={1}
                    style={styles.countedAmount}
                  >
                    {money(state.countedCashCents)}
                  </Text>
                </View>
                <View style={styles.varianceGroup}>
                  <Text style={styles.saveLabel}>
                    {dailyCloseText(locale, "count.varianceLabel")}
                  </Text>
                  <Text
                    adjustsFontSizeToFit
                    numberOfLines={1}
                    style={[
                      styles.varianceAmount,
                      state.varianceCents === 0
                        ? styles.varianceBalanced
                        : styles.varianceDifferent,
                    ]}
                  >
                    {signedMoney(state.varianceCents)}
                  </Text>
                </View>
                <PosButton
                  disabled={
                    state.busy || !state.summary || state.kind !== "ready"
                  }
                  icon="content-save-check-outline"
                  label={
                    state.busy
                      ? dailyCloseText(locale, "action.working")
                      : dailyCloseText(locale, "action.save")
                  }
                  onPress={() => void presenter.saveAndPrint()}
                  size="large"
                  style={styles.saveButton}
                  testID="daily-close-save"
                  tone="primary"
                />
              </View>
            ) : null}
          </View>

          <View style={[styles.card, styles.archivePanel]}>
            <Text style={styles.cardTitle}>
              {dailyCloseText(locale, "history.title")}
            </Text>
            <Text style={styles.archiveHint}>
              {dailyCloseText(locale, "history.hint")}
            </Text>

            <ScrollView
              contentContainerStyle={styles.archiveScrollContent}
              style={styles.archiveScroll}
            >
              {state.archives.length === 0 ? (
                <Text style={styles.historyEmpty}>
                  {dailyCloseText(locale, "history.empty")}
                </Text>
              ) : (
                state.archives.map((archive) => (
                  <ArchiveRow
                    archive={archive}
                    key={archive.closeId}
                    onPress={() => presenter.selectArchive(archive.closeId)}
                    selected={
                      state.selectedArchive?.closeId === archive.closeId
                    }
                  />
                ))
              )}

              {state.selectedArchive ? (
                <ArchiveDetails
                  archive={state.selectedArchive}
                  locale={locale}
                />
              ) : null}
            </ScrollView>

            {state.access.canReprint ? (
              <PosButton
                disabled={state.busy || !state.selectedArchive}
                icon="printer-outline"
                label={
                  state.busy
                    ? dailyCloseText(locale, "action.working")
                    : dailyCloseText(locale, "action.reprint")
                }
                onPress={() => void presenter.reprintSelected()}
                size="button"
                testID="daily-close-reprint"
              />
            ) : null}
          </View>
        </View>
      </View>
      <ZeroCountConfirmModal
        archiveCount={state.archives.length}
        locale={locale}
        onCancel={() => presenter.cancelZeroCountSave()}
        onConfirm={() => void presenter.confirmZeroCountSave()}
        visible={state.zeroCountConfirmOpen === true}
      />
    </PosScreenFrame>
  );
}

/**
 * 当天已有归档、点钞又是 0 时的确认框。多数情况是打印失败后店员想再打一次，
 * 所以主按钮是「返回」，文字里说明该去补打；确实要存 $0 的仍可以存。
 */
function ZeroCountConfirmModal({
  archiveCount,
  locale,
  onCancel,
  onConfirm,
  visible,
}: Readonly<{
  archiveCount: number;
  locale: DailyCloseLocale;
  onCancel(): void;
  onConfirm(): void;
  visible: boolean;
}>) {
  usePosThemeVersion();
  return (
    <Modal
      animationType="fade"
      onRequestClose={onCancel}
      presentationStyle="overFullScreen"
      statusBarTranslucent
      supportedOrientations={["landscape-left", "landscape-right"]}
      transparent
      visible={visible}
    >
      <View style={styles.modalBackdrop}>
        <PosPressable
          accessible={false}
          onPress={onCancel}
          sound="navigate"
          style={styles.modalDismissArea}
          testID="daily-close-zero-count-backdrop"
        />
        <View
          accessibilityViewIsModal
          style={styles.modalCard}
          testID="daily-close-zero-count-modal"
        >
          <Text accessibilityRole="header" style={styles.modalTitle}>
            {dailyCloseText(locale, "zeroCount.title")}
          </Text>
          <Text style={styles.modalHint}>
            {dailyCloseText(locale, "zeroCount.hint", { count: archiveCount })}
          </Text>
          <View style={styles.modalActions}>
            <PosButton
              label={dailyCloseText(locale, "zeroCount.cancel")}
              onPress={onCancel}
              size="large"
              style={styles.modalAction}
              sound="navigate"
              testID="daily-close-zero-count-cancel"
              tone="primary"
            />
            <PosButton
              label={dailyCloseText(locale, "zeroCount.confirm")}
              onPress={onConfirm}
              size="large"
              style={styles.modalAction}
              testID="daily-close-zero-count-confirm"
              tone="secondary"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

export function DailyCloseUnavailableScreen({
  onBack,
}: Readonly<{ onBack(): void }>) {
  usePosThemeVersion();
  const { i18n } = useTranslation();
  const locale = resolveDailyCloseLocale(
    i18n.resolvedLanguage ?? i18n.language,
  );
  return (
    <PosScreenFrame active="daily-close">
      <View style={styles.unavailable}>
        <View style={[styles.card, styles.unavailableCard]}>
          <Text style={styles.unavailableTitle}>
            {dailyCloseText(locale, "unavailable.title")}
          </Text>
          <Text style={styles.unavailableBody}>
            {dailyCloseText(locale, "unavailable.subtitle")}
          </Text>
          <PosButton
            icon="arrow-left"
            label={dailyCloseText(locale, "unavailable.back")}
            onPress={onBack}
            size="large"
            sound="navigate"
            style={styles.unavailableAction}
            testID="daily-close-unavailable-back"
            tone="primary"
          />
        </View>
      </View>
    </PosScreenFrame>
  );
}

/** 当日汇总：左边付款方式表（有分期时再加一张分期表），右边 4 个指标。 */
function SummaryCard({
  locale,
  state,
}: Readonly<{ locale: DailyCloseLocale; state: DailyCloseState }>) {
  usePosThemeVersion();
  const summary = state.summary;
  // 有分期时汇总多出一张表：两张表一起压缩行高，尽量仍与点钞同屏。
  const compact = (summary?.installmentPaymentCount ?? 0) > 0;
  return (
    <View style={[styles.card, styles.summaryCard]}>
      <View style={styles.summaryTables}>
        <View style={styles.summaryTitleRow}>
          <Text style={styles.cardTitle}>
            {dailyCloseText(locale, "summary.title")}
          </Text>
          <Text numberOfLines={2} style={styles.summaryHint}>
            {dailyCloseText(locale, "summary.hint")}
          </Text>
        </View>

        {summary ? (
          <>
            <TenderTable
              firstColumnLabel={dailyCloseText(locale, "tender.method")}
              locale={locale}
              compact={compact}
              rowTestIDPrefix="daily-close-tender"
              tenders={summary.tenders}
            />
            {summary.installmentPaymentCount > 0 ? (
              <TenderTable
                firstColumnLabel={dailyCloseText(locale, "installment.title", {
                  count: summary.installmentPaymentCount,
                })}
                compact={compact}
                locale={locale}
                rowTestIDPrefix="daily-close-installment"
                tenders={summary.installmentPayments}
                testID="daily-close-installments"
              />
            ) : null}
          </>
        ) : (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>
              {state.kind === "loading"
                ? dailyCloseText(locale, "summary.loading")
                : dailyCloseText(locale, "summary.empty")}
            </Text>
          </View>
        )}
      </View>

      {summary ? (
        <View style={styles.metrics}>
          <Metric
            label={dailyCloseText(locale, "metric.orders")}
            value={String(summary.orderCount)}
          />
          <Metric
            label={dailyCloseText(locale, "metric.returnQuantity")}
            value={summary.returnQuantity}
          />
          <Metric
            label={dailyCloseText(locale, "metric.cashRounding")}
            value={signedMoney(summary.cashRoundingCents)}
          />
          {/* 现金存入 / 取出只在有发生额时显示：应有现金已含它们，店员要对得上账。 */}
          {summary.cashInCents !== 0 ? (
            <Metric
              label={dailyCloseText(locale, "metric.cashIn")}
              testID="daily-close-metric-cash-in"
              value={`+${money(summary.cashInCents)}`}
            />
          ) : null}
          {summary.cashOutCents !== 0 ? (
            <Metric
              label={dailyCloseText(locale, "metric.cashOut")}
              testID="daily-close-metric-cash-out"
              value={`−${money(summary.cashOutCents)}`}
            />
          ) : null}
          {/* 应有现金是点钞时要对的数，加粗描边突出。 */}
          <Metric
            emphasized
            label={dailyCloseText(locale, "metric.expectedCash")}
            value={money(summary.expectedCashCents)}
          />
        </View>
      ) : null}
    </View>
  );
}

function TenderTable({
  compact,
  firstColumnLabel,
  locale,
  rowTestIDPrefix,
  tenders,
  testID,
}: Readonly<{
  compact: boolean;
  firstColumnLabel: string;
  locale: DailyCloseLocale;
  rowTestIDPrefix: string;
  tenders: readonly DailyCloseTenderBreakdown[];
  testID?: string;
}>) {
  usePosThemeVersion();
  return (
    <View testID={testID}>
      <View style={styles.tenderHeader}>
        <Text
          numberOfLines={2}
          style={[styles.tenderHeadText, styles.tenderMethodCell]}
        >
          {firstColumnLabel}
        </Text>
        <Text
          numberOfLines={1}
          style={[styles.tenderHeadText, styles.tenderSalesCell]}
        >
          {dailyCloseText(locale, "tender.sales")}
        </Text>
        <Text
          numberOfLines={1}
          style={[styles.tenderHeadText, styles.tenderRefundCell]}
        >
          {dailyCloseText(locale, "tender.refunds")}
        </Text>
        <Text
          numberOfLines={1}
          style={[styles.tenderHeadText, styles.tenderNetCell]}
        >
          {dailyCloseText(locale, "tender.net")}
        </Text>
      </View>
      {tenders.map((tender) => (
        <TenderRow
          compact={compact}
          key={tender.method}
          locale={locale}
          tender={tender}
          testID={`${rowTestIDPrefix}-${tender.method}`}
        />
      ))}
    </View>
  );
}

function TenderRow({
  compact,
  locale,
  tender,
  testID,
}: Readonly<{
  compact: boolean;
  locale: DailyCloseLocale;
  tender: DailyCloseTenderBreakdown;
  testID: string;
}>) {
  usePosThemeVersion();
  return (
    <View
      style={[styles.tenderRow, compact && styles.tenderRowCompact]}
      testID={testID}
    >
      <Text
        numberOfLines={2}
        style={[styles.tenderText, styles.tenderMethodCell]}
      >
        {tenderName(tender.method, locale)}
      </Text>
      <Text
        adjustsFontSizeToFit
        numberOfLines={1}
        style={[styles.tenderText, styles.tenderAmount, styles.tenderSalesCell]}
      >
        {money(tender.salesCents)}
      </Text>
      <Text
        adjustsFontSizeToFit
        numberOfLines={1}
        style={[
          styles.tenderText,
          styles.tenderAmount,
          styles.tenderRefundCell,
          // 有退款时标红，没有退款的 $0.00 保持普通颜色。
          tender.refundCents !== 0 && styles.tenderRefunded,
        ]}
      >
        {money(tender.refundCents)}
      </Text>
      <Text
        adjustsFontSizeToFit
        numberOfLines={1}
        style={[
          styles.tenderText,
          styles.tenderAmount,
          styles.tenderNetCell,
          styles.tenderNet,
        ]}
      >
        {money(tender.netCents)}
      </Text>
    </View>
  );
}

function Metric({
  emphasized = false,
  label,
  testID,
  value,
}: Readonly<{
  emphasized?: boolean;
  label: string;
  testID?: string;
  value: string;
}>) {
  usePosThemeVersion();
  return (
    <View
      style={[styles.metric, emphasized && styles.metricEmphasized]}
      testID={testID}
    >
      <Text numberOfLines={1} style={styles.metricLabel}>
        {label}
      </Text>
      <Text
        adjustsFontSizeToFit
        numberOfLines={1}
        style={[styles.metricValue, emphasized && styles.metricValueEmphasized]}
      >
        {value}
      </Text>
    </View>
  );
}

type DenominationCount = DailyCloseState["counts"][number];

/** 一组面额（纸币或硬币）：一行等分排开，行高随屏幕伸缩。 */
function DenominationGroup({
  activeCents,
  counts,
  disabled,
  label,
  locale,
  onSelect,
}: Readonly<{
  activeCents: AudCashDenominationCents | null;
  counts: readonly DenominationCount[];
  disabled: boolean;
  label: string;
  locale: DailyCloseLocale;
  onSelect(denominationCents: AudCashDenominationCents): void;
}>) {
  usePosThemeVersion();
  return (
    <View style={styles.denominationGroup}>
      <View style={styles.groupLabelRow}>
        <Text style={styles.groupLabel}>{label}</Text>
        <View style={styles.groupRule} />
      </View>
      <View style={styles.denominationRow}>
        {counts.map((count) => (
          <DenominationField
            active={count.denominationCents === activeCents}
            count={count.quantity}
            denominationCents={count.denominationCents}
            disabled={disabled}
            key={count.denominationCents}
            locale={locale}
            onSelect={() => onSelect(count.denominationCents)}
            subtotalCents={count.subtotalCents}
          />
        ))}
      </View>
    </View>
  );
}

/**
 * 单个面额格。张数不再是系统输入框，而是显示值：整格可点选，数字由应用内键盘写入。
 * testID `daily-close-count-*` 挂在张数显示框上，点按整个格子（`-box-`）即选中。
 */
function DenominationField({
  active,
  count,
  denominationCents,
  disabled,
  locale,
  onSelect,
  subtotalCents,
}: Readonly<{
  active: boolean;
  count: number;
  denominationCents: AudCashDenominationCents;
  disabled: boolean;
  locale: DailyCloseLocale;
  onSelect(): void;
  subtotalCents: number;
}>) {
  usePosThemeVersion();
  return (
    <View
      style={styles.denominationCell}
      testID={`daily-close-denomination-${denominationCents}`}
    >
      <PosPressable
        accessibilityLabel={dailyCloseText(
          locale,
          "denomination.accessibility",
          { denomination: denominationLabel(denominationCents) },
        )}
        accessibilityRole="button"
        accessibilityState={{ disabled, selected: active }}
        accessibilityValue={{ text: String(count) }}
        disabled={disabled}
        onPress={onSelect}
        style={[styles.denomination, active && styles.denominationFocused]}
        testID={`daily-close-denomination-box-${denominationCents}`}
      >
        <Text numberOfLines={1} style={styles.denominationLabel}>
          {denominationLabel(denominationCents)}
        </Text>
        <View
          style={[styles.countValueBox, active && styles.countValueBoxFocused]}
          testID={`daily-close-count-${denominationCents}`}
        >
          <Text
            adjustsFontSizeToFit
            numberOfLines={1}
            style={[styles.countValue, count === 0 && styles.countValueZero]}
          >
            {count}
          </Text>
        </View>
        <Text
          adjustsFontSizeToFit
          numberOfLines={1}
          style={styles.denominationSubtotal}
        >
          {money(subtotalCents)}
        </Text>
      </PosPressable>
    </View>
  );
}

function ArchiveRow({
  archive,
  onPress,
  selected,
}: Readonly<{
  archive: DailyCloseArchive;
  onPress(): void;
  selected: boolean;
}>) {
  usePosThemeVersion();
  return (
    <PosPressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.archiveRow, selected && styles.archiveRowSelected]}
      testID={`daily-close-history-${archive.closeId}`}
    >
      <View style={styles.archiveCopy}>
        <Text numberOfLines={1} style={styles.archiveTitle}>
          {archive.businessDate}{" "}
          <Text style={styles.archiveId}>{shortId(archive.closeId)}</Text>
        </Text>
        <Text numberOfLines={1} style={styles.archiveMeta}>
          {archive.savedAtIso.replace("T", " ").slice(0, 19)} ·{" "}
          {archive.savedCashierName}
        </Text>
      </View>
      <Text style={styles.archiveAmount}>
        {money(archive.countedCashCents)}
      </Text>
    </PosPressable>
  );
}

function ArchiveDetails({
  archive,
  locale,
}: Readonly<{
  archive: DailyCloseArchive;
  locale: DailyCloseLocale;
}>) {
  usePosThemeVersion();
  return (
    <>
      <Text style={styles.detailTitle}>
        {dailyCloseText(locale, "archive.selected")}
      </Text>
      <View style={styles.archiveDetails}>
        <DetailRow
          first
          label={dailyCloseText(locale, "archive.label.terminal")}
          value={archive.deviceCode}
        />
        <DetailRow
          label={dailyCloseText(locale, "archive.label.cashier")}
          value={archive.savedCashierName}
        />
        <DetailRow
          label={dailyCloseText(locale, "archive.label.ordersReturns")}
          value={`${archive.orderCount} · ${archive.returnQuantity}`}
        />
        {archive.installmentPaymentCount > 0 ? (
          <DetailRow
            label={dailyCloseText(locale, "archive.label.installments")}
            value={dailyCloseText(locale, "archive.value.installments", {
              count: archive.installmentPaymentCount,
              amount: money(
                archive.installmentPayments.reduce(
                  (total, payment) => total + payment.netCents,
                  0,
                ),
              ),
            })}
          />
        ) : null}
        <DetailRow
          label={dailyCloseText(locale, "archive.label.rounding")}
          value={signedMoney(archive.cashRoundingCents)}
        />
        {archive.cashInCents !== 0 ? (
          <DetailRow
            label={dailyCloseText(locale, "archive.label.cashIn")}
            testID="daily-close-archive-cash-in"
            value={`+${money(archive.cashInCents)}`}
          />
        ) : null}
        {archive.cashOutCents !== 0 ? (
          <DetailRow
            label={dailyCloseText(locale, "archive.label.cashOut")}
            testID="daily-close-archive-cash-out"
            value={`−${money(archive.cashOutCents)}`}
          />
        ) : null}
        <DetailRow
          label={dailyCloseText(locale, "archive.label.expected")}
          value={money(archive.expectedCashCents)}
        />
        <DetailRow
          label={dailyCloseText(locale, "archive.label.counted")}
          strong
          value={money(archive.countedCashCents)}
        />
        <DetailRow
          label={dailyCloseText(locale, "count.varianceLabel")}
          strong
          tone={archive.varianceCents === 0 ? "balanced" : "different"}
          value={signedMoney(archive.varianceCents)}
        />
      </View>
    </>
  );
}

function DetailRow({
  first = false,
  label,
  strong = false,
  testID,
  tone,
  value,
}: Readonly<{
  first?: boolean;
  label: string;
  strong?: boolean;
  testID?: string;
  tone?: "balanced" | "different";
  value: string;
}>) {
  usePosThemeVersion();
  return (
    <View
      style={[styles.detailRow, !first && styles.detailRowDivider]}
      testID={testID}
    >
      <Text numberOfLines={1} style={styles.detailLabel}>
        {label}
      </Text>
      <Text
        adjustsFontSizeToFit
        numberOfLines={1}
        style={[
          styles.detailValue,
          strong && styles.detailValueStrong,
          tone === "balanced" && styles.varianceBalanced,
          tone === "different" && styles.varianceDifferent,
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

function StatusBanner({
  locale,
  statusCode,
}: Readonly<{
  locale: DailyCloseLocale;
  statusCode: DailyCloseStatusCode;
}>) {
  usePosThemeVersion();
  const success =
    statusCode === "saved-printed" || statusCode === "reprint-printed";
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[
        styles.status,
        success ? styles.statusSuccess : styles.statusWarning,
      ]}
      testID={`daily-close-status-${statusCode}`}
    >
      <Text style={styles.statusText}>{statusMessage(statusCode, locale)}</Text>
    </View>
  );
}

function statusMessage(
  statusCode: DailyCloseStatusCode,
  locale: DailyCloseLocale,
): string {
  return dailyCloseText(locale, `status.${statusCode}`);
}

function tenderName(
  method: DailyCloseTenderBreakdown["method"],
  locale: DailyCloseLocale,
): string {
  return dailyCloseText(locale, `method.${method}`);
}

function denominationLabel(value: AudCashDenominationCents): string {
  return value >= 100 ? `$${value / 100}` : `${value}c`;
}

function money(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const value = Math.abs(cents);
  return `${sign}$${Math.floor(value / 100)}.${String(value % 100).padStart(
    2,
    "0",
  )}`;
}

function signedMoney(cents: number): string {
  return cents > 0 ? `+${money(cents)}` : money(cents);
}

function shortId(closeId: string): string {
  return closeId.length <= 12 ? closeId : closeId.slice(0, 12);
}

const styles = createPosStyles((colors) => ({
  page: {
    flex: 1,
    gap: 12,
    minHeight: 0,
    padding: 12,
  },
  dateLabel: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "800",
  },
  workspace: {
    flex: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 0,
  },
  mainColumn: {
    flex: 1,
    gap: 12,
    minHeight: 0,
    minWidth: 0,
  },
  mainTop: {
    flex: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 0,
  },
  mainScroll: {
    flex: 1,
    minWidth: 0,
  },
  mainScrollContent: {
    // 内容不满一屏时让点钞卡片撑到保存栏上沿。
    flexGrow: 1,
    gap: 12,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    padding: 14,
  },
  cardTitle: {
    color: colors.ink,
    fontSize: 19,
    fontWeight: "900",
  },
  summaryCard: {
    alignItems: "stretch",
    flexDirection: "row",
    // 宽度不够时汇总指标自动折到表格下面，而不是把付款方式表挤坏；折行后多出的高度由滚动区兜底。
    flexWrap: "wrap",
    gap: 12,
    rowGap: 8,
  },
  summaryTables: {
    flexBasis: 300,
    flexGrow: 1,
    flexShrink: 1,
    gap: 6,
    minWidth: 0,
  },
  summaryTitleRow: {
    alignItems: "baseline",
    flexDirection: "row",
    gap: 10,
  },
  summaryHint: {
    color: colors.mutedInk,
    flex: 1,
    fontSize: 12.5,
    fontWeight: "600",
  },
  tenderHeader: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: 24,
  },
  tenderRow: {
    alignItems: "center",
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    minHeight: 32,
  },
  tenderHeadText: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "800",
  },
  tenderRowCompact: {
    minHeight: 26,
  },
  tenderText: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: "700",
  },
  tenderAmount: {
    fontVariant: ["tabular-nums"],
  },
  tenderMethodCell: {
    flex: 1,
    minWidth: 0,
  },
  tenderSalesCell: {
    textAlign: "right",
    width: 84,
  },
  tenderRefundCell: {
    textAlign: "right",
    width: 72,
  },
  tenderNetCell: {
    textAlign: "right",
    width: 84,
  },
  tenderRefunded: {
    color: colors.red,
  },
  tenderNet: {
    fontWeight: "900",
  },
  metrics: {
    alignContent: "stretch",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    width: 226,
  },
  metric: {
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 10,
    paddingVertical: 6,
    width: 110,
  },
  metricEmphasized: {
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 2,
    minHeight: 58,
    width: 226,
  },
  metricLabel: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "800",
  },
  metricValue: {
    color: colors.ink,
    fontSize: 19,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    marginTop: 1,
  },
  metricValueEmphasized: {
    fontSize: 24,
  },
  emptyCard: {
    alignItems: "center",
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderStyle: "dashed",
    borderWidth: 1,
    padding: 24,
  },
  emptyTitle: {
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "700",
    textAlign: "center",
  },
  countCard: {
    flexGrow: 1,
    gap: 6,
  },
  countHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
  },
  countPill: {
    alignSelf: "center",
  },
  denominationCell: {
    flex: 1,
    minHeight: 72,
    minWidth: 0,
  },
  denomination: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderWidth: 1.5,
    flex: 1,
    gap: 3,
    justifyContent: "center",
    paddingHorizontal: 4,
    paddingVertical: 6,
  },
  denominationFocused: {
    backgroundColor: colors.selectedSurface,
    borderColor: colors.accent,
    borderWidth: 2.5,
  },
  denominationLabel: {
    color: colors.ink,
    fontSize: 18,
    fontWeight: "900",
  },
  denominationGroup: {
    flex: 1,
    gap: 4,
    // 标签 + 间距 + 格子最小高度：屏幕放不下时由外层滚动区兜底，而不是把格子压没。
    minHeight: 96,
  },
  groupLabelRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  groupLabel: {
    color: colors.mutedInk,
    fontSize: 12,
    fontWeight: "800",
  },
  groupRule: {
    backgroundColor: colors.border,
    flex: 1,
    height: 1,
  },
  denominationRow: {
    flex: 1,
    flexDirection: "row",
    gap: 8,
    minHeight: 72,
  },
  denominationSubtotal: {
    color: colors.mutedInk,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
  countValueBox: {
    alignItems: "center",
    alignSelf: "stretch",
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.borderStrong,
    borderRadius: posRadius.small,
    borderWidth: 1.5,
    height: 40,
    justifyContent: "center",
    marginHorizontal: 4,
    paddingHorizontal: 4,
  },
  countValueBoxFocused: {
    backgroundColor: colors.surface,
    borderColor: colors.accent,
    borderWidth: 2.5,
  },
  countValue: {
    color: colors.ink,
    fontSize: 22,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    textAlign: "center",
  },
  countValueZero: {
    color: colors.mutedInk,
  },
  saveBar: {
    alignItems: "center",
    backgroundColor: colors.accentSoft,
    borderRadius: posRadius.large,
    flexDirection: "row",
    gap: 22,
    paddingLeft: 18,
    paddingRight: 12,
    paddingVertical: 10,
  },
  saveLabel: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "800",
  },
  countedAmount: {
    color: colors.ink,
    fontSize: 40,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    lineHeight: 44,
  },
  varianceGroup: {
    flex: 1,
    minWidth: 0,
  },
  varianceAmount: {
    fontSize: 28,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    lineHeight: 44,
  },
  varianceBalanced: {
    color: colors.green,
  },
  varianceDifferent: {
    color: colors.red,
  },
  saveButton: {
    width: 270,
  },
  permissionNote: {
    backgroundColor: colors.blueSoft,
    borderColor: colors.blueBorder,
    borderRadius: posRadius.large,
    borderWidth: 1,
    padding: 16,
  },
  permissionText: {
    color: colors.blue,
    fontSize: 15,
    fontWeight: "800",
    lineHeight: 21,
  },
  archivePanel: {
    gap: 8,
    width: 272,
  },
  archiveHint: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "600",
    lineHeight: 17,
  },
  archiveScroll: {
    flex: 1,
  },
  archiveScrollContent: {
    gap: 8,
    paddingBottom: 4,
  },
  historyEmpty: {
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "700",
    paddingVertical: 24,
    textAlign: "center",
  },
  archiveRow: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
    minHeight: 78,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  archiveRowSelected: {
    backgroundColor: colors.selectedSurface,
    borderColor: colors.accent,
    borderWidth: 2,
  },
  archiveCopy: {
    flex: 1,
    gap: 3,
    minWidth: 0,
  },
  archiveTitle: {
    color: colors.ink,
    fontSize: 16,
    fontWeight: "900",
  },
  archiveId: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "700",
  },
  archiveMeta: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontVariant: ["tabular-nums"],
    fontWeight: "600",
  },
  archiveAmount: {
    color: colors.ink,
    fontSize: 18,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  detailTitle: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "800",
    marginTop: 6,
  },
  archiveDetails: {
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 4,
  },
  detailRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    minHeight: 34,
  },
  detailRowDivider: {
    borderTopColor: colors.border,
    borderTopWidth: 1,
  },
  detailLabel: {
    color: colors.mutedInk,
    fontSize: 14,
    fontWeight: "700",
  },
  detailValue: {
    color: colors.ink,
    flex: 1,
    fontSize: 15,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    textAlign: "right",
  },
  detailValueStrong: {
    fontWeight: "900",
  },
  status: {
    borderRadius: posRadius.medium,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  statusSuccess: {
    backgroundColor: colors.greenSoft,
    borderColor: colors.greenBorder,
  },
  statusWarning: {
    backgroundColor: colors.redSoft,
    borderColor: colors.redBorder,
  },
  statusText: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: "800",
  },
  // 与收银页「清空当前交易」确认框同一套尺寸。
  modalBackdrop: {
    alignItems: "center",
    backgroundColor: colors.overlay,
    flex: 1,
    justifyContent: "center",
    padding: 28,
  },
  modalDismissArea: {
    ...StyleSheet.absoluteFillObject,
  },
  modalCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    maxWidth: 560,
    padding: 26,
    width: "65%",
  },
  modalTitle: {
    color: colors.ink,
    fontSize: 24,
    fontWeight: "900",
  },
  modalHint: {
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
    marginTop: 10,
  },
  modalActions: {
    flexDirection: "row",
    gap: 12,
    marginTop: 22,
  },
  modalAction: {
    flex: 1,
  },
  unavailable: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    padding: 32,
  },
  unavailableCard: {
    alignItems: "center",
    gap: 12,
    maxWidth: 560,
    padding: 28,
    width: "100%",
  },
  unavailableTitle: {
    color: colors.ink,
    fontSize: 23,
    fontWeight: "900",
    textAlign: "center",
  },
  unavailableBody: {
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
    textAlign: "center",
  },
  unavailableAction: {
    alignSelf: "stretch",
    marginTop: 8,
  },
}));
