// 聊天页底部的输入栏：打字、引用、@成员。「+」、语音消息和对讲在后面的版本加。
import { useEffect, useState, type RefObject } from "react";
import { Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View, type TextInputInstance } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { describeReply } from "./display";
import { MAX_BODY_LENGTH } from "./sender";
import type { ChatReply } from "./types";

export function ChatComposer({
  inputRef,
  text,
  reply,
  myGuid,
  blockedReason,
  onChangeText,
  onCancelReply,
  onSend,
}: {
  inputRef: RefObject<TextInputInstance | null>;
  text: string;
  reply: ChatReply | null;
  myGuid: string;
  /** 不能发言的原因；能发时为空。 */
  blockedReason: string | null;
  onChangeText: (text: string) => void;
  onCancelReply: () => void;
  onSend: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  // 键盘弹起时已经盖住底部安全区，再留一次就会多出一截空白。
  const paddingBottom = keyboardVisible ? HB_SPACING.xs : Math.max(insets.bottom, HB_SPACING.xs);

  if (blockedReason) {
    return (
      <View style={[styles.bar, { paddingBottom }]}>
        <Text style={styles.blocked}>{blockedReason}</Text>
      </View>
    );
  }

  const canSend = text.trim().length > 0;
  return (
    <View style={[styles.bar, { paddingBottom }]}>
      {reply ? (
        <View style={styles.replyLine}>
          <Text style={styles.replyText} numberOfLines={1}>{t("composer.replyTo", { text: describeReply(t, reply, myGuid) })}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={t("composer.cancelReply")} hitSlop={12} onPress={onCancelReply}>
            <MaterialCommunityIcons name="close" size={18} color={HB_COLORS.textSecondary} />
          </Pressable>
        </View>
      ) : null}
      <View style={styles.inputLine}>
        <TextInput
          ref={inputRef}
          value={text}
          onChangeText={onChangeText}
          placeholder={t("composer.placeholder")}
          placeholderTextColor={HB_COLORS.textSecondary}
          accessibilityLabel={t("composer.placeholder")}
          multiline
          maxLength={MAX_BODY_LENGTH}
          style={styles.input}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("composer.send")}
          accessibilityState={{ disabled: !canSend }}
          disabled={!canSend}
          onPress={onSend}
          style={({ pressed }) => [styles.send, !canSend && styles.sendDisabled, pressed && styles.pressed]}
        >
          <MaterialCommunityIcons name="send" size={20} color={canSend ? HB_COLORS.white : HB_COLORS.textSecondary} />
        </Pressable>
      </View>
    </View>
  );
}

function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    // 安卓没有 will 事件。
    const ios = Platform.OS === "ios";
    const shown = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", () => setVisible(true));
    const hidden = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setVisible(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return visible;
}

const styles = StyleSheet.create({
  bar: {
    gap: HB_SPACING.xs,
    paddingTop: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.sm,
    backgroundColor: HB_COLORS.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HB_COLORS.outline,
  },
  blocked: { paddingVertical: 11, textAlign: "center", fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  replyLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  replyText: { flex: 1, fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  inputLine: { flexDirection: "row", alignItems: "flex-end", gap: HB_SPACING.xs },
  input: {
    flex: 1,
    minHeight: 42,
    maxHeight: 132,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: 8,
    backgroundColor: HB_COLORS.white,
    fontSize: 16,
    lineHeight: 21,
    color: HB_COLORS.textPrimary,
    textAlignVertical: "center",
  },
  send: { width: 44, height: 42, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: HB_COLORS.action },
  sendDisabled: { backgroundColor: HB_COLORS.surfaceMuted },
  pressed: { opacity: 0.72 },
});
