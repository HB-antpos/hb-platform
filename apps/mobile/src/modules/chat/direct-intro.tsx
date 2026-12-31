// 私聊还没有消息时，中间显示对方是谁。谁能看到这里的内容写在「私聊信息」页，这里不重复。
import { StyleSheet, Text, View } from "react-native";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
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
    </View>
  );
}

const styles = StyleSheet.create({
  intro: { alignItems: "center", paddingHorizontal: HB_SPACING.lg },
  name: { marginTop: HB_SPACING.sm, textAlign: "center", fontSize: 18, lineHeight: 24, fontWeight: "700", color: HB_COLORS.textPrimary },
  stores: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
});
