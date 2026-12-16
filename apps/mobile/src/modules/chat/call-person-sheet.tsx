// 点头像（或者成员行上的电话、一条通话记录）弹出的卡片：视频通话 / 语音通话 / @他。
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { canPick, personNoteKey, titleOfPeople, type CallKind } from "./call";
import type { IconName } from "./call-parts";
import type { CallPlan } from "./call-store";
import { isSameUser } from "./messages";
import { useCallActions, useCallPeople, useCanCall } from "./use-call";

export function CallPersonSheet({ plan, onMention, onDismiss }: {
  plan: CallPlan;
  /** 只有聊天页里有 @他。 */
  onMention?: () => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const canCall = useCanCall();
  const { call } = useCallActions();
  const people = useCallPeople(plan.conversationId, canCall).data;
  const name = titleOfPeople(t, plan.people, plan.conversationName);
  // 只叫一个人时先看打不打得通；还没查到就先让点，打不通服务端会说。
  const only = plan.people.length === 1 ? people?.find((person) => isSameUser(person.userGuid, plan.people[0].userGuid)) : undefined;
  const gone = plan.people.length === 1 && people !== undefined && !only;
  const blocked = gone || (only !== undefined && !canPick(only));
  const noteKey = gone ? "call.person.notInGroup" : only ? personNoteKey(only.state) : null;

  const start = (kind: CallKind) => {
    onDismiss();
    void call(kind, plan);
  };
  const button = (kind: CallKind, icon: IconName) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: blocked }}
      disabled={blocked}
      onPress={() => start(kind)}
      style={({ pressed }) => [styles.button, pressed && styles.pressed, blocked && styles.blocked]}
    >
      <MaterialCommunityIcons name={icon} size={27} color={HB_COLORS.action} />
      <Text style={styles.buttonText} numberOfLines={1}>{t(kind === "video" ? "call.video" : "call.voice")}</Text>
    </Pressable>
  );

  return (
    <BusinessSheet visible title={name} subtitle={plan.conversationName} onDismiss={onDismiss}>
      {canCall ? (
        <View style={styles.pair}>
          {button("video", "video-outline")}
          {button("voice", "phone-outline")}
        </View>
      ) : null}
      {canCall && noteKey ? <Text style={styles.note}>{t(noteKey)}</Text> : null}
      {onMention ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            onDismiss();
            onMention();
          }}
          style={({ pressed }) => [styles.mention, pressed && styles.pressed]}
        >
          <MaterialCommunityIcons name="at" size={22} color={HB_COLORS.textSecondary} />
          <Text style={styles.mentionText} numberOfLines={1}>{t("actions.mention", { name })}</Text>
        </Pressable>
      ) : null}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  pair: { flexDirection: "row", gap: 10 },
  button: {
    flex: 1,
    minHeight: 76,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    paddingHorizontal: HB_SPACING.xs,
    borderRadius: HB_RADIUS.surface,
    backgroundColor: "#EAF2FF",
  },
  buttonText: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: HB_COLORS.action },
  blocked: { opacity: 0.45 },
  note: { fontSize: 13, lineHeight: 18, textAlign: "center", color: HB_COLORS.textSecondary },
  mention: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 48 },
  mentionText: { flexShrink: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  pressed: { opacity: 0.6 },
});
