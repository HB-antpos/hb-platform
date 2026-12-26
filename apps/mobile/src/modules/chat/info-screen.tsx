// 群聊信息：成员、公告、免打扰、置顶、全员禁言、退群和解散。能看到哪些由服务端给的权限决定。
import { useState, type ReactNode } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button, Snackbar } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { chatApi } from "./client";
import { sortMembers } from "./directory";
import { titleOf } from "./display";
import { isConversationGone } from "./errors";
import { GroupIconSheet } from "./group-icon-sheet";
import { useCanDirect, useChatCache, useMyGuid } from "./hooks";
import { IntercomSwitch } from "./intercom-views";
import { ConversationPage, useAction } from "./manage-page";
import { isSameUser } from "./messages";
import { buildChatAddMembersHref, buildChatHistoryHref, buildChatMembersHref, CHAT_ROUTES, MAX_NAME_LENGTH, MAX_NOTICE_LENGTH } from "./routes";
import { NoticeSheet } from "./translate-views";
import type { ConversationDetail, ConversationSummary, MyConversationSettings } from "./types";
import { ConversationAvatar, PersonAvatar } from "./ui";
import { useNoAccessPeople, useOpenDirect } from "./use-direct";
import { useRoomIntercom } from "./use-intercom";

/** 首页只露几个人，其余点进去看。 */
const SHOWN_MEMBERS = 5;

export function ChatInfoScreen() {
  const { t } = useAppTranslation("chat");
  return <ConversationPage title={t("info.title")}>{(detail) => <GroupInfo detail={detail} />}</ConversationPage>;
}

