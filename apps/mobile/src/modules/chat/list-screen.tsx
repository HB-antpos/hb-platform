// 聊天列表：群聊和私聊按最后一条消息的时间排在一起。一级页，没有返回按钮。搜索由服务端查（能按成员姓名搜到群），筛选在本机算。
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { EmptyState } from "@/components/ui/EmptyState";
import { formatUnreadBadgeText } from "@/modules/navigation/primary-navigation";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { unseenMissed } from "./call";
import { loadCallsSeen, useCallsSeen } from "./call-seen";
import { filterConversations, mentionedCount, sortConversations, totalUnread, unreadCountOf, type ConversationFilter } from "./conversations";
import { describeStores } from "./direct";
import { describeLastMessage, describeListTime, isAnnouncementMatch, titleOf, type ChatTranslate } from "./display";
import { chatErrorKey } from "./errors";
import { useCanDirect, useChatAccess, useChatMe, useConversations, useConversationSearch, useMyGuid, useWarmRooms } from "./hooks";
import { intercomOnlineCountOf } from "./intercom";
import { IntercomTag } from "./intercom-views";
import { buildChatRoomHref, CHAT_ROUTES } from "./routes";
import type { ConversationSummary } from "./types";
import { CHAT_COLORS, ChatTag, Chip, ConnectionBar, ConversationAvatar, HeaderButton, SearchBox, UnreadBadge } from "./ui";
import { useCallRecords, useCanCall } from "./use-call";
import { useIntercomState } from "./use-intercom";

const FILTERS: readonly ConversationFilter[] = ["all", "unread", "mentioned", "direct"];
const SEARCH_DELAY_MS = 300;

export function ChatListScreen() {
  const { t } = useAppTranslation(["chat", "common"]);
  const allowed = useChatAccess();
  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right"]}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>{t("title")}</Text>
        {allowed ? <CallsButton /> : null}
        {allowed ? <CreateButton /> : null}
      </View>
      {allowed ? <ChatList /> : <EmptyState title={t("notAllowed")} />}
    </SafeAreaView>
  );
}

/** 只有总部能建群，有私聊的人都能发起私聊。只有一样能做时直接去，两样都能做时先选。 */
function CreateButton() {
  const router = useRouter();
  const { t } = useAppTranslation("chat");
  const [choosing, setChoosing] = useState(false);
  const isAdmin = useChatMe().data?.isAdmin === true;
  const canDirect = useCanDirect();
  const options = [
    ...(canDirect ? [{ icon: "message-text-outline" as const, label: t("direct.newTitle"), path: CHAT_ROUTES.newDirect }] : []),
    ...(isAdmin ? [{ icon: "account-group-outline" as const, label: t("create.title"), path: CHAT_ROUTES.create }] : []),
  ];
  if (options.length === 0) return null;
  const go = (path: string) => {
    setChoosing(false);
    router.push(path as Href);
  };
  return (
    <>
      <HeaderButton
        icon="plus-circle-outline"
        size={26}
        label={options.length > 1 ? t("list.newChat") : options[0].label}
        onPress={() => (options.length > 1 ? setChoosing(true) : go(options[0].path))}
      />
      <BusinessSheet visible={choosing} title={t("list.newChat")} onDismiss={() => setChoosing(false)}>
        {options.map(({ icon, label, path }) => (
          <Pressable
            key={path}
            accessibilityRole="button"
            onPress={() => go(path)}
            style={({ pressed }) => [styles.option, pressed && styles.optionPressed]}
          >
            <MaterialCommunityIcons name={icon} size={24} color={HB_COLORS.textSecondary} />
            <Text style={styles.optionText} numberOfLines={1}>{label}</Text>
            <MaterialCommunityIcons name="chevron-right" size={22} color={HB_COLORS.textSecondary} />
          </Pressable>
        ))}
      </BusinessSheet>
    </>
  );
}

/** 通话记录。有没看过的未接时，图标右上角带数字。 */
function CallsButton() {
  const router = useRouter();
  const { t } = useAppTranslation("chat");
  const myGuid = useMyGuid();
  const canCall = useCanCall();
  const seen = useCallsSeen(myGuid);
  const missed = useCallRecords(true, canCall).data?.pages[0]?.items;
  useEffect(() => {
    if (canCall) void loadCallsSeen(myGuid);
  }, [canCall, myGuid]);
  if (!canCall) return null;
  const count = seen === null ? 0 : unseenMissed(missed ?? [], seen);
  const badge = formatUnreadBadgeText(count);
  return (
    <View>
      <HeaderButton
        icon="phone-log-outline"
        label={count > 0 ? t("call.records.titleWithMissed", { count }) : t("call.records.title")}
        onPress={() => router.push(CHAT_ROUTES.calls as Href)}
      />
      {badge ? <View style={styles.callsBadge} pointerEvents="none"><UnreadBadge text={badge} /></View> : null}
    </View>
  );
}

