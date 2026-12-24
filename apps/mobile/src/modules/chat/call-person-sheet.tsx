// 点头像（或者成员行、一条通话记录、私聊右上角的电话）弹出的卡片：发消息 / 视频通话 / 语音通话 / @他。
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { canPick, personNoteKey, titleOfPeople, type CallKind } from "./call";
import type { IconName } from "./call-parts";
import type { CallPlan } from "./call-store";
import { describeStores, messageNoteKey, messageStateOf } from "./direct";
import { useCanDirect, useChatMe, useConversations, useDirectPeople } from "./hooks";
import { isSameUser } from "./messages";
import { useCallActions, useCallPeople, useCanCall } from "./use-call";
import { useOpenDirect } from "./use-direct";

export function CallPersonSheet({ plan, callable = true, inDirect = false, onMention, onDismiss }: {
  plan: CallPlan;
  /** 这个群里能不能打电话：公司公告群不能，总部看自己不在的群时也不能。 */
  callable?: boolean;
  /** 已经在和他私聊，不用再给「发消息」。 */
  inDirect?: boolean;
  /** 只有聊天页里有 @他。 */
  onMention?: () => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const router = useRouter();
  const canCall = useCanCall() && callable;
  const { call } = useCallActions();
  // 发消息只对一个人。几个人一起的通话记录没有这个按钮。
  const person = plan.people.length === 1 ? plan.people[0] : null;
  const canDirect = useCanDirect() && person !== null;
  const me = useChatMe().data;
  const directPeople = useDirectPeople(canDirect).data;
  const conversations = useConversations().data;
  const messageState = person ? messageStateOf(person.userGuid, directPeople, conversations) : "ok";
  const canMessage = canDirect && !inDirect;
  const profile = person
    ? directPeople?.find((item) => isSameUser(item.userGuid, person.userGuid))
      ?? conversations?.find((item) => isSameUser(item.peer?.userGuid, person.userGuid))?.peer
    : undefined;
  const { open, errorKey } = useOpenDirect((href) => {
    onDismiss();
    router.push(href);
  });
  const people = useCallPeople(plan.conversationId, canCall).data;
  const name = titleOfPeople(t, plan.people, plan.conversationName);
  // 只叫一个人时先看打不打得通；还没查到就先让点，打不通服务端会说。
  const only = plan.people.length === 1 ? people?.find((person) => isSameUser(person.userGuid, plan.people[0].userGuid)) : undefined;
  const gone = plan.people.length === 1 && people !== undefined && !only;
  const blocked = gone || (only !== undefined && !canPick(only));
  const noteKey = gone ? "call.person.notInGroup" : only ? personNoteKey(only.state) : null;
  const notes = [canCall ? noteKey : null, canMessage && me ? errorKey ?? messageNoteKey(messageState, me) : null].filter((key) => key !== null);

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
    // 名字下面写对方的分店；查不到就写从哪个群点进来的。
    <BusinessSheet visible title={name} subtitle={(profile && describeStores(t, profile)) || plan.conversationName || undefined} onDismiss={onDismiss}>
      {canCall || canMessage ? (
        <View style={styles.pair}>
          {canMessage && person ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: messageState !== "ok" }}
              disabled={messageState !== "ok"}
              onPress={() => void open(person.userGuid)}
              style={({ pressed }) => [styles.button, styles.message, pressed && styles.pressed, messageState !== "ok" && styles.blocked]}
            >
              <MaterialCommunityIcons name="message-text-outline" size={27} color={HB_COLORS.white} />
              <Text style={[styles.buttonText, styles.messageText]} numberOfLines={1}>{t("call.actions.message")}</Text>
            </Pressable>
          ) : null}
          {canCall ? button("video", "video-outline") : null}
          {canCall ? button("voice", "phone-outline") : null}
        </View>
      ) : null}
      {notes.map((key) => <Text key={key} style={styles.note} accessibilityLiveRegion="polite">{t(key)}</Text>)}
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
  message: { backgroundColor: HB_COLORS.action },
  messageText: { color: HB_COLORS.white },
  buttonText: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: HB_COLORS.action },
  blocked: { opacity: 0.45 },
  note: { fontSize: 13, lineHeight: 18, textAlign: "center", color: HB_COLORS.textSecondary },
  mention: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 48 },
  mentionText: { flexShrink: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  pressed: { opacity: 0.6 },
});
