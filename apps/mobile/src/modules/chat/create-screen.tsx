// 新建群聊：只有总部能建。门店群一家店一个，普通群随便起名。
import { useState } from "react";
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { chatApi } from "./client";
import { defaultSelection } from "./directory";
import { isUnanswered } from "./errors";
import { useChatAccess, useChatCache, useChatMe, useDirectoryStores, useDirectoryUsers, useMyGuid } from "./hooks";
import { FooterButton, PlainPage, useAction, useGoBack } from "./manage-page";
import { MemberPicker } from "./member-picker";
import { buildChatRoomHref, MAX_NAME_LENGTH } from "./routes";
import type { DirectoryStore } from "./types";
import { Chip } from "./ui";

const KINDS = ["store", "group"] as const;

export function ChatCreateScreen() {
  const { t } = useAppTranslation("chat");
  const allowed = useChatAccess();
  const me = useChatMe();
  return (
    <PlainPage title={t("create.title")}>
      {!allowed ? (
        <EmptyState title={t("notAllowed")} />
      ) : me.data && !me.data.isAdmin ? (
        <EmptyState title={t("create.adminOnly")} />
      ) : (
        <CreateForm />
      )}
    </PlainPage>
  );
}

function CreateForm() {
  const { t } = useAppTranslation("chat");
  const router = useRouter();
  const goBack = useGoBack();
  const cache = useChatCache();
  const myGuid = useMyGuid();
  const users = useDirectoryUsers(null);
  const stores = useDirectoryStores();
  const { busy, run, toast } = useAction();

  const [kind, setKind] = useState<(typeof KINDS)[number]>("store");
  const [store, setStore] = useState<DirectoryStore | null>(null);
  /** 为空表示没改过：门店群用「店名 门店群」。 */
  const [typedName, setTypedName] = useState<string | null>(null);
  const [filterStore, setFilterStore] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [choosingStore, setChoosingStore] = useState(false);

  const isStore = kind === "store";
  const suggestedName = isStore && store ? t("create.storeGroupName", { store: store.storeName }) : "";
  const name = typedName ?? suggestedName;
  const selected = picked ?? defaultSelection(users.data ?? [], myGuid);
  const ready = name.trim().length > 0 && selected.length > 0 && (!isStore || store !== null);

  const create = () =>
    void run(
      async () => {
        const detail = await chatApi.createConversation({
          kind,
          storeCode: isStore ? store?.storeCode ?? null : null,
          name: name.trim(),
          memberGuids: selected,
        });
        cache.setDetail(detail);
        // 返回时回到群聊列表，不回到这张表单。
        router.replace(buildChatRoomHref(detail.conversation.id) as Href);
      },
      (error) => {
        if (!isUnanswered(error)) return false;
        // 可能已经建成了，先看列表，别直接再点一次。
        cache.refreshAll();
        Alert.alert(t("create.unknownTitle"), t("create.unknownHint"), [
          { text: t("create.stay"), style: "cancel" },
          { text: t("create.checkList"), onPress: goBack },
        ]);
        return true;
      },
    );

  const form = (
    <View style={styles.form}>
      <View style={styles.kinds} accessibilityRole="radiogroup">
        {KINDS.map((item) => (
          <Chip key={item} role="radio" label={t(`room.kinds.${item}`)} selected={item === kind} onPress={() => setKind(item)} />
        ))}
      </View>
      <View style={styles.card}>
        {isStore ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={[t("create.store"), store?.storeName ?? t("create.chooseStore")].join(", ")}
            onPress={() => setChoosingStore(true)}
            style={({ pressed }) => [styles.field, styles.fieldDivider, pressed && styles.pressed]}
          >
            <Text style={styles.label}>{t("create.store")}</Text>
            <Text style={[styles.value, !store && styles.muted]} numberOfLines={1}>{store?.storeName ?? t("create.chooseStore")}</Text>
            <MaterialCommunityIcons name="chevron-down" size={22} color={HB_COLORS.textSecondary} />
          </Pressable>
        ) : null}
        <View style={styles.field}>
          <Text style={styles.label}>{t("create.name")}</Text>
          <TextInput
            value={name}
            onChangeText={setTypedName}
            placeholder={t("create.namePlaceholder")}
            placeholderTextColor={HB_COLORS.textSecondary}
            accessibilityLabel={t("create.name")}
            maxLength={MAX_NAME_LENGTH}
            style={[styles.value, styles.input]}
          />
        </View>
      </View>
    </View>
  );

  return (
    <>
      <MemberPicker
        users={users}
        stores={stores}
        selected={selected}
        storeCode={filterStore}
        showStores
        onChangeStore={setFilterStore}
        onChange={setPicked}
        header={form}
      />
      <FooterButton label={t("create.submit", { count: selected.length })} disabled={!ready} busy={busy} onPress={create} />
      {choosingStore ? (
        <BusinessSheet visible title={t("create.chooseStore")} onDismiss={() => setChoosingStore(false)}>
          {stores.data?.map((item) => (
            <Pressable
              key={item.storeCode}
              accessibilityRole="button"
              accessibilityState={{ disabled: item.hasStoreGroup, selected: item.storeCode === store?.storeCode }}
              disabled={item.hasStoreGroup}
              onPress={() => {
                setStore(item);
                // 选了哪家店，下面就先列这家店的人。
                setFilterStore(item.storeCode);
                setChoosingStore(false);
              }}
              style={({ pressed }) => [styles.store, pressed && styles.pressed]}
            >
              <Text style={[styles.storeName, item.hasStoreGroup && styles.muted]} numberOfLines={1}>{item.storeName}</Text>
              {item.hasStoreGroup ? (
                <Text style={styles.muted}>{t("create.hasGroup")}</Text>
              ) : item.storeCode === store?.storeCode ? (
                <MaterialCommunityIcons name="check" size={22} color={HB_COLORS.action} />
              ) : null}
            </Pressable>
          ))}
          {stores.data?.length ? null : <Text style={[styles.muted, styles.noStores]}>{t(stores.isLoading ? "create.loadingStores" : "create.noStores")}</Text>}
        </BusinessSheet>
      ) : null}
      {toast}
    </>
  );
}

const styles = StyleSheet.create({
  form: { gap: HB_SPACING.sm, paddingHorizontal: HB_SPACING.md },
  kinds: { flexDirection: "row", gap: HB_SPACING.xs },
  card: { borderRadius: HB_RADIUS.surface, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, backgroundColor: HB_COLORS.white },
  field: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 52, paddingHorizontal: HB_SPACING.md },
  fieldDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: HB_COLORS.outline },
  label: { minWidth: 64, fontSize: 15, lineHeight: 20, color: HB_COLORS.textSecondary },
  value: { flex: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  input: { paddingVertical: 12 },
  muted: { color: HB_COLORS.textSecondary },
  noStores: { paddingVertical: HB_SPACING.lg, textAlign: "center" },
  store: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 48 },
  storeName: { flex: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  pressed: { opacity: 0.6 },
});
