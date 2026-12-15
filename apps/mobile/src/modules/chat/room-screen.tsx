// 聊天页：文字、引用、@成员、已读人数、撤回。整页全屏，不显示底部导航（primary-navigation.ts 的前缀表）。
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type FlatListInstance,
  type TextInputInstance,
} from "react-native";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Snackbar } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { EmptyState } from "@/components/ui/EmptyState";
import { ImagePreviewModal } from "@/components/ui/ImagePreviewModal";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { useAuthStore } from "@/store/auth-store";
import { pickPhotos } from "./attachment-files";
import { ChatComposer } from "./composer";
import { describeBody, describeRoomTime, titleOf } from "./display";
import type { AttachmentInfo } from "./attachments";
import { chatErrorKey, chatErrorKeyOfCode, isConversationGone } from "./errors";
import { loadHeardVoices, markVoiceHeard } from "./heard-voices";
import { useChatAccess, useChatRoom, useConversations, useLoadAttachmentUrl, useMarkRoomRead, useMyGuid } from "./hooks";
import { setIntercomPanel, showIntercomToast } from "./intercom-runtime";
import { useIntercomStore } from "./intercom-store";
import { IntercomBar, IntercomPanel } from "./intercom-views";
import { useGoBack } from "./manage-page";
import { activeMentions, findMentionTrigger, insertMention } from "./mentions";
import { MentionSheet } from "./mention-sheet";
import { RoomRowView, type RoomRowContext } from "./message-row";
import { isSameUser, lastSeqOf } from "./messages";
import { buildRoomRows } from "./room-rows";
import { buildChatInfoHref, normalizeConversationId } from "./routes";
import type { AttachmentFile, ChatMessage, ChatPerson, ChatReply, ConversationDetail, PendingMessage } from "./types";
import { CHAT_COLORS, ChatHeader, ChatPage, ConnectionBar, HeaderButton } from "./ui";
import { useIntercomActions, useRoomIntercom } from "./use-intercom";
import { playVoice, stopVoice, useVoicePlayer } from "./voice-player";

/** 自己的消息 2 分钟内能撤回，和服务端 MessageService.RecallWindow 一致；最终由服务端判断。 */
const RECALL_WINDOW_MS = 2 * 60_000;
/** 离底部超过这么远，算在看前面的消息。 */
const AWAY_FROM_BOTTOM = 160;

type Sheet =
  | { type: "message"; message: ChatMessage }
  | { type: "pending"; pending: PendingMessage }
  /** at：输入框里 @ 的位置；从「+」面板点进来的没有，加在最后。 */
  | { type: "mention"; at: number | null }
  | { type: "notice"; text: string }
  | { type: "image"; uri: string; message: ChatMessage };

export function ChatRoomScreen() {
  const { t } = useAppTranslation("chat");
  const params = useLocalSearchParams<{ id?: string }>();
  const conversationId = normalizeConversationId(params.id);
  const myGuid = useMyGuid();
  const allowed = useChatAccess();
  const goBack = useGoBack();

  return (
    <ChatPage>
      {allowed && conversationId ? (
        // 换群或换账号时整页重来，不留上一个群的草稿和滚动位置。
        <ChatRoom key={`${myGuid}:${conversationId}`} conversationId={conversationId} onBack={goBack} />
      ) : (
        <>
          <ChatHeader title={t("title")} onBack={goBack} />
          <EmptyState title={allowed ? t("room.gone") : t("notAllowed")} />
        </>
      )}
    </ChatPage>
  );
}

