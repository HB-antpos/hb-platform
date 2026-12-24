// 发起私聊：点一个人就直接进聊天，没有「确定」。店员只列同店和同群的人；店长只列自己管理的分店和同群的人，总部列所有人，都可以按分店筛。
import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Snackbar } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { buildPeopleRows, canFindAnyone, filtersByStore, reachKeyOf, storesOfPeople } from "./direct";
import { chatErrorKey } from "./errors";
import { useCanDirect, useChatAccess, useChatMe, useDirectPeople } from "./hooks";
import { PlainPage } from "./manage-page";
import type { ChatMe } from "./types";
import { ChatTag, Chip, PersonAvatar, SearchBox } from "./ui";
import { useOpenDirect } from "./use-direct";

export function NewDirectScreen() {
  const { t } = useAppTranslation("chat");
  const allowed = useChatAccess();
  const canDirect = useCanDirect();
  const me = useChatMe().data;
  return (
    <PlainPage title={t("direct.newTitle")} closes>
      {allowed && canDirect && me ? <PeopleList me={me} /> : <EmptyState title={t("direct.notOpen")} />}
    </PlainPage>
  );
}

function PeopleList({ me }: { me: ChatMe }) {
  const { t } = useAppTranslation(["chat", "common"]);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { data: people, error, isLoading, refetch } = useDirectPeople(true);
  const [keyword, setKeyword] = useState("");
  const [storeCode, setStoreCode] = useState<string | null>(null);
  const { open, errorKey, clearError } = useOpenDirect((href) => router.replace(href));
  const byStore = filtersByStore(me);
  const stores = useMemo(() => (byStore ? storesOfPeople(people ?? []) : []), [byStore, people]);
  const rows = useMemo(() => buildPeopleRows(t, people ?? [], me, { storeCode, keyword }), [keyword, me, people, storeCode, t]);

  const renderEmpty = () => {
    if (isLoading) return <ActivityIndicator style={styles.loading} color={HB_COLORS.action} />;
    if (error && !people) {
      return (
        <EmptyState
          title={t("picker.loadFailed")}
          description={t(chatErrorKey(error))}
          actionLabel={t("common:actions.retry")}
          onAction={() => void refetch()}
        />
      );
    }
    return <EmptyState title={t(keyword.trim() ? "direct.noMatch" : "picker.empty")} />;
  };

  return (
    <>
      <View style={styles.top}>
        <SearchBox value={keyword} onChangeText={setKeyword} placeholder={t("picker.search")} />
        {stores.length > 1 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chips}>
            <Chip label={t("picker.allStores")} selected={!storeCode} onPress={() => setStoreCode(null)} />
            {stores.map((store) => (
              <Chip
                key={store.storeCode}
                label={store.storeName}
                selected={store.storeCode === storeCode}
                onPress={() => setStoreCode(store.storeCode)}
              />
            ))}
          </ScrollView>
        ) : null}
      </View>
      <FlatList
        data={rows}
        keyExtractor={(row) => row.key}
        style={styles.list}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListEmptyComponent={renderEmpty}
        renderItem={({ item }) => {
          if (item.type === "section") {
            return (
              <View style={styles.section}>
                <Text accessibilityRole="header" style={styles.sectionText} numberOfLines={1}>{item.title}</Text>
                {item.count === null ? null : <Text style={styles.sectionText}>{t("direct.peopleCount", { count: item.count })}</Text>}
              </View>
            );
          }
          const { person, note } = item;
          const disabled = !person.canMessage;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled }}
              accessibilityLabel={[person.displayName, note].filter(Boolean).join(", ")}
              disabled={disabled}
              onPress={() => void open(person.userGuid)}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
            >
              <View style={disabled && styles.disabled}>
                <PersonAvatar userGuid={person.userGuid} name={person.displayName} />
              </View>
              <Text style={[styles.name, disabled && styles.disabled]} numberOfLines={1}>{person.displayName}</Text>
              {person.isManager && !person.isAdmin ? <ChatTag tone="manager" label={t("room.managerTag")} /> : null}
              <Text style={styles.note} numberOfLines={1}>{note}</Text>
            </Pressable>
          );
        }}
      />
      {canFindAnyone(me) ? null : (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, HB_SPACING.sm) }]}>
          <MaterialCommunityIcons name="information-outline" size={16} color={HB_COLORS.textSecondary} />
          <Text style={styles.footerText}>{t(reachKeyOf(me))}</Text>
        </View>
      )}
      <Snackbar visible={errorKey !== null} duration={3000} onDismiss={clearError}>{errorKey ? t(errorKey) : ""}</Snackbar>
    </>
  );
}

const styles = StyleSheet.create({
  top: { gap: HB_SPACING.sm, paddingBottom: HB_SPACING.sm },
  chips: { gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.md },
  list: { flex: 1, backgroundColor: HB_COLORS.white },
  loading: { padding: HB_SPACING.xl },
  section: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: HB_SPACING.sm,
    minHeight: 32,
    paddingHorizontal: HB_SPACING.md,
    backgroundColor: HB_COLORS.background,
  },
  sectionText: { flexShrink: 1, fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 56,
    paddingHorizontal: HB_SPACING.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outline,
  },
  name: { flexShrink: 1, marginLeft: HB_SPACING.xxs, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  // 分店靠右。放不下时先把分店缩到底，再缩名字（权重差得不够大，短名字少一个像素也会变成省略号）。
  // 同名的人靠分店区分，再窄也给它留几个字。
  note: { flexGrow: 1, flexShrink: 10000, minWidth: 96, textAlign: "right", fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.6 },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingTop: HB_SPACING.sm,
    paddingHorizontal: HB_SPACING.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.surface,
  },
  footerText: { flex: 1, fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
});
