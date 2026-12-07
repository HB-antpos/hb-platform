import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Text } from "react-native-paper";
import { MonthDatePicker } from "@/components/attendance/MonthDatePicker";
import { FilterChipRow, InfoCard, KvRow, NoticeBox, PeopleTag, type PeopleTone } from "@/modules/people";
import { detailStyles } from "@/modules/people/detail/detail-ui";
import { PeopleSheet } from "@/modules/people/detail/people-sheet";
import { SwitchRow } from "@/modules/people/form/form-ui";
import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import { resolveLocaleTag } from "@/shared/i18n/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { useChangeStoreUserTemporaryAccess, useStoreUserTemporaryAccess, type TemporaryAccessChange } from "./hooks";
import {
  TEMPORARY_ACCESS_LABEL_KEYS,
  canChangeExpiry,
  defaultExpiryDate,
  formatExpiryDate,
  resolveGrantRowMode,
  summarizeGrants,
  temporaryAccessErrorKey,
} from "./logic";
import type {
  StoreUserTemporaryAccess,
  StoreUserTemporaryAccessFeature,
  TemporaryAccessFeatureKey,
  TemporaryAccessStatus,
} from "./types";

export interface TemporaryAccessStoreOption {
  storeCode: string;
  storeName: string;
}

const STATUS_TONES: Record<TemporaryAccessStatus, PeopleTone> = {
  active: "green",
  waitingClockIn: "amber",
  clockedOut: "gray",
  storeClosed: "gray",
};

/**
 * 人员详情「分店与权限」里的一行，点开授权弹层。店长版只传当前分店；
 * 管理员版传员工的全部关联分店，有多家时在弹层里选，行上不显示某一家的数量以免误会。
 */
