// 群聊列表：一级页，没有返回按钮。搜索由服务端查（能按成员姓名搜到群），筛选在本机算。
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { EmptyState } from "@/components/ui/EmptyState";
import { formatUnreadBadgeText } from "@/modules/navigation/primary-navigation";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { filterConversations, mentionedCount, sortConversations, totalUnread, unreadCountOf, type ConversationFilter } from "./conversations";
import { describeLastMessage, describeListTime, type ChatTranslate } from "./display";
import { chatErrorKey } from "./errors";
import { useChatAccess, useConversations, useConversationSearch, useMyGuid } from "./hooks";
import { buildChatRoomHref } from "./routes";
import type { ConversationSummary } from "./types";
import { CHAT_COLORS, ChatTag, ConnectionBar, ConversationAvatar, UnreadBadge } from "./ui";

const FILTERS: readonly ConversationFilter[] = ["all", "unread", "mentioned"];
const SEARCH_DELAY_MS = 300;

export function ChatListScreen() {
  const { t } = useAppTranslation(["chat", "common"]);
  const allowed = useChatAccess();
  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right"]}>
      <Text accessibilityRole="header" style={styles.title}>{t("title")}</Text>
      {allowed ? <ChatList /> : <EmptyState title={t("notAllowed")} />}
    </SafeAreaView>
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
  const search = useConversationSearch(keyword);

  useEffect(() => {
    const timer = setTimeout(() => setKeyword(input.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [input]);

  const all = conversations.data;
  const items = useMemo(() => {
    if (!all) return [];
    // 搜索结果只用来决定显示哪些群；未读和最后一条消息用实时更新的那份。
    const found = keyword ? new Set(search.data?.map((conversation) => conversation.id)) : null;
    return sortConversations(filterConversations(all, filter).filter((conversation) => !found || found.has(conversation.id)));
  }, [all, filter, keyword, search.data]);

  const counts = useMemo(() => ({ all: 0, unread: totalUnread(all ?? []), mentioned: mentionedCount(all ?? []) }), [all]);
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
    return keyword || filter !== "all" ? (
      <EmptyState title={t("list.emptyFilter")} />
    ) : (
      <EmptyState title={t("list.empty")} description={t("list.emptyHint")} />
    );
  };

  return (
    <>
      <View style={styles.search}>
        <MaterialCommunityIcons name="magnify" size={20} color={HB_COLORS.textSecondary} />
        <TextInput
          value={input}
          onChangeText={setInput}
          placeholder={t("list.search")}
          placeholderTextColor={HB_COLORS.textSecondary}
          accessibilityLabel={t("list.search")}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={50}
          returnKeyType="search"
          style={styles.searchInput}
        />
        {input ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t("list.clearSearch")} hitSlop={10} onPress={() => setInput("")}>
            <MaterialCommunityIcons name="close-circle" size={18} color={HB_COLORS.textSecondary} />
          </Pressable>
        ) : null}
      </View>
      <View style={styles.filters} accessibilityRole="tablist">
        {FILTERS.map((key) => {
          const selected = key === filter;
          const badge = formatUnreadBadgeText(counts[key]);
          return (
            <Pressable
              key={key}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => setFilter(key)}
              style={[styles.filter, selected && styles.filterSelected]}
            >
              <Text style={[styles.filterText, selected && styles.filterTextSelected]}>{t(`list.filters.${key}`)}</Text>
              {badge ? <UnreadBadge text={badge} /> : null}
            </Pressable>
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
  onPress,
}: {
  conversation: ConversationSummary;
  myGuid: string;
  now: Date;
  t: ChatTranslate;
  onPress: () => void;
}) {
  const unread = unreadCountOf(conversation);
  const badge = formatUnreadBadgeText(unread);
  const mentioned = conversation.firstUnreadMentionSeq !== null;
  const time = describeListTime(t, conversation.lastActivityAt, now);
  const preview = describeLastMessage(t, conversation.lastMessage, myGuid);
  const label = [
    conversation.name,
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
      onPress={onPress}
      style={({ pressed }) => [styles.row, conversation.pinned && styles.rowPinned, pressed && styles.rowPressed]}
    >
      <ConversationAvatar conversation={conversation} />
      <View style={styles.rowBody}>
        <View style={styles.rowLine}>
          <View style={styles.nameLine}>
            <Text style={styles.name} numberOfLines={1}>{conversation.name}</Text>
            {conversation.kind === "announcement" ? <ChatTag tone="notice" label={t("list.tags.announcement")} /> : null}
            {conversation.kind === "store" ? <ChatTag tone="store" label={t("list.tags.store")} /> : null}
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
  title: { paddingHorizontal: HB_SPACING.md, paddingVertical: HB_SPACING.sm, fontSize: 20, lineHeight: 28, fontWeight: "700", color: HB_COLORS.textPrimary },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 44,
    marginHorizontal: HB_SPACING.md,
    paddingHorizontal: HB_SPACING.sm,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
  },
  searchInput: { flex: 1, paddingVertical: 8, fontSize: 15, color: HB_COLORS.textPrimary },
  filters: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outline,
  },
  filter: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.white,
  },
  filterSelected: { borderColor: HB_COLORS.brand, backgroundColor: "#EAF2FF" },
  filterText: { fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  filterTextSelected: { color: HB_COLORS.action, fontWeight: "700" },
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
  time: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  preview: { flex: 1, fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  mentioned: { color: CHAT_COLORS.unread, fontWeight: "600" },
  muted: { flexDirection: "row", alignItems: "center", gap: 6 },
  mutedDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: "#98A2B3" },
});
