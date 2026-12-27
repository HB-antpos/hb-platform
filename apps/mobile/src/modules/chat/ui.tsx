// 群聊列表和聊天页共用的小组件。颜色、圆角用 HB 令牌，个人头像的颜色沿用全 App 的 getEntityTone，不另做一套。
import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { AvatarPhoto } from "@/modules/employee-avatar/avatar-photo";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { getEntityTone } from "@/shared/utils/entity-color";
import { useChatConnectionStore } from "./connection-store";
import { initialOf } from "./display";
import { iconOf, paintOf } from "./group-icon";
import type { ChatPerson, ConversationSummary, GroupIcon } from "./types";

const BADGE_RED = "#D92D20";
const NOTICE_BACKGROUND = "#FFFAEB";
const STORE_BACKGROUND = "#EAF2FF";
const MUTED_BACKGROUND = "#FEF3F2";

/** 聊天页和群信息这几个二级页的外框。底部安全区由各页自己留。 */
export function ChatPage({ children }: { children: ReactNode }) {
  return <SafeAreaView style={styles.page} edges={["top", "left", "right"]}>{children}</SafeAreaView>;
}

export function ChatHeader({ title, avatar, tag, subtitle, onBack, closes = false, right }: {
  title: string;
  /** 标题左边的群图标，只有群的聊天页有。 */
  avatar?: ReactNode;
  /** 跟在标题后面的小标签，比如私聊里的「账号已停用」。 */
  tag?: ReactNode;
  subtitle?: string;
  onBack: () => void;
  /** 选完就走的页面，左上角是 ✕ 不是返回箭头。 */
  closes?: boolean;
  right?: ReactNode;
}) {
  const { t } = useAppTranslation("common");
  return (
    <View style={styles.header}>
      {closes ? (
        <HeaderButton icon="close" label={t("actions.close")} onPress={onBack} />
      ) : (
        <HeaderButton icon="chevron-left" label={t("actions.back")} size={30} onPress={onBack} />
      )}
      {avatar ? <View style={styles.headerAvatar}>{avatar}</View> : null}
      <View style={styles.heading}>
        <View style={styles.titleLine}>
          <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>{title}</Text>
          {tag}
        </View>
        {subtitle ? <Text style={styles.subtitle} numberOfLines={1}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
}

export function HeaderButton({ icon, label, size = 24, onPress }: {
  icon: ComponentProps<typeof MaterialCommunityIcons>["name"];
  label: string;
  size?: number;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
    >
      <MaterialCommunityIcons name={icon} size={size} color={HB_COLORS.textPrimary} />
    </Pressable>
  );
}

export function SearchBox({ value, placeholder, onChangeText }: { value: string; placeholder: string; onChangeText: (value: string) => void }) {
  const { t } = useAppTranslation("chat");
  return (
    <View style={styles.search}>
      <MaterialCommunityIcons name="magnify" size={20} color={HB_COLORS.textSecondary} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={HB_COLORS.textSecondary}
        accessibilityLabel={placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={50}
        returnKeyType="search"
        style={styles.searchInput}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t("list.clearSearch")} hitSlop={10} onPress={() => onChangeText("")}>
          <MaterialCommunityIcons name="close-circle" size={18} color={HB_COLORS.textSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** 筛选和分类用的圆角按钮。 */
export function Chip({ label, selected, role = "button", onPress, children }: {
  label: string;
  selected: boolean;
  role?: "button" | "tab" | "radio";
  onPress: () => void;
  children?: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.chip, selected && styles.chipSelected]}
    >
      <Text style={[styles.chipText, selected && styles.chipTextSelected]} numberOfLines={1}>{label}</Text>
      {children}
    </Pressable>
  );
}

const MUTED_TONE = { backgroundColor: "#EEF0F3", textColor: HB_COLORS.textSecondary };

/** 一个人的方形头像：有审核通过的照片就显示照片，没有就是名字首字，同一个人颜色固定；自己是蓝底白字；muted 是灰色，用在颜色另有含义的打卡卡片上。 */
export function PersonAvatar({ userGuid, name, mine = false, muted = false, size = 36 }: {
  userGuid: string;
  name: string;
  mine?: boolean;
  muted?: boolean;
  size?: number;
}) {
  const tone = muted ? MUTED_TONE : getEntityTone(userGuid, "store");
  // 通话页上的大头像，字和圆角跟着放大。
  const large = size > 44;
  return (
    <View
      style={[
        styles.avatar,
        { width: size, height: size, backgroundColor: mine ? HB_COLORS.action : tone.backgroundColor },
        large && { borderRadius: Math.round(size * 0.23) },
      ]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      <Text
        allowFontScaling={false}
        style={[styles.initial, { color: mine ? HB_COLORS.white : tone.textColor }, large && { fontSize: Math.round(size * 0.4) }]}
      >
        {initialOf(name)}
      </Text>
      <AvatarPhoto userGuid={userGuid} radius={large ? Math.round(size * 0.23) : styles.avatar.borderRadius} />
    </View>
  );
}

/** 几个人一起通话的头像：一个人就是他自己，多个人用首字拼四格。 */
export function PeopleAvatar({ people }: { people: readonly ChatPerson[] }) {
  if (people.length === 1) return <PersonAvatar userGuid={people[0].userGuid} name={people[0].displayName} size={44} />;
  return (
    <View style={[styles.avatar, styles.groupAvatar, styles.mosaic]} accessible={false} importantForAccessibility="no-hide-descendants">
      {people.slice(0, 4).map((person) => {
        const tone = getEntityTone(person.userGuid, "store");
        return (
          <View key={person.userGuid} style={[styles.tile, { backgroundColor: tone.backgroundColor }]}>
            <Text allowFontScaling={false} style={[styles.tileText, { color: tone.textColor }]}>{initialOf(person.displayName)}</Text>
          </View>
        );
      })}
    </View>
  );
}

/** 群图标：深色底白字，和浅色底的个人头像分得开。 */
export function GroupIconView({ icon, size = 44 }: { icon: GroupIcon; size?: number }) {
  const { backgroundColor, symbol, text } = paintOf(icon);
  return (
    <View
      style={[styles.avatar, { width: size, height: size, borderRadius: Math.round(size * 0.23), backgroundColor }]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      {symbol ? (
        <MaterialCommunityIcons name={symbol} size={Math.round(size * 0.55)} color={HB_COLORS.white} />
      ) : (
        // 两个字的小一号，不然顶到边。
        <Text allowFontScaling={false} style={[styles.groupText, { fontSize: Math.round(size * (Array.from(text).length > 1 ? 0.36 : 0.41)) }]}>
          {text}
        </Text>
      )}
    </View>
  );
}

/** 会话的头像：公告是喇叭，门店群和普通群是群图标，私聊是对方的头像。 */
export function ConversationAvatar({ conversation, size = 44 }: { conversation: ConversationSummary; size?: number }) {
  if (conversation.kind === "direct") {
    return <PersonAvatar userGuid={conversation.peer?.userGuid ?? conversation.id} name={conversation.name} size={size} />;
  }
  if (conversation.kind === "announcement") {
    return (
      <View style={[styles.avatar, { width: size, height: size, borderRadius: Math.round(size * 0.23), backgroundColor: HB_COLORS.action }]}>
        <MaterialCommunityIcons name="bullhorn-outline" size={Math.round(size * 0.55)} color={HB_COLORS.white} />
      </View>
    );
  }
  return <GroupIconView icon={iconOf(conversation)} size={size} />;
}

/** muted：红色，「禁言中」。plain：灰色，「账号已停用」。 */
export function ChatTag({ label, tone }: { label: string; tone: "notice" | "store" | "manager" | "muted" | "plain" }) {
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

const tagColors = {
  notice: HB_COLORS.warning,
  store: HB_COLORS.action,
  manager: HB_COLORS.success,
  muted: HB_COLORS.danger,
  plain: HB_COLORS.textSecondary,
} as const;
const tagTones = {
  notice: { backgroundColor: NOTICE_BACKGROUND },
  store: { backgroundColor: STORE_BACKGROUND },
  manager: { backgroundColor: "#ECFDF3" },
  muted: { backgroundColor: MUTED_BACKGROUND },
  plain: { backgroundColor: HB_COLORS.surfaceMuted },
} as const;

export const CHAT_COLORS = { noticeBackground: NOTICE_BACKGROUND, mutedBackground: MUTED_BACKGROUND, unread: BADGE_RED } as const;

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: HB_COLORS.background },
  header: { flexDirection: "row", alignItems: "center", minHeight: 56, paddingRight: HB_SPACING.xs },
  headerButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  headerAvatar: { marginRight: 10 },
  heading: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  title: { flexShrink: 1, fontSize: 17, lineHeight: 24, fontWeight: "700", color: HB_COLORS.textPrimary },
  subtitle: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 44,
    marginHorizontal: HB_SPACING.md,
    paddingHorizontal: HB_SPACING.sm,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
  },
  searchInput: { flex: 1, paddingVertical: 8, fontSize: 15, color: HB_COLORS.textPrimary },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.white,
  },
  chipSelected: { borderColor: HB_COLORS.brand, backgroundColor: "#EAF2FF" },
  chipText: { flexShrink: 1, fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  chipTextSelected: { color: HB_COLORS.action, fontWeight: "700" },
  pressed: { opacity: 0.6 },
  avatar: { borderRadius: HB_RADIUS.control, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  groupAvatar: { width: 44, height: 44, borderRadius: 10 },
  initial: { fontSize: 15, fontWeight: "700" },
  groupText: { fontWeight: "700", color: HB_COLORS.white },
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
