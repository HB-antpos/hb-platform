// 全部成员：店长及以上可以移人。调走的人会标出来，不会自动移出。
import { useMemo, useState } from "react";
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { chatApi } from "./client";
import { sortMembers } from "./directory";
import { useChatCache, useMyGuid } from "./hooks";
import { ConversationPage, useAction } from "./manage-page";
import { isSameUser } from "./messages";
import { buildChatAddMembersHref } from "./routes";
import type { ConversationDetail, ConversationMember } from "./types";
import { ChatTag, HeaderButton, PersonAvatar, SearchBox } from "./ui";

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
  const myGuid = useMyGuid();
  const cache = useChatCache();
  const { busy, run, toast } = useAction();
  const [keyword, setKeyword] = useState("");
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
        renderItem={({ item }) => (
          <View style={styles.row}>
            <PersonAvatar userGuid={item.userGuid} name={item.displayName} mine={isSameUser(item.userGuid, myGuid)} />
            <View style={styles.nameLine}>
              <Text style={styles.name} numberOfLines={1}>{item.displayName}</Text>
              {item.isManager ? <ChatTag tone="manager" label={t("room.managerTag")} /> : null}
              {item.notInStore ? <ChatTag tone="notice" label={t("members.notInStore")} /> : null}
            </View>
            {item.canRemove ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("members.removeName", { name: item.displayName })}
                disabled={busy}
                onPress={() => confirmRemove(item)}
                style={({ pressed }) => [styles.remove, (pressed || busy) && styles.pressed]}
              >
                <Text style={styles.removeText}>{t("members.remove")}</Text>
              </Pressable>
            ) : null}
          </View>
        )}
      />
      {toast}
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
  nameLine: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  remove: { minHeight: 44, justifyContent: "center", paddingHorizontal: HB_SPACING.md },
  removeText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.danger },
  pressed: { opacity: 0.6 },
});