export function TemporaryAccessEntry({
  userGuid,
  staffName,
  stores,
  initialStoreCode,
}: {
  userGuid: string;
  staffName: string;
  stores: readonly TemporaryAccessStoreOption[];
  initialStoreCode?: string;
}) {
  const { t } = useAppTranslation("temporaryAccess");
  const [open, setOpen] = useState(false);
  const singleStoreCode = stores.length === 1 ? stores[0].storeCode : undefined;
  const summaryQuery = useStoreUserTemporaryAccess(userGuid, singleStoreCode, Boolean(singleStoreCode));
  const summary = summaryQuery.data ? summarizeGrants(summaryQuery.data) : null;

  if (stores.length === 0) return null;

  const value = summary
    ? summary.active > 0
      ? t("manage.rowActive", { count: summary.active })
      : summary.granted > 0
        ? t("manage.rowGranted", { count: summary.granted })
        : t("manage.rowNone")
    : t("manage.rowOpen");

  return (
    <>
      <KvRow
        label={t("manage.row")}
        value={<Text style={summary ? detailStyles.rowValueText : detailStyles.rowMuted} numberOfLines={1}>{value}</Text>}
        onPress={() => setOpen(true)}
      />
      {open ? (
        <TemporaryAccessSheet
          userGuid={userGuid}
          staffName={staffName}
          stores={stores}
          initialStoreCode={initialStoreCode}
          onDismiss={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function TemporaryAccessSheet({
  userGuid,
  staffName,
  stores,
  initialStoreCode,
  onDismiss,
}: {
  userGuid: string;
  staffName: string;
  stores: readonly TemporaryAccessStoreOption[];
  initialStoreCode?: string;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation(["temporaryAccess", "common"]);
  const [storeCode, setStoreCode] = useState(
    () => (stores.find((store) => store.storeCode === initialStoreCode) ?? stores[0]).storeCode,
  );
  const store = stores.find((item) => item.storeCode === storeCode) ?? stores[0];

  return (
    <PeopleSheet
      title={t("manage.title")}
      subtitle={t("manage.subtitle", { name: staffName, store: store.storeName })}
      closeLabel={t("common:actions.close")}
      onDismiss={onDismiss}
      testID="temporary-access-sheet"
    >
      <Text style={styles.intro}>{t("manage.intro")}</Text>
      {stores.length > 1 ? (
        <FilterChipRow
          items={stores.map((item) => ({ key: item.storeCode, label: item.storeName }))}
          value={storeCode}
          onChange={setStoreCode}
        />
      ) : null}
      {/* 换分店就重新挂载：上一家店的日历展开、错误提示和进行中的提交都不带过来。 */}
      <StoreGrants key={storeCode} userGuid={userGuid} storeCode={storeCode} />
    </PeopleSheet>
  );
}

function StoreGrants({ userGuid, storeCode }: { userGuid: string; storeCode: string }) {
  const { t, language } = useAppTranslation(["temporaryAccess", "common"]);
  const query = useStoreUserTemporaryAccess(userGuid, storeCode, true);
  const mutation = useChangeStoreUserTemporaryAccess(userGuid, storeCode);
  const [calendarFor, setCalendarFor] = useState<TemporaryAccessFeatureKey | null>(null);
  const access = query.data;

  const resolveErrorText = (error: unknown, fallbackKey: string) => {
    const key = temporaryAccessErrorKey(error);
    return key ? t(`errors.${key}`) : resolveLocalizedErrorMessage(error, { t, language, fallbackKey });
  };

  if (!access) {
    return query.isError ? (
      <View style={styles.state}>
        <NoticeBox tone="red" icon="alert-circle-outline">
          {resolveErrorText(query.error, "manage.loadFailed")}
        </NoticeBox>
        <Button mode="outlined" onPress={() => void query.refetch()} loading={query.isFetching}>
          {t("common:actions.retry")}
        </Button>
      </View>
    ) : (
      <ActivityIndicator style={styles.loading} />
    );
  }

  const submit = (change: TemporaryAccessChange) => {
    if (mutation.isPending) return;
    setCalendarFor(null);
    mutation.mutate(change);
  };
  const pending = mutation.isPending ? mutation.variables : null;

  return (
    <>
      {access.enabled ? null : (
        <NoticeBox tone="amber" icon="alert-outline">{t("manage.disabledNotice")}</NoticeBox>
      )}
      {/* 弹层会盖住页面底部的提示条，失败原因就地显示。 */}
      {mutation.isError ? (
        <NoticeBox tone="red" icon="alert-circle-outline">{resolveErrorText(mutation.error, "errors.fallback")}</NoticeBox>
      ) : null}
      <InfoCard>
        {access.features.map((feature, index) => (
          <FeatureRow
            key={feature.featureKey}
            access={access}
            feature={feature}
            first={index === 0}
            busy={mutation.isPending}
            pendingChange={pending?.featureKey === feature.featureKey ? pending : null}
            calendarOpen={calendarFor === feature.featureKey}
            onToggleCalendar={() =>
              setCalendarFor((current) => (current === feature.featureKey ? null : feature.featureKey))
            }
            onSubmit={submit}
          />
        ))}
      </InfoCard>
    </>
  );
}

function FeatureRow({
  access,
  feature,
  first,
  busy,
  pendingChange,
  calendarOpen,
  onToggleCalendar,
  onSubmit,
}: {
  access: StoreUserTemporaryAccess;
  feature: StoreUserTemporaryAccessFeature;
  first: boolean;
  /** 任意一项正在提交：整张卡片暂停操作，避免两次写入互相覆盖。 */
  busy: boolean;
  pendingChange: TemporaryAccessChange | null;
  calendarOpen: boolean;
  onToggleCalendar: () => void;
  onSubmit: (change: TemporaryAccessChange) => void;
}) {
  const { t, language } = useAppTranslation(["temporaryAccess", "workbench"]);
  const locale = resolveLocaleTag(language);
  const { featureKey, grant } = feature;
  const mode = resolveGrantRowMode(access, feature);
  const expiryEditable = canChangeExpiry(access, feature);
  // 提交期间先按目标值显示开关，避免拨过去又弹回来；结果以服务端返回为准。
  const switchValue = pendingChange ? pendingChange.type === "grant" : Boolean(grant);
  const grantedAt = useMemo(() => formatGrantedAt(grant?.grantedAtUtc, locale), [grant?.grantedAtUtc, locale]);

  const description = mode === "on" || mode === "off"
    ? t(`manage.features.${featureKey}`)
    : t(`manage.unavailable.${mode}`);
  const customLabel = grant && !grant.expiresToday
    ? t("manage.until", { date: formatExpiryDate(grant.expiresOn, locale, access.storeToday) })
    : t("manage.setExpiry");

  return (
    <View>
      <SwitchRow
        first={first}
        title={t(TEMPORARY_ACCESS_LABEL_KEYS[featureKey])}
        description={description}
        value={switchValue}
        disabled={busy || (mode !== "on" && mode !== "off")}
        onValueChange={(next) =>
          onSubmit(next ? { type: "grant", featureKey, expiresOn: null } : { type: "revoke", featureKey })
        }
        testID={`temporary-access-${featureKey}`}
      />
      {grant && switchValue ? (
        <View style={styles.grantDetail}>
          <View style={styles.statusRow}>
            <PeopleTag label={t(`manage.status.${grant.status}`)} tone={STATUS_TONES[grant.status]} />
            {grantedAt ? (
              <Text style={styles.grantedBy} numberOfLines={2}>
                {grant.grantedByName
                  ? t("manage.grantedBy", { name: grant.grantedByName, time: grantedAt })
                  : t("manage.grantedAt", { time: grantedAt })}
              </Text>
            ) : null}
          </View>
          {expiryEditable ? (
            <FilterChipRow
              items={[
                { key: "today", label: t("manage.onlyToday") },
                { key: "date", label: customLabel },
              ]}
              value={calendarOpen || !grant.expiresToday ? "date" : "today"}
              onChange={(key) => {
                if (busy) return;
                if (key === "date") {
                  onToggleCalendar();
                } else if (!grant.expiresToday) {
                  onSubmit({ type: "grant", featureKey, expiresOn: null });
                } else if (calendarOpen) {
                  onToggleCalendar();
                }
              }}
            />
          ) : (
            <Text style={styles.grantedBy}>{grant.expiresToday ? t("manage.onlyToday") : customLabel}</Text>
          )}
          {calendarOpen && expiryEditable ? (
            <View style={styles.calendar}>
              <Text style={styles.grantedBy}>{t("manage.expiryHint")}</Text>
              <MonthDatePicker
                value={grant.expiresToday ? defaultExpiryDate(access) : grant.expiresOn}
                minDate={access.storeToday}
                maxDate={access.maxExpiresOn}
                disabled={busy}
                onChange={(date) => onSubmit({ type: "grant", featureKey, expiresOn: date })}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function formatGrantedAt(value: string | null | undefined, locale: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

const styles = StyleSheet.create({
  intro: { color: HB_COLORS.textSecondary, fontSize: 13, lineHeight: 19 },
  state: { gap: HB_SPACING.sm },
  loading: { marginVertical: HB_SPACING.lg },
  grantDetail: { gap: HB_SPACING.xs, paddingBottom: HB_SPACING.sm, paddingHorizontal: 14 },
  statusRow: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  grantedBy: { color: HB_COLORS.textSecondary, flexShrink: 1, fontSize: 12.5, lineHeight: 18 },
  calendar: { gap: HB_SPACING.xxs },
});
