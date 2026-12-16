// 通话记录：只有自己看得到，群里不留。还没结束、能进去的排最前面；点一条可以再打。
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { EmptyState } from "@/components/ui/EmptyState";
import { formatUnreadBadgeText } from "@/modules/navigation/primary-navigation";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { describeRecord, titleOfPeople, unseenMissed, type CallRecord, type RecordTone } from "./call";
import type { IconName } from "./call-parts";
import { CallPersonSheet } from "./call-person-sheet";
import { loadCallsSeen, markCallsSeen, useCallsSeen } from "./call-seen";
import { describeListTime, type ChatTranslate } from "./display";
import { chatErrorKey } from "./errors";
import { useMyGuid } from "./hooks";
import { useGoBack } from "./manage-page";
import { ChatHeader, ChatPage, Chip, PeopleAvatar, UnreadBadge } from "./ui";
import { useCallActions, useCallRecords, useCanCall } from "./use-call";

const TONES: Record<RecordTone, { icon: IconName; color: string }> = {
  ongoing: { icon: "phone-in-talk", color: HB_COLORS.success },
  missed: { icon: "phone-missed", color: HB_COLORS.textSecondary },
  outgoing: { icon: "phone-outgoing-outline", color: HB_COLORS.textSecondary },
  incoming: { icon: "phone-incoming-outline", color: HB_COLORS.textSecondary },
};

export function CallRecordsScreen() {
  const { t } = useAppTranslation("chat");
  const canCall = useCanCall();
  return (
    <ChatPage>
      <ChatHeader title={t("call.records.title")} subtitle={t("call.records.kept")} onBack={useGoBack()} />
      {canCall ? <RecordList /> : <EmptyState title={t("notAllowed")} />}
    </ChatPage>
  );
}

function RecordList() {
  const { t } = useAppTranslation(["chat", "common"]);
  const myGuid = useMyGuid();
  const { join } = useCallActions();
  const [missed, setMissed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [opened, setOpened] = useState<CallRecord | null>(null);
  const all = useCallRecords(false);
  const missedOnly = useCallRecords(true);
  const query = missed ? missedOnly : all;
  const records = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  const newMissed = useNewMissed(myGuid, missedOnly.data?.pages[0]?.items);
  const badge = formatUnreadBadgeText(newMissed);
  const now = new Date();

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([all.refetch(), missedOnly.refetch()]);
    setRefreshing(false);
  };

  return (
    <>
      <View style={styles.filters} accessibilityRole="tablist">
        <Chip role="tab" label={t("call.records.all")} selected={!missed} onPress={() => setMissed(false)} />
        <Chip role="tab" label={t("call.records.missedOnly")} selected={missed} onPress={() => setMissed(true)}>
          {badge ? <UnreadBadge text={badge} /> : null}
        </Chip>
      </View>
      <FlatList
        data={records}
        keyExtractor={(record) => record.id}
        style={styles.list}
        contentContainerStyle={records.length === 0 ? styles.emptyContent : undefined}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        onEndReached={() => {
          if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
        }}
        onEndReachedThreshold={0.5}
        ListFooterComponent={query.isFetchingNextPage ? <ActivityIndicator style={styles.loading} color={HB_COLORS.action} /> : undefined}
        ListEmptyComponent={
          query.isLoading ? (
            <ActivityIndicator style={styles.loading} color={HB_COLORS.action} />
          ) : query.isError ? (
            <EmptyState
              title={t("call.records.loadFailed")}
              description={t(chatErrorKey(query.error))}
              actionLabel={t("common:actions.retry")}
              onAction={() => void query.refetch()}
            />
          ) : (
            <EmptyState title={t(missed ? "call.records.emptyMissed" : "call.records.empty")} />
          )
        }
        renderItem={({ item }) => (
          <RecordRow record={item} now={now} t={t} onOpen={() => setOpened(item)} onJoin={() => void join(item)} />
        )}
      />
      {opened ? (
        <CallPersonSheet
          plan={{ conversationId: opened.conversationId, conversationName: opened.conversationName, people: opened.others }}
          onDismiss={() => setOpened(null)}
        />
      ) : null}
    </>
  );
}

/** 这次打开之前还没看过的未接有几个。打开就算看过了，数字留到离开这一页。 */
function useNewMissed(myGuid: string, latest: readonly CallRecord[] | undefined): number {
  const seen = useCallsSeen(myGuid);
  const [since, setSince] = useState<string | null>(null);
  useEffect(() => {
    void loadCallsSeen(myGuid);
  }, [myGuid]);
  useEffect(() => {
    if (seen === null || since !== null) return;
    setSince(seen);
    markCallsSeen(myGuid);
  }, [myGuid, seen, since]);
  // 看着的时候又来的未接，离开时也算看过了。
  useEffect(() => () => markCallsSeen(myGuid), [myGuid]);
  return since === null ? 0 : unseenMissed(latest ?? [], since);
}

function RecordRow({ record, now, t, onOpen, onJoin }: {
  record: CallRecord;
  now: Date;
  t: ChatTranslate;
  onOpen: () => void;
  onJoin: () => void;
}) {
  const { text, tone } = describeRecord(t, record);
  const { icon, color } = TONES[tone];
  const name = titleOfPeople(t, record.others, record.conversationName);
  const time = describeListTime(t, record.startedAt, now);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[name, text, time].join(", ")}
      disabled={record.canJoin || record.others.length === 0}
      onPress={onOpen}
      style={({ pressed }) => [styles.row, record.canJoin && styles.rowOngoing, pressed && styles.pressed]}
    >
      <PeopleAvatar people={record.others} />
      <View style={styles.body}>
        <Text style={[styles.name, tone === "missed" && styles.nameMissed]} numberOfLines={1}>{name}</Text>
        <View style={styles.line}>
          <MaterialCommunityIcons name={icon} size={16} color={color} />
          <Text style={[styles.detail, { color }]} numberOfLines={1}>{text}</Text>
        </View>
      </View>
      {record.canJoin ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`${t("call.records.join")}, ${name}`} hitSlop={6} onPress={onJoin} style={({ pressed }) => [styles.join, pressed && styles.pressed]}>
          <Text style={styles.joinText}>{t("call.records.join")}</Text>
        </Pressable>
      ) : (
        <Text style={styles.time}>{time}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  filters: {
    flexDirection: "row",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outline,
  },
  list: { flex: 1, backgroundColor: HB_COLORS.white },
  emptyContent: { flexGrow: 1, justifyContent: "center" },
  loading: { padding: HB_SPACING.lg },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.sm,
    minHeight: 68,
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outline,
  },
  rowOngoing: { backgroundColor: "#ECFDF3" },
  body: { flex: 1, minWidth: 0, gap: 2 },
  name: { fontSize: 16, lineHeight: 22, fontWeight: "600", color: HB_COLORS.textPrimary },
  nameMissed: { color: HB_COLORS.danger },
  line: { flexDirection: "row", alignItems: "center", gap: 5 },
  detail: { flexShrink: 1, fontSize: 13, lineHeight: 18 },
  time: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  join: { minHeight: 36, justifyContent: "center", paddingHorizontal: 18, borderRadius: 18, backgroundColor: HB_COLORS.success },
  joinText: { fontSize: 14, lineHeight: 20, fontWeight: "700", color: HB_COLORS.white },
  pressed: { opacity: 0.6 },
});
