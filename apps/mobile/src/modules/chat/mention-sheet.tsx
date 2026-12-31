import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { ConversationMember } from "./types";
import { ChatTag, PersonAvatar } from "./ui";

/** 一个群最多 500 人，弹层里的列表不做虚拟化，所以只列前面一段，其余靠搜索。 */
const MAX_SHOWN = 60;

/** 从群成员里选一个：输入 @ 以后（不含自己），或者按说话人找聊天记录。 */
export function MentionSheet({ title, members, onPick, onDismiss }: {
  /** 不传是「选择要 @ 的人」。 */
  title?: string;
  members: ConversationMember[];
  onPick: (member: ConversationMember) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const [keyword, setKeyword] = useState("");
  const shown = useMemo(() => {
    const text = keyword.trim().toLowerCase();
    return members.filter((member) => member.displayName.toLowerCase().includes(text)).slice(0, MAX_SHOWN);
  }, [keyword, members]);

  return (
    <BusinessSheet visible title={title ?? t("mention.title")} onDismiss={onDismiss} keepBelowStatusBar>
      <TextInput
        value={keyword}
        onChangeText={setKeyword}
        placeholder={t("mention.search")}
        placeholderTextColor={HB_COLORS.textSecondary}
        accessibilityLabel={t("mention.search")}
        autoCorrect={false}
        style={styles.search}
      />
      {shown.length === 0 ? <Text style={styles.empty}>{t("mention.empty")}</Text> : null}
      {shown.map((member) => (
        <Pressable
          key={member.userGuid}
          accessibilityRole="button"
          accessibilityLabel={member.displayName}
          onPress={() => onPick(member)}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
          <PersonAvatar userGuid={member.userGuid} name={member.displayName} />
          <View style={styles.nameLine}>
            <Text style={styles.name} numberOfLines={1}>{member.displayName}</Text>
            {member.isManager ? <ChatTag tone="manager" label={t("room.managerTag")} /> : null}
          </View>
        </Pressable>
      ))}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  search: {
    minHeight: 44,
    paddingHorizontal: HB_SPACING.sm,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    fontSize: 15,
    color: HB_COLORS.textPrimary,
  },
  empty: { paddingVertical: HB_SPACING.lg, textAlign: "center", fontSize: 14, color: HB_COLORS.textSecondary },
  row: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 48 },
  pressed: { opacity: 0.6 },
  nameLine: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
});