function ChatList() {
  const router = useRouter();
  const { t } = useAppTranslation(["chat", "common"]);
  const myGuid = useMyGuid();
  const [filter, setFilter] = useState<ConversationFilter>("all");
  const [input, setInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const conversations = useConversations();
  const intercom = useIntercomState();
  // 总部能搜到自己不在的群，不然建群时没选自己，就再也找不到那个群了。
  const isAdmin = useChatMe().data?.isAdmin === true;
  const canDirect = useCanDirect();
  const search = useConversationSearch(keyword, isAdmin);

  useEffect(() => {
    const timer = setTimeout(() => setKeyword(input.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [input]);

  const all = conversations.data;
  const warmRoom = useWarmRooms(all);
  const items = useMemo(() => {
    if (!all) return [];
    // 搜索结果只用来决定显示哪些群；未读和最后一条消息用实时更新的那份。
    const results = keyword ? search.data ?? [] : [];
    const found = new Set(results.map((conversation) => conversation.id));
    const mine = filterConversations(all, filter).filter(
      (conversation) => !keyword || found.has(conversation.id) || isAnnouncementMatch(t, conversation, keyword),
    );
    const others = filter === "all" ? results.filter((conversation) => !conversation.isMember) : [];
    return [...sortConversations(mine), ...sortConversations(others)];
  }, [all, filter, keyword, search.data, t]);

  // 「私聊」不带数字：私聊的未读已经算在「未读」里了。
  const counts = useMemo(() => ({ all: 0, unread: totalUnread(all ?? []), mentioned: mentionedCount(all ?? []), direct: 0 }), [all]);
  const query = keyword ? search : conversations;
  const now = new Date();

  const refresh = async () => {
    setRefreshing(true);
    await conversations.refetch();
    setRefreshing(false);
  };

  const renderEmpty = () => {
    if (query.isLoading) return <ActivityIndicator style={styles.loading} color={HB_COLORS.action} />;
    if (query.isError && !query.data) {
      return (
        <EmptyState
          title={t("list.loadFailed")}
          description={t(chatErrorKey(query.error))}
          actionLabel={t("common:actions.retry")}
          onAction={() => void query.refetch()}
        />
      );
    }
    if (filter === "direct" && !keyword) return <EmptyState title={t("list.emptyDirect")} description={t("list.emptyDirectHint")} />;
    return keyword || filter !== "all" ? (
      <EmptyState title={t("list.emptyFilter")} />
    ) : (
      <EmptyState title={t("list.empty")} description={t("list.emptyHint")} />
    );
  };

  return (
    <>
      <SearchBox value={input} onChangeText={setInput} placeholder={t("list.search")} />
      <View style={styles.filters} accessibilityRole="tablist">
        {FILTERS.filter((key) => key !== "direct" || canDirect).map((key) => {
          const selected = key === filter;
          const badge = formatUnreadBadgeText(counts[key]);
          return (
            <Chip key={key} role="tab" label={t(`list.filters.${key}`)} selected={selected} onPress={() => setFilter(key)}>
              {badge ? <UnreadBadge text={badge} /> : null}
            </Chip>
          );
        })}
      </View>
      <ConnectionBar />
      <FlatList
        data={items}
        keyExtractor={(conversation) => conversation.id}
        style={styles.list}
        contentContainerStyle={items.length === 0 ? styles.emptyContent : undefined}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        ListEmptyComponent={renderEmpty}
        renderItem={({ item }) => (
          <ConversationRow
            conversation={item}
            myGuid={myGuid}
            now={now}
            t={t}
            // 门店群后面显示有几个人开着对讲：在班的那家店，和自己在的其它门店群。
            intercomCount={intercomOnlineCountOf(intercom, item.id)}
            onPressIn={() => warmRoom(item)}
            onPress={() => router.push(buildChatRoomHref(item.id) as Href)}
          />
        )}
      />
    </>
  );
}

function ConversationRow({
  conversation,
  myGuid,
  now,
  t,
  intercomCount,
  onPressIn,
  onPress,
}: {
  conversation: ConversationSummary;
  myGuid: string;
  now: Date;
  t: ChatTranslate;
  intercomCount: number;
  onPressIn: () => void;
  onPress: () => void;
}) {
  const unread = unreadCountOf(conversation);
  const badge = formatUnreadBadgeText(unread);
  const mentioned = conversation.firstUnreadMentionSeq !== null;
  const time = describeListTime(t, conversation.lastActivityAt, now);
  const { peer } = conversation;
  const preview = describeLastMessage(t, conversation.lastMessage, myGuid, conversation.kind === "direct");
  const title = titleOf(t, conversation);
  const stores = peer ? describeStores(t, peer) : "";
  const label = [
    title,
    stores,
    intercomCount > 0 ? t("intercom.tag", { count: intercomCount }) : "",
    mentioned ? t("list.mentioned") : "",
    preview,
    time,
    unread > 0 ? t("list.unreadLabel", { count: unread }) : "",
    conversation.notifyMuted ? t("list.muted") : "",
  ];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label.filter(Boolean).join(", ")}
      onPressIn={onPressIn}
      onPress={onPress}
      style={({ pressed }) => [styles.row, conversation.pinned && styles.rowPinned, pressed && styles.rowPressed]}
    >
      <ConversationAvatar conversation={conversation} />
      <View style={styles.rowBody}>
        <View style={styles.rowLine}>
          <View style={styles.nameLine}>
            <Text style={styles.name} numberOfLines={1}>{title}</Text>
            {conversation.kind === "announcement" ? <ChatTag tone="notice" label={t("list.tags.announcement")} /> : null}
            {conversation.kind === "store" ? <ChatTag tone="store" label={t("list.tags.store")} /> : null}
            {peer?.isManager && !peer.isAdmin ? <ChatTag tone="manager" label={t("room.managerTag")} /> : null}
            {stores ? <Text style={styles.stores} numberOfLines={1}>{stores}</Text> : null}
            {intercomCount > 0 ? <IntercomTag count={intercomCount} /> : null}
            {conversation.isMember ? null : <ChatTag tone="notice" label={t("list.tags.notMember")} />}
          </View>
          <Text style={styles.time}>{time}</Text>
        </View>
        <View style={styles.rowLine}>
          <Text style={styles.preview} numberOfLines={1}>
            {mentioned ? <Text style={styles.mentioned}>{`${t("list.mentioned")} `}</Text> : null}
            {preview}
          </Text>
          {conversation.notifyMuted ? (
            <View style={styles.muted}>
              <MaterialCommunityIcons name="bell-off-outline" size={16} color={HB_COLORS.textSecondary} />
              {badge ? <View style={styles.mutedDot} /> : null}
            </View>
          ) : badge ? (
            <UnreadBadge text={badge} />
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: HB_COLORS.background },
  header: { flexDirection: "row", alignItems: "center", minHeight: 52, paddingLeft: HB_SPACING.md, paddingRight: HB_SPACING.xs },
  title: { flex: 1, fontSize: 20, lineHeight: 28, fontWeight: "700", color: HB_COLORS.textPrimary },
  option: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 52 },
  optionText: { flex: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  optionPressed: { opacity: 0.6 },
  callsBadge: { position: "absolute", top: 2, right: 0 },
  filters: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outline,
  },
  list: { flex: 1, backgroundColor: HB_COLORS.white },
  emptyContent: { flexGrow: 1, justifyContent: "center" },
  loading: { padding: HB_SPACING.xl },
  row: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, paddingLeft: HB_SPACING.md },
  rowPinned: { backgroundColor: "#F7F9FC" },
  rowPressed: { backgroundColor: HB_COLORS.surfaceMuted },
  rowBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
    paddingVertical: 11,
    paddingRight: HB_SPACING.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outline,
  },
  rowLine: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, minHeight: 22 },
  nameLine: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 16, lineHeight: 22, fontWeight: "600", color: HB_COLORS.textPrimary },
  // 放不下时先把分店缩到底，再缩名字（权重差得不够大，短名字少一个像素也会变成省略号）。
  // 同名的人靠分店区分，再窄也给它留几个字。
  stores: { flexShrink: 10000, minWidth: 56, fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  time: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  preview: { flex: 1, fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  mentioned: { color: CHAT_COLORS.unread, fontWeight: "600" },
  muted: { flexDirection: "row", alignItems: "center", gap: 6 },
  mutedDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: "#98A2B3" },
});
