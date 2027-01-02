// 聊天页的一行：时间、系统消息、打卡卡片、气泡。只管显示，点按交给页面。
import { memo } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { FileBubble, ImageBubble, LocalImage, VoiceBubble } from "./attachment-bubbles";
import { readAttachment, readFileInfo, type AttachmentInfo, type ChatFileInfo } from "./attachments";
import {
  describeBody,
  describeRecalled,
  describeReply,
  describeRoomTime,
  describeSystemMessage,
  pinnedSeqOf,
  rosterWeekOf,
  type ChatTranslate,
} from "./display";
import { splitMentions } from "./mentions";
import { describePunchCard } from "./punch";
import { PunchCardView } from "./punch-card";
import { punchDayKey } from "./punch-day";
import { PunchDayCardView } from "./punch-day-card";
import type { RoomRow } from "./room-rows";
import type { RosterTarget, RosterView } from "./roster";
import { describeRosterMessageCard, rosterCardOf } from "./roster-card";
import { RosterMessageCardView } from "./roster-card-views";
import { TranslationNote } from "./translate-views";
import type { MessageTranslation } from "./translation";
import type { ChatMessage, ChatPerson, ChatReply, PendingMessage } from "./types";
import { CHAT_COLORS, ChatTag, PersonAvatar } from "./ui";

const AVATAR_SIZE = 36;

export interface RoomRowContext {
  t: ChatTranslate;
  myGuid: string;
  myName: string;
  /** 能管这个群的人，名字后面带「店长」。 */
  managerGuids: ReadonlySet<string>;
  isAnnouncement: boolean;
  /** 私聊：不重复写对方的名字，已读不写人数，点头像、长按头像都没有反应。 */
  isDirect: boolean;
  onMessagePress: (message: ChatMessage) => void;
  onMentionPerson: (person: ChatPerson) => void;
  /** 点别人的头像：弹出「发消息 / 通话」的卡片。两样都不能做时为空，点了没有反应。 */
  onPersonPress?: (person: ChatPerson) => void;
  onPendingPress: (pending: PendingMessage) => void;
  onOpenImage: (uri: string, message: ChatMessage) => void;
  onToggleVoice: (message: ChatMessage, attachment: AttachmentInfo) => void;
  /** 下载并打开文件；打开了或失败了才结束。 */
  onOpenFile: (file: ChatFileInfo) => Promise<void>;
  /** 点「某某置顶了一条消息」：跳到被置顶的那条。 */
  onJumpTo: (seq: number) => void;
  /** 现在的排班（只有门店群有）。群里的排班卡片上每天几人、我的班用它，和顶上那张一致。 */
  roster?: RosterView;
  /** 点排班提示后面的「查看」、排班卡片上的「查看排班」。没有排班可看（不是门店群、还没同步过）时为空，提示就只是一行字。 */
  onOpenRoster?: (target?: RosterTarget) => void;
  /** 译文下面的「收起」和「重试」。 */
  onHideTranslation: (message: ChatMessage) => void;
  onRetryTranslation: (message: ChatMessage) => void;
}

interface RoomRowProps {
  row: RoomRow;
  context: RoomRowContext;
  /** 这条消息现在置顶着，气泡下面带「已置顶」。 */
  pinned?: boolean;
  /** 刚从置顶跳过来，整行亮一下。 */
  highlighted?: boolean;
  /** 点过翻译：译文放在气泡里原文的下面。 */
  translation?: MessageTranslation;
}

/** 每来一条消息，行数据都会整个重算；逐项比较，内容没变的行就不重画。 */
function isSameRow(previous: RoomRowProps, next: RoomRowProps): boolean {
  if (previous.context !== next.context || previous.pinned !== next.pinned || previous.highlighted !== next.highlighted) return false;
  if (previous.translation !== next.translation) return false;
  const before = previous.row as unknown as Record<string, unknown>;
  const after = next.row as unknown as Record<string, unknown>;
  return Object.keys(after).every((field) => before[field] === after[field]) && before.type === after.type;
}

