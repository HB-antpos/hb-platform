// 选人：新建群聊和拉人共用。上面是已选的人，下面按分店和姓名筛。
import { useMemo, useState, type ReactElement } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { filterDirectory, isAllSelected, selectable, storesWithUsers, toggleAll } from "./directory";
import { chatErrorKey } from "./errors";
import type { useDirectoryStores, useDirectoryUsers } from "./hooks";
import type { DirectoryUser } from "./types";
import { ChatTag, Chip, PersonAvatar, SearchBox } from "./ui";

export function MemberPicker({ users, stores, selected, storeCode, showStores, onChangeStore, onChange, header }: {
  users: ReturnType<typeof useDirectoryUsers>;
  stores: ReturnType<typeof useDirectoryStores>;
  selected: readonly string[];
  /** 正在看哪家店的人；为空是全部。 */
  storeCode: string | null;
  /** 名字下面写不写是哪家店的：店长不写。 */
  showStores: boolean;
  onChangeStore: (storeCode: string | null) => void;
  onChange: (selected: string[]) => void;
  /** 跟着列表一起滚的内容，新建群聊的群名称和门店放这里。 */
  header?: ReactElement;
}) {
  const { t } = useAppTranslation(["chat", "common"]);
  const [keyword, setKeyword] = useState("");
  const all = users.data;
  const shown = useMemo(() => filterDirectory(all ?? [], { storeCode, keyword }), [all, keyword, storeCode]);
  const storeNames = useMemo(() => new Map(stores.data?.map((store) => [store.storeCode, store.storeName])), [stores.data]);
  const storeOptions = useMemo(() => storesWithUsers(stores.data ?? [], all ?? []), [all, stores.data]);
  const chosen = useMemo(() => (all ?? []).filter((user) => selected.includes(user.userGuid)), [all, selected]);

  const toggle = (user: DirectoryUser) =>
    onChange(selected.includes(user.userGuid) ? selected.filter((guid) => guid !== user.userGuid) : [...selected, user.userGuid]);

  const top = (
    <View style={styles.top}>
      {header}
      {chosen.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t("picker.selected", { count: chosen.length })}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chips}>
            {chosen.map((user) => (
              <Pressable
                key={user.userGuid}
                accessibilityRole="button"
                accessibilityLabel={t("picker.unselect", { name: user.displayName })}
                onPress={() => toggle(user)}
                style={({ pressed }) => [styles.chosen, pressed && styles.pressed]}
              >
                <Text style={styles.chosenText} numberOfLines={1}>{user.displayName}</Text>
                <MaterialCommunityIcons name="close" size={16} color={HB_COLORS.textSecondary} />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}
      <SearchBox value={keyword} onChangeText={setKeyword} placeholder={t("picker.search")} />
      {storeOptions.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chips}>
          <Chip label={t("picker.allStores")} selected={!storeCode} onPress={() => onChangeStore(null)} />
          {storeOptions.map((store) => (
            <Chip
              key={store.storeCode}
              label={store.storeName}
              selected={store.storeCode === storeCode}
              onPress={() => onChangeStore(store.storeCode)}
            />
          ))}
        </ScrollView>
      ) : null}
      {storeCode && !keyword.trim() && selectable(shown).length > 0 ? (
        <View style={styles.storeLine}>
          <Text style={styles.sectionTitle} numberOfLines={1}>
            {t("picker.storeCount", { store: storeNames.get(storeCode) ?? storeCode, count: shown.length })}
          </Text>
          <Pressable accessibilityRole="button" hitSlop={10} onPress={() => onChange(toggleAll(selected, shown))}>
            <Text style={styles.link}>{t(isAllSelected(selected, shown) ? "picker.clearStore" : "picker.selectStore")}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  const renderEmpty = () => {
    if (users.isLoading) return <ActivityIndicator style={styles.loading} color={HB_COLORS.action} />;
    if (users.isError && !users.data) {
      return (
        <EmptyState
          title={t("picker.loadFailed")}
          description={t(chatErrorKey(users.error))}
          actionLabel={t("common:actions.retry")}
          onAction={() => {
            void users.refetch();
            void stores.refetch();
          }}
        />
      );
    }
    return <EmptyState title={t("picker.empty")} description={t("picker.emptyHint")} />;
  };

  return (
    <FlatList
      data={shown}
      keyExtractor={(user) => user.userGuid}
      extraData={selected}
      style={styles.list}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      ListHeaderComponent={top}
      ListEmptyComponent={renderEmpty}
      renderItem={({ item }) => {
        const checked = item.inConversation || selected.includes(item.userGuid);
        const storeText = showStores ? item.storeCodes.map((code) => storeNames.get(code) ?? code).join(t("listSeparator")) : "";
        return (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked, disabled: item.inConversation }}
            accessibilityLabel={[item.displayName, item.inConversation ? t("picker.alreadyIn") : storeText].filter(Boolean).join(", ")}
            disabled={item.inConversation}
            onPress={() => toggle(item)}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <PersonAvatar userGuid={item.userGuid} name={item.displayName} />
            <View style={styles.person}>
              <View style={styles.nameLine}>
                <Text style={styles.name} numberOfLines={1}>{item.displayName}</Text>
                {item.isManager ? <ChatTag tone="manager" label={t("room.managerTag")} /> : null}
              </View>
              {storeText ? <Text style={styles.store} numberOfLines={1}>{storeText}</Text> : null}
            </View>
            {item.inConversation ? (
              <Text style={styles.store}>{t("picker.alreadyIn")}</Text>
            ) : (
              <MaterialCommunityIcons
                name={checked ? "checkbox-marked-circle" : "checkbox-blank-circle-outline"}
                size={24}
                color={checked ? HB_COLORS.action : HB_COLORS.outline}
              />
            )}
          </Pressable>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  list: { flex: 1, backgroundColor: HB_COLORS.white },
  top: { gap: HB_SPACING.sm, paddingVertical: HB_SPACING.sm, backgroundColor: HB_COLORS.background },
  section: { gap: 6 },
  sectionTitle: { flexShrink: 1, paddingHorizontal: HB_SPACING.md, fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  chips: { gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.md },
  chosen: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 34,
    maxWidth: 180,
    paddingLeft: 12,
    paddingRight: 8,
    borderRadius: 17,
    backgroundColor: HB_COLORS.outlineMuted,
  },
  chosenText: { flexShrink: 1, fontSize: 14, lineHeight: 20, color: HB_COLORS.textPrimary },
  storeLine: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingRight: HB_SPACING.md },
  link: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
  loading: { padding: HB_SPACING.xl },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.sm,
    minHeight: 56,
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outline,
  },
  person: { flex: 1, minWidth: 0 },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  store: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  pressed: { opacity: 0.6 },
});
