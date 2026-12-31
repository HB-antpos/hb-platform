// 查找聊天记录：按日期、说话人、图片筛，从新到旧列出来，点一条跳回聊天页里的那个位置。
import { useState, type ReactNode } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DateRangeWheelSheet } from "@/components/ui/date-wheel/DateWheelSheets";
import { getWheelToday } from "@/components/ui/date-wheel/wheel-date";
import { EmptyState } from "@/components/ui/EmptyState";
import { ImagePreviewModal } from "@/components/ui/ImagePreviewModal";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { ImageBubble } from "./attachment-bubbles";
import { describeFile, formatDuration, readAttachment, readFileInfo } from "./attachments";
import { describeBody, describeRoomTime, type ChatTranslate } from "./display";
import { chatErrorKey } from "./errors";
import { describeHistoryRange, earliestHistoryDate, NO_FILTER } from "./history-filter";
import { useMyGuid } from "./hooks";
import { ConversationPage } from "./manage-page";
import { MentionSheet } from "./mention-sheet";
import { isSameUser } from "./messages";
import { buildChatRoomAtHref } from "./routes";
import type { ChatMessage, ConversationDetail } from "./types";
import { Chip, PersonAvatar } from "./ui";
import { useHistoryFilter, useHistoryResults } from "./use-history";

/** 结果里的图片用小方块，一屏能多看几张。 */
const THUMBNAIL_SIZE = 96;

export function ChatHistoryScreen() {
  const { t } = useAppTranslation("chat");
  return (
    <ConversationPage title={t("history.title")} subtitle={() => t("direct.info.kept")}>
      {(detail) => <History detail={detail} />}
    </ConversationPage>
  );
}

