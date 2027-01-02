// 聊天页：文字、引用、@成员、已读人数、撤回、置顶、按人禁言，门店群顶上还有排班那一行。私聊也是这一页，没有 @、置顶和禁言。整页全屏，不显示底部导航（primary-navigation.ts 的前缀表）。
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
  useWindowDimensions,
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
import { CallPersonSheet } from "./call-person-sheet";
import { isInCall, useCallStore } from "./call-store";
import { pickFiles } from "./chat-files";
import { chatApi } from "./client";
import { ChatComposer, useKeyboardVisible } from "./composer";
import { canFindAnyone, describeDirectBlock, describeStores, isDirect as isDirectKind } from "./direct";
import { DirectIntro } from "./direct-intro";
import { describeBody, describeRoomTime, titleOf } from "./display";
import type { AttachmentInfo } from "./attachments";
import { chatErrorKey, chatErrorKeyOfCode, isConversationGone, isPinLimit } from "./errors";
import { loadHeardVoices, markVoiceHeard } from "./heard-voices";
import {
  useCanDirect,
  useChatAccess,
  useChatCache,
  useChatMe,
  useChatRoom,
  useConversations,
  useLoadAttachmentUrl,
  useMarkRoomRead,
  useMyGuid,
  useRoster,
} from "./hooks";
import { TextSheet } from "./info-screen";
import { setIntercomPanel, showIntercomToast } from "./intercom-runtime";
import { useIntercomStore } from "./intercom-store";
import { IntercomBar, IntercomPanel } from "./intercom-views";
import { useGoBack } from "./manage-page";
import { activeMentions, findMentionTrigger, insertMention } from "./mentions";
import { MentionSheet } from "./mention-sheet";
import { RoomRowView, type RoomRowContext } from "./message-row";
import { isSameUser, lastSeqOf } from "./messages";
import { describeMyMute, listMessageActions, muteRefreshDelay, type MessageAction } from "./mute";
import { MemberActionsSheet } from "./mute-views";
import { PinBarView, PinListSheet } from "./pin-views";
import { describePinBar, isPinFull, type PinBar } from "./pins";
import { buildRoomRows, loadedRowsOf, stalledSide, type LoadedRows, type RoomRow } from "./room-rows";
import { addDays, describeRosterLine, seenOf, unseenChanges, weekStartOf, type RosterChange, type RosterTarget } from "./roster";
import { describeRosterPin, rosterStampOf } from "./roster-card";
import { RosterPinCardView } from "./roster-card-views";
import { loadRosterFold, loadRosterSeen, markRosterSeen, setRosterFold, useRosterFold, useRosterSeen } from "./roster-seen";
import { RosterRow, RosterSheet } from "./roster-views";
import { buildChatInfoHref, buildDirectInfoHref, MAX_NOTICE_LENGTH, normalizeConversationId, normalizeSeq } from "./routes";
import { setTranslateOn, useTranslatePrefs } from "./translate-prefs";
import { NoticeSheet, useTranslateIntro } from "./translate-views";
import { translationMenuOf, type TranslationTarget } from "./translation";
import type { AttachmentFile, ChatMessage, ChatPerson, ChatReply, ConversationDetail, PendingMessage } from "./types";
import { ChatHeader, ChatPage, ChatTag, ConnectionBar, ConversationAvatar, HeaderButton } from "./ui";
import { useCanCall } from "./use-call";
import { useIntercomActions, useRoomIntercom } from "./use-intercom";
import { useMessageJump } from "./use-message-jump";
import { useOpenFile } from "./use-open-file";
import { useCanTranslate, useDraftTranslation, useRoomTranslations } from "./use-translate";
import { playVoice, stopVoice, useVoicePlayer } from "./voice-player";

/** 离底部超过这么远，算在看前面的消息。 */
const AWAY_FROM_BOTTOM = 160;
/** 停在底部时跟着新消息滚；往上看时下面来了新消息不跳动。 */
const FOLLOW_LATEST = { minIndexForVisible: 0, autoscrollToTopThreshold: AWAY_FROM_BOTTOM } as const;
/** 在看以前的一段（从置顶跳过去的）：往下接更新的消息时画面不动，也不自动滚到底。 */
const HOLD_POSITION = { minIndexForVisible: 0 } as const;
/** 屏幕比这矮算小屏：开着翻译打字时，上下两格各只给两行，还要收起排班和置顶。 */
const SMALL_SCREEN_HEIGHT = 700;

