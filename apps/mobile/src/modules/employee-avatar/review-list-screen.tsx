// 头像审核：待审核（等得最久的在前）和还没有头像的人。店长只看得到自己管理的分店，由服务端决定。
import { useCallback, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import { ActivityIndicator, Text } from "react-native-paper";
import { EmptyState } from "@/components/ui/EmptyState";
import { resolveRowPosition } from "@/modules/people/list-position";
import { ListCardSegment, PeopleScreenFrame } from "@/modules/people/people-frame";
import { PeopleTag, PersonAvatar, PersonRow, SegmentTabs } from "@/modules/people/ui";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { avatarErrorKey } from "./errors";
import { useAvatarDates, useAvatarReviewer, useAvatarReviewSummary, useMissingAvatars, usePendingAvatars, useRefreshReviews } from "./hooks";
import { waitingDays } from "./logic";
import { buildAvatarReviewHref } from "./routes";
import type { AvatarMissingPerson, AvatarReviewItem } from "./types";
import { HalfBodyPhoto, styles as shared } from "./ui";

type Tab = "pending" | "missing";

export function useLeaveReviews() {
  const router = useRouter();
  return () => (router.canGoBack() ? router.back() : router.replace("/(shell)/users" as Href));
}

export function AvatarReviewListScreen() {
  const { t } = useAppTranslation(["employeeAvatar", "common"]);
  const onBack = useLeaveReviews();
  const { allowed } = useAvatarReviewer();
  const [tab, setTab] = useState<Tab>("pending");
  const summary = useAvatarReviewSummary().data;
  const pending = usePendingAvatars(tab === "pending");
  const missing = useMissingAvatars(tab === "missing");
  const refresh = useRefreshReviews();
  // 审完一张回来、从后台切回来都重新取：照片地址十分钟过期，别的管理员也可能审掉了。
  useFocusEffect(useCallback(() => void refresh(), [refresh]));

  const query = tab === "pending" ? pending : missing;
  const counts = { pending: pending.data?.length ?? summary?.pendingCount, missing: missing.data?.length ?? summary?.missingCount };
  const withCount = (key: Tab) => (counts[key] ? `${t(`review.tabs.${key}`)} ${counts[key]}` : t(`review.tabs.${key}`));
  const empty = query.isError ? (
    <EmptyState title={t(avatarErrorKey(query.error))} actionLabel={t("common:actions.retry")} onAction={() => void query.refetch()} />
  ) : query.isPending ? (
    <ActivityIndicator style={local.loading} />
  ) : (
    <EmptyState title={t(`review.empty.${tab}`)} />
  );
  const list = {
    contentContainerStyle: local.list,
    ListEmptyComponent: empty,
    refreshControl: <RefreshControl refreshing={query.isRefetching} onRefresh={() => void refresh()} />,
  };

  return (
    <PeopleScreenFrame
      title={t("review.title")}
      chrome={{
        onBack,
        tabBar: allowed ? (
          <SegmentTabs items={(["pending", "missing"] as const).map((key) => ({ key, label: withCount(key) }))} value={tab} onChange={setTab} />
        ) : null,
      }}
    >
      {!allowed ? (
        <EmptyState title={t("errors.AVATAR_FORBIDDEN")} />
      ) : tab === "pending" ? (
        <FlatList
          {...list}
          data={pending.data ?? []}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => <PendingCard item={item} />}
          ItemSeparatorComponent={Gap}
          ListFooterComponent={<Text style={[shared.hint, local.footer]}>{t("review.managersByAdmin")}</Text>}
        />
      ) : (
        <FlatList
          {...list}
          data={missing.data ?? []}
          keyExtractor={(item) => item.userGuid}
          renderItem={({ item, index }) => (
            <ListCardSegment position={resolveRowPosition(index, missing.data?.length ?? 0)}>
              <MissingRow person={item} first={index === 0} />
            </ListCardSegment>
          )}
        />
      )}
    </PeopleScreenFrame>
  );
}

const Gap = () => <View style={local.gap} />;

function PendingCard({ item }: { item: AvatarReviewItem }) {
  const { t } = useAppTranslation("employeeAvatar");
  const router = useRouter();
  const dates = useAvatarDates();
  const days = waitingDays(item.submittedAt, new Date());
  const checked = item.autoChecked && item.checkIssues.length === 0;
  return (
    <Pressable accessibilityRole="button" style={local.card} onPress={() => router.push(buildAvatarReviewHref(item.id) as Href)}>
      <HalfBodyPhoto uri={item.photoUrl} width={66} label={t("photoOf", { name: item.name })} />
      <View style={shared.grow}>
        <View style={local.nameLine}>
          <Text style={local.name} numberOfLines={1}>{item.name}</Text>
          <PeopleTag tone={days >= 2 ? "amber" : "gray"} label={days === 0 ? t("review.today") : t("review.waited", { count: days })} />
        </View>
        <Text style={shared.hint} numberOfLines={1}>
          {[item.storeNames.join(", "), t("review.submittedAt", { time: dates.time(item.submittedAt) })].filter(Boolean).join(" · ")}
        </Text>
        <Text style={[shared.hint, { color: checked ? HB_COLORS.success : HB_COLORS.warning }]} numberOfLines={2}>
          {checked ? t("review.checkPassed") : item.checkIssues.length > 0 ? t(`issues.${item.checkIssues[0]}.title`) : t("review.notChecked")}
        </Text>
        <Text style={local.open}>{t("review.open")}</Text>
      </View>
    </Pressable>
  );
}

function MissingRow({ person, first }: { person: AvatarMissingPerson; first: boolean }) {
  const { t } = useAppTranslation("employeeAvatar");
  const dates = useAvatarDates();
  const overdue = person.dueAt !== null && Date.parse(person.dueAt) <= Date.now();
  return (
    <PersonRow
      first={first}
      avatar={<PersonAvatar initials={person.name.charAt(0).toUpperCase()} seed={person.userGuid} />}
      name={person.name}
      meta={person.storeNames.join(", ")}
      tags={
        person.lastRejected || person.dueAt ? (
          <>
            {person.lastRejected ? <PeopleTag tone="red" label={t("review.lastRejected")} /> : null}
            {person.dueAt ? <PeopleTag tone={overdue ? "red" : "gray"} label={t(overdue ? "review.overdue" : "review.dueBy", { date: dates.day(person.dueAt) })} /> : null}
          </>
        ) : undefined
      }
    />
  );
}

const local = StyleSheet.create({
  loading: { marginTop: HB_SPACING.xl },
  list: { padding: HB_SPACING.md },
  gap: { height: HB_SPACING.sm },
  footer: { paddingTop: HB_SPACING.md, textAlign: "center" },
  card: { alignItems: "center", backgroundColor: HB_COLORS.white, borderColor: HB_COLORS.outlineMuted, borderRadius: 12, borderWidth: 1, flexDirection: "row", gap: HB_SPACING.sm, padding: HB_SPACING.sm },
  nameLine: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.xs, justifyContent: "space-between" },
  name: { color: HB_COLORS.textPrimary, flexShrink: 1, fontSize: 16, fontWeight: "700", lineHeight: 22 },
  open: { color: HB_COLORS.action, fontSize: 14, fontWeight: "700", marginTop: 2, textAlign: "right" },
});