function GroupInfo({ detail: { conversation, members, notice, permissions } }: { detail: ConversationDetail }) {
  const { t } = useAppTranslation(["chat", "common"]);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const cache = useChatCache();
  const myGuid = useMyGuid();
  const { busy, run, toast } = useAction();
  const [editing, setEditing] = useState<"name" | "notice" | "icon" | null>(null);
  const intercom = useRoomIntercom(conversation);
  // 点成员直接进私聊，和「全部成员」里一样。
  const canDirect = useCanDirect();
  const unreachable = useNoAccessPeople();
  const { open: openDirect, errorKey, clearError } = useOpenDirect((href) => router.push(href));

  const { id, kind, isMember } = conversation;
  const isAnnouncement = kind === "announcement";
  // 只有总部能解散群，也只有总部能改群名，服务端用的是同一个条件。
  const canRename = permissions.canDissolve;
  const managers = members.filter((member) => member.isManager).map((member) => member.displayName);

  /** 退群、解散：群已经没了也算成功，回到列表。 */
  const quit = (action: () => Promise<void>) =>
    void run(async () => {
      await action().catch((error: unknown) => {
        if (!isConversationGone(error)) throw error;
      });
      cache.removeConversation(id);
      router.dismissTo(CHAT_ROUTES.list as Href);
    });

  const confirm = (title: string, hint: string, label: string, action: () => Promise<void>) =>
    Alert.alert(title, hint, [
      { text: t("common:actions.cancel"), style: "cancel" },
      { text: label, style: "destructive", onPress: () => quit(action) },
    ]);

  return (
    <>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, HB_SPACING.lg) }]}>
        <View style={[styles.card, styles.summary]}>
          {permissions.canSetIcon ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("info.icon.change")}
              hitSlop={8}
              disabled={busy}
              onPress={() => setEditing("icon")}
              style={({ pressed }) => [styles.icon, pressed && styles.pressed]}
            >
              <ConversationAvatar conversation={conversation} />
              <View style={styles.iconEdit}>
                <MaterialCommunityIcons name="pencil" size={13} color={HB_COLORS.action} />
              </View>
            </Pressable>
          ) : (
            <ConversationAvatar conversation={conversation} />
          )}
          <View style={styles.grow}>
            <Text style={styles.name} numberOfLines={2}>{titleOf(t, conversation)}</Text>
            <Text style={styles.hint}>{`${t(`room.kinds.${kind}`)} · ${t("room.memberCount", { count: conversation.memberCount })}`}</Text>
          </View>
          {canRename ? (
            <Pressable accessibilityRole="button" hitSlop={10} disabled={busy} onPress={() => setEditing("name")}>
              <Text style={styles.link}>{t("info.rename")}</Text>
            </Pressable>
          ) : null}
        </View>

        {members.length > 0 ? (
          <View style={styles.card}>
            {permissions.canAddMembers ? <Text style={[styles.hint, styles.cardHint]}>{t("info.memberHint")}</Text> : null}
            <View style={styles.people}>
              {sortMembers(members).slice(0, SHOWN_MEMBERS).map((member) => {
                const mine = isSameUser(member.userGuid, myGuid);
                const grey = !mine && unreachable.has(member.userGuid.toLowerCase());
                const pressable = canDirect && !mine && !grey;
                return (
                  <Pressable
                    key={member.userGuid}
                    accessible={pressable}
                    accessibilityRole={pressable ? "button" : undefined}
                    accessibilityLabel={pressable ? t("direct.openChat", { name: member.displayName }) : undefined}
                    disabled={!pressable}
                    onPress={() => void openDirect(member.userGuid)}
                    style={({ pressed }) => [styles.person, grey && styles.grey, pressed && styles.pressed]}
                  >
                    <PersonAvatar userGuid={member.userGuid} name={member.displayName} mine={mine} size={44} />
                    <Text style={styles.personName} numberOfLines={1}>{member.displayName}</Text>
                  </Pressable>
                );
              })}
              {permissions.canAddMembers ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("addMembers.title")}
                  onPress={() => router.push(buildChatAddMembersHref(id) as Href)}
                  style={({ pressed }) => [styles.person, pressed && styles.pressed]}
                >
                  <View style={styles.add}>
                    <MaterialCommunityIcons name="plus" size={22} color={HB_COLORS.action} />
                  </View>
                  <Text style={[styles.personName, styles.link]} numberOfLines={1}>{t("addMembers.shortTitle")}</Text>
                </Pressable>
              ) : null}
            </View>
            <Row label={t("info.allMembers", { count: conversation.memberCount })} onPress={() => router.push(buildChatMembersHref(id) as Href)} />
            {managers.length > 0 ? <Row label={t("info.managers")} value={managers.join(t("listSeparator"))} /> : null}
          </View>
        ) : null}

        <View style={styles.card}>
          <Row
            first
            label={t("room.notice")}
            value={notice ? notice.replace(/\s+/g, " ") : t("info.noNotice")}
            onPress={permissions.canManage || notice ? () => setEditing("notice") : undefined}
          />
          <Row label={t("history.title")} onPress={() => router.push(buildChatHistoryHref(id) as Href)} />
        </View>

        {intercom.usable ? (
          <View style={styles.card}>
            <Row first label={t("intercom.info.label")} hint={t("intercom.info.hint")}>
              {/* 和聊天页顶部是同一个开关；这里只在没开成 / 没关成时提示。 */}
              <IntercomSwitch intercom={intercom} onMessage={(key, kind) => kind === "error" && Alert.alert(t(key))} />
            </Row>
          </View>
        ) : null}

        {isMember || (permissions.canManage && !isAnnouncement) ? (
          <View style={styles.card}>
            {isMember ? <MySettingsRows conversation={conversation} busy={busy} run={run} /> : null}
            {permissions.canManage && !isAnnouncement ? (
              <Row first={!isMember} label={t("info.muteAll")} hint={t("info.muteAllHint")}>
                <Switch
                  accessibilityLabel={t("info.muteAll")}
                  value={conversation.mutedAll}
                  disabled={busy}
                  onValueChange={(mutedAll) => void run(async () => cache.setDetail(await chatApi.updateConversation(id, { mutedAll })))}
                />
              </Row>
            ) : null}
          </View>
        ) : null}

        {permissions.canLeave ? (
          <DangerButton
            label={t("info.leave")}
            disabled={busy}
            onPress={() => confirm(t("info.leaveTitle"), t("info.leaveHint"), t("info.leave"), () => chatApi.leave(id))}
          />
        ) : null}
        {permissions.canDissolve ? (
          <DangerButton
            label={t("info.dissolve")}
            disabled={busy}
            onPress={() => confirm(t("info.dissolveTitle"), t("info.dissolveHint"), t("info.dissolve"), () => chatApi.dissolve(id))}
          />
        ) : null}
      </ScrollView>

      {editing === "icon" ? (
        <GroupIconSheet
          conversation={conversation}
          onDismiss={() => setEditing(null)}
          onSave={(icon) => void run(async () => cache.setDetail(await chatApi.updateConversation(id, { icon })))}
        />
      ) : null}
      {editing === "name" ? (
        <TextSheet
          title={t("info.rename")}
          initial={conversation.name}
          maxLength={MAX_NAME_LENGTH}
          required
          onDismiss={() => setEditing(null)}
          onSave={(name) => void run(async () => cache.setDetail(await chatApi.updateConversation(id, { name })))}
        />
      ) : null}
      {editing === "notice" ? (
        permissions.canManage ? (
          <TextSheet
            title={t("room.notice")}
            hint={t("info.noticeHint")}
            initial={notice ?? ""}
            maxLength={MAX_NOTICE_LENGTH}
            multiline
            onDismiss={() => setEditing(null)}
            onSave={(text) => void run(async () => cache.setDetail(await chatApi.updateConversation(id, { notice: text })))}
          />
        ) : (
          <NoticeSheet conversationId={id} text={notice ?? ""} onDismiss={() => setEditing(null)} />
        )
      ) : null}
      {toast}
      <Snackbar visible={errorKey !== null} duration={3000} onDismiss={clearError}>{errorKey ? t(errorKey) : ""}</Snackbar>
    </>
  );
}