type Sheet =
  | { type: "message"; message: ChatMessage }
  | { type: "pending"; pending: PendingMessage }
  /** at：输入框里 @ 的位置；从「+」面板点进来的没有，加在最后。inEnglish：在下面那一格英文里打的 @。 */
  | { type: "mention"; at: number | null; inEnglish?: boolean }
  | { type: "notice"; text: string }
  /** 置顶列表。warning：最上面要提醒的一句话（满了、没取消成）。 */
  | { type: "pins"; warning: string | null }
  | { type: "editNotice" }
  /** 长按消息点了「禁言 某某」。只记编号，人从最新的成员列表里找。 */
  | { type: "mute"; userGuid: string }
  /** 点了别人的头像，或者私聊右上角的电话：发消息 / 视频通话 / 语音通话 / @他。 */
  | { type: "person"; person: ChatPerson }
  /** 排班弹层。changes 是点开那一刻没看过的变化：点开就算看过了，红点和「已改」留到关掉为止。 */
  | { type: "roster"; changes: readonly RosterChange[]; target?: RosterTarget }
  | { type: "image"; uri: string; message: ChatMessage };

export function ChatRoomScreen() {
  const { t } = useAppTranslation("chat");
  const params = useLocalSearchParams<{ id?: string; seq?: string }>();
  const conversationId = normalizeConversationId(params.id);
  const myGuid = useMyGuid();
  const allowed = useChatAccess();
  const goBack = useGoBack();

  return (
    <ChatPage>
      {allowed && conversationId ? (
        // 换群或换账号时整页重来，不留上一个群的草稿和滚动位置。
        <ChatRoom key={`${myGuid}:${conversationId}`} conversationId={conversationId} targetSeq={normalizeSeq(params.seq)} onBack={goBack} />
      ) : (
        <>
          <ChatHeader title={t("title")} onBack={goBack} />
          <EmptyState title={allowed ? t("room.gone") : t("notAllowed")} />
        </>
      )}
    </ChatPage>
  );
}