function History({ detail: { conversation, members } }: { detail: ConversationDetail }) {
  const { t } = useAppTranslation(["chat", "common"]);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const myGuid = useMyGuid();
  const { filter, change } = useHistoryFilter(conversation.id);
  const { messages, ...result } = useHistoryResults(conversation.id, filter);
  const [picking, setPicking] = useState<"date" | "sender" | null>(null);
  const [preview, setPreview] = useState<{ uri: string; message: ChatMessage } | null>(null);
  const now = new Date();
  const today = getWheelToday(now);
  const filtering = Boolean(filter.range || filter.sender || filter.imagesOnly);

  return (
    <>
      <View style={styles.filters}>
        <PickerChip
          t={t}
          name={t("history.date")}
          value={filter.range ? describeHistoryRange(t, filter.range, now) : null}
          onPress={() => setPicking("date")}
          onClear={() => change({ range: null })}
        />
        {/* 公司公告的名单只有总部看得到，其他人没有可选的。 */}
        {members.length > 1 ? (
          <PickerChip
            t={t}
            name={t("history.sender")}
            value={filter.sender?.displayName ?? null}
            onPress={() => setPicking("sender")}
            onClear={() => change({ sender: null })}
          />
        ) : null}
        <Chip label={t("history.images")} selected={filter.imagesOnly} onPress={() => change({ imagesOnly: !filter.imagesOnly })} />
      </View>
      <FlatList
        data={messages}
        keyExtractor={(message) => message.id}
        style={styles.list}
        contentContainerStyle={[messages.length === 0 && styles.emptyContent, { paddingBottom: insets.bottom }]}
        onEndReached={() => {
          if (result.hasNextPage && !result.isFetching) void result.fetchNextPage();
        }}
        onEndReachedThreshold={0.5}
        ListFooterComponent={result.isFetchingNextPage ? <ActivityIndicator style={styles.loading} color={HB_COLORS.action} /> : undefined}
        ListEmptyComponent={
          result.isLoading ? (
            <ActivityIndicator style={styles.loading} color={HB_COLORS.action} />
          ) : result.isError ? (
            <EmptyState
              title={t("room.loadFailed")}
              description={t(chatErrorKey(result.error))}
              actionLabel={t("common:actions.retry")}
              onAction={() => void result.refetch()}
            />
          ) : filtering ? (
            <EmptyState title={t("history.noMatch")} actionLabel={t("history.clearAll")} onAction={() => change(NO_FILTER)} />
          ) : (
            <EmptyState title={t("room.empty")} />
          )
        }
        renderItem={({ item }) => (
          <ResultRow
            t={t}
            message={item}
            mine={isSameUser(item.sender?.userGuid, myGuid)}
            now={now}
            // 退回原来那个聊天页再跳，不在上面再叠一个：同一个群的「以前那一段」只有一份缓存。
            onOpen={() => router.dismissTo(buildChatRoomAtHref(conversation.id, item.seq) as Href)}
            onOpenImage={(uri) => setPreview({ uri, message: item })}
          />
        )}
      />

      <DateRangeWheelSheet
        visible={picking === "date"}
        initialEdge="start"
        startDate={filter.range?.startDate ?? today}
        endDate={filter.range?.endDate ?? today}
        minDate={earliestHistoryDate(now)}
        maxDate={today}
        onConfirm={(range) => {
          change({ range });
          setPicking(null);
        }}
        onDismiss={() => setPicking(null)}
      />
      {picking === "sender" ? (
        <MentionSheet
          title={t("history.pickSender")}
          members={members}
          onPick={({ userGuid, displayName }) => {
            change({ sender: { userGuid, displayName } });
            setPicking(null);
          }}
          onDismiss={() => setPicking(null)}
        />
      ) : null}
      {preview ? (
        <ImagePreviewModal
          uri={preview.uri}
          title={preview.message.sender?.displayName ?? t("unknownPerson")}
          subtitle={describeRoomTime(t, preview.message.createdAt, now)}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </>
  );
}

/** 点开弹层选的条件。选了以后显示选的是什么，右边的叉去掉它。 */
function PickerChip({ t, name, value, onPress, onClear }: {
  t: ChatTranslate;
  name: string;
  value: string | null;
  onPress: () => void;
  onClear: () => void;
}) {
  return (
    <View style={styles.picker}>
      <Chip label={value ?? name} selected={value !== null} onPress={onPress}>
        {value === null ? <MaterialCommunityIcons name="chevron-down" size={18} color={HB_COLORS.textSecondary} /> : <View style={styles.clearSpace} />}
      </Chip>
      {/* 叉叠在按钮上面，不放进按钮里：套在里面的话 iOS 读屏选不中它。 */}
      {value === null ? null : (
        <Pressable accessibilityRole="button" accessibilityLabel={t("history.clear", { name })} onPress={onClear} style={styles.clear}>
          <MaterialCommunityIcons name="close-circle" size={18} color={HB_COLORS.action} />
        </Pressable>
      )}
    </View>
  );
}

function ResultRow({ t, message, mine, now, onOpen, onOpenImage }: {
  t: ChatTranslate;
  message: ChatMessage;
  mine: boolean;
  now: Date;
  onOpen: () => void;
  onOpenImage: (uri: string) => void;
}) {
  const name = message.sender?.displayName || t("unknownPerson");
  const shownName = mine ? t("me") : name;
  const attachment = message.kind === "image" || message.kind === "voice" ? readAttachment(message.payload) : null;
  const time = describeRoomTime(t, message.createdAt, now);
  const file = message.kind === "file" ? readFileInfo(message.payload) : null;
  const text = [describeBody(t, message), message.kind === "voice" && attachment ? formatDuration(attachment.durationMs) : ""]
    .filter(Boolean)
    .join(" ");
  let content: ReactNode = <Text style={styles.text} numberOfLines={3}>{text}</Text>;
  if (file) {
    content = (
      <>
        {content}
        <Text style={styles.time}>{describeFile(file.name, file.sizeBytes)}</Text>
      </>
    );
  }
  if (message.kind === "image" && attachment) {
    // 点图片是看大图，点这一行的其他地方是跳回聊天页。
    content = (
      <ImageBubble
        t={t}
        attachment={attachment}
        label={t("senderAndText", { name: shownName, text })}
        side={THUMBNAIL_SIZE}
        onOpen={onOpenImage}
        onLongPress={onOpen}
      />
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[shownName, time, text].join(", ")}
      onPress={onOpen}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <PersonAvatar userGuid={message.sender?.userGuid ?? ""} name={name} mine={mine} />
      <View style={styles.body}>
        <View style={styles.heading}>
          <Text style={styles.name} numberOfLines={1}>{shownName}</Text>
          <Text style={styles.time}>{time}</Text>
        </View>
        {content}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  filters: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outline,
  },
  // 名字特别长时收在一行里，不把清除按钮挤出屏幕。
  picker: { maxWidth: "100%" },
  clearSpace: { width: 18 },
  clear: { position: "absolute", top: 0, right: 0, bottom: 0, width: 40, alignItems: "center", justifyContent: "center" },
  list: { flex: 1, backgroundColor: HB_COLORS.white },
  emptyContent: { flexGrow: 1, justifyContent: "center" },
  loading: { padding: HB_SPACING.lg },
  row: {
    flexDirection: "row",
    gap: HB_SPACING.sm,
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outline,
  },
  body: { flex: 1, minWidth: 0, alignItems: "flex-start", gap: 4 },
  heading: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, alignSelf: "stretch" },
  name: { flex: 1, fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  time: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  text: { fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  pressed: { opacity: 0.6 },
});