function ChatRoom({ conversationId, onBack }: { conversationId: string; onBack: () => void }) {
  const router = useRouter();
  const { t } = useAppTranslation(["chat", "common"]);
  const myGuid = useMyGuid();
  const myName = useAuthStore((state) => state.user?.fullName || state.user?.username) ?? "";
  const { detail, messages, pending, loadOlder, loadingOlder, sender, recall } = useChatRoom(conversationId);
  useMarkRoomRead(conversationId, messages.data?.items);
  // 从列表点进来时群名已经有了，不用等群信息取回来。
  const listed = useConversations().data?.find((item) => item.id === conversationId);
  const conversation = listed ?? detail.data?.conversation;

  const listRef = useRef<FlatListInstance>(null);
  const inputRef = useRef<TextInputInstance>(null);
  const [text, setText] = useState("");
  const [reply, setReply] = useState<ChatReply | null>(null);
  const [picked, setPicked] = useState<ChatPerson[]>([]);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [toast, setToast] = useState("");
  const closeSheet = () => setSheet(null);

  const toggleVoice = useVoiceToggle(myGuid, (error) => setToast(t(chatErrorKey(error))));

  // 对讲：只有今天上班的这家店的门店群有。底部停在打字还是按住说话，记住上一次的选择。
  const intercom = useRoomIntercom(conversation);
  const intercomPanel = useIntercomStore((state) => state.panel);
  const intercomToast = useIntercomStore((state) => state.toast);
  const { open: openIntercom } = useIntercomActions();
  useEffect(() => {
    if (!intercomToast) return;
    setToast(t(intercomToast.key, intercomToast.params));
    showIntercomToast(null);
  }, [intercomToast, t]);
  const blockedReason = describeBlocked(t, detail.data);
  // 全员禁言只禁文字：对讲开着时底部直接是按住说话，没有「打字」。
  const showIntercomPanel = intercom.openHere && (intercomPanel || Boolean(blockedReason));
  const switchToIntercom = () => {
    Keyboard.dismiss();
    if (intercom.openHere) return setIntercomPanel(true);
    // 关着的时候点对讲机按钮：立即开，不用再确认；开成以后底部停在按住说话。
    void openIntercom(intercom.conversationId).then((result) => {
      if (!result.ok && result.errorKey) setToast(t(result.errorKey));
    });
  };

  const members = detail.data?.members;
  const context = useMemo<RoomRowContext>(
    () => ({
      t,
      myGuid,
      myName,
      managerGuids: new Set(members?.filter((member) => member.isManager).map((member) => member.userGuid.toLowerCase())),
      isAnnouncement: conversation?.kind === "announcement",
      onMessagePress: (message) => setSheet({ type: "message", message }),
      onPendingPress: (item) => setSheet({ type: "pending", pending: item }),
      onMentionPerson: (person) => {
        setPicked((current) => [...current, person]);
        setText((current) => insertMention(current, null, person));
        inputRef.current?.focus();
      },
      onOpenImage: (uri, message) => setSheet({ type: "image", uri, message }),
      onToggleVoice: toggleVoice,
    }),
    [conversation?.kind, members, myGuid, myName, t, toggleVoice],
  );

  // 倒序列表：第一行在最下面。
  const rows = useMemo(
    () => buildRoomRows(messages.data?.items ?? [], pending ?? [], myGuid).reverse(),
    [messages.data, myGuid, pending],
  );
  const { awayFromBottom, hasNew, onScroll, scrollToBottom } = useNewMessageHint(messages.data?.items, myGuid, listRef);

  const sendFile = (file: AttachmentFile) => {
    void sender.sendFile(conversationId, file);
    scrollToBottom(false);
  };
  const pick = async (source: "camera" | "library") => {
    const problem = await pickPhotos(source, sendFile);
    if (problem) setToast(t(problem));
  };

  const changeText = (next: string) => {
    const at = members?.length ? findMentionTrigger(text, next) : null;
    setText(next);
    if (at !== null) setSheet({ type: "mention", at });
  };

  const send = () => {
    const body = text.trim();
    if (!body) return;
    void sender.send(conversationId, { body, replyTo: reply, mentions: activeMentions(body, picked) });
    setText("");
    setReply(null);
    setPicked([]);
    scrollToBottom(false);
  };

  if (isConversationGone(detail.error)) {
    return (
      <>
        <ChatHeader title={conversation ? titleOf(t, conversation) : t("title")} onBack={onBack} />
        <EmptyState title={t("room.gone")} description={t("room.goneHint")} actionLabel={t("common:actions.back")} onAction={onBack} />
      </>
    );
  }

  const renderList = () => {
    if (messages.isLoading) return <ActivityIndicator style={styles.placeholder} color={HB_COLORS.action} />;
    if (messages.isError && !messages.data) {
      return (
        <View style={styles.placeholder}>
          <EmptyState
            title={t("room.loadFailed")}
            description={t(chatErrorKey(messages.error))}
            actionLabel={t("common:actions.retry")}
            onAction={() => void messages.refetch()}
          />
        </View>
      );
    }
    if (rows.length === 0) return <View style={styles.placeholder}><EmptyState title={t("room.empty")} /></View>;
    return (
      <FlatList
        ref={listRef}
        inverted
        data={rows}
        keyExtractor={(row) => row.key}
        renderItem={({ item }) => <RoomRowView row={item} context={context} />}
        style={styles.fill}
        contentContainerStyle={styles.listContent}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={64}
        // 往上看历史时，下面来了新消息不跳动；停在底部时跟着滚。
        maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: AWAY_FROM_BOTTOM }}
        onEndReached={() => void loadOlder()}
        onEndReachedThreshold={0.6}
        ListFooterComponent={loadingOlder ? <ActivityIndicator style={styles.older} color={HB_COLORS.action} /> : undefined}
      />
    );
  };

  return (
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ChatHeader
        title={conversation ? titleOf(t, conversation) : t("title")}
        subtitle={conversation ? `${t("room.memberCount", { count: conversation.memberCount })} · ${t(`room.kinds.${conversation.kind}`)}` : undefined}
        onBack={onBack}
        right={
          conversation ? (
            <HeaderButton icon="dots-horizontal" label={t("info.title")} onPress={() => router.push(buildChatInfoHref(conversationId) as Href)} />
          ) : null
        }
      />
      {detail.data?.notice ? (
        <NoticeBar text={detail.data.notice} onPress={(notice) => setSheet({ type: "notice", text: notice })} />
      ) : null}
      <IntercomBar intercom={intercom} managerGuids={context.managerGuids} onMessage={(key) => setToast(t(key))} />
      <ConnectionBar />
      <View style={styles.fill}>
        {renderList()}
        {awayFromBottom && hasNew ? (
          <Pressable accessibilityRole="button" onPress={() => scrollToBottom(true)} style={styles.newMessages}>
            <MaterialCommunityIcons name="arrow-down" size={16} color={HB_COLORS.action} />
            <Text style={styles.newMessagesText}>{t("room.newMessages")}</Text>
          </Pressable>
        ) : null}
      </View>
      {showIntercomPanel ? (
        <IntercomPanel
          intercom={intercom}
          canType={!blockedReason}
          managerGuids={context.managerGuids}
          onType={() => setIntercomPanel(false)}
        />
      ) : (
        <ChatComposer
          inputRef={inputRef}
          text={text}
          reply={reply}
          myGuid={myGuid}
          blockedReason={blockedReason}
          onChangeText={changeText}
          onCancelReply={() => setReply(null)}
          onSend={send}
          canMention={Boolean(members?.length)}
          intercom={intercom.usable ? { active: intercom.openHere, onPress: switchToIntercom } : null}
          onMention={() => setSheet({ type: "mention", at: null })}
          onPickPhotos={(source) => void pick(source)}
          onVoice={sendFile}
          onVoiceProblem={(problem) => setToast(t(problem))}
        />
      )}

      {sheet?.type === "mention" ? (
        <MentionSheet
          members={(members ?? []).filter((member) => !isSameUser(member.userGuid, myGuid))}
          onDismiss={closeSheet}
          onPick={(member) => {
            setPicked((current) => [...current, member]);
            setText((current) => insertMention(current, sheet.at, member));
            closeSheet();
          }}
        />
      ) : null}
      {sheet?.type === "notice" ? (
        <BusinessSheet visible title={t("room.notice")} onDismiss={closeSheet}>
          <Text selectable style={styles.noticeFull}>{sheet.text}</Text>
        </BusinessSheet>
      ) : null}
      {sheet?.type === "pending" ? (
        <ActionSheet
          title={t(chatErrorKeyOfCode(sheet.pending.errorCode))}
          onDismiss={closeSheet}
          actions={[
            { icon: "refresh", label: t("actions.retry"), run: () => void sender.retry(conversationId, sheet.pending) },
            { icon: "delete-outline", label: t("actions.discard"), danger: true, run: () => sender.discard(conversationId, sheet.pending) },
          ]}
        />
      ) : null}
      {sheet?.type === "message" ? (
        <ActionSheet
          title={sheet.message.sender?.displayName ?? t("unknownPerson")}
          subtitle={describeRoomTime(t, sheet.message.createdAt, new Date())}
          onDismiss={closeSheet}
          actions={messageActions(sheet.message)}
        />
      ) : null}
      {sheet?.type === "image" ? (
        <ImagePreviewModal
          uri={sheet.uri}
          title={sheet.message.sender?.displayName ?? t("unknownPerson")}
          subtitle={describeRoomTime(t, sheet.message.createdAt, new Date())}
          onClose={closeSheet}
        />
      ) : null}
      <Snackbar visible={Boolean(toast)} duration={2500} onDismiss={() => setToast("")}>{toast}</Snackbar>
    </KeyboardAvoidingView>
  );

  function messageActions(message: ChatMessage): SheetAction[] {
    const actions: SheetAction[] = [];
    const author = message.sender;
    const mine = isSameUser(author?.userGuid, myGuid);
    if (detail.data?.permissions.canSend) {
      actions.push({
        icon: "reply",
        label: t("actions.reply"),
        run: () => {
          const content = message.kind === "text" ? message.body : (message.payload?.name as string | undefined) ?? null;
          setReply({ seq: message.seq, kind: message.kind, sender: author, text: content, recalled: false });
          inputRef.current?.focus();
        },
      });
      if (author && !mine) {
        actions.push({
          icon: "at",
          label: t("actions.mention", { name: author.displayName }),
          run: () => context.onMentionPerson(author),
        });
      }
    }
    if (message.kind === "text") {
      actions.push({
        icon: "content-copy",
        label: t("actions.copy"),
        run: () => void Clipboard.setStringAsync(describeBody(t, message)).then(() => setToast(t("actions.copied"))),
      });
    }
    const inWindow = Date.now() - Date.parse(message.createdAt) < RECALL_WINDOW_MS;
    if (detail.data?.permissions.canManage || (mine && inWindow)) {
      actions.push({
        icon: "undo",
        label: t("actions.recall"),
        danger: true,
        run: () => void recall(message).catch((error: unknown) => setToast(t(chatErrorKey(error)))),
      });
    }
    return actions;
  }
}