export const RoomRowView = memo(function RoomRowView({ row, context, pinned = false, highlighted = false, translation }: RoomRowProps) {
  // 外面这一层一直在：亮起来、暗下去时里面的图片和语音不用重新挂一遍。
  return <View style={highlighted ? styles.highlight : undefined}>{renderRow(row, context, pinned, translation)}</View>;
}, isSameRow);

function renderRow(row: RoomRow, context: RoomRowContext, pinned: boolean, translation: MessageTranslation | undefined) {
  const { t, myGuid, myName } = context;
  switch (row.type) {
    case "time":
      return <Text style={styles.center}>{describeRoomTime(t, row.at, new Date())}</Text>;
    case "notice": {
      const text = row.message.kind === "system" ? describeSystemMessage(t, row.message, myGuid) : describeRecalled(t, row.message, myGuid);
      const pinnedSeq = pinnedSeqOf(row.message);
      // 同一周后面又出了新的排班卡片：这一条只留一行字，不再给「查看」，要看点新的那张。
      if (row.superseded) return <Text style={styles.center}>{`${text} · ${t("roster.card.superseded")}`}</Text>;
      const rosterWeek = rosterWeekOf(row.message);
      const openRoster = context.onOpenRoster;
      if (rosterWeek && openRoster) {
        // 「Mia 发布了排班 12/14–12/20 查看」：点「查看」打开排班弹层。
        return (
          <Text style={styles.center}>
            {text}{" "}
            <Text accessibilityRole="button" onPress={() => openRoster({ weekStart: rosterWeek })} style={styles.centerLink}>{t("roster.view")}</Text>
          </Text>
        );
      }
      // 「某某置顶了一条消息」点一下跳到那条；别的提示不能点。
      return pinnedSeq === null ? (
        <Text style={styles.center}>{text}</Text>
      ) : (
        <Text accessibilityRole="button" accessibilityHint={t("pins.open")} onPress={() => context.onJumpTo(pinnedSeq)} style={styles.center}>
          {text}
        </Text>
      );
    }
    case "roster": {
      const content = rosterCardOf(row.message);
      // 排行的时候已经确认过有卡片内容，这里只是让类型对上。
      if (!content) return <Text style={styles.center}>{describeSystemMessage(t, row.message, myGuid)}</Text>;
      const card = describeRosterMessageCard(t, row.message, content, context.roster, myGuid, new Date());
      const openRoster = context.onOpenRoster;
      return (
        <RosterMessageCardView
          card={card}
          onOpen={openRoster && card.canOpen ? () => openRoster({ weekStart: content.weekStart }) : undefined}
        />
      );
    }
    case "punch": {
      if (punchDayKey(row.message)) return <PunchDayCardView t={t} message={row.message} partial={row.partial} joined={row.joined} />;
      const card = describePunchCard(t, row.message);
      return card ? <PunchCardView card={card} joined={row.joined} /> : <Text style={styles.center}>{t("kinds.unsupported")}</Text>;
    }
    case "pending": {
      const { pending, showSender } = row;
      const failed = pending.status === "failed";
      return (
        <Side mine showSender={showSender} avatar={<PersonAvatar mine userGuid={myGuid} name={myName} size={AVATAR_SIZE} />}>
          <View style={styles.pendingLine}>
            {failed ? (
              <MaterialCommunityIcons name="alert-circle" size={18} color={HB_COLORS.danger} />
            ) : (
              <ActivityIndicator size="small" color={HB_COLORS.textSecondary} accessibilityLabel={t("room.sending")} />
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityHint={failed ? t("actions.retry") : undefined}
              disabled={!failed}
              onPress={() => context.onPendingPress(pending)}
              style={styles.shrink}
            >
              {pending.attachment?.kind === "image" ? (
                <LocalImage uri={pending.attachment.uri} width={pending.attachment.width ?? 0} height={pending.attachment.height ?? 0} />
              ) : pending.attachment?.kind === "file" ? (
                <FileBubble t={t} mine name={pending.attachment.name ?? ""} sizeBytes={pending.attachment.sizeBytes ?? 0} />
              ) : pending.attachment ? (
                <VoiceBubble t={t} mine messageId={null} durationMs={pending.attachment.durationMs ?? 0} />
              ) : (
                <Bubble mine first={showSender} body={pending.body} mentions={pending.mentions} reply={pending.replyTo} context={context} />
              )}
            </Pressable>
          </View>
        </Side>
      );
    }
    case "message": {
      const { message, mine, showSender, showReadCount } = row;
      const sender = message.sender;
      const name = sender?.displayName || t("unknownPerson");
      const readCount = message.readCount ?? 0;
      // 公告群的已读不实时广播，刚发出去时的 0 不可信，等有人数了再显示。
      const attachment = message.kind === "image" || message.kind === "voice" ? readAttachment(message.payload) : null;
      const file = message.kind === "file" ? readFileInfo(message.payload) : null;
      const shownTranslation = translation && !translation.hidden ? translation : null;
      const showRead = showReadCount && message.readCount !== null && !(context.isAnnouncement && readCount === 0);
      return (
        <Side
          mine={mine}
          showSender={showSender}
          avatar={
            mine || !sender ? (
              <PersonAvatar mine={mine} userGuid={sender?.userGuid ?? ""} name={mine ? myName : name} size={AVATAR_SIZE} />
            ) : (
              // 长按头像 @他，和常见聊天软件一致；同样的操作也在长按消息的菜单里。
              <Pressable
                accessible={Boolean(context.onPersonPress)}
                accessibilityRole="button"
                accessibilityLabel={t("direct.openCard", { name })}
                disabled={context.isDirect}
                onPress={() => context.onPersonPress?.(sender)}
                onLongPress={() => context.onMentionPerson(sender)}
              >
                <PersonAvatar userGuid={sender.userGuid} name={name} size={AVATAR_SIZE} />
              </Pressable>
            )
          }
        >
          {!mine && showSender && !context.isDirect ? (
            <View style={styles.senderLine}>
              <Text style={styles.sender} numberOfLines={1}>{name}</Text>
              {sender && context.managerGuids.has(sender.userGuid.toLowerCase()) ? (
                <ChatTag tone="manager" label={t("room.managerTag")} />
              ) : null}
            </View>
          ) : null}
          {attachment && message.kind === "image" ? (
            <ImageBubble
              t={t}
              attachment={attachment}
              label={t("senderAndText", { name: mine ? t("me") : name, text: describeBody(t, message) })}
              onOpen={(uri) => context.onOpenImage(uri, message)}
              onLongPress={() => context.onMessagePress(message)}
            />
          ) : file ? (
            <FileBubble
              t={t}
              mine={mine}
              name={file.name}
              sizeBytes={file.sizeBytes}
              onOpen={() => context.onOpenFile(file)}
              onLongPress={() => context.onMessagePress(message)}
            />
          ) : attachment ? (
            <VoiceBubble
              t={t}
              messageId={message.id}
              mine={mine}
              durationMs={attachment.durationMs}
              onPress={() => context.onToggleVoice(message, attachment)}
              onLongPress={() => context.onMessagePress(message)}
            />
          ) : (
            <Pressable
              accessibilityRole="button"
              onLongPress={() => context.onMessagePress(message)}
              delayLongPress={350}
              style={({ pressed }) => [styles.shrink, pressed && styles.pressed]}
            >
              <Bubble
                mine={mine}
                first={showSender}
                body={describeBody(t, message)}
                mentions={message.mentions}
                reply={message.replyTo}
                translated={shownTranslation?.status === "done" ? shownTranslation.text : undefined}
                context={context}
              />
            </Pressable>
          )}
          {shownTranslation ? (
            <TranslationNote
              t={t}
              entry={shownTranslation}
              onHide={() => context.onHideTranslation(message)}
              onRetry={() => context.onRetryTranslation(message)}
            />
          ) : null}
          {pinned ? (
            <View style={styles.pinned}>
              <MaterialCommunityIcons name="pin" size={12} color={HB_COLORS.warning} />
              <Text style={styles.pinnedText}>{t("pins.pinned")}</Text>
            </View>
          ) : null}
          {showRead ? (
            <Text style={styles.read}>
              {readCount === 0 ? t("room.unread") : context.isDirect ? t("direct.read") : t("room.readBy", { count: readCount })}
            </Text>
          ) : null}
        </Side>
      );
    }
  }
}

function Side({ mine, showSender, avatar, children }: { mine: boolean; showSender: boolean; avatar: React.ReactNode; children: React.ReactNode }) {
  return (
    <View style={[styles.side, mine && styles.sideMine, showSender && styles.sideFirst]}>
      {showSender ? avatar : <View style={styles.avatarSpace} />}
      <View style={[styles.content, mine && styles.contentMine]}>{children}</View>
    </View>
  );
}

function Bubble({
  mine,
  first,
  body,
  mentions,
  reply,
  translated,
  context: { t, myGuid },
}: {
  mine: boolean;
  first: boolean;
  body: string;
  mentions: ChatPerson[];
  reply: ChatReply | null;
  /** 译文。 */
  translated?: string;
  context: RoomRowContext;
}) {
  return (
    <View style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleOther, first && (mine ? styles.cornerMine : styles.cornerOther)]}>
      {reply ? (
        <View style={[styles.reply, mine && styles.replyMine]}>
          <Text style={[styles.replyText, mine && styles.replyTextMine]} numberOfLines={1}>{describeReply(t, reply, myGuid)}</Text>
        </View>
      ) : null}
      <BodyText mine={mine} text={body} mentions={mentions} />
      {translated ? (
        <View style={[styles.translated, mine && styles.translatedMine]}>
          <BodyText mine={mine} text={translated} mentions={mentions} />
        </View>
      ) : null}
    </View>
  );
}

