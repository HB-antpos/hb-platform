import { MaterialCommunityIcons } from "@expo/vector-icons";
import { ScrollView, Text, View } from "react-native";

import { dailyCloseText, type DailyCloseLocale } from "./daily-close-copy";
import {
  businessDateTitle,
  closeCode,
  denominationLabel,
  money,
  savedTimeText,
  signedMoney,
  varianceLabel,
} from "./daily-close-format";
import {
  installmentNetCents,
  type DailyCloseChange,
  type DailyCloseChangeRow,
} from "./daily-close-history";
import { TenderTable } from "./daily-close-tender-table";

import type { DailyCloseArchive } from "@/core/contracts";
import { PosButton } from "@/ui/controls/pos-button";
import { PosPill } from "@/ui/controls/pos-pill";
import { PosSegmented } from "@/ui/controls/pos-segmented";
import {
  createPosStyles,
  posColors,
  posRadius,
  usePosThemeVersion,
} from "@/ui/theme";

/** 5 澳元及以上是纸币，以下是硬币（与归档小计口径一致）。 */
const NOTE_MIN_CENTS = 500;

type DailyCloseResultProps = Readonly<{
  archive: DailyCloseArchive;
  /** 这一天的全部归档，新的在前。 */
  archives: readonly DailyCloseArchive[];
  busy: boolean;
  canReprint: boolean;
  canSave: boolean;
  /** 实时汇总与最后一份归档的比较。 */
  change: DailyCloseChange;
  isToday: boolean;
  locale: DailyCloseLocale;
  onRecount(): void;
  onReprint(): void;
  onSelectArchive(closeId: string): void;
}>;

/**
 * 已日结的主区：打开已经日结过的日期时显示结果，而不是又一张空白点钞表。
 * 看的是最后一份、且之后又有交易时，换成「变化对比」，主操作改为重新点钞。
 */
export function DailyCloseResult(props: DailyCloseResultProps) {
  usePosThemeVersion();
  const { archive, archives, busy, canReprint, canSave, change, isToday, locale } =
    props;
  const isLatest = archives[0]?.closeId === archive.closeId;
  const changed = isLatest && change.kind !== "unchanged";
  const time = savedTimeText(archive, locale);
  const versions =
    archives.length > 1 ? (
      <VersionSwitch
        archives={archives}
        disabled={busy}
        locale={locale}
        onSelect={props.onSelectArchive}
        value={archive.closeId}
      />
    ) : null;

  const recount = canSave ? (
    <PosButton
      disabled={busy}
      icon="cash-multiple"
      key="recount"
      label={dailyCloseText(
        locale,
        isToday || changed ? "action.recount" : "action.recountDay",
      )}
      onPress={props.onRecount}
      size="large"
      testID="daily-close-recount"
      tone={changed ? "primary" : "secondary"}
    />
  ) : null;
  const reprint = canReprint ? (
    <PosButton
      disabled={busy}
      icon="printer-outline"
      key="reprint"
      label={
        busy
          ? dailyCloseText(locale, "action.working")
          : changed
            ? dailyCloseText(locale, "action.reprintAt", { time })
            : dailyCloseText(locale, "action.reprintThis")
      }
      onPress={props.onReprint}
      size="large"
      testID="daily-close-reprint"
      tone={changed ? "secondary" : "primary"}
    />
  ) : null;

  return (
    <View style={styles.main} testID="daily-close-result">
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        style={styles.scroll}
        testID="daily-close-result-scroll"
      >
        {changed ? (
          <>
            <ChangedBanner
              canSave={canSave}
              change={change}
              locale={locale}
              time={time}
            />
            <ChangeTable change={change} locale={locale} time={time} />
            <View style={[styles.card, styles.lastClose]}>
              <View style={styles.lastCloseHeader}>
                <Text style={styles.cardTitle}>
                  {dailyCloseText(locale, "result.lastClose")}
                </Text>
                <Text numberOfLines={1} style={styles.lastCloseMeta}>
                  {dailyCloseText(locale, "result.lastCloseMeta", {
                    cashier: archive.savedCashierName,
                    code: closeCode(archive.closeId),
                    time,
                  })}
                </Text>
                {versions}
              </View>
              <Reconciliation archive={archive} embedded locale={locale} />
            </View>
          </>
        ) : (
          <>
            <ClosedBanner
              archive={archive}
              isToday={isToday}
              locale={locale}
              time={time}
              trailing={
                versions ??
                (isToday ? (
                  <PosPill
                    label={dailyCloseText(locale, "result.noNewSales")}
                    style={styles.unchangedPill}
                    testID="daily-close-no-new-sales"
                    tone="good"
                  />
                ) : null)
              }
            />
            <Reconciliation archive={archive} locale={locale} />
            <View style={styles.columns}>
              <Takings archive={archive} locale={locale} />
              <CountedCash archive={archive} locale={locale} />
            </View>
          </>
        )}
      </ScrollView>

      {recount || reprint ? (
        <View style={styles.actions}>
          <Text numberOfLines={2} style={styles.hint}>
            {changed
              ? canSave
                ? dailyCloseText(locale, "hint.changed", { time })
                : ""
              : dailyCloseText(
                  locale,
                  !isLatest
                    ? "hint.notLatest"
                    : isToday && canSave
                      ? "hint.today"
                      : "hint.past",
                )}
          </Text>
          {/* 主操作固定在最右边，离右手最近。 */}
          {changed ? [reprint, recount] : [recount, reprint]}
        </View>
      ) : null}
    </View>
  );
}

