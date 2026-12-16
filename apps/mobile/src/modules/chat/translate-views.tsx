// 翻译的界面：气泡下面那一行、输入框下面那一格英文、第一次用的说明、能翻译的群公告。
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import type { ChatTranslate } from "./display";
import { chatErrorKey } from "./errors";
import { useMyGuid } from "./hooks";
import { MAX_BODY_LENGTH } from "./sender";
import { loadTranslatePrefs, markTranslateIntroduced, useTranslatePrefs, type TranslateScope } from "./translate-prefs";
import { guessTarget, isTooLongToSend, NOTICE_SEQ, type DraftView, type MessageTranslation } from "./translation";
import { useCanTranslate, useRoomTranslations } from "./use-translate";

// ------------------------------------------------------------------ 看别人的消息

/** 译文下面那一行：翻译中 / 机器翻译 · 收起 / 没翻译成 · 重试。 */
export function TranslationNote({ t, entry, onHide, onRetry }: {
  t: ChatTranslate;
  entry: MessageTranslation;
  onHide: () => void;
  onRetry: () => void;
}) {
  if (entry.status === "loading") {
    return (
      <View style={styles.note}>
        <ActivityIndicator size="small" color={HB_COLORS.action} style={styles.spinner} />
        <Text style={styles.noteText}>{t("translate.translating")}</Text>
      </View>
    );
  }
  const failed = entry.status === "failed";
  return (
    <View style={styles.note}>
      <MaterialCommunityIcons
        name={failed ? "alert-circle-outline" : "translate"}
        size={14}
        color={failed ? HB_COLORS.danger : HB_COLORS.textSecondary}
      />
      <Text style={[styles.noteText, styles.shrink]}>{t(failed ? entry.errorKey ?? "translate.failed" : "translate.machine")}</Text>
      <LinkButton label={t(failed ? "translate.retry" : "translate.hide")} onPress={failed ? onRetry : onHide} />
    </View>
  );
}

function LinkButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" hitSlop={10} onPress={onPress} style={({ pressed }) => pressed && styles.pressed}>
      <Text style={styles.link}>{label}</Text>
    </Pressable>
  );
}

/** 群公告全文，下面能点翻译。聊天页和群聊信息页共用。 */
export function NoticeSheet({ conversationId, text, onDismiss }: { conversationId: string; text: string; onDismiss: () => void }) {
  const { t } = useAppTranslation("chat");
  const canTranslate = useCanTranslate();
  const intro = useTranslateIntro();
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const { entries, translator } = useRoomTranslations(conversationId, (error) => setErrorKey(chatErrorKey(error)));
  // 公告改过以后，旧的译文就不算数了。
  const entry = entries[NOTICE_SEQ]?.source === text && !entries[NOTICE_SEQ].hidden ? entries[NOTICE_SEQ] : undefined;
  const target = entry?.target ?? (canTranslate ? guessTarget(text) : null);
  const translate = () => {
    if (!target) return;
    setErrorKey(null);
    void translator.translate(conversationId, NOTICE_SEQ, text, target);
  };
  if (intro.sheet) return intro.sheet;
  return (
    <BusinessSheet visible title={t("room.notice")} onDismiss={onDismiss}>
      <Text selectable style={styles.notice}>{text}</Text>
      {entry?.status === "done" ? <Text selectable style={[styles.notice, styles.noticeTranslated]}>{entry.text}</Text> : null}
      {entry ? (
        <TranslationNote t={t} entry={entry} onHide={() => translator.hide(conversationId, NOTICE_SEQ)} onRetry={translate} />
      ) : target ? (
        <View style={styles.note}>
          <MaterialCommunityIcons name="translate" size={16} color={HB_COLORS.action} />
          <LinkButton label={t(target === "zh" ? "translate.toZh" : "translate.toEn")} onPress={() => intro.ask(translate)} />
        </View>
      ) : null}
      {errorKey ? <Text style={styles.noticeError} accessibilityRole="alert">{t(errorKey)}</Text> : null}
    </BusinessSheet>
  );
}

// ------------------------------------------------------------------ 第一次用的说明

/**
 * 第一次用先说明文字会发到外面去，点了「知道了」才真的去翻。每个账号在每台手机上只出现一次。
 * 邮件里常有客户和供应商的资料，说明的内容不一样，所以和聊天分开说一次。
 */
export function useTranslateIntro(scope: TranslateScope = "chat"): { ask: (run: () => void) => void; sheet: ReactNode } {
  const { t } = useAppTranslation(scope);
  const myGuid = useMyGuid();
  const { introduced } = useTranslatePrefs(myGuid, scope);
  const [waiting, setWaiting] = useState<{ run: () => void } | null>(null);
  useEffect(() => void loadTranslatePrefs(myGuid, scope), [myGuid, scope]);
  const close = () => setWaiting(null);
  return {
    ask: (run) => (introduced ? run() : setWaiting({ run })),
    sheet: waiting ? (
      <BusinessSheet
        visible
        title={t("translate.intro.title")}
        onDismiss={close}
        footer={
          <>
            <Button
              mode="contained"
              contentStyle={styles.introButton}
              onPress={() => {
                markTranslateIntroduced(myGuid, scope);
                close();
                waiting.run();
              }}
            >
              {t("translate.intro.agree")}
            </Button>
            <Button mode="text" contentStyle={styles.introButton} onPress={close}>{t("translate.intro.decline")}</Button>
          </>
        }
      >
        <Text style={styles.introText}>{t("translate.intro.what")}</Text>
        <Text style={styles.introText}>{t("translate.intro.avoid")}</Text>
      </BusinessSheet>
    ) : null,
  };
}