/** 点一下播放，再点一下停。离开聊天页、切到后台都停掉。 */
function useVoiceToggle(myGuid: string, onError: (error: unknown) => void) {
  const loadUrl = useLoadAttachmentUrl();
  const reportError = useRef(onError);
  useEffect(() => {
    reportError.current = onError;
  });
  useEffect(() => {
    void loadHeardVoices(myGuid);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") stopVoice();
    });
    return () => {
      subscription.remove();
      stopVoice();
    };
  }, [myGuid]);

  return useCallback(
    (message: ChatMessage, attachment: AttachmentInfo) => {
      if (useVoicePlayer.getState().messageId === message.id) {
        stopVoice();
        return;
      }
      playVoice(message.id, attachment.durationMs, () => loadUrl(attachment.attachmentId)).then(
        () => markVoiceHeard(myGuid, message.id),
        (error: unknown) => reportError.current(error),
      );
    },
    [loadUrl, myGuid],
  );
}

function describeBlocked(t: (key: string) => string, detail: ConversationDetail | undefined): string | null {
  // 群信息还没回来时先让人打字，不能发的由服务端拦。
  if (!detail || detail.permissions.canSend) return null;
  if (!detail.conversation.isMember) return t("composer.notMember");
  return t(detail.conversation.kind === "announcement" ? "composer.announcementOnly" : "composer.mutedAll");
}