function ChatRoom({ conversationId, targetSeq, onBack }: {
  conversationId: string;
  /** 从「查找聊天记录」点回来要跳到的那条。 */
  targetSeq: number | null;
  onBack: () => void;
}) {
  const router = useRouter();
  const { t } = useAppTranslation(["chat", "common"]);
  const myGuid = useMyGuid();
  // 自己头像上的字和别人看到的一致，所以用群聊里的名字；还没取到时先用登录账号的。
  const accountName = useAuthStore((state) => state.user?.fullName || state.user?.username) ?? "";
  const me = useChatMe().data;
  const myName = me?.displayName || accountName;
  const { detail, messages, pending, loadOlder, loadingOlder, sender, recall } = useChatRoom(conversationId);
  const cache = useChatCache();
  useMarkRoomRead(conversationId, messages.data?.items);
  // 从列表点进来时群名已经有了，不用等群信息取回来。
  const listed = useConversations().data?.find((item) => item.id === conversationId);
  const conversation = listed ?? detail.data?.conversation;
  const isDirect = isDirectKind(conversation);
  const peer = conversation?.peer ?? null;
  const directBlock = detail.data?.direct?.block ?? null;

  const listRef = useRef<FlatListInstance>(null);
  const inputRef = useRef<TextInputInstance>(null);
  const [text, setText] = useState("");
  const [reply, setReply] = useState<ChatReply | null>(null);
  const [picked, setPicked] = useState<ChatPerson[]>([]);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [toast, setToast] = useState("");
  const closeSheet = () => setSheet(null);

  const openFile = useOpenFile((key) => setToast(t(key)));
  const toggleVoice = useVoiceToggle(myGuid, (error) => setToast(t(isInCall() ? "call.errors.duringCall" : chatErrorKey(error))));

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
  // 自己被按人禁言：输入栏换成一行字，到点自己恢复。别的不能发言的原因照旧。
  const myMute = detail.data?.myMute ?? null;
  useMuteExpiry(myMute?.until, Math.max(detail.dataUpdatedAt, detail.errorUpdatedAt), detail.refetch);
  const blockedReason = myMute ? describeMyMute(t, myMute, new Date(), "composer") : describeBlocked(t, detail.data);
  /** 「你没有接收对方的消息」右边的「恢复」：和私聊信息里那个开关是同一个接口。 */
  const resumeReceiving = () =>
    void chatApi
      .setReceiving(conversationId, true)
      .then(cache.setDetail)
      .catch((error: unknown) => setToast(t(chatErrorKey(error))));
  // 全员禁言、按人禁言都只禁文字：对讲开着时底部直接是按住说话，没有「打字」。
  // 正在通话时对讲暂停，底部回到打字。
  const inCall = useCallStore((state) => state.live !== null && state.live.stage !== "over");
  const showIntercomPanel = intercom.openHere && !inCall && (intercomPanel || Boolean(blockedReason));
  const switchToIntercom = () => {
    Keyboard.dismiss();
    if (intercom.openHere) return setIntercomPanel(true);
    // 关着的时候点对讲机按钮：立即开，不用再确认；开成以后底部停在按住说话。
    void openIntercom(intercom.conversationId).then((result) => {
      if (!result.ok && result.errorKey) setToast(t(result.errorKey));
    });
  };

  const members = detail.data?.members;

  // ---- 中英翻译。没开放时菜单、输入框和群公告里都没有。第一次用先说明文字会发到外面去。
  const canTranslate = useCanTranslate();
  const { ask: askToTranslate, sheet: translateIntro } = useTranslateIntro();
  const { entries: translations, translator } = useRoomTranslations(conversationId, (error) => setToast(t(chatErrorKey(error))));
  const translatePrefs = useTranslatePrefs(myGuid);
  const translating = canTranslate && !blockedReason && translatePrefs.on.includes(conversationId);
  const draft = useDraftTranslation({
    conversationId,
    on: translating,
    text,
    mentionNames: activeMentions(text, picked).map((person) => person.displayName),
  });
  const smallScreen = useWindowDimensions().height < SMALL_SCREEN_HEIGHT;
  const keyboardVisible = useKeyboardVisible();
  /** 小屏弹着键盘、输入框又分成两格时，消息只剩一两行：先让出排班和置顶，收起键盘就回来。 */
  const hidesTopCard = smallScreen && keyboardVisible && translating && draft.view.type !== "none";
  const translateMessage = useCallback(
    (message: ChatMessage, target: TranslationTarget) => void translator.translate(conversationId, message.seq, message.body ?? "", target),
    [conversationId, translator],
  );

  // 跳到置顶的消息。rowsRef 是现在显示出来的行，下面每次重画后写进去。
  const rowsRef = useRef<readonly RoomRow[]>([]);
  const jump = useMessageJump({ conversationId, listRef, rowsRef, onProblem: (error) => setToast(t(chatErrorKey(error))) });
  const { jumpTo } = jump;
  useEffect(() => {
    if (targetSeq === null) return;
    // 用完就从地址里去掉，下次再点同一条才会再跳。
    router.setParams({ seq: undefined });
    void jumpTo(targetSeq);
  }, [jumpTo, router, targetSeq]);
  const pinBar = describePinBar(t, detail.data, myGuid);
  const pins = detail.data?.pins;
  const pinnedSeqs = useMemo(() => new Set(pins?.map((pin) => pin.message.seq)), [pins]);

  // ---- 排班（只有门店群有）。顶上置顶一张卡片，显示最新的排班；和本机记下的「上次看到的样子」比，有没看过的变化就标出来。
  const roster = useRoster(conversationId, conversation?.kind === "store").data;
  const hasRoster = Boolean(roster?.weeks.length);
  const rosterSeen = useRosterSeen(myGuid, conversationId);
  const rosterFold = useRosterFold(myGuid, conversationId);
  useEffect(() => {
    if (!hasRoster) return;
    void loadRosterSeen(myGuid, conversationId);
    void loadRosterFold(myGuid, conversationId);
  }, [conversationId, hasRoster, myGuid]);
  const rosterChanges = useMemo(
    () => (roster && rosterSeen ? unseenChanges(roster, rosterSeen, myGuid) : []),
    [myGuid, roster, rosterSeen],
  );
  const rosterLine = roster ? describeRosterLine(t, roster, rosterChanges, myGuid) : null;
  // 排班每变一次、每换一周，版本就不一样：自己切过的「本周 | 下周」和「收起」都只对当时那一版算数。
  const rosterStamp = roster ? rosterStampOf(roster) : "";
  const [pickedWeek, setPickedWeek] = useState<{ weekStart: string; stamp: string } | null>(null);
  const rosterPin = roster
    ? describeRosterPin(t, roster, rosterChanges, myGuid, pickedWeek?.stamp === rosterStamp ? pickedWeek.weekStart : null, new Date())
    : null;
  // 自己收起过的一直收着；之后排班有了没看过的变化，自动展开一次（再收起就记成新的版本）。
  // 打字的时候也收成一行，给聊天腾地方，收起键盘就回来。
  const rosterFoldedByMe = rosterFold === undefined || (rosterFold !== null && (rosterChanges.length === 0 || rosterFold === rosterStamp));
  const canOpenAttendance = useAuthStore(
    (state) => state.access.canViewAttendanceManagement || state.access.canViewAttendancePersonal,
  );
  const openRoster = (target?: RosterTarget) => {
    if (!roster) return;
    setSheet({ type: "roster", changes: rosterChanges, target });
    // 上次的记录读出来以后才记「看过了」，免得把还没比过的变化直接盖掉。
    if (rosterSeen) markRosterSeen(myGuid, conversationId, seenOf(roster, myGuid));
  };
  // 灰字提示后面的「查看」也走它。放进 ref：排班一变就换函数的话，每一行消息都要跟着重画。
  const openRosterRef = useRef(openRoster);
  useEffect(() => {
    openRosterRef.current = openRoster;
  });
  /** 完整的排班页：能管考勤的去考勤管理，其余去我的考勤，都直接停在排班上。 */
  const openFullRoster = () => {
    closeSheet();
    const management = useAuthStore.getState().access.canViewAttendanceManagement;
    router.push({
      pathname: management ? "/(shell)/attendance-management" : "/(shell)/attendance-personal",
      params: { view: "roster" },
    } as Href);
  };

  // 公司公告群不能打电话。对方已经收不到、或者两边有一边不接收时，私聊里也没有电话按钮。
  const canCallHere =
    useCanCall() && conversation !== undefined && conversation.kind !== "announcement" && conversation.isMember && directBlock === null;
  // 点群里的头像能弹出卡片：能打电话，或者能发消息。公告群里发言的都是总部，店员和店长找不了，就不弹一张点不动的卡片。
  const canMessageHere = useCanDirect() && me !== undefined && (conversation?.kind !== "announcement" || canFindAnyone(me));
  const opensPerson = !isDirect && (canCallHere || canMessageHere);

  const context = useMemo<RoomRowContext>(
    () => ({
      t,
      myGuid,
      myName,
      managerGuids: new Set(members?.filter((member) => member.isManager).map((member) => member.userGuid.toLowerCase())),
      isAnnouncement: conversation?.kind === "announcement",
      isDirect,
      onMessagePress: (message) => setSheet({ type: "message", message }),
      onPendingPress: (item) => setSheet({ type: "pending", pending: item }),
      onMentionPerson: (person) => {
        setPicked((current) => [...current, person]);
        setText((current) => insertMention(current, null, person));
        inputRef.current?.focus();
      },
      onPersonPress: opensPerson ? (person) => setSheet({ type: "person", person }) : undefined,
      onOpenImage: (uri, message) => setSheet({ type: "image", uri, message }),
      onToggleVoice: toggleVoice,
      onOpenFile: openFile,
      onJumpTo: (seq) => void jumpTo(seq),
      roster,
      onOpenRoster: hasRoster ? (target) => openRosterRef.current(target) : undefined,
      onHideTranslation: (message) => translator.hide(conversationId, message.seq),
      onRetryTranslation: (message) => {
        const failed = cache.getTranslation(conversationId, message.seq);
        if (failed) translateMessage(message, failed.target);
      },
    }),
    [
      cache,
      conversation?.kind,
      conversationId,
      hasRoster,
      isDirect,
      jumpTo,
      members,
      myGuid,
      myName,
      openFile,
      opensPerson,
      roster,
      t,
      toggleVoice,
      translateMessage,
      translator,
    ],
  );

  // 倒序列表：第一行在最下面。在看以前的一段时显示那一段，没发出去的消息先不显示（它们属于最新那头）。
  const past = jump.past;
  const rows = useMemo(
    () => buildRoomRows((past ?? messages.data)?.items ?? [], past ? [] : pending ?? [], myGuid, past?.hasNewer).reverse(),
    [messages.data, myGuid, past, pending],
  );
  useLoadPastHiddenRows((past ?? messages.data)?.items, rows, jump.epoch, past ? jump.loadingOlder : loadingOlder, {
    older: past ? jump.loadOlder : loadOlder,
    // 连着最新的那份不用往后翻，新消息自己会来。
    newer: past ? jump.loadNewer : undefined,
  });
  useEffect(() => {
    rowsRef.current = rows;
  });
  const { awayFromBottom, hasNew, onScroll } = useNewMessageHint(messages.data?.items, myGuid, Boolean(past), jump.epoch);

  const sendFile = (file: AttachmentFile) => {
    void sender.sendFile(conversationId, file);
    jump.backToLatest(false);
  };
  const pick = async (source: "camera" | "library") => {
    const problem = await pickPhotos(source, sendFile);
    if (problem) setToast(t(problem));
  };
  const maxFileBytes = me?.maxFileBytes ?? 0;
  const pickLocalFiles = async () => {
    const problem = await pickFiles(maxFileBytes, sendFile);
    if (problem) setToast(t(problem, { limit: Math.floor(maxFileBytes / 1024 / 1024) }));
  };

  // 私聊里只有对方一个人，不用 @。
  const canMention = !isDirect && Boolean(members?.length);
  const changeText = (next: string) => {
    const at = canMention ? findMentionTrigger(text, next) : null;
    setText(next);
    if (at !== null) setSheet({ type: "mention", at });
  };
  /** 直接改下面那一格的英文，里面也能 @ 人。 */
  const changeEnglish = (next: string) => {
    const previous = "english" in draft.view ? draft.view.english : "";
    const at = canMention ? findMentionTrigger(previous, next) : null;
    draft.edit(next);
    if (at !== null) setSheet({ type: "mention", at, inEnglish: true });
  };

  /** 开着翻译时发出去的是下面那一格的英文；没翻成时可以选「直接发中文」。 */
  const send = (body: string | null = translating ? draft.outgoing : text.trim()) => {
    if (!body) return;
    void sender.send(conversationId, { body, replyTo: reply, mentions: activeMentions(body, picked) });
    setText("");
    setReply(null);
    setPicked([]);
    jump.backToLatest(false);
  };

  // ---- 置顶
  const [pinBusy, setPinBusy] = useState(false);
  const openPins = (warning: string | null = null) => setSheet({ type: "pins", warning });
  const pinLimitText = () => t("pins.limit", { limit: detail.data?.pinLimit ?? 0 });
  /** 置顶、取消置顶成功都拿到最新的群信息。 */
  const changePin = async (action: () => Promise<ConversationDetail>) => {
    if (pinBusy) return;
    setPinBusy(true);
    try {
      const next = await action();
      cache.setDetail(next);
      const empty = next.pins.length === 0 && !next.notice;
      // 置顶列表还开着：清掉上面的提醒；最后一条也取消了、没东西可看，就收起来。
      setSheet((current) => (current?.type !== "pins" ? current : empty ? null : { type: "pins", warning: null }));
    } catch (error) {
      // 满了：打开列表，让人先取消一条。
      if (isPinLimit(error)) return openPins(pinLimitText());
      const problem = t(chatErrorKey(error));
      // 置顶列表开着时页面上的提示会被弹层挡住，所以列表里也写一遍。
      setToast(problem);
      setSheet((current) => (current?.type === "pins" ? { type: "pins", warning: problem } : current));
    } finally {
      setPinBusy(false);
    }
  };
  const pin = (message: ChatMessage) => {
    // 本机先看一眼满没满，省一次请求；没满的照常发，最终由服务端判断。
    if (detail.data && isPinFull(detail.data)) return openPins(pinLimitText());
    void changePin(() => chatApi.pinMessage(conversationId, message.seq));
  };
  // 长按消息点了「禁言 某某」：人从最新的成员列表里找，被移出去了就不弹。
  const muting = sheet?.type === "mute" ? members?.find((member) => isSameUser(member.userGuid, sheet.userGuid)) : undefined;
  const openPinned = (seq: number) => {
    closeSheet();
    void jumpTo(seq);
  };

  if (isConversationGone(detail.error)) {
    return (
      <>
        <ChatHeader title={conversation ? titleOf(t, conversation) : t("title")} onBack={onBack} />
        <EmptyState title={t("room.gone")} description={t(isDirect ? "direct.goneHint" : "room.goneHint")} actionLabel={t("common:actions.back")} onAction={onBack} />
      </>
    );
  }

  const renderList = () => {
    if (past) return renderRows();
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
    if (rows.length === 0) {
      return <View style={styles.placeholder}>{peer ? <DirectIntro peer={peer} /> : <EmptyState title={t("room.empty")} />}</View>;
    }
    return renderRows();
  };

  const renderRows = () => (
    <FlatList
      // 开窗口、点「回到最新」时重新挂一次：滚动位置清零，第一行（最下面）就是要看的那条。
      key={jump.epoch}
      ref={listRef}
      inverted
      data={rows}
      keyExtractor={(row) => row.key}
      renderItem={({ item }) => (
        <RoomRowView
          row={item}
          context={context}
          pinned={item.type === "message" && pinnedSeqs.has(item.message.seq)}
          highlighted={item.type !== "time" && item.type !== "pending" && item.message.seq === jump.highlightSeq}
          translation={item.type === "message" ? translations[item.message.seq] : undefined}
        />
      )}
      style={styles.fill}
      contentContainerStyle={styles.listContent}
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      onScroll={(event) => {
        onScroll(event);
        jump.onScrolled(event.nativeEvent.contentOffset.y > AWAY_FROM_BOTTOM);
      }}
      onScrollBeginDrag={jump.onDragged}
      scrollEventThrottle={64}
      maintainVisibleContentPosition={past ? HOLD_POSITION : FOLLOW_LATEST}
      onEndReached={() => void (past ? jump.loadOlder() : loadOlder())}
      onEndReachedThreshold={0.6}
      // 倒序列表的「开头」在最下面：在看以前的一段时，滑到最下面往后接更新的消息。
      onStartReached={past ? () => void jump.loadNewer() : undefined}
      onStartReachedThreshold={0.6}
      // 要滚去的那一行还没画过、量不出位置时会走这里（不接的话列表会直接报错）。
      onScrollToIndexFailed={jump.onScrollFailed}
      ListFooterComponent={
        (past ? jump.loadingOlder : loadingOlder) ? <ActivityIndicator style={styles.older} color={HB_COLORS.action} /> : undefined
      }
    />
  );

  // 右下角的小按钮：在看以前的一段、或者跳上去以后离开了底部，给「回到最新」；这期间来了新消息就写「有新消息」。
  const showLatestButton = Boolean(past) || (awayFromBottom && (hasNew || jump.jumped));

  return (
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ChatHeader
        title={conversation ? titleOf(t, conversation) : t("title")}
        avatar={conversation && !peer ? <ConversationAvatar conversation={conversation} size={36} /> : undefined}
        tag={directBlock === "peerDisabled" ? <ChatTag tone="plain" label={t("direct.disabledTag")} /> : undefined}
        subtitle={
          peer
            ? describeStores(t, peer) || undefined
            : conversation
              ? `${t("room.memberCount", { count: conversation.memberCount })} · ${t(`room.kinds.${conversation.kind}`)}`
              : undefined
        }
        onBack={onBack}
        right={
          peer ? (
            <>
              {canCallHere ? (
                <HeaderButton
                  icon="phone-outline"
                  label={t("call.actions.openCard", { name: peer.displayName })}
                  onPress={() => setSheet({ type: "person", person: peer })}
                />
              ) : null}
              <HeaderButton icon="dots-horizontal" label={t("direct.info.title")} onPress={() => router.push(buildDirectInfoHref(conversationId) as Href)} />
            </>
          ) : conversation ? (
            <HeaderButton icon="dots-horizontal" label={t("info.title")} onPress={() => router.push(buildChatInfoHref(conversationId) as Href)} />
          ) : null
        }
      />
      {hidesTopCard ? null : rosterLine ? (
        // 排班和置顶摞在同一张卡片里，排班在上：它由系统维护，不占置顶的名额，也取消不掉。
        <View style={styles.topCard}>
          {rosterPin && roster?.today && !keyboardVisible && !rosterFoldedByMe ? (
            <RosterPinCardView
              card={rosterPin}
              onOpen={(date) => openRoster({ weekStart: rosterPin.weekStart, date })}
              onPickWeek={(which) => {
                const thisWeekStart = weekStartOf(roster.today ?? rosterPin.weekStart);
                setPickedWeek({ weekStart: which === "this" ? thisWeekStart : addDays(thisWeekStart, 7), stamp: rosterStamp });
              }}
              onFold={() => setRosterFold(myGuid, conversationId, rosterStamp)}
            />
          ) : (
            <RosterRow
              line={rosterLine}
              onPress={() => openRoster()}
              // 是自己收起来的才给「展开」；打字时收起的，收起键盘自己就回来了。
              onExpand={rosterPin && rosterFold !== undefined && rosterFoldedByMe && !keyboardVisible ? () => setRosterFold(myGuid, conversationId, null) : undefined}
            />
          )}
          {pinBar ? renderPinBar(pinBar, true) : null}
        </View>
      ) : pinBar ? (
        renderPinBar(pinBar, false)
      ) : null}
      <IntercomBar intercom={intercom} managerGuids={context.managerGuids} onMessage={(key) => setToast(t(key))} />
      <ConnectionBar />
      <View style={styles.fill}>
        {renderList()}
        {showLatestButton ? (
          <Pressable accessibilityRole="button" onPress={() => jump.backToLatest(true)} style={styles.newMessages}>
            <MaterialCommunityIcons name="arrow-down" size={16} color={HB_COLORS.action} />
            <Text style={styles.newMessagesText}>{t(hasNew ? "room.newMessages" : "room.backToLatest")}</Text>
          </Pressable>
        ) : null}
      </View>
      {showIntercomPanel ? (
        <IntercomPanel
          intercom={intercom}
          canType={!blockedReason}
          managerGuids={context.managerGuids}
          mute={myMute ? { text: describeMyMute(t, myMute, new Date(), "intercom"), blocked: myMute.intercom } : null}
          onType={() => setIntercomPanel(false)}
        />
      ) : (
        <ChatComposer
          inputRef={inputRef}
          text={text}
          reply={reply}
          myGuid={myGuid}
          blockedReason={blockedReason}
          blockedIcon={myMute ? "message-off-outline" : directBlock === "peerDisabled" ? "account-off-outline" : undefined}
          blockedAction={directBlock === "refusedByMe" ? { label: t("direct.resume"), onPress: resumeReceiving } : null}
          onChangeText={changeText}
          onCancelReply={() => setReply(null)}
          onSend={() => send()}
          translate={
            canTranslate
              ? {
                  on: translating,
                  view: draft.view,
                  canSend: draft.outgoing !== null,
                  compact: smallScreen,
                  onToggle: () =>
                    translating
                      ? setTranslateOn(myGuid, conversationId, false)
                      : askToTranslate(() => setTranslateOn(myGuid, conversationId, true)),
                  onChangeEnglish: changeEnglish,
                  onAgain: draft.again,
                  onSendChinese: () => send(text.trim()),
                }
              : null
          }
          canMention={canMention}
          intercom={intercom.usable && !inCall ? { active: intercom.openHere, onPress: switchToIntercom } : null}
          onMention={() => setSheet({ type: "mention", at: null })}
          onPickPhotos={(source) => void pick(source)}
          onPickFiles={maxFileBytes > 0 ? () => void pickLocalFiles() : null}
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
            if (sheet.inEnglish && "english" in draft.view) draft.edit(insertMention(draft.view.english, sheet.at, member));
            else setText((current) => insertMention(current, sheet.at, member));
            closeSheet();
          }}
        />
      ) : null}
      {sheet?.type === "notice" ? (
        <NoticeSheet conversationId={conversationId} text={sheet.text} onDismiss={closeSheet} />
      ) : null}
      {translateIntro}
      {sheet?.type === "roster" && roster ? (
        <RosterSheet
          view={roster}
          target={sheet.target}
          changes={sheet.changes}
          myGuid={myGuid}
          onDismiss={closeSheet}
          onOpenFull={canOpenAttendance ? openFullRoster : undefined}
        />
      ) : null}
      {sheet?.type === "pins" && detail.data ? (
        <PinListSheet
          detail={detail.data}
          myGuid={myGuid}
          warning={sheet.warning}
          busy={pinBusy}
          onOpen={openPinned}
          onUnpin={(seq) => void changePin(() => chatApi.unpinMessage(conversationId, seq))}
          onReadNotice={() => setSheet({ type: "notice", text: detail.data?.notice ?? "" })}
          onEditNotice={() => setSheet({ type: "editNotice" })}
          onDismiss={closeSheet}
        />
      ) : null}
      {sheet?.type === "editNotice" ? (
        // 和群聊信息页改群公告是同一个弹层、同一个接口。
        <TextSheet
          title={t("room.notice")}
          hint={t("info.noticeHint")}
          initial={detail.data?.notice ?? ""}
          maxLength={MAX_NOTICE_LENGTH}
          multiline
          onDismiss={closeSheet}
          onSave={(notice) =>
            void chatApi
              .updateConversation(conversationId, { notice })
              .then(cache.setDetail)
              .catch((error: unknown) => setToast(t(chatErrorKey(error))))
          }
        />
      ) : null}
      {muting && conversation ? (
        <MemberActionsSheet conversation={conversation} member={muting} startAt="duration" onChanged={cache.setDetail} onDismiss={closeSheet} />
      ) : null}
      {sheet?.type === "person" && conversation ? (
        <CallPersonSheet
          // 私聊没有群名，通话页上就不重复写对方的名字。
          plan={{ conversationId, conversationName: isDirect ? "" : titleOf(t, conversation), people: [sheet.person] }}
          callable={canCallHere}
          inDirect={isDirect}
          // 总部能看自己不在的群，但在那里发不了言，也就不用 @。
          onMention={!isDirect && conversation.isMember ? () => context.onMentionPerson(sheet.person) : undefined}
          onDismiss={closeSheet}
        />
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

  function renderPinBar(bar: PinBar, joined: boolean) {
    return (
      <PinBarView
        bar={bar}
        joined={joined}
        onOpen={() => (bar.kind === "pin" ? void jumpTo(bar.seq) : openPins())}
        onList={() => openPins()}
      />
    );
  }

  /** 长按消息的菜单。有哪几项、按什么顺序在 mute.ts 的 listMessageActions 里定，这里只配图标和做什么。 */
  function messageActions(message: ChatMessage): SheetAction[] {
    const author = message.sender;
    const name = author?.displayName ?? t("unknownPerson");
    const translation = canTranslate ? translationMenuOf(message, translations[message.seq]) : null;
    const copyText = (content: string) => void Clipboard.setStringAsync(content).then(() => setToast(t("actions.copied")));
    const build: Record<MessageAction, () => SheetAction> = {
      reply: () => ({
        icon: "reply",
        label: t("actions.reply"),
        run: () => {
          const content = message.kind === "text" ? message.body : (message.payload?.name as string | undefined) ?? null;
          setReply({ seq: message.seq, kind: message.kind, sender: author, text: content, recalled: false });
          inputRef.current?.focus();
        },
      }),
      mention: () => ({
        icon: "at",
        label: t("actions.mention", { name }),
        run: () => {
          if (author) context.onMentionPerson(author);
        },
      }),
      copy: () => ({
        icon: "content-copy",
        label: t(translation === "shown" ? "translate.copyOriginal" : "actions.copy"),
        run: () => copyText(describeBody(t, message)),
      }),
      translateToZh: () => ({
        icon: "translate",
        label: t("translate.toZh"),
        run: () => askToTranslate(() => translateMessage(message, "zh")),
      }),
      translateToEn: () => ({
        icon: "translate",
        label: t("translate.toEn"),
        run: () => askToTranslate(() => translateMessage(message, "en")),
      }),
      copyTranslation: () => ({
        icon: "content-copy",
        label: t("translate.copyTranslation"),
        run: () => copyText(translations[message.seq]?.text ?? ""),
      }),
      hideTranslation: () => ({
        icon: "translate-off",
        label: t("translate.hideTranslation"),
        run: () => translator.hide(conversationId, message.seq),
      }),
      pin: () => ({ icon: "pin-outline", label: t("pins.pin"), run: () => pin(message) }),
      unpin: () => ({
        icon: "pin-off-outline",
        label: t("pins.unpin"),
        run: () => void changePin(() => chatApi.unpinMessage(conversationId, message.seq)),
      }),
      mute: () => ({
        icon: "message-off-outline",
        label: t("mute.actionName", { name }),
        // 直接进选时长那一步。
        run: () => {
          if (author) setSheet({ type: "mute", userGuid: author.userGuid });
        },
      }),
      recall: () => ({
        icon: "undo",
        label: t("actions.recall"),
        danger: true,
        run: () => void recall(message).catch((error: unknown) => setToast(t(chatErrorKey(error)))),
      }),
    };
    return listMessageActions(message, detail.data, myGuid, new Date(), translation).map((action) => build[action]());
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
      // 通话时放语音会抢走通话的声音。
      if (isInCall()) {
        reportError.current(null);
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
  if (isDirectKind(detail.conversation)) return describeDirectBlock(t, detail);
  if (!detail.conversation.isMember) return t("composer.notMember");
  return t(detail.conversation.kind === "announcement" ? "composer.announcementOnly" : "composer.mutedAll");
}

/**
 * 正在看前面的消息时来了新消息，给个提示，点一下回到底部。
 * detached：在看以前的一段（从置顶跳过去的），那一段不会跟着来新消息，所以不管滚到哪都算没在看最新的。
 * listKey：列表每重新挂一次就变，滚动位置回到了最下面。
 */
function useNewMessageHint(items: readonly ChatMessage[] | undefined, myGuid: string, detached: boolean, listKey: number) {
  const [awayFromBottom, setAway] = useState(false);
  const [hasNew, setHasNew] = useState(false);
  useEffect(() => setAway(false), [listKey]);
  const looking = awayFromBottom || detached;
  const latest = items?.[items.length - 1];
  const latestSeq = items ? lastSeqOf(items) : 0;
  const seenSeq = useRef(0);
  // 打卡卡片不算未读，来了也不提示有新消息。
  const fromOthers = latest?.kind !== "punch" && !isSameUser(latest?.sender?.userGuid, myGuid);

  useEffect(() => {
    if (looking && seenSeq.current > 0 && latestSeq > seenSeq.current && fromOthers) setHasNew(true);
    if (!looking) setHasNew(false);
    seenSeq.current = latestSeq;
  }, [fromOthers, latestSeq, looking]);

  return {
    awayFromBottom,
    hasNew,
    onScroll: (event: { nativeEvent: { contentOffset: { y: number } } }) =>
      setAway(event.nativeEvent.contentOffset.y > AWAY_FROM_BOTTOM),
  };
}

/** 翻出来的一页全是收起来的打卡卡片时接着翻，见 stalledSide。listKey：换了一段看，重新算起。 */
function useLoadPastHiddenRows(
  items: readonly ChatMessage[] | undefined,
  rows: readonly RoomRow[],
  listKey: number,
  loading: boolean,
  load: { older: () => unknown; newer?: () => unknown },
) {
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });
  const previous = useRef<{ listKey: number; loaded: LoadedRows } | null>(null);
  useEffect(() => {
    // 还在加载时先不比：这时叫它再翻一页会被忽略。
    if (!items || loading) return;
    const loaded = loadedRowsOf(items, rows);
    const side = stalledSide(previous.current?.listKey === listKey ? previous.current.loaded : null, loaded);
    previous.current = { listKey, loaded };
    if (side) void loader.current[side]?.();
  }, [items, listKey, loading, rows]);
}

/**
 * 自己的禁言到点不会有通知：到点（稍晚 1 秒）重取群信息，输入栏和对讲自己恢复。
 * checkedAt 是上一次取群信息的时间：取回来还是禁言中（手机的钟比服务端快）或者没取成时，据此再定一次。
 */
function useMuteExpiry(until: string | null | undefined, checkedAt: number, refetch: () => unknown) {
  const latest = useRef(refetch);
  useEffect(() => {
    latest.current = refetch;
  });
  useEffect(() => {
    const delay = muteRefreshDelay(until, Date.now());
    if (delay === null) return;
    const timer = setTimeout(() => void latest.current(), delay);
    return () => clearTimeout(timer);
  }, [checkedAt, until]);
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
  topCard: {
    marginHorizontal: HB_SPACING.sm,
    marginBottom: 6,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
    overflow: "hidden",
  },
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
