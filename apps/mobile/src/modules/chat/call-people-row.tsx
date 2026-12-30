// 选谁通话的一行：选人页和通话里加人共用。能打的右边是勾；打不了的变灰，写明为什么。
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { canPick, personNoteKey, type CallPerson } from "./call";
import { ChatTag, PersonAvatar } from "./ui";

export function CallPersonRow({ person, checked, isManager = false, note, disabled, onPress }: {
  person: CallPerson;
  checked: boolean;
  isManager?: boolean;
  /** 已经在这通电话里：只显示这句话，不能选。 */
  note?: string;
  /** 人满了，没选上的也变灰。 */
  disabled: boolean;
  onPress: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const noteKey = personNoteKey(person.state);
  const pickable = !note && canPick(person);
  // 正在通话的人也能叫（他会收到一条未接），所以写成名字后面的标签；打不了的写在右边。
  const busyTag = pickable && noteKey ? t(noteKey) : "";
  const reason = note ?? (pickable || !noteKey ? "" : t(noteKey));
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      accessibilityLabel={[person.displayName, busyTag, reason].filter(Boolean).join(", ")}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={[styles.person, disabled && styles.dim]}>
        <PersonAvatar userGuid={person.userGuid} name={person.displayName} />
        <Text style={styles.name} numberOfLines={1}>{person.displayName}</Text>
        {isManager ? <ChatTag tone="manager" label={t("room.managerTag")} /> : null}
        {busyTag ? <ChatTag tone="notice" label={busyTag} /> : null}
      </View>
      {reason ? (
        <Text style={styles.reason}>{reason}</Text>
      ) : (
        <View style={disabled && styles.dim}>
          <MaterialCommunityIcons
            name={checked ? "checkbox-marked-circle" : "checkbox-blank-circle-outline"}
            size={24}
            color={checked ? HB_COLORS.action : HB_COLORS.outline}
          />
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.sm,
    minHeight: 56,
    paddingHorizontal: HB_SPACING.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outline,
  },
  person: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  name: { flexShrink: 1, marginLeft: 4, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  reason: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  dim: { opacity: 0.45 },
  pressed: { opacity: 0.6 },
});