/** 正在看前面的消息时来了新消息，给个提示，点一下回到底部。 */
function useNewMessageHint(
  items: readonly ChatMessage[] | undefined,
  myGuid: string,
  listRef: React.RefObject<FlatListInstance | null>,
) {
  const [awayFromBottom, setAway] = useState(false);
  const [hasNew, setHasNew] = useState(false);
  const latest = items?.[items.length - 1];
  const latestSeq = items ? lastSeqOf(items) : 0;
  const seenSeq = useRef(0);
  // 打卡卡片不算未读，来了也不提示有新消息。
  const fromOthers = latest?.kind !== "punch" && !isSameUser(latest?.sender?.userGuid, myGuid);

  useEffect(() => {
    if (awayFromBottom && seenSeq.current > 0 && latestSeq > seenSeq.current && fromOthers) setHasNew(true);
    if (!awayFromBottom) setHasNew(false);
    seenSeq.current = latestSeq;
  }, [awayFromBottom, fromOthers, latestSeq]);

  return {
    awayFromBottom,
    hasNew,
    onScroll: (event: { nativeEvent: { contentOffset: { y: number } } }) =>
      setAway(event.nativeEvent.contentOffset.y > AWAY_FROM_BOTTOM),
    scrollToBottom: (animated: boolean) => listRef.current?.scrollToOffset({ offset: 0, animated }),
  };
}

