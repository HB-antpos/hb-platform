// 全部成员：点一个人直接进和他的私聊，点电话弹出「发消息 / 通话」的卡片；店长及以上可以移人、禁言。调走的人会标出来，不会自动移出。
import { useMemo, useState } from "react";
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Snackbar } from "react-native-paper";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { canPick } from "./call";
import { CallPersonSheet } from "./call-person-sheet";
import { chatApi } from "./client";
import { sortMembers } from "./directory";
import { titleOf } from "./display";
import { useCanDirect, useChatCache, useChatMe, useMyGuid } from "./hooks";
import { ConversationPage, useAction } from "./manage-page";
import { isSameUser } from "./messages";
import { describeMuteUntil, isMuteActive, listMemberActions } from "./mute";
import { MemberActionsSheet } from "./mute-views";
import { buildChatAddMembersHref, buildChatCallPeopleHref } from "./routes";
import type { ConversationDetail, ConversationMember } from "./types";
import { ChatTag, HeaderButton, PersonAvatar, SearchBox } from "./ui";
import { useCallPeople, useCanCall } from "./use-call";
import { useNoAccessPeople, useOpenDirect } from "./use-direct";

export function ChatMembersScreen() {
  const { t } = useAppTranslation("chat");
  const router = useRouter();
  return (
    <ConversationPage
      title={t("members.title")}
      right={({ conversation, permissions }) =>
        permissions.canAddMembers ? (
          <HeaderButton
            icon="account-plus-outline"
            label={t("addMembers.title")}
            onPress={() => router.push(buildChatAddMembersHref(conversation.id) as Href)}
          />
        ) : null
      }
    >
      {(detail) => <MemberList detail={detail} />}
    </ConversationPage>
  );
}