/** 只对自己生效的两个开关：免打扰、置顶聊天。群聊信息和私聊信息共用。 */
export function MySettingsRows({ conversation, busy, run }: { conversation: ConversationSummary } & Pick<ReturnType<typeof useAction>, "busy" | "run">) {
  const { t } = useAppTranslation("chat");
  const cache = useChatCache();
  /** 先改界面，没成功再改回去。 */
  const change = (next: MyConversationSettings, before: MyConversationSettings) =>
    void run(async () => {
      cache.patchConversation(conversation.id, next);
      try {
        await chatApi.updateMySettings(conversation.id, next);
      } catch (error) {
        cache.patchConversation(conversation.id, before);
        throw error;
      }
    });
  return (
    <>
      {/* 私聊里没有 @，开了免打扰就是一条都不提醒。 */}
      <Row first label={t("info.mute")} hint={conversation.kind === "direct" ? undefined : t("info.muteHint")}>
        <Switch
          accessibilityLabel={t("info.mute")}
          value={conversation.notifyMuted}
          disabled={busy}
          onValueChange={(notifyMuted) => change({ notifyMuted }, { notifyMuted: conversation.notifyMuted })}
        />
      </Row>
      <Row label={t("info.pin")}>
        <Switch
          accessibilityLabel={t("info.pin")}
          value={conversation.pinned}
          disabled={busy}
          onValueChange={(pinned) => change({ pinned }, { pinned: conversation.pinned })}
        />
      </Row>
    </>
  );
}

export function Row({ label, value, hint, first = false, onPress, children }: {
  label: string;
  value?: string;
  hint?: string;
  first?: boolean;
  onPress?: () => void;
  children?: ReactNode;
}) {
  return (
    <Pressable
      accessible={Boolean(onPress)}
      accessibilityRole={onPress ? "button" : undefined}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.row, !first && styles.rowDivider, pressed && styles.pressed]}
    >
      <View style={value ? undefined : styles.grow}>
        <Text style={styles.rowLabel}>{label}</Text>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
      {value ? <Text style={styles.rowValue} numberOfLines={1}>{value}</Text> : null}
      {children}
      {onPress ? <MaterialCommunityIcons name="chevron-right" size={22} color={HB_COLORS.textSecondary} /> : null}
    </Pressable>
  );
}

export function DangerButton({ label, disabled, onPress }: { label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.card, styles.danger, (pressed || disabled) && styles.pressed]}
    >
      <Text style={styles.dangerText}>{label}</Text>
    </Pressable>
  );
}

/** 改群名、改群公告用的输入弹层。聊天页置顶列表里的「编辑」也用它，改群公告只有这一处写法。 */
export function TextSheet({ title, hint, initial, maxLength, multiline = false, required = false, onSave, onDismiss }: {
  title: string;
  hint?: string;
  initial: string;
  maxLength: number;
  multiline?: boolean;
  required?: boolean;
  onSave: (text: string) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("common");
  const [text, setText] = useState(initial);
  const value = text.trim();
  return (
    <BusinessSheet
      visible
      title={title}
      subtitle={hint}
      onDismiss={onDismiss}
      keepBelowStatusBar
      footer={
        <Button
          mode="contained"
          disabled={value === initial.trim() || (required && !value)}
          onPress={() => {
            onDismiss();
            onSave(value);
          }}
        >
          {t("actions.save")}
        </Button>
      }
    >
      <TextInput
        value={text}
        onChangeText={setText}
        accessibilityLabel={title}
        autoFocus
        multiline={multiline}
        maxLength={maxLength}
        style={[styles.input, multiline && styles.inputMultiline]}
      />
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  content: { gap: HB_SPACING.sm, padding: HB_SPACING.md },
  grow: { flex: 1, minWidth: 0 },
  card: { borderRadius: HB_RADIUS.surface, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, backgroundColor: HB_COLORS.white },
  summary: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, padding: HB_SPACING.md },
  // 铅笔压在图标右下角，露出去一点。
  icon: { marginRight: 6 },
  iconEdit: {
    position: "absolute",
    right: -6,
    bottom: -6,
    width: 22,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 11,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.white,
  },
  name: { fontSize: 18, lineHeight: 24, fontWeight: "700", color: HB_COLORS.textPrimary },
  hint: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  cardHint: { paddingHorizontal: HB_SPACING.md, paddingTop: HB_SPACING.sm },
  link: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
  people: { flexDirection: "row", paddingHorizontal: HB_SPACING.xs, paddingVertical: HB_SPACING.sm },
  person: { width: `${100 / (SHOWN_MEMBERS + 1)}%`, alignItems: "center", gap: 4, paddingHorizontal: 2 },
  grey: { opacity: 0.45 },
  personName: { maxWidth: "100%", fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  add: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: HB_COLORS.action,
  },
  row: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 52, paddingHorizontal: HB_SPACING.md, paddingVertical: 8 },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HB_COLORS.outline },
  rowLabel: { fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  rowValue: { flex: 1, minWidth: 0, textAlign: "right", fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  danger: { minHeight: 50, alignItems: "center", justifyContent: "center" },
  dangerText: { fontSize: 16, lineHeight: 22, fontWeight: "600", color: HB_COLORS.danger },
  input: {
    minHeight: 46,
    paddingHorizontal: HB_SPACING.sm,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    fontSize: 16,
    lineHeight: 22,
    color: HB_COLORS.textPrimary,
  },
  inputMultiline: { minHeight: 140, maxHeight: 260, textAlignVertical: "top" },
  pressed: { opacity: 0.6 },
});
