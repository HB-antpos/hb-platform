// 选择通话的人：含自己最多 6 个。正在通话的也能选，对方会收到一条未接；没权限、App 太旧的变灰。
import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button } from "react-native-paper";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { canPick, type CallKind, type CallPerson } from "./call";
import { useBottomGap } from "./call-parts";
import { CallPersonRow } from "./call-people-row";
import { titleOf } from "./display";
import { chatErrorKey } from "./errors";
import { useChatMe } from "./hooks";
import { ConversationPage, useGoBack } from "./manage-page";
import type { ConversationDetail } from "./types";
import { SearchBox } from "./ui";
import { useCallActions, useCallPeople, useCanCall } from "./use-call";

export function CallPeopleScreen() {
  const { t } = useAppTranslation("chat");
  const canCall = useCanCall();
  return (
    <ConversationPage title={t("call.people.title")} subtitle={({ conversation }) => titleOf(t, conversation)} closes>
      {(detail) => (canCall ? <PeoplePicker detail={detail} /> : <EmptyState title={t("errors.forbidden")} />)}
    </ConversationPage>
  );
}

function PeoplePicker({ detail: { conversation, members } }: { detail: ConversationDetail }) {
  const { t } = useAppTranslation(["chat", "common"]);
  const bottomGap = useBottomGap();
  const goBack = useGoBack();
  const { call } = useCallActions();
  const { data, error, isLoading, refetch } = useCallPeople(conversation.id);
  // 含自己，所以能选的少一个。
  const limit = Math.max(1, (useChatMe().data?.callMaxParticipants ?? 2) - 1);
  const [keyword, setKeyword] = useState("");
  const [picked, setPicked] = useState<string[]>([]);

  const managers = useMemo(() => new Set(members.filter((member) => member.isManager).map((member) => member.userGuid)), [members]);
  const shown = useMemo(() => {
    const text = keyword.trim().toLowerCase();
    // 打不了的放最后，其余按服务端给的顺序。
    return (data ?? [])
      .filter((person) => person.displayName.toLowerCase().includes(text))
      .sort((before, after) => Number(canPick(after)) - Number(canPick(before)));
  }, [data, keyword]);
  // 按点选的先后排。
  const chosen = useMemo(
    () => picked.map((guid) => data?.find((person) => person.userGuid === guid)).filter((person): person is CallPerson => person !== undefined && canPick(person)),
    [data, picked],
  );

  const toggle = (person: CallPerson) =>
    setPicked((current) =>
      current.includes(person.userGuid) ? current.filter((guid) => guid !== person.userGuid) : [...current, person.userGuid],
    );
  const start = (kind: CallKind) => {
    // 先离开选人页：挂断以后回到群成员，而不是停在这里。
    goBack();
    void call(kind, {
      conversationId: conversation.id,
      conversationName: titleOf(t, conversation),
      people: chosen.map(({ userGuid, displayName }) => ({ userGuid, displayName })),
    });
  };

  return (
    <>
      <View style={styles.top}>
        <SearchBox value={keyword} onChangeText={setKeyword} placeholder={t("mention.search")} />
        {chosen.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chips}>
            {chosen.map((person) => (
              <Pressable
                key={person.userGuid}
                accessibilityRole="button"
                accessibilityLabel={t("picker.unselect", { name: person.displayName })}
                onPress={() => toggle(person)}
                style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
              >
                <Text style={styles.chipText} numberOfLines={1}>{person.displayName}</Text>
                <MaterialCommunityIcons name="close" size={16} color={HB_COLORS.action} />
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
      </View>
      <FlatList
        data={shown}
        extraData={chosen}
        keyExtractor={(person) => person.userGuid}
        style={styles.list}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListEmptyComponent={
          isLoading ? (
            <ActivityIndicator style={styles.loading} color={HB_COLORS.action} />
          ) : error && !data ? (
            <EmptyState
              title={t("picker.loadFailed")}
              description={t(chatErrorKey(error))}
              actionLabel={t("common:actions.retry")}
              onAction={() => void refetch()}
            />
          ) : (
            <EmptyState title={t(keyword.trim() ? "mention.empty" : "call.people.empty")} />
          )
        }
        renderItem={({ item }) => {
          const checked = chosen.includes(item);
          return (
            <CallPersonRow
              person={item}
              checked={checked}
              isManager={managers.has(item.userGuid)}
              disabled={!canPick(item) || (!checked && chosen.length >= limit)}
              onPress={() => toggle(item)}
            />
          );
        }}
      />
      <View style={[styles.footer, { paddingBottom: bottomGap }]}>
        <Text style={styles.count}>
          {chosen.length > 0
            ? t("call.people.selected", { count: chosen.length, total: chosen.length + 1 })
            : t("call.people.limit", { count: limit + 1 })}
        </Text>
        <View style={styles.actions}>
          <Button
            mode="contained"
            icon="phone"
            buttonColor="#EAF2FF"
            textColor={HB_COLORS.action}
            disabled={chosen.length === 0}
            onPress={() => start("voice")}
            style={styles.action}
            contentStyle={styles.actionContent}
          >
            {t("call.voice")}
          </Button>
          <Button
            mode="contained"
            icon="video"
            disabled={chosen.length === 0}
            onPress={() => start("video")}
            style={styles.action}
            contentStyle={styles.actionContent}
          >
            {t("call.video")}
          </Button>
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  top: { gap: HB_SPACING.sm, paddingBottom: HB_SPACING.sm },
  chips: { gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.md },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 34,
    maxWidth: 180,
    paddingLeft: 12,
    paddingRight: 8,
    borderRadius: 17,
    backgroundColor: "#EAF2FF",
  },
  chipText: { flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
  list: { flex: 1, backgroundColor: HB_COLORS.white },
  loading: { padding: HB_SPACING.xl },
  footer: {
    gap: HB_SPACING.xs,
    paddingTop: HB_SPACING.sm,
    paddingHorizontal: HB_SPACING.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.surface,
  },
  count: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  actions: { flexDirection: "row", gap: 10 },
  action: { flex: 1, borderRadius: 8 },
  actionContent: { minHeight: 46 },
  pressed: { opacity: 0.6 },
});