function ClosedBanner({
  archive,
  isToday,
  locale,
  time,
  trailing,
}: Readonly<{
  archive: DailyCloseArchive;
  isToday: boolean;
  locale: DailyCloseLocale;
  time: string;
  trailing: React.ReactNode;
}>) {
  usePosThemeVersion();
  const date = businessDateTitle(archive.businessDate, locale);
  const meta = {
    cashier: archive.savedCashierName,
    code: closeCode(archive.closeId),
    date,
    time,
  };
  return (
    <View
      style={[styles.banner, isToday && styles.bannerGood]}
      testID="daily-close-closed-banner"
    >
      <MaterialCommunityIcons
        accessible={false}
        color={posColors.green}
        name="check-circle"
        size={44}
      />
      <View style={styles.bannerCopy}>
        <Text
          accessibilityRole="header"
          adjustsFontSizeToFit
          numberOfLines={1}
          style={styles.bannerTitle}
        >
          {isToday
            ? dailyCloseText(locale, "result.todayClosed")
            : dailyCloseText(locale, "result.dayClosed", { date })}
        </Text>
        <Text numberOfLines={2} style={styles.bannerText}>
          {dailyCloseText(
            locale,
            isToday ? "result.metaToday" : "result.meta",
            meta,
          )}
        </Text>
      </View>
      {trailing}
    </View>
  );
}

function ChangedBanner({
  canSave,
  change,
  locale,
  time,
}: Readonly<{
  canSave: boolean;
  change: DailyCloseChange;
  locale: DailyCloseLocale;
  time: string;
}>) {
  usePosThemeVersion();
  return (
    <View
      style={[styles.banner, styles.bannerWarning]}
      testID="daily-close-changed-banner"
    >
      <MaterialCommunityIcons
        accessible={false}
        color={posColors.yellow}
        name="alert-circle"
        size={44}
      />
      <View style={styles.bannerCopy}>
        <Text
          accessibilityRole="header"
          adjustsFontSizeToFit
          numberOfLines={1}
          style={styles.bannerTitle}
        >
          {dailyCloseText(
            locale,
            change.kind === "cash-movement"
              ? "change.titleMovement"
              : "change.titleSales",
          )}
        </Text>
        <Text style={styles.bannerText}>
          {changeSentence(change, { canSave, locale, time })}
        </Text>
      </View>
    </View>
  );
}

function changeSentence(
  change: DailyCloseChange,
  options: { canSave: boolean; locale: DailyCloseLocale; time: string },
): string {
  const { canSave, locale, time } = options;
  const what =
    change.kind === "cash-movement"
      ? dailyCloseText(locale, "change.movement", { time })
      : change.orderDelta === 1
        ? dailyCloseText(locale, "change.oneOrder", { time })
        : change.orderDelta > 1
          ? dailyCloseText(locale, "change.orders", {
              count: change.orderDelta,
              time,
            })
          : dailyCloseText(locale, "change.takings", { time });
  const next = dailyCloseText(
    locale,
    canSave ? "change.recount" : "change.notIncluded",
  );
  const delta = change.expectedCashDeltaCents;
  if (delta === null) {
    return dailyCloseText(locale, "change.bodyWithoutCash", { next, what });
  }
  const cash =
    delta === 0
      ? dailyCloseText(locale, "change.cashSame")
      : dailyCloseText(locale, delta > 0 ? "change.cashUp" : "change.cashDown", {
          amount: money(Math.abs(delta)),
        });
  return dailyCloseText(locale, "change.body", { cash, next, what });
}