function NoticeBar({ text, onPress }: { text: string; onPress: (text: string) => void }) {
  const { t } = useAppTranslation("chat");
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onPress(text)}
      style={({ pressed }) => [styles.notice, pressed && styles.pressed]}
    >
      <MaterialCommunityIcons name="bullhorn-outline" size={18} color={HB_COLORS.warning} />
      <Text style={styles.noticeText} numberOfLines={1}>{t("room.noticeInline", { text: text.replace(/\s+/g, " ") })}</Text>
      <MaterialCommunityIcons name="chevron-right" size={18} color={HB_COLORS.warning} />
    </Pressable>
  );
}

interface SheetAction {
  icon: React.ComponentProps<typeof MaterialCommunityIcons>["name"];
  label: string;
  danger?: boolean;
  run: () => void;
}

function ActionSheet({ title, subtitle, actions, onDismiss }: {
  title: string;
  subtitle?: string;
  actions: SheetAction[];
  onDismiss: () => void;
}) {
  return (
    <BusinessSheet visible title={title} subtitle={subtitle} onDismiss={onDismiss}>
      {actions.map(({ icon, label, danger, run }) => (
        <Pressable
          key={label}
          accessibilityRole="button"
          onPress={() => {
            onDismiss();
            run();
          }}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <MaterialCommunityIcons name={icon} size={22} color={danger ? HB_COLORS.danger : HB_COLORS.textPrimary} />
          <Text style={[styles.actionText, danger && styles.actionDanger]} numberOfLines={1}>{label}</Text>
        </Pressable>
      ))}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 40,
    marginHorizontal: HB_SPACING.sm,
    marginBottom: 6,
    paddingHorizontal: 10,
    borderRadius: HB_RADIUS.control,
    backgroundColor: CHAT_COLORS.noticeBackground,
  },
  noticeText: { flex: 1, fontSize: 14, lineHeight: 20, color: HB_COLORS.warning },
  noticeFull: { fontSize: 16, lineHeight: 24, color: HB_COLORS.textPrimary },
  listContent: { paddingVertical: HB_SPACING.sm },
  older: { paddingVertical: HB_SPACING.md },
  placeholder: { flex: 1, justifyContent: "center" },
  newMessages: {
    position: "absolute",
    right: HB_SPACING.sm,
    bottom: HB_SPACING.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.white,
  },
  newMessagesText: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.action },
  action: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 48 },
  actionText: { flex: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  actionDanger: { color: HB_COLORS.danger },
  pressed: { opacity: 0.6 },
});
