import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useEffect, useMemo, useState } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";

import { beginBalloonBookingEditing } from "../balloon-booking-editing";
import { formatPhone } from "../balloon-booking-form";
import {
  groupBalloonBookingsByDay,
  mergeBalloonBookingList,
} from "../balloon-booking-list";
import {
  splitInflationItems,
  type BalloonBookingRuntimeService,
} from "../balloon-booking-runtime";
import {
  dateKeyOf,
  formatClock,
  formatDay,
  monthDayLabel,
  weekdayLabel,
  type BalloonBookingLocale,
} from "../balloon-booking-time";
import type {
  BalloonBooking,
  BalloonBookingRecord,
  BalloonBookingStatus,
} from "../balloon-booking-types";

import {
  BalloonBookingActionDialog,
  type BalloonBookingActionKind,
} from "./balloon-booking-action-dialog";
import { BalloonBookingDetail } from "./balloon-booking-detail";
import { itemSummary } from "./balloon-booking-format";
import { BalloonBookingStatePill } from "./balloon-booking-state-pill";
import {
  useBalloonBookingSnapshot,
  useBalloonBookingText,
  useServerNow,
} from "./use-balloon-booking";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { PosButton } from "@/ui/controls/pos-button";
import {
  PosKeyboardAwareScrollView,
  PosKeyboardAwareTextInput,
} from "@/ui/controls/pos-keyboard-aware-scroll-view";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { PosSegmented } from "@/ui/controls/pos-segmented";
import {
  applyManualKeyboardKey,
  PosManualKeyboardDock,
  PosManualKeyboardToggle,
  usePosManualKeyboard,
} from "@/ui/keyboard/pos-manual-keyboard";
import { PosPageHeader, PosScreenFrame } from "@/ui/shell/pos-screen-frame";
import {
  createPosStyles,
  posColors,
  posRadius,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

const SEARCH_LIMIT = 200;
const MAX_KEYWORD_LENGTH = 40;
/** 打字停下来这么久才去查。 */
const SEARCH_DELAY_MS = 300;

type Loaded = Readonly<{
  /** 对应哪一次查询；换了标签或关键字，旧结果就不再用。 */
  queryKey: string;
  /** null = 没连上服务器。 */
  bookings: readonly BalloonBooking[] | null;
  hasMore: boolean;
}>;

type Row =
  | Readonly<{ kind: "header"; key: string; label: string }>
  | Readonly<{ kind: "booking"; key: string; record: BalloonBookingRecord }>;

/** 全店共用的预定列表：左边选、右边看明细并处理。 */
export function BalloonBookingListScreen({
  initialBookingGuid = null,
  locale,
  onBack,
  onNew,
  service,
}: Readonly<{
  /** 刚登记完、或从付款完成卡片点「查看预定」进来：直接选中这一条。 */
  initialBookingGuid?: string | null;
  locale: BalloonBookingLocale;
  onBack(): void;
  onNew(): void;
  service: BalloonBookingRuntimeService;
}>) {
  usePosThemeVersion();
  const t = useBalloonBookingText(locale);
  const { records, timeZoneId } = useBalloonBookingSnapshot(service);
  const nowMs = useServerNow(service);
  const [status, setStatus] = useState<BalloonBookingStatus>(
    () =>
      records.find(({ booking }) => booking.bookingGuid === initialBookingGuid)
        ?.booking.status ?? "Pending",
  );
  const [keyword, setKeyword] = useState("");
  const [selectedGuid, setSelectedGuid] = useState(initialBookingGuid);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [pendingFromServer, setPendingFromServer] = useState<
    readonly BalloonBooking[] | null
  >(null);
  const [attempt, setAttempt] = useState(0);
  const [action, setAction] = useState<Readonly<{
    booking: BalloonBooking;
    kind: BalloonBookingActionKind;
  }> | null>(null);
  // 安卓平板插着扫码枪时系统不弹软键盘：搜索框配一个 App 内键盘。
  const manualKeyboard = usePosManualKeyboard();

  const query = keyword.trim();
  const queryKey = `${status}:${query}`;
  // 本机或别的收银机动过预定，就重新查一次。
  const recordsKey = records
    .map(({ booking, sync }) => `${booking.bookingGuid}:${booking.revision}:${sync}`)
    .join("|");

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(
      () => {
        service
          .search({
            limit: SEARCH_LIMIT,
            status,
            ...(query ? { keyword: query } : {}),
          })
          .then(
            ({ bookings, hasMore }) => {
              if (cancelled) return;
              setLoaded({ bookings, hasMore, queryKey });
              if (status === "Pending" && !query) setPendingFromServer(bookings);
            },
            (error: unknown) => {
              reportSwallowedError({ area: "balloon-booking", action: "search", error });
              if (!cancelled) setLoaded({ bookings: null, hasMore: false, queryKey });
            },
          );
      },
      query ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [attempt, query, queryKey, recordsKey, service, status]);

  // 开着「改时间 / 取消」面板时来了提醒只出提示条，不把面板盖住。
  const editing = action !== null;
  useEffect(
    () => (editing ? beginBalloonBookingEditing() : undefined),
    [editing],
  );

  const current = loaded?.queryKey === queryKey ? loaded : null;
  const offline = current !== null && current.bookings === null;
  // 查询还没回来时先显示本机存着的，不让人对着空白等。
  const shown = useMemo(
    () =>
      mergeBalloonBookingList(current?.bookings ?? null, records, {
        keyword: query,
        status,
      }),
    [current, query, records, status],
  );
  const pendingCount = useMemo(
    () =>
      mergeBalloonBookingList(pendingFromServer, records, {
        keyword: "",
        status: "Pending",
      }).length,
    [pendingFromServer, records],
  );
  const selected =
    shown.find(({ booking }) => booking.bookingGuid === selectedGuid) ??
    shown[0] ??
    null;

  const rows = useMemo<readonly Row[]>(() => {
    const toRow = (record: BalloonBookingRecord): Row => ({
      key: record.booking.bookingGuid,
      kind: "booking",
      record,
    });
    if (status !== "Pending") return shown.map(toRow);
    return groupBalloonBookingsByDay(shown, nowMs, timeZoneId).flatMap(
      ({ group, records: items }): readonly Row[] => {
        const today = dateKeyOf(nowMs, timeZoneId);
        const count = items.length;
        const label =
          group === "today"
            ? t("list.today", {
                count,
                date: `${monthDayLabel(today, locale)} ${weekdayLabel(today, locale)}`,
              })
            : t(group === "earlier" ? "list.overdueGroup" : "list.later", { count });
        return [{ key: group, kind: "header", label }, ...items.map(toRow)];
      },
    );
  }, [locale, nowMs, shown, status, t, timeZoneId]);

  const actionBooking = action
    ? (records.find(
        ({ booking }) => booking.bookingGuid === action.booking.bookingGuid,
      )?.booking ?? action.booking)
    : null;

  return (
    <View style={styles.root}>
      <PosScreenFrame
        active="none"
        footer={
          manualKeyboard.visible ? (
            <PosManualKeyboardDock
              locale={locale}
              onClose={manualKeyboard.close}
              onEditKey={(key) =>
                setKeyword((value) =>
                  applyManualKeyboardKey(value, key).slice(0, MAX_KEYWORD_LENGTH),
                )
              }
              onSubmit={manualKeyboard.close}
              testID="balloon-list-keyboard"
            />
          ) : null
        }
        header={
          <PosPageHeader
            actions={
              <PosButton
                icon="plus"
                label={t("list.new")}
                onPress={onNew}
                size="medium"
                sound="navigate"
                testID="balloon-list-new"
                tone="primary"
              />
            }
            backLabel={t("back")}
            backTestID="balloon-list-back"
            onBack={onBack}
            subtitle={t("list.subtitle")}
            title={t("title")}
          />
        }
        testID="balloon-list-screen"
      >
        <View style={styles.content}>
          <PosKeyboardAwareScrollView
            contentContainerStyle={styles.filters}
            style={styles.filtersScroll}
          >
            <PosSegmented<BalloonBookingStatus>
              hugContent
              onChange={setStatus}
              options={[
                {
                  badge: pendingCount,
                  label: t("list.pending"),
                  testID: "balloon-list-tab-Pending",
                  value: "Pending",
                },
                {
                  label: t("list.completed"),
                  testID: "balloon-list-tab-Completed",
                  value: "Completed",
                },
                {
                  label: t("list.cancelled"),
                  testID: "balloon-list-tab-Cancelled",
                  value: "Cancelled",
                },
              ]}
              value={status}
            />
            <View style={styles.search}>
              <MaterialCommunityIcons
                accessible={false}
                color={posColors.placeholder}
                name="magnify"
                size={24}
              />
              <PosKeyboardAwareTextInput
                accessibilityLabel={t("list.search")}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={MAX_KEYWORD_LENGTH}
                onChangeText={setKeyword}
                placeholder={t("list.search")}
                placeholderTextColor={posColors.placeholder}
                selectionColor={posColors.accent}
                showSoftInputOnFocus={!manualKeyboard.visible}
                style={styles.searchInput}
                testID="balloon-list-search"
                value={keyword}
              />
              {keyword ? (
                <PosPressable
                  accessibilityLabel={t("list.searchClear")}
                  accessibilityRole="button"
                  onPress={() => setKeyword("")}
                  sound="tap"
                  style={styles.searchClear}
                  testID="balloon-list-search-clear"
                >
                  <MaterialCommunityIcons
                    accessible={false}
                    color={posColors.mutedInk}
                    name="close-circle"
                    size={22}
                  />
                </PosPressable>
              ) : null}
              {manualKeyboard.supported ? (
                <PosManualKeyboardToggle
                  active={manualKeyboard.visible}
                  locale={locale}
                  onPress={manualKeyboard.toggle}
                  testID="balloon-list-search-keyboard"
                />
              ) : null}
            </View>
          </PosKeyboardAwareScrollView>
          {offline ? (
            <View style={styles.offline} testID="balloon-list-offline">
              <Text style={styles.offlineText}>{t("list.offline")}</Text>
              <PosButton
                label={t("list.retry")}
                onPress={() => setAttempt((value) => value + 1)}
                size="small"
                testID="balloon-list-retry"
              />
            </View>
          ) : null}
          <View style={styles.panes}>
            <View style={[styles.pane, styles.listPane]}>
              <FlatList
                data={rows}
                extraData={selected}
                keyboardShouldPersistTaps="handled"
                keyExtractor={(row) => row.key}
                ListEmptyComponent={
                  <Text style={styles.empty} testID="balloon-list-empty">
                    {current === null
                      ? t("list.loading")
                      : t(query ? "list.empty.search" : `list.empty.${status}`)}
                  </Text>
                }
                ListFooterComponent={
                  current?.hasMore ? (
                    <Text style={styles.empty}>
                      {t("list.more", { count: shown.length })}
                    </Text>
                  ) : null
                }
                renderItem={({ item }) =>
                  item.kind === "header" ? (
                    <Text style={styles.group}>{item.label}</Text>
                  ) : (
                    <BookingRow
                      locale={locale}
                      nowMs={nowMs}
                      onPress={() => setSelectedGuid(item.key)}
                      record={item.record}
                      selected={item.record === selected}
                      service={service}
                      t={t}
                    />
                  )
                }
                testID="balloon-list"
              />
            </View>
            <View style={[styles.pane, styles.detailPane]}>
              {selected ? (
                <BalloonBookingDetail
                  // 换一条就重新挂载：打印结果和「正在保存」不带过去。
                  key={selected.booking.bookingGuid}
                  locale={locale}
                  nowMs={nowMs}
                  onAction={(kind) => setAction({ booking: selected.booking, kind })}
                  record={selected}
                  service={service}
                  t={t}
                />
              ) : (
                <Text style={styles.empty}>{t("list.pick")}</Text>
              )}
            </View>
          </View>
        </View>
      </PosScreenFrame>
      {action && actionBooking ? (
        <View style={styles.dialog}>
          <BalloonBookingActionDialog
            booking={actionBooking}
            // 进得来这一页就一定有收银员登录。
            cashierSignedIn
            kind={action.kind}
            locale={locale}
            nowMs={nowMs}
            onChangeKind={(kind) => setAction({ booking: actionBooking, kind })}
            onClose={() => setAction(null)}
            service={service}
          />
        </View>
      ) : null}
    </View>
  );
}

function BookingRow({
  locale,
  nowMs,
  onPress,
  record,
  selected,
  service,
  t,
}: Readonly<{
  locale: BalloonBookingLocale;
  nowMs: number;
  onPress(): void;
  record: BalloonBookingRecord;
  selected: boolean;
  service: BalloonBookingRuntimeService;
  t: ReturnType<typeof useBalloonBookingText>;
}>) {
  const { booking } = record;
  const zone = booking.timeZoneId;
  const today =
    dateKeyOf(booking.pickupAtMs, zone) === dateKeyOf(nowMs, zone);
  const { inflation } = splitInflationItems(booking.items, (productCode) =>
    service.isInflationItem(productCode),
  );
  const name = booking.customerName || t("detail.purged");
  return (
    <PosPressable
      accessibilityLabel={`${formatClock(booking.pickupAtMs, zone)}, ${name}`}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      sound="tap"
      style={({ pressed }) => [
        styles.row,
        selected && styles.rowSelected,
        pressed && !selected && styles.rowPressed,
      ]}
      testID={`balloon-list-row-${booking.orderNo}`}
    >
      <View style={styles.when}>
        <Text style={styles.clock}>{formatClock(booking.pickupAtMs, zone)}</Text>
        {today ? null : (
          <Text style={styles.day}>
            {formatDay(booking.pickupAtMs, nowMs, zone, locale)}
          </Text>
        )}
        <BalloonBookingStatePill locale={locale} nowMs={nowMs} record={record} t={t} />
      </View>
      <View style={styles.who}>
        <Text numberOfLines={1} style={styles.name}>
          {name}
        </Text>
        <Text numberOfLines={1} style={styles.items}>
          {[
            booking.customerPhone ? formatPhone(booking.customerPhone) : null,
            itemSummary(inflation, locale),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>
      <MaterialCommunityIcons
        accessible={false}
        color={posColors.ink}
        name="chevron-right"
        size={26}
      />
    </PosPressable>
  );
}

const styles = createPosStyles((colors) => ({
  root: { flex: 1 },
  dialog: { ...StyleSheet.absoluteFillObject },
  content: { flex: 1, gap: 12, padding: 14 },
  filtersScroll: { flexGrow: 0, flexShrink: 0 },
  filters: { alignItems: "center", flexDirection: "row", gap: 12 },
  search: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    flex: 1,
    flexDirection: "row",
    gap: 10,
    minHeight: posTouch.medium,
    minWidth: 0,
    paddingHorizontal: 14,
  },
  searchInput: {
    color: colors.ink,
    flex: 1,
    fontSize: 17,
    fontWeight: "600",
    minHeight: posTouch.small,
    minWidth: 0,
  },
  searchClear: {
    alignItems: "center",
    height: posTouch.min,
    justifyContent: "center",
    width: posTouch.min,
  },
  offline: {
    alignItems: "center",
    backgroundColor: colors.yellowSoft,
    borderColor: colors.yellowBorder,
    borderRadius: posRadius.large,
    borderWidth: 1,
    flexDirection: "row",
    gap: 14,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  offlineText: { color: colors.yellowInk, flex: 1, fontSize: 16, fontWeight: "700" },
  panes: { flex: 1, flexDirection: "row", gap: 14, minHeight: 0 },
  pane: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    minWidth: 0,
    overflow: "hidden",
  },
  listPane: { flex: 1.35 },
  detailPane: { flex: 1 },
  empty: { color: colors.mutedInk, fontSize: 16, fontWeight: "600", padding: 20 },
  group: {
    backgroundColor: colors.surfaceAlt,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "800",
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  row: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    borderLeftColor: colors.surface,
    borderLeftWidth: 5,
    flexDirection: "row",
    gap: 14,
    minHeight: 78,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  rowSelected: { backgroundColor: colors.accentSoft, borderLeftColor: colors.accent },
  rowPressed: { backgroundColor: colors.surfaceAlt },
  when: { alignItems: "flex-start", gap: 3, width: 140 },
  clock: {
    color: colors.ink,
    fontSize: 21,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  day: { color: colors.mutedInk, fontSize: 14, fontWeight: "700" },
  who: { flex: 1, gap: 3, minWidth: 0 },
  name: { color: colors.ink, fontSize: 18, fontWeight: "800" },
  items: { color: colors.mutedInk, fontSize: 15, fontWeight: "600" },
}));