function ChangeTable({
  change,
  locale,
  time,
}: Readonly<{
  change: DailyCloseChange;
  locale: DailyCloseLocale;
  time: string;
}>) {
  usePosThemeVersion();
  return (
    <View style={styles.card} testID="daily-close-change-table">
      <Text style={styles.cardTitle}>
        {dailyCloseText(locale, "change.table")}
      </Text>
      <View style={styles.changeHeader}>
        <View style={styles.changeLabel} />
        {[
          dailyCloseText(locale, "change.before", { time }),
          dailyCloseText(locale, "change.now"),
          dailyCloseText(locale, "change.delta"),
        ].map((label) => (
          <Text key={label} numberOfLines={1} style={styles.changeHeadText}>
            {label}
          </Text>
        ))}
      </View>
      {change.rows.map((row) => (
        <ChangeRow key={row.key} locale={locale} row={row} />
      ))}
    </View>
  );
}

function ChangeRow({
  locale,
  row,
}: Readonly<{ locale: DailyCloseLocale; row: DailyCloseChangeRow }>) {
  usePosThemeVersion();
  const total = row.key === "expectedCash";
  const delta = row.after - row.before;
  const format = row.unit === "money" ? money : String;
  const formatDelta = (value: number) =>
    row.unit === "money"
      ? signedMoney(value)
      : value > 0
        ? `+${value}`
        : String(value);
  return (
    <View
      style={[styles.changeRow, total && styles.changeRowTotal]}
      testID={`daily-close-change-${row.key}`}
    >
      <Text
        numberOfLines={1}
        style={[
          styles.changeText,
          styles.changeLabel,
          total && styles.changeTextTotal,
        ]}
      >
        {dailyCloseText(locale, `change.row.${row.key}`)}
      </Text>
      {[format(row.before), format(row.after)].map((value, index) => (
        <Text
          adjustsFontSizeToFit
          key={index === 0 ? "before" : "after"}
          numberOfLines={1}
          style={[
            styles.changeText,
            styles.changeValue,
            total && styles.changeTextTotal,
          ]}
        >
          {value}
        </Text>
      ))}
      <Text
        adjustsFontSizeToFit
        numberOfLines={1}
        style={[
          styles.changeText,
          styles.changeValue,
          styles.changeDelta,
          total && styles.changeTextTotal,
          delta === 0 && styles.changeNone,
        ]}
      >
        {delta === 0 ? "—" : formatDelta(delta)}
      </Text>
    </View>
  );
}

