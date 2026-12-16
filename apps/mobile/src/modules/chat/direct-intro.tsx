// 私聊还没有消息时，中间显示对方是谁、谁能看到这里的内容。
import { StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { describeStores } from "./direct";
import type { DirectPeer } from "./types";
import { PersonAvatar } from "./ui";

export function DirectIntro({ peer }: { peer: DirectPeer }) {
  const { t } = useAppTranslation("chat");
  const stores = describeStores(t, peer);
  return (
    <View style={styles.intro}>
      <PersonAvatar userGuid={peer.userGuid} name={peer.displayName} size={72} />
      <Text style={styles.name} numberOfLines={2}>{peer.displayName}</Text>
      {stores ? <Text style={styles.stores}>{stores}</Text> : null}
      <View style={styles.privacy}>
        <MaterialCommunityIcons name="eye-outline" size={18} color={HB_COLORS.textSecondary} />
        <Text style={styles.privacyText}>{t("direct.privacy")}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  intro: { alignItems: "center", paddingHorizontal: HB_SPACING.lg },
  name: { marginTop: HB_SPACING.sm, textAlign: "center", fontSize: 18, lineHeight: 24, fontWeight: "700", color: HB_COLORS.textPrimary },
  stores: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  privacy: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: HB_SPACING.xs,
    maxWidth: 420,
    marginTop: HB_SPACING.lg,
    padding: HB_SPACING.sm,
    borderRadius: HB_RADIUS.surface,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  privacyText: { flexShrink: 1, fontSize: 13, lineHeight: 19, color: HB_COLORS.textSecondary },
});
