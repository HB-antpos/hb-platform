// 聊天页底部的输入栏：打字、引用、@成员、「+」面板、按住说话，开着翻译时下面多一格英文。
import { useEffect, useRef, useState, type ComponentProps, type RefObject } from "react";
import { Keyboard, PanResponder, Platform, Pressable, StyleSheet, Text, TextInput, View, type TextInputInstance } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { describeReply } from "./display";
import { MAX_BODY_LENGTH } from "./sender";
import { DraftTranslation, TranslateSwitch } from "./translate-views";
import type { DraftView } from "./translation";
import type { AttachmentFile, ChatReply } from "./types";
import { useVoiceRecorder } from "./use-voice-recorder";
import { VoiceOverlay } from "./voice-overlay";
import type { VoiceProblem } from "./voice-recorder";

/** 手指往上滑过这么远，松开就不发。 */
const CANCEL_DISTANCE = 70;

/** 中英翻译。view 是下面那一格显示什么；canSend：现在发得出去（没翻完时发送键是灰的）。 */
export interface ComposerTranslate {
  on: boolean;
  view: DraftView;
  canSend: boolean;
  /** 小屏：上下两格各只给两行，多了在格子里滚。 */
  compact: boolean;
  onToggle: () => void;
  onChangeEnglish: (english: string) => void;
  onAgain: () => void;
  onSendChinese: () => void;
}

