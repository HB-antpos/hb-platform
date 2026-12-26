// 私聊信息：对方是谁、免打扰、置顶聊天、不接收对方的消息、谁能看到这里的内容、删除自己这边的记录。
import { Alert, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { chatApi } from "./client";
import { describeStores } from "./direct";
import { titleOf } from "./display";
import { useChatCache } from "./hooks";
import { DangerButton, MySettingsRows, Row } from "./info-screen";
import { ConversationPage, useAction } from "./manage-page";
import { buildChatHistoryHref, CHAT_ROUTES } from "./routes";
import type { ConversationDetail } from "./types";
import { ChatTag, ConversationAvatar } from "./ui";
import { useCanTranslate } from "./use-translate";

export function DirectInfoScreen() {
  const { t } = useAppTranslation("chat");
  return <ConversationPage title={t("direct.info.title")}>{(detail) => <DirectInfo detail={detail} />}</ConversationPage>;
}

function DirectInfo({ detail: { conversation, direct } }: { detail: ConversationDetail }) {
  const { t } = useAppTranslation(["chat", "common"]);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const cache = useChatCache();
  const { busy, run, toast } = useAction();
  const { id, peer } = conversation;
  const name = titleOf(t, conversation);
  const stores = peer ? describeStores(t, peer) : "";
  const canTranslate = useCanTranslate();

  const confirmDelete = () =>
    Alert.alert(t("direct.info.deleteTitle", { name }), t("direct.info.deleteHint", { name }), [
      { text: t("common:actions.cancel"), style: "cancel" },
      {
        text: t("actions.discard"),
        style: "destructive",
        onPress: () =>
          void run(async () => {
            await chatApi.deleteMyMessages(id);
            cache.removeConversation(id);
            cache.forgetMessages(id);
            router.dismissTo(CHAT_ROUTES.list as Href);
          }),
      },
    ]);

  return (
    <>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, HB_SPACING.lg) }]}>
        <View style={[styles.card, styles.person]}>
          <ConversationAvatar conversation={conversation} />
          <View style={styles.grow}>
            <View style={styles.nameLine}>
              <Text style={styles.name} numberOfLines={2}>{name}</Text>
              {peer?.isManager && !peer.isAdmin ? <ChatTag tone="manager" label={t("room.managerTag")} /> : null}
              {direct?.block === "peerDisabled" ? <ChatTag tone="plain" label={t("direct.disabledTag")} /> : null}
            </View>
            {stores ? <Text style={styles.hint}>{stores}</Text> : null}
          </View>
        </View>

        <View style={styles.card}>
          <Row first label={t("history.title")} onPress={() => router.push(buildChatHistoryHref(id) as Href)} />
        </View>

        <View style={styles.card}>
          <MySettingsRows conversation={conversation} busy={busy} run={run} />
          {direct?.canRefuse ? (
            <Row label={t("direct.info.refuse", { name })} hint={t("direct.info.refuseHint")}>
              <Switch
                accessibilityLabel={t("direct.info.refuse", { name })}
                value={!direct.receiving}
                disabled={busy}
                onValueChange={(refuse) => void run(async () => cache.setDetail(await chatApi.setReceiving(id, !refuse)))}
              />
            </Row>
          ) : null}
        </View>

        <View style={[styles.card, styles.privacy]}>
          <MaterialCommunityIcons name="eye-outline" size={20} color={HB_COLORS.textSecondary} />
          <View style={styles.grow}>
            <Text style={styles.privacyTitle}>{t("direct.info.whoCanSee")}</Text>
            <Text style={styles.hint}>{t("direct.info.whoCanSeeHint")}</Text>
            {canTranslate ? <Text style={[styles.hint, styles.translateHint]}>{t("translate.directHint")}</Text> : null}
          </View>
        </View>

        <DangerButton label={t("direct.info.delete")} disabled={busy} onPress={confirmDelete} />
        <Text style={[styles.hint, styles.kept]}>{t("direct.info.kept")}</Text>
      </ScrollView>
      {toast}
    </>
  );
}

const styles = StyleSheet.create({
  content: { gap: HB_SPACING.sm, padding: HB_SPACING.md },
  grow: { flex: 1, minWidth: 0 },
  card: { borderRadius: HB_RADIUS.surface, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, backgroundColor: HB_COLORS.white },
  person: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, padding: HB_SPACING.md },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 18, lineHeight: 24, fontWeight: "700", color: HB_COLORS.textPrimary },
  hint: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  privacy: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.sm, padding: HB_SPACING.md },
  privacyTitle: { fontSize: 15, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  translateHint: { marginTop: 6 },
  kept: { textAlign: "center" },
});