function MemberList({ detail: { conversation, members } }: { detail: ConversationDetail }) {
  const { t } = useAppTranslation(["chat", "common"]);
  const router = useRouter();
  const myGuid = useMyGuid();
  const cache = useChatCache();
  const { busy, run, toast } = useAction();
  const [keyword, setKeyword] = useState("");
  // 点了哪个人的「⋯」。只记编号，每次重画都从最新的成员列表里找，禁言状态变了弹层跟着变。
  const [openGuid, setOpenGuid] = useState<string | null>(null);
  const opened = openGuid ? members.find((member) => isSameUser(member.userGuid, openGuid)) : undefined;
  // 公司公告群不能打电话。哪些人打得通由服务端说：没权限、App 太旧的不出现电话按钮。
  const canCall = useCanCall() && conversation.kind !== "announcement" && conversation.isMember;
  const callPeople = useCallPeople(conversation.id, canCall).data;
  const callable = useMemo(
    () => new Set(callPeople?.filter(canPick).map((person) => person.userGuid.toLowerCase())),
    [callPeople],
  );
  const maxInCall = useChatMe().data?.callMaxParticipants ?? 2;
  // 没开通群聊的人发不了消息，显示成灰的。
  const canDirect = useCanDirect();
  const unreachable = useNoAccessPeople();
  const { open: openDirect, errorKey, clearError } = useOpenDirect((href) => router.push(href));
  const [cardGuid, setCardGuid] = useState<string | null>(null);
  const cardMember = cardGuid ? members.find((member) => isSameUser(member.userGuid, cardGuid)) : undefined;
  const now = new Date();
  const shown = useMemo(() => {
    const text = keyword.trim().toLowerCase();
    return sortMembers(members).filter((member) => member.displayName.toLowerCase().includes(text));
  }, [keyword, members]);

  const confirmRemove = (member: ConversationMember) =>
    Alert.alert(t("members.removeTitle", { name: member.displayName }), t("members.removeHint"), [
      { text: t("common:actions.cancel"), style: "cancel" },
      {
        text: t("members.remove"),
        style: "destructive",
        onPress: () => void run(async () => cache.setDetail(await chatApi.removeMember(conversation.id, member.userGuid))),
      },
    ]);

  return (
    <>
      <View style={styles.search}>
        <SearchBox value={keyword} onChangeText={setKeyword} placeholder={t("mention.search")} />
      </View>
      <FlatList
        data={shown}
        keyExtractor={(member) => member.userGuid}
        style={styles.list}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListEmptyComponent={<EmptyState title={t("mention.empty")} />}
        ListHeaderComponent={
          canCall && !keyword.trim() ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push(buildChatCallPeopleHref(conversation.id) as Href)}
              style={({ pressed }) => [styles.row, styles.startRow, pressed && styles.pressed]}
            >
              <View style={styles.startIcon}>
                <MaterialCommunityIcons name="phone-plus-outline" size={20} color={HB_COLORS.action} />
              </View>
              <View style={[styles.body, styles.nameLine]}>
                <Text style={styles.startText} numberOfLines={1}>{t("call.members.start")}</Text>
                <Text style={styles.until} numberOfLines={1}>{t("call.people.limit", { count: maxInCall })}</Text>
              </View>
              <MaterialCommunityIcons name="chevron-right" size={22} color={HB_COLORS.textSecondary} />
            </Pressable>
          ) : undefined
        }
        renderItem={({ item }) => {
          // 只有能管这个群的人拿得到别人的禁言情况；到点了的不再显示。
          const mute = item.mute && isMuteActive(item.mute, now) ? item.mute : null;
          const mine = isSameUser(item.userGuid, myGuid);
          const grey = !mine && unreachable.has(item.userGuid.toLowerCase());
          // 私聊没开放时，点人还是弹出打电话的卡片。
          const pressable = !mine && !grey && (canDirect || canCall);
          return (
            <View style={styles.row}>
              <Pressable
                accessible={pressable}
                accessibilityRole={pressable ? "button" : undefined}
                accessibilityLabel={pressable ? t(canDirect ? "direct.openChat" : "direct.openCard", { name: item.displayName }) : undefined}
                disabled={!pressable}
                onPress={() => (canDirect ? void openDirect(item.userGuid) : setCardGuid(item.userGuid))}
                style={({ pressed }) => [styles.person, pressed && styles.pressed]}
              >
                <View style={grey && styles.grey}>
                  <PersonAvatar userGuid={item.userGuid} name={item.displayName} mine={mine} />
                </View>
                <View style={styles.body}>
                  <View style={styles.nameLine}>
                    <Text style={[styles.name, grey && styles.grey]} numberOfLines={1}>{item.displayName}</Text>
                    {item.isManager ? <ChatTag tone="manager" label={t("room.managerTag")} /> : null}
                    {item.notInStore ? <ChatTag tone="notice" label={t("members.notInStore")} /> : null}
                  </View>
                  {mute ? (
                    <View style={styles.nameLine}>
                      <ChatTag tone="muted" label={t("mute.tag")} />
                      <Text style={styles.until} numberOfLines={1}>{describeMuteUntil(t, mute, now)}</Text>
                    </View>
                  ) : null}
                </View>
                {grey ? <Text style={styles.note}>{t("direct.noAccess")}</Text> : null}
              </Pressable>
              {canCall && !mine && callable.has(item.userGuid.toLowerCase()) ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("call.actions.openCard", { name: item.displayName })}
                  onPress={() => setCardGuid(item.userGuid)}
                  style={({ pressed }) => [styles.call, pressed && styles.pressed]}
                >
                  <MaterialCommunityIcons name="phone-outline" size={22} color={HB_COLORS.action} />
                </Pressable>
              ) : null}
              {listMemberActions(item, now).length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("members.more", { name: item.displayName })}
                  disabled={busy}
                  onPress={() => setOpenGuid(item.userGuid)}
                  style={({ pressed }) => [styles.more, (pressed || busy) && styles.pressed]}
                >
                  <MaterialCommunityIcons name="dots-horizontal" size={24} color={HB_COLORS.textSecondary} />
                </Pressable>
              ) : null}
            </View>
          );
        }}
      />
      {opened ? (
        <MemberActionsSheet
          // 换一个人就整个重来，不留上一个人选的时长。
          key={opened.userGuid}
          conversation={conversation}
          member={opened}
          startAt="menu"
          onChanged={cache.setDetail}
          onRemove={confirmRemove}
          onDismiss={() => setOpenGuid(null)}
        />
      ) : null}
      {cardMember ? (
        <CallPersonSheet
          plan={{
            conversationId: conversation.id,
            conversationName: titleOf(t, conversation),
            people: [{ userGuid: cardMember.userGuid, displayName: cardMember.displayName }],
          }}
          callable={canCall}
          onDismiss={() => setCardGuid(null)}
        />
      ) : null}
      {toast}
      <Snackbar visible={errorKey !== null} duration={3000} onDismiss={clearError}>{errorKey ? t(errorKey) : ""}</Snackbar>
    </>
  );
}

const styles = StyleSheet.create({
  search: { paddingBottom: HB_SPACING.sm },
  list: { flex: 1, backgroundColor: HB_COLORS.white },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.sm,
    minHeight: 56,
    paddingLeft: HB_SPACING.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outline,
  },
  person: { flex: 1, minWidth: 0, minHeight: 56, flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm },
  grey: { opacity: 0.45 },
  note: { paddingRight: HB_SPACING.md, fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  body: { flex: 1, minWidth: 0, gap: 2, paddingVertical: 6 },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  until: { flexShrink: 1, fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  more: { width: 56, minHeight: 44, alignItems: "center", justifyContent: "center" },
  call: { width: 48, minHeight: 44, alignItems: "center", justifyContent: "center" },
  startRow: { paddingRight: HB_SPACING.md },
  startIcon: { width: 36, height: 36, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: "#EAF2FF" },
  startText: { flexShrink: 1, fontSize: 16, lineHeight: 22, fontWeight: "700", color: HB_COLORS.action },
  pressed: { opacity: 0.6 },
});
