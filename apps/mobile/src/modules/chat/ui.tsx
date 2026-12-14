// 群聊列表和聊天页共用的小组件。颜色、圆角用 HB 令牌，个人头像的颜色沿用全 App 的 getEntityTone，不另做一套。
import { StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { getEntityTone } from "@/shared/utils/entity-color";
import { useChatConnectionStore } from "./connection-store";
import { initialOf } from "./display";
import type { ConversationSummary } from "./types";

const BADGE_RED = "#D92D20";
const NOTICE_BACKGROUND = "#FFFAEB";
const STORE_BACKGROUND = "#EAF2FF";

/** 一个人的方形头像：名字首字，同一个人颜色固定；自己是蓝底白字。 */
export function PersonAvatar({ userGuid, name, mine = false, size = 36 }: { userGuid: string; name: string; mine?: boolean; size?: number }) {
  const tone = getEntityTone(userGuid, "store");
  return (
    <View
      style={[styles.avatar, { width: size, height: size, backgroundColor: mine ? HB_COLORS.action : tone.backgroundColor }]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      <Text allowFontScaling={false} style={[styles.initial, { color: mine ? HB_COLORS.white : tone.textColor }]}>
        {initialOf(name)}
      </Text>
    </View>
  );
}

/** 群头像：公告是喇叭，门店群是店铺，普通群用前几个成员的首字拼四格。 */
export function ConversationAvatar({ conversation }: { conversation: ConversationSummary }) {
  if (conversation.kind !== "group") {
    const announcement = conversation.kind === "announcement";
    return (
      <View style={[styles.avatar, styles.groupAvatar, { backgroundColor: announcement ? HB_COLORS.action : STORE_BACKGROUND }]}>
        <MaterialCommunityIcons
          name={announcement ? "bullhorn-outline" : "storefront-outline"}
          size={24}
          color={announcement ? HB_COLORS.white : HB_COLORS.action}
        />
      </View>
    );
  }
  // 超过 4 个人时，第 4 格写还有几个人。
  const shown = conversation.memberCount > 4 ? conversation.avatarNames.slice(0, 3) : conversation.avatarNames;
  const rest = conversation.memberCount > 4 ? Math.min(conversation.memberCount - 3, 99) : 0;
  return (
    <View style={[styles.avatar, styles.groupAvatar, styles.mosaic]}>
      {shown.map((name, index) => {
        const tone = getEntityTone(name, "store");
        return (
          <View key={`${index}-${name}`} style={[styles.tile, { backgroundColor: tone.backgroundColor }]}>
            <Text allowFontScaling={false} style={[styles.tileText, { color: tone.textColor }]}>{initialOf(name)}</Text>
          </View>
        );
      })}
      {rest > 0 ? (
        <View style={[styles.tile, { backgroundColor: HB_COLORS.surface }]}>
          <Text allowFontScaling={false} style={[styles.tileText, { color: HB_COLORS.textSecondary }]}>{`+${rest}`}</Text>
        </View>
      ) : null}
    </View>
  );
}

export function ChatTag({ label, tone }: { label: string; tone: "notice" | "store" | "manager" }) {
  return (
    <View style={[styles.tag, tagTones[tone]]}>
      <Text style={[styles.tagText, { color: tagColors[tone] }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

export function UnreadBadge({ text }: { text: string }) {
  return (
    <View style={styles.badge}>
      <Text allowFontScaling={false} style={styles.badgeText}>{text}</Text>
    </View>
  );
}

/** 没连上时才出现。刚打开或刚回到前台正在连的那一两秒不显示。 */
export function ConnectionBar() {
  const { t } = useAppTranslation("chat");
  const offline = useChatConnectionStore((state) => state.connection === "offline");
  if (!offline) return null;
  return (
    <View style={styles.connection} accessibilityRole="alert">
      <MaterialCommunityIcons name="wifi-off" size={16} color={HB_COLORS.warning} />
      <Text style={styles.connectionText}>{t("connection.offline")}</Text>
    </View>
  );
}

const tagColors = { notice: HB_COLORS.warning, store: HB_COLORS.action, manager: HB_COLORS.success } as const;
const tagTones = {
  notice: { backgroundColor: NOTICE_BACKGROUND },
  store: { backgroundColor: STORE_BACKGROUND },
  manager: { backgroundColor: "#ECFDF3" },
} as const;

export const CHAT_COLORS = { noticeBackground: NOTICE_BACKGROUND, unread: BADGE_RED } as const;

const styles = StyleSheet.create({
  avatar: { borderRadius: HB_RADIUS.control, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  groupAvatar: { width: 44, height: 44, borderRadius: 10 },
  initial: { fontSize: 15, fontWeight: "700" },
  mosaic: { flexDirection: "row", flexWrap: "wrap", alignContent: "center", gap: 2, padding: 3, backgroundColor: HB_COLORS.outlineMuted },
  tile: { width: 18, height: 18, borderRadius: 4, alignItems: "center", justifyContent: "center" },
  tileText: { fontSize: 10, lineHeight: 13, fontWeight: "700" },
  tag: { borderRadius: 4, paddingHorizontal: 6, paddingVertical: 1, flexShrink: 0 },
  tagText: { fontSize: 11, lineHeight: 16, fontWeight: "600" },
  badge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: "center", justifyContent: "center", backgroundColor: BADGE_RED },
  badgeText: { color: HB_COLORS.white, fontSize: 11, lineHeight: 14, fontWeight: "700", fontVariant: ["tabular-nums"] },
  connection: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: HB_SPACING.xs,
    paddingVertical: 6,
    backgroundColor: NOTICE_BACKGROUND,
  },
  connectionText: { fontSize: 12, lineHeight: 16, color: HB_COLORS.warning },
});