/** 原文和译文一个样子：译文里的 @名字 没有翻，照样是蓝色。 */
function BodyText({ mine, text, mentions }: { mine: boolean; text: string; mentions: ChatPerson[] }) {
  return (
    <Text style={[styles.body, mine && styles.bodyMine]}>
      {splitMentions(text, mentions).map((segment, index) =>
        segment.mention ? (
          <Text key={index} style={mine ? styles.mentionMine : styles.mention}>{segment.text}</Text>
        ) : (
          segment.text
        ),
      )}
    </Text>
  );
}

const styles = StyleSheet.create({
  centerLink: { color: HB_COLORS.action, fontWeight: "600" },
  center: {
    alignSelf: "center",
    textAlign: "center",
    paddingVertical: 10,
    paddingHorizontal: HB_SPACING.lg,
    fontSize: 12,
    lineHeight: 18,
    color: HB_COLORS.textSecondary,
  },
  side: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.sm, paddingTop: 4 },
  sideMine: { flexDirection: "row-reverse" },
  sideFirst: { paddingTop: 12 },
  avatarSpace: { width: AVATAR_SIZE },
  content: { flex: 1, minWidth: 0, alignItems: "flex-start", paddingRight: 44, gap: 4 },
  contentMine: { alignItems: "flex-end", paddingRight: 0, paddingLeft: 44 },
  senderLine: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
  sender: { flexShrink: 1, fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  shrink: { maxWidth: "100%", flexShrink: 1 },
  pressed: { opacity: 0.72 },
  pendingLine: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, maxWidth: "100%" },
  bubble: { gap: 6, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 14 },
  bubbleOther: { backgroundColor: HB_COLORS.white, borderWidth: 1, borderColor: HB_COLORS.outlineMuted },
  bubbleMine: { backgroundColor: HB_COLORS.action },
  cornerOther: { borderTopLeftRadius: 4 },
  cornerMine: { borderTopRightRadius: 4 },
  body: { fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  bodyMine: { color: HB_COLORS.white },
  mention: { color: HB_COLORS.action, fontWeight: "600" },
  mentionMine: { color: HB_COLORS.white, fontWeight: "700" },
  translated: { paddingTop: 7, borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  translatedMine: { borderTopColor: "rgba(255,255,255,0.32)" },
  reply: { paddingLeft: HB_SPACING.xs, borderLeftWidth: 3, borderLeftColor: HB_COLORS.outline },
  replyMine: { borderLeftColor: "rgba(255,255,255,0.55)" },
  replyText: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  replyTextMine: { color: "rgba(255,255,255,0.88)" },
  read: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  pinned: { flexDirection: "row", alignItems: "center", gap: 2 },
  pinnedText: { fontSize: 12, lineHeight: 16, color: HB_COLORS.warning },
  highlight: { backgroundColor: CHAT_COLORS.noticeBackground },
});