// ------------------------------------------------------------------ 翻译自己正在打的字

/** 输入框右边的翻译开关。灰色是关着，蓝色是开着。 */
export function TranslateSwitch({ on, onPress }: { on: boolean; onPress: () => void }) {
  const { t } = useAppTranslation("chat");
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      accessibilityLabel={t(on ? "translate.turnOff" : "translate.turnOn")}
      onPress={onPress}
      style={({ pressed }) => [styles.switch, pressed && styles.pressed]}
    >
      <View style={[styles.switchIcon, on && styles.switchOn]}>
        <MaterialCommunityIcons name="translate" size={21} color={on ? HB_COLORS.action : HB_COLORS.textSecondary} />
      </View>
    </Pressable>
  );
}

/** 放不下时多露半行。正好停在整行上的话，看不出下面还有字，会没看全就发出去。 */
const HALF_LINE = 10;

/** 输入框下面那一格：要发出去的英文，能直接改。maxHeight：小屏只给两行。 */
export function DraftTranslation({ view, maxHeight, onChangeEnglish, onAgain, onSendChinese }: {
  view: DraftView;
  maxHeight: number;
  onChangeEnglish: (english: string) => void;
  onAgain: () => void;
  onSendChinese: () => void;
}) {
  const { t } = useAppTranslation("chat");
  if (view.type === "none") return null;
  const { key, tone, again } = headOf(view);
  const english = "english" in view ? view.english : null;
  // 第一次还没翻出来时没有英文可放，只有上面那行小字。
  const showEnglish = english !== null && (view.type !== "waiting" || english !== "");
  return (
    <View style={styles.draft}>
      <View style={styles.head}>
        <Text style={[styles.headText, tone === "warning" && styles.warning, tone === "danger" && styles.danger]}>{t(key)}</Text>
        {again ? <LinkButton label={t(again)} onPress={onAgain} /> : null}
        {view.type === "failed" ? <LinkButton label={t("translate.sendChinese")} onPress={onSendChinese} /> : null}
      </View>
      {showEnglish ? (
        <TextInput
          value={english ?? ""}
          // 正在重翻时不收改动，但不设成不可编辑：那样会把键盘收掉。
          onChangeText={view.type === "waiting" ? undefined : onChangeEnglish}
          accessibilityLabel={t("translate.draftLabel")}
          multiline
          maxLength={MAX_BODY_LENGTH}
          style={[styles.english, { maxHeight: maxHeight + HALF_LINE }, view.type === "waiting" && styles.old]}
        />
      ) : null}
    </View>
  );
}

/** 那行小字写什么、什么颜色、右边有没有「重新翻译 / 重试」。 */
function headOf(view: Exclude<DraftView, { type: "none" }>): { key: string; tone?: "warning" | "danger"; again?: string } {
  switch (view.type) {
    case "waiting":
      return { key: view.requesting ? "translate.translating" : "translate.waiting" };
    case "failed":
      return { key: view.errorKey, tone: "danger", again: "translate.retry" };
    case "english":
      return { key: "translate.english" };
    case "tooLong":
      return { key: "translate.tooLong", tone: "warning" };
    case "ready":
      if (isTooLongToSend(view.english)) return { key: "translate.tooLong", tone: "warning" };
      // 自己把英文删空了，给个办法要回来。
      return { key: view.edited ? "translate.edited" : "translate.ready", again: view.english.trim() ? undefined : "translate.again" };
    case "stale":
      return view.errorKey
        ? { key: view.errorKey, tone: "danger", again: "translate.retry" }
        : { key: "translate.stale", tone: "warning", again: "translate.again" };
  }
}

const styles = StyleSheet.create({
  note: { flexDirection: "row", alignItems: "center", gap: 5 },
  noteText: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  shrink: { flexShrink: 1 },
  spinner: { width: 14, height: 14, transform: [{ scale: 0.65 }] },
  link: { fontSize: 12, lineHeight: 16, fontWeight: "600", color: HB_COLORS.action },
  pressed: { opacity: 0.6 },
  notice: { fontSize: 16, lineHeight: 24, color: HB_COLORS.textPrimary },
  noticeTranslated: { paddingTop: HB_SPACING.sm, borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  noticeError: { fontSize: 13, lineHeight: 18, color: HB_COLORS.danger },
  introText: { fontSize: 15, lineHeight: 23, color: HB_COLORS.textSecondary },
  introButton: { minHeight: 46 },
  switch: { width: 36, height: 40, alignItems: "center", justifyContent: "center" },
  switchIcon: { width: 28, height: 28, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  switchOn: { backgroundColor: "#EAF2FF" },
  draft: {
    paddingHorizontal: 12,
    paddingTop: 7,
    paddingBottom: 8,
    borderTopWidth: 1,
    borderTopColor: HB_COLORS.outlineMuted,
    borderBottomLeftRadius: 7,
    borderBottomRightRadius: 7,
    backgroundColor: "#F5F9FF",
  },
  head: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm },
  headText: { flex: 1, fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  warning: { color: HB_COLORS.warning },
  danger: { color: HB_COLORS.danger },
  english: { marginTop: 3, padding: 0, fontSize: 16, lineHeight: 21, color: HB_COLORS.textPrimary, textAlignVertical: "top" },
  old: { color: "#98A2B3" },
});