export function ChatComposer({
  inputRef,
  text,
  reply,
  myGuid,
  blockedReason,
  blockedIcon,
  blockedAction,
  canMention,
  intercom,
  translate,
  onChangeText,
  onCancelReply,
  onSend,
  onPickPhotos,
  onPickFiles,
  onMention,
  onVoice,
  onVoiceProblem,
}: {
  inputRef: RefObject<TextInputInstance | null>;
  text: string;
  reply: ChatReply | null;
  myGuid: string;
  /** 不能发言的原因；能发时为空。 */
  blockedReason: string | null;
  /** 那行字前面的图标：自己被禁言、对方账号停用时有。 */
  blockedIcon?: ComponentProps<typeof MaterialCommunityIcons>["name"];
  /** 那行字右边能点的一项，比如「恢复」接收对方的消息。 */
  blockedAction?: { label: string; onPress: () => void } | null;
  canMention: boolean;
  /** 这个群现在能用对讲时才有。active：对讲在这台手机上开着。点一下切到按住说话，没开着就先开。 */
  intercom?: { active: boolean; onPress: () => void } | null;
  /** 没开放翻译时为空，输入框和原来一样。 */
  translate?: ComposerTranslate | null;
  onChangeText: (text: string) => void;
  onCancelReply: () => void;
  onSend: () => void;
  onPickPhotos: (source: "camera" | "library") => void;
  /** 服务端还不能收文件时为空，「+」面板里就没有「文件」。 */
  onPickFiles: (() => void) | null;
  onMention: () => void;
  onVoice: (file: AttachmentFile) => void;
  onVoiceProblem: (problem: VoiceProblem) => void;
}) {
  const { t } = useAppTranslation("chat");
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const [mode, setMode] = useState<"text" | "plus" | "voice">("text");
  // 键盘弹起时已经盖住底部安全区，再留一次就会多出一截空白。
  const paddingBottom = keyboardVisible ? HB_SPACING.xs : Math.max(insets.bottom, HB_SPACING.xs);

  if (blockedReason) {
    return (
      <View style={[styles.bar, { paddingBottom }]}>
        {/* 全员禁言只禁文字，不禁对讲；按人禁言默认也不禁，禁了的话切过去按不动（见 IntercomPanel）。 */}
        <View style={styles.blockedLine}>
          <View style={styles.blockedReason}>
            {blockedIcon ? <MaterialCommunityIcons name={blockedIcon} size={18} color={HB_COLORS.textSecondary} /> : null}
            <Text style={styles.blocked}>{blockedReason}</Text>
            {blockedAction ? (
              <Pressable accessibilityRole="button" hitSlop={12} onPress={blockedAction.onPress} style={({ pressed }) => [styles.blockedAction, pressed && styles.pressed]}>
                <Text style={styles.blockedActionText}>{blockedAction.label}</Text>
              </Pressable>
            ) : null}
          </View>
          {intercom ? <IntercomButton {...intercom} /> : null}
        </View>
      </View>
    );
  }

  const hasText = text.trim().length > 0;
  const canSend = hasText && (!translate?.on || translate.canSend);
  const split = translate?.on === true && translate.view.type !== "none";
  const cellHeight = translate?.compact ? CELL_HEIGHT_SMALL : CELL_HEIGHT;
  const switchTo = (next: "plus" | "voice") => {
    Keyboard.dismiss();
    setMode(next);
  };
  const backToText = () => {
    setMode("text");
    // 等输入框出来以后再弹键盘。
    setTimeout(() => inputRef.current?.focus(), 0);
  };
  const panel: { icon: ComponentProps<typeof MaterialCommunityIcons>["name"]; label: string; run: () => void }[] = [
    { icon: "image-outline", label: t("plus.library"), run: () => onPickPhotos("library") },
    { icon: "camera-outline", label: t("plus.camera"), run: () => onPickPhotos("camera") },
    ...(onPickFiles ? [{ icon: "file-outline" as const, label: t("plus.file"), run: onPickFiles }] : []),
    ...(canMention ? [{ icon: "at" as const, label: t("plus.mention"), run: onMention }] : []),
  ];

  return (
    <View style={[styles.bar, { paddingBottom }]}>
      {reply && mode !== "voice" ? (
        <View style={styles.replyLine}>
          <Text style={styles.replyText} numberOfLines={1}>{t("composer.replyTo", { text: describeReply(t, reply, myGuid) })}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={t("composer.cancelReply")} hitSlop={12} onPress={onCancelReply}>
            <MaterialCommunityIcons name="close" size={18} color={HB_COLORS.textSecondary} />
          </Pressable>
        </View>
      ) : null}
      <View style={styles.inputLine}>
        {mode === "voice" ? (
          <>
            <IconButton icon="keyboard-outline" label={t("composer.keyboard")} onPress={backToText} />
            <HoldToTalk onRecorded={onVoice} onProblem={onVoiceProblem} />
          </>
        ) : (
          <>
            <IconButton
              icon={mode === "plus" ? "close-circle-outline" : "plus-circle-outline"}
              label={t(mode === "plus" ? "composer.closePlus" : "composer.plus")}
              active={mode === "plus"}
              onPress={() => (mode === "plus" ? setMode("text") : switchTo("plus"))}
            />
            <View style={[styles.field, translate?.on && styles.fieldOn]}>
              <View style={styles.fieldLine}>
                <TextInput
                  ref={inputRef}
                  value={text}
                  onChangeText={onChangeText}
                  onFocus={() => setMode("text")}
                  placeholder={t(translate?.on ? "translate.placeholder" : "composer.placeholder")}
                  placeholderTextColor={HB_COLORS.textSecondary}
                  accessibilityLabel={t("composer.placeholder")}
                  multiline
                  maxLength={MAX_BODY_LENGTH}
                  style={[styles.input, split && { maxHeight: cellHeight + INPUT_PADDING * 2 }]}
                />
                {translate ? <TranslateSwitch on={translate.on} onPress={translate.onToggle} /> : null}
                {hasText ? null : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("composer.voice")}
                    onPress={() => switchTo("voice")}
                    style={({ pressed }) => [styles.mic, pressed && styles.pressed]}
                  >
                    <MaterialCommunityIcons name="microphone-outline" size={22} color={HB_COLORS.textSecondary} />
                  </Pressable>
                )}
              </View>
              {split ? (
                <DraftTranslation
                  view={translate.view}
                  maxHeight={cellHeight}
                  onChangeEnglish={translate.onChangeEnglish}
                  onAgain={translate.onAgain}
                  onSendChinese={translate.onSendChinese}
                />
              ) : null}
            </View>
            {hasText ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("composer.send")}
                accessibilityState={{ disabled: !canSend }}
                disabled={!canSend}
                onPress={onSend}
                style={({ pressed }) => [styles.send, !canSend && styles.sendWaiting, pressed && styles.pressed]}
              >
                <MaterialCommunityIcons name="send" size={20} color={HB_COLORS.white} />
              </Pressable>
            ) : intercom ? (
              <IntercomButton {...intercom} />
            ) : null}
          </>
        )}
      </View>
      {mode === "plus" ? (
        <View style={styles.panel}>
          {panel.map(({ icon, label, run }) => (
            <Pressable
              key={label}
              accessibilityRole="button"
              accessibilityLabel={label}
              onPress={() => {
                setMode("text");
                run();
              }}
              style={({ pressed }) => [styles.panelItem, pressed && styles.pressed]}
            >
              <View style={styles.panelIcon}>
                <MaterialCommunityIcons name={icon} size={26} color={HB_COLORS.textPrimary} />
              </View>
              <Text style={styles.panelText} numberOfLines={1}>{label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function IconButton({ icon, label, active = false, onPress }: {
  icon: ComponentProps<typeof MaterialCommunityIcons>["name"];
  label: string;
  active?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.icon, pressed && styles.pressed]}>
      <MaterialCommunityIcons name={icon} size={26} color={active ? HB_COLORS.action : HB_COLORS.textSecondary} />
    </Pressable>
  );
}

/** 按住录、松开发、上滑取消。只在切到说话时才挂上，平时不占麦克风。 */
function HoldToTalk({ onRecorded, onProblem }: { onRecorded: (file: AttachmentFile) => void; onProblem: (problem: VoiceProblem) => void }) {
  const { t } = useAppTranslation("chat");
  const recorder = useVoiceRecorder(onRecorded, onProblem);
  const [cancelling, setCancelling] = useState(false);
  // 手势回调只创建一次，从这里拿最新的录音器。
  const latest = useRef(recorder);
  latest.current = recorder;
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // 录音时手指滑到列表上，也不让列表抢走。
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        setCancelling(false);
        void latest.current.press();
      },
      onPanResponderMove: (_event, { dy }) => setCancelling(dy < -CANCEL_DISTANCE),
      onPanResponderRelease: (_event, { dy }) => {
        setCancelling(false);
        void (dy < -CANCEL_DISTANCE ? latest.current.cancel() : latest.current.release());
      },
      onPanResponderTerminate: () => {
        setCancelling(false);
        void latest.current.cancel();
      },
    }),
  ).current;
  const { recording, elapsedMs } = recorder;
  return (
    <>
      <View
        {...responder.panHandlers}
        accessible
        accessibilityRole="button"
        accessibilityLabel={t("voice.hold")}
        accessibilityHint={t("voice.holdHint")}
        // 读屏模式下按不住，改成点一下开始、再点一下发送。
        accessibilityActions={[{ name: "activate" }]}
        onAccessibilityAction={() => void (recording ? recorder.release() : recorder.press())}
        style={[styles.hold, recording && styles.holdActive]}
      >
        <Text style={[styles.holdText, recording && styles.holdTextActive]}>
          {t(!recording ? "voice.hold" : cancelling ? "voice.releaseToCancel" : "voice.releaseToSend")}
        </Text>
      </View>
      {recording ? <VoiceOverlay elapsedMs={elapsedMs} cancelling={cancelling} /> : null}
    </>
  );
}