/** 应有 / 实点 / 长短款：与 #1820 现金单上的三行同一口径、同一叫法。 */
function Reconciliation({
  archive,
  embedded = false,
  locale,
}: Readonly<{
  archive: DailyCloseArchive;
  /** 已经在卡片里时不再套一层边框。 */
  embedded?: boolean;
  locale: DailyCloseLocale;
}>) {
  usePosThemeVersion();
  const cells = [
    {
      id: "expected",
      label: dailyCloseText(locale, "metric.expectedCash"),
      tone: null,
      value: money(archive.expectedCashCents),
    },
    {
      id: "counted",
      label: dailyCloseText(locale, "count.countedCash"),
      tone: null,
      value: money(archive.countedCashCents),
    },
    {
      id: "variance",
      label: varianceLabel(locale, archive.varianceCents),
      tone:
        archive.varianceCents === 0 ? styles.toneBalanced : styles.toneDifferent,
      value: signedMoney(archive.varianceCents),
    },
  ] as const;
  return (
    <View
      style={[
        styles.reconciliation,
        embedded ? styles.reconciliationEmbedded : styles.reconciliationCard,
      ]}
    >
      {cells.map((cell, index) => (
        <View
          key={cell.id}
          style={[
            styles.reconciliationCell,
            index > 0 && styles.reconciliationDivider,
            embedded && index === 0 && styles.reconciliationFirstEmbedded,
          ]}
          testID={`daily-close-result-${cell.id}`}
        >
          <Text numberOfLines={1} style={styles.reconciliationLabel}>
            {cell.label}
          </Text>
          <Text
            adjustsFontSizeToFit
            numberOfLines={1}
            style={[styles.reconciliationValue, cell.tone]}
          >
            {cell.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

function Takings({
  archive,
  locale,
}: Readonly<{ archive: DailyCloseArchive; locale: DailyCloseLocale }>) {
  usePosThemeVersion();
  return (
    <View style={[styles.card, styles.column]}>
      <Text style={styles.cardTitle}>
        {dailyCloseText(locale, "result.takings")}
      </Text>
      <TenderTable
        compact={false}
        firstColumnLabel={dailyCloseText(locale, "tender.method")}
        locale={locale}
        rowTestIDPrefix="daily-close-archive-tender"
        tenders={archive.tenders}
      />
      <FactRow
        label={dailyCloseText(locale, "result.ordersReturns")}
        value={`${archive.orderCount} · ${archive.returnQuantity}`}
      />
      {archive.installmentPaymentCount > 0 ? (
        <FactRow
          label={dailyCloseText(locale, "installment.title", {
            count: archive.installmentPaymentCount,
          })}
          testID="daily-close-archive-installments"
          value={money(installmentNetCents(archive))}
        />
      ) : null}
      <FactRow
        label={dailyCloseText(locale, "metric.cashRounding")}
        value={signedMoney(archive.cashRoundingCents)}
      />
      {/* 存入 / 取出只在有发生额时显示：应有现金已含它们，要对得上账。 */}
      {archive.cashInCents !== 0 ? (
        <FactRow
          label={dailyCloseText(locale, "metric.cashIn")}
          testID="daily-close-archive-cash-in"
          value={`+${money(archive.cashInCents)}`}
        />
      ) : null}
      {archive.cashOutCents !== 0 ? (
        <FactRow
          label={dailyCloseText(locale, "metric.cashOut")}
          testID="daily-close-archive-cash-out"
          value={`−${money(archive.cashOutCents)}`}
        />
      ) : null}
    </View>
  );
}

function FactRow({
  label,
  testID,
  value,
}: Readonly<{ label: string; testID?: string; value: string }>) {
  usePosThemeVersion();
  return (
    <View style={styles.factRow} testID={testID}>
      <Text numberOfLines={1} style={styles.factLabel}>
        {label}
      </Text>
      <Text numberOfLines={1} style={styles.factValue}>
        {value}
      </Text>
    </View>
  );
}

function CountedCash({
  archive,
  locale,
}: Readonly<{ archive: DailyCloseArchive; locale: DailyCloseLocale }>) {
  usePosThemeVersion();
  const groups = [
    {
      counts: archive.denominations.filter(
        (count) => count.denominationCents >= NOTE_MIN_CENTS,
      ),
      id: "notes",
      label: dailyCloseText(locale, "count.notesGroup"),
      subtotalCents: archive.notesSubtotalCents,
    },
    {
      counts: archive.denominations.filter(
        (count) => count.denominationCents < NOTE_MIN_CENTS,
      ),
      id: "coins",
      label: dailyCloseText(locale, "count.coinsGroup"),
      subtotalCents: archive.coinsSubtotalCents,
    },
  ] as const;
  return (
    <View style={[styles.card, styles.column]}>
      <Text style={styles.cardTitle}>
        {dailyCloseText(locale, "result.cashCount")}
      </Text>
      <View style={styles.countGroups}>
        {groups.map((group) => (
          <View key={group.id} style={styles.countGroup}>
            <View style={styles.countHeader}>
              <Text style={styles.countHeadText}>{group.label}</Text>
              <Text style={[styles.countHeadText, styles.countHeadAmount]}>
                {money(group.subtotalCents)}
              </Text>
            </View>
            {group.counts.map((count) => {
              const empty = count.quantity === 0 && styles.countEmpty;
              return (
                <View
                  key={count.denominationCents}
                  style={styles.countRow}
                  testID={`daily-close-archive-count-${count.denominationCents}`}
                >
                  <Text style={[styles.countDenomination, empty]}>
                    {denominationLabel(count.denominationCents)}
                  </Text>
                  <Text numberOfLines={1} style={[styles.countQuantity, empty]}>
                    × {count.quantity}
                  </Text>
                  <Text
                    adjustsFontSizeToFit
                    numberOfLines={1}
                    style={[styles.countAmount, empty]}
                  >
                    {money(count.subtotalCents)}
                  </Text>
                </View>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

/** 同一天多份日结的切换；份数多时横向滑动，不把标题挤没。 */
function VersionSwitch({
  archives,
  disabled,
  locale,
  onSelect,
  value,
}: Readonly<{
  archives: readonly DailyCloseArchive[];
  disabled: boolean;
  locale: DailyCloseLocale;
  onSelect(closeId: string): void;
  value: string;
}>) {
  usePosThemeVersion();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={archives.length > 2}
      style={styles.versions}
    >
      <PosSegmented
        accessibilityLabel={dailyCloseText(locale, "result.versions")}
        disabled={disabled}
        hugContent
        onChange={onSelect}
        options={archives.map((archive, index) => ({
          label: dailyCloseText(
            locale,
            index === 0 ? "result.versionLatest" : "result.version",
            {
              number: archives.length - index,
              time: savedTimeText(archive, locale),
            },
          ),
          testID: `daily-close-history-${archive.closeId}`,
          value: archive.closeId,
        }))}
        size="small"
        value={value}
      />
    </ScrollView>
  );
}

const styles = createPosStyles((colors) => ({
  actions: {
    alignItems: "center",
    backgroundColor: colors.accentSoft,
    borderRadius: posRadius.large,
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  banner: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    flexDirection: "row",
    gap: 16,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  bannerCopy: {
    flex: 1,
    gap: 2,
    minWidth: 0,
  },
  bannerGood: {
    backgroundColor: colors.greenSoft,
    borderColor: colors.greenBorder,
  },
  bannerText: {
    color: colors.mutedInk,
    fontSize: 15,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    lineHeight: 21,
  },
  bannerTitle: {
    color: colors.ink,
    fontSize: 26,
    fontWeight: "900",
  },
  bannerWarning: {
    backgroundColor: colors.yellowSoft,
    borderColor: colors.yellowBorder,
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
  changeDelta: {
    fontWeight: "900",
  },
  changeHeadText: {
    color: colors.mutedInk,
    flex: 1,
    fontSize: 12.5,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
    textAlign: "right",
  },
  changeHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    minHeight: 26,
    paddingHorizontal: 8,
  },
  changeLabel: {
    flex: 1.4,
    minWidth: 0,
  },
  changeNone: {
    color: colors.mutedInk,
  },
  changeRow: {
    alignItems: "center",
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 8,
    minHeight: 33,
    paddingHorizontal: 8,
  },
  changeRowTotal: {
    backgroundColor: colors.surfaceAlt,
    minHeight: 38,
  },
  changeText: {
    color: colors.ink,
    fontSize: 15.5,
    fontWeight: "700",
  },
  changeTextTotal: {
    fontSize: 17,
    fontWeight: "900",
  },
  changeValue: {
    flex: 1,
    fontVariant: ["tabular-nums"],
    textAlign: "right",
  },
  column: {
    flex: 1,
    minWidth: 0,
  },
  columns: {
    flexDirection: "row",
    // 内容不满一屏时两张卡撑到操作栏上沿。
    flexGrow: 1,
    gap: 12,
  },
  countAmount: {
    color: colors.ink,
    flex: 1,
    fontSize: 15,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    textAlign: "right",
  },
  countDenomination: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: "900",
    width: 46,
  },
  countEmpty: {
    color: colors.disabledInk,
  },
  countGroup: {
    flex: 1,
    minWidth: 0,
  },
  countGroups: {
    flexDirection: "row",
    gap: 20,
  },
  countHeadAmount: {
    color: colors.ink,
    fontVariant: ["tabular-nums"],
  },
  countHeadText: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "800",
  },
  countHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 24,
  },
  countQuantity: {
    color: colors.mutedInk,
    fontSize: 14.5,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
  countRow: {
    alignItems: "center",
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 32,
  },
  factLabel: {
    color: colors.mutedInk,
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "700",
  },
  factRow: {
    alignItems: "center",
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    minHeight: 32,
  },
  factValue: {
    color: colors.ink,
    fontSize: 15,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  hint: {
    color: colors.mutedInk,
    flex: 1,
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 20,
    paddingLeft: 6,
  },
  lastClose: {
    gap: 8,
  },
  lastCloseHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
  },
  lastCloseMeta: {
    color: colors.mutedInk,
    flex: 1,
    fontSize: 14,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
  main: {
    flex: 1,
    gap: 12,
    minHeight: 0,
    minWidth: 0,
  },
  reconciliation: {
    flexDirection: "row",
  },
  reconciliationCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
  },
  reconciliationCell: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  reconciliationDivider: {
    borderLeftColor: colors.border,
    borderLeftWidth: 1,
  },
  reconciliationEmbedded: {
    borderTopColor: colors.border,
    borderTopWidth: 1,
  },
  reconciliationFirstEmbedded: {
    paddingLeft: 0,
  },
  reconciliationLabel: {
    color: colors.mutedInk,
    fontSize: 14,
    fontWeight: "800",
  },
  reconciliationValue: {
    color: colors.ink,
    fontSize: 36,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    lineHeight: 42,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    gap: 12,
  },
  toneBalanced: {
    color: colors.green,
  },
  toneDifferent: {
    color: colors.red,
  },
  unchangedPill: {
    alignSelf: "center",
    backgroundColor: colors.surface,
    borderRadius: 17,
    minHeight: 34,
    paddingHorizontal: 14,
  },
  versions: {
    flexGrow: 0,
    flexShrink: 1,
    maxWidth: 400,
  },
}));