function IntercomButton({ active, onPress }: { active: boolean; onPress: () => void }) {
  const { t } = useAppTranslation("chat");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(active ? "intercom.panel.switchTo" : "intercom.panel.turnOn")}
      onPress={onPress}
      style={({ pressed }) => [styles.intercom, active && styles.intercomActive, pressed && styles.pressed]}
    >
      <MaterialCommunityIcons name="radio-handheld" size={22} color={active ? HB_COLORS.success : HB_COLORS.textSecondary} />
    </Pressable>
  );
}

export function useKeyboardVisible(): boolean {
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

const LINE_HEIGHT = 21;
const INPUT_PADDING = 9;
/** 分成上下两格时每格最多四行，小屏两行。 */
const CELL_HEIGHT = LINE_HEIGHT * 4;
const CELL_HEIGHT_SMALL = LINE_HEIGHT * 2;

const styles = StyleSheet.create({
  bar: {
    gap: HB_SPACING.xs,
    paddingTop: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.xs,
    backgroundColor: HB_COLORS.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HB_COLORS.outline,
  },
  blockedLine: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xxs },
  blockedReason: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  blocked: { flexShrink: 1, paddingVertical: 11, textAlign: "center", fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  blockedAction: { paddingVertical: 11, paddingHorizontal: 6 },
  blockedActionText: { fontSize: 14, lineHeight: 20, fontWeight: "700", color: HB_COLORS.action },
  intercom: { width: 44, height: 42, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: HB_COLORS.surfaceMuted },
  intercomActive: { backgroundColor: "#ECFDF3" },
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
  inputLine: { flexDirection: "row", alignItems: "flex-end", gap: HB_SPACING.xxs },
  icon: { width: 44, height: 42, alignItems: "center", justifyContent: "center" },
  field: {
    flex: 1,
    marginRight: HB_SPACING.xxs,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: 8,
    backgroundColor: HB_COLORS.white,
  },
  fieldOn: { borderColor: HB_COLORS.brand },
  fieldLine: { flexDirection: "row", alignItems: "flex-end" },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 130,
    paddingHorizontal: 12,
    paddingTop: INPUT_PADDING,
    paddingBottom: INPUT_PADDING,
    fontSize: 16,
    lineHeight: LINE_HEIGHT,
    color: HB_COLORS.textPrimary,
    textAlignVertical: "center",
  },
  mic: { width: 44, height: 40, alignItems: "center", justifyContent: "center" },
  send: { width: 44, height: 42, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: HB_COLORS.action },
  sendWaiting: { backgroundColor: HB_COLORS.outline },
  hold: {
    flex: 1,
    height: 42,
    marginRight: HB_SPACING.xxs,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.white,
  },
  holdActive: { borderColor: HB_COLORS.brand, backgroundColor: "#EAF2FF" },
  holdText: { fontSize: 16, lineHeight: 22, fontWeight: "600", color: HB_COLORS.textPrimary },
  holdTextActive: { color: HB_COLORS.action },
  panel: { flexDirection: "row", flexWrap: "wrap", paddingTop: HB_SPACING.xs, paddingBottom: HB_SPACING.sm },
  panelItem: { width: "25%", alignItems: "center", gap: 6, paddingVertical: HB_SPACING.xs },
  panelIcon: {
    width: 56,
    height: 56,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: HB_RADIUS.surface,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
  },
  panelText: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  pressed: { opacity: 0.6 },
});
