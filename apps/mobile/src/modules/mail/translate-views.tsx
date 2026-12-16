// 邮件翻译的界面：读信页的正文卡片、写信页的开关和要发出去的英文信。
import { useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import type { DraftView, TranslationTarget } from "@/modules/chat/translation";
import { SectionCard } from "@/modules/device-agent/ui";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { describeTranslation, MAX_DRAFT_LENGTH, numberProblems, type EnglishLetter, type MailTranslation } from "./translation";
import type { useBackTranslation } from "./use-translate";

function Link({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" hitSlop={10} onPress={onPress} style={({ pressed }) => pressed && styles.pressed}>
      <Text style={styles.link}>{label}</Text>
    </Pressable>
  );
}

function Busy({ label }: { label: string }) {
  return (
    <View style={styles.inline}>
      <ActivityIndicator size="small" color={HB_COLORS.action} style={styles.spinner} />
      <Text style={styles.note}>{label}</Text>
    </View>
  );
}

/** 数字对不上：黄底写明是哪几个。 */
function NumberWarning({ text }: { text: string }) {
  return (
    <View style={styles.warning} accessibilityRole="alert">
      <MaterialCommunityIcons name="alert-outline" size={18} color={HB_COLORS.warning} />
      <Text style={styles.warningText}>{text}</Text>
    </View>
  );
}

const useNumberList = () => {
  const { language } = useAppTranslation("mail");
  return (items: readonly string[]) => items.join(language.startsWith("zh") ? "、" : ", ");
};

// ------------------------------------------------------------------ 看信

/** 读信页的正文。翻好以后整封换成译文，上面两格随时切回原文。target 为空时和没有翻译功能一样。 */
export function MailBodyCard({ text, target, translation, onTranslate, onMore, onRetry }: {
  text: string;
  target: TranslationTarget | null;
  translation: MailTranslation | null;
  onTranslate: () => void;
  onMore: () => void;
  onRetry: () => void;
}) {
  const { t } = useAppTranslation("mail");
  const listOf = useNumberList();
  const [original, setOriginal] = useState(false);
  const view = translation && target ? describeTranslation(translation) : null;
  const translated = view?.status === "ready" && !original ? translation : null;
  return (
    <SectionCard padded={false}>
      {target ? (
        <View style={styles.bar}>
          {!view ? (
            <Pressable accessibilityRole="button" onPress={onTranslate} style={({ pressed }) => [styles.barButton, pressed && styles.pressed]}>
              <MaterialCommunityIcons name="translate" size={20} color={HB_COLORS.action} />
              <Text style={styles.barAction}>{t(target === "zh" ? "translate.toZh" : "translate.toEn")}</Text>
            </Pressable>
          ) : view.status === "loading" ? (
            <Busy label={t("translate.translating")} />
          ) : view.status === "failed" ? (
            <>
              <MaterialCommunityIcons name="alert-circle-outline" size={20} color={HB_COLORS.danger} />
              <Text style={[styles.note, styles.grow, styles.danger]}>{t(view.errorKey ?? "translate.failed")}</Text>
              <Link label={t("translate.retry")} onPress={onRetry} />
            </>
          ) : (
            <>
              <View style={styles.segments} accessibilityRole="tablist">
                {[false, true].map((value) => (
                  <Pressable
                    key={String(value)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: original === value }}
                    onPress={() => setOriginal(value)}
                    style={[styles.segment, original === value && styles.segmentOn]}
                  >
                    <Text style={[styles.segmentText, original === value && styles.segmentTextOn]}>
                      {t(value ? "translate.viewOriginal" : translation?.target === "en" ? "translate.viewEn" : "translate.viewZh")}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <View style={styles.grow} />
              {view.busy ? (
                <Busy label={t("translate.translating")} />
              ) : translated ? (
                <Text style={styles.note}>{t("translate.machine")}</Text>
              ) : null}
            </>
          )}
        </View>
      ) : null}
      {translated && view && view.missing.length > 0 ? (
        <NumberWarning text={t("translate.missing", { list: listOf(view.missing) })} />
      ) : null}
      {translated ? (
        <TranslatedParts translation={translated} onRetry={onRetry} />
      ) : (
        <Text style={[styles.body, styles.padded]} selectable>{text || t("read.emptyBody")}</Text>
      )}
      {translated && view?.more ? (
        <View style={styles.footer}>
          <Text style={[styles.note, styles.grow]}>{t(view.more === "rest" ? "translate.rest" : "translate.earlier")}</Text>
          <Link label={t(view.more === "rest" ? "translate.goOn" : "translate.translate")} onPress={onMore} />
        </View>
      ) : null}
    </SectionCard>
  );
}

/** 一份一份接起来。还在翻的、没翻成的先放原文（灰色），不让人以为信里没有这一段。 */
function TranslatedParts({ translation, onRetry }: { translation: MailTranslation; onRetry: () => void }) {
  const { t } = useAppTranslation("mail");
  return (
    <View style={[styles.padded, styles.parts]}>
      {translation.parts.map((part, index) =>
        part.status === "idle" ? null : (
          <View key={index} style={index === translation.latestCount && styles.earlier}>
            <Text style={[styles.body, part.status !== "done" && styles.old]} selectable>
              {part.status === "done" ? part.text : part.source}
            </Text>
            {part.status === "failed" ? (
              <View style={[styles.inline, styles.partFailed]}>
                <Text style={[styles.note, styles.danger]}>{t("translate.partFailed")}</Text>
                <Link label={t("translate.retry")} onPress={onRetry} />
              </View>
            ) : null}
          </View>
        ),
      )}
      <Text style={styles.small}>{t("translate.checkOriginal")}</Text>
    </View>
  );
}

// ------------------------------------------------------------------ 写信

/** 正文上面的开关「打中文，发英文」。hint：这一封为什么先关着。 */
export function WriteSwitch({ on, hint, onChange }: { on: boolean; hint?: string | null; onChange: (on: boolean) => void }) {
  const { t } = useAppTranslation("mail");
  return (
    <View style={[styles.bar, styles.switchBar]}>
      <MaterialCommunityIcons name="translate" size={20} color={on ? HB_COLORS.brand : HB_COLORS.textSecondary} />
      <View style={styles.grow}>
        <Text style={styles.switchLabel}>{t("translate.write")}</Text>
        {hint ? <Text style={styles.small}>{hint}</Text> : null}
      </View>
      <Switch
        accessibilityLabel={t("translate.write")}
        value={on}
        onValueChange={onChange}
        trackColor={{ false: HB_COLORS.outline, true: HB_COLORS.brand }}
        thumbColor={HB_COLORS.white}
        ios_backgroundColor={HB_COLORS.outline}
      />
    </View>
  );
}

/** 要发出去的那封英文信，能直接改。 */
export function EnglishLetterBox({ view, back, onEdit, onAgain, onSendChinese }: {
  view: DraftView<EnglishLetter>;
  back: ReturnType<typeof useBackTranslation>;
  onEdit: (letter: EnglishLetter) => void;
  onAgain: () => void;
  onSendChinese: () => void;
}) {
  const { t } = useAppTranslation("mail");
  const listOf = useNumberList();
  if (view.type === "none") return null;
  const letter = "english" in view ? view.english : null;
  // 第一次还没翻出来时没有英文可放，只有上面那行小字。
  const showLetter = letter !== null && (view.type !== "waiting" || letter.text !== "");
  const problems = letter && view.type === "ready" ? numberProblems(letter) : null;
  const meaning = letter && view.type !== "waiting" ? back.of(letter.text) : null;
  return (
    <View style={styles.letter}>
      <View style={styles.letterHead}>
        <LetterState view={view} />
        {letter && view.type === "ready" && letter.text.trim() && !meaning ? (
          <Link label={t("translate.back")} onPress={() => back.start(letter.text)} />
        ) : null}
        {view.type === "ready" && !view.english.text.trim() ? <Link label={t("translate.again")} onPress={onAgain} /> : null}
        {view.type === "stale" ? <Link label={t(view.errorKey ? "translate.retry" : "translate.again")} onPress={onAgain} /> : null}
        {view.type === "failed" ? (
          <>
            <Link label={t("translate.retry")} onPress={onAgain} />
            <Link label={t("translate.sendChinese")} onPress={onSendChinese} />
          </>
        ) : null}
      </View>
      {problems && problems.missing.length > 0 ? (
        <NumberWarning text={t("translate.letterMissing", { list: listOf(problems.missing) })} />
      ) : null}
      {problems && problems.extra.length > 0 ? (
        <NumberWarning text={t("translate.letterExtra", { list: listOf(problems.extra) })} />
      ) : null}
      {showLetter ? (
        <TextInput
          value={letter.text}
          // 正在重翻时不收改动，但不设成不可编辑：那样会把键盘收掉。
          onChangeText={view.type === "waiting" ? undefined : (text) => onEdit({ ...letter, text })}
          accessibilityLabel={t("translate.letterLabel")}
          multiline
          scrollEnabled={false}
          textAlignVertical="top"
          style={[styles.letterText, view.type === "waiting" && styles.old]}
        />
      ) : null}
      {meaning ? <BackTranslation translation={meaning} back={back} /> : null}
    </View>
  );
}

/** 英文上面那行小字：现在是什么情况。 */
function LetterState({ view }: { view: Exclude<DraftView<EnglishLetter>, { type: "none" }> }) {
  const { t } = useAppTranslation("mail");
  const line = (key: string, tone?: object): ReactNode => <Text style={[styles.note, styles.grow, tone]}>{t(key, { max: MAX_DRAFT_LENGTH })}</Text>;
  switch (view.type) {
    case "waiting":
      return view.requesting ? <View style={styles.grow}><Busy label={t("translate.translating")} /></View> : line("translate.waiting");
    case "ready":
      return line(view.edited ? "translate.edited" : "translate.ready");
    case "stale":
      return view.errorKey ? line(view.errorKey, styles.danger) : line("translate.stale", styles.amber);
    case "failed":
      return line(view.errorKey, styles.danger);
    case "english":
      return line("translate.english");
    case "tooLong":
      return line("translate.tooLong", styles.amber);
  }
}

/** 英文的意思，给看不懂英文的人核对，不会发出去。 */
function BackTranslation({ translation, back }: { translation: MailTranslation; back: ReturnType<typeof useBackTranslation> }) {
  const { t } = useAppTranslation("mail");
  const view = describeTranslation(translation);
  return (
    <View style={styles.meaning}>
      <View style={styles.letterHead}>
        {view.busy ? <View style={styles.grow}><Busy label={t("translate.translating")} /></View> : (
          <Text style={[styles.note, styles.grow, view.errorKey && styles.danger]}>{t(view.errorKey ?? "translate.backLabel")}</Text>
        )}
        {view.errorKey && !view.busy ? <Link label={t("translate.retry")} onPress={back.retry} /> : null}
        <Link label={t("translate.hide")} onPress={back.hide} />
      </View>
      {translation.parts.map((part, index) => (part.status === "done" ? <Text key={index} style={styles.meaningText} selectable>{part.text}</Text> : null))}
    </View>
  );
}

/** 原信收成一行，点开能看。太长的只放开头，发出去的还是整封。 */
const QUOTE_PREVIEW = 3_000;

export function QuoteRow({ quote }: { quote: string }) {
  const { t } = useAppTranslation("mail");
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.quote}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.quoteHead, pressed && styles.pressed]}
      >
        <Text style={[styles.note, styles.grow]}>{t("translate.quote")}</Text>
        <MaterialCommunityIcons name={open ? "chevron-up" : "chevron-down"} size={20} color={HB_COLORS.textSecondary} />
      </Pressable>
      {open ? <Text style={styles.quoteText}>{quote.length > QUOTE_PREVIEW ? `${quote.slice(0, QUOTE_PREVIEW)}…` : quote}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  inline: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  spinner: { width: 18, height: 18, transform: [{ scale: 0.8 }] },
  pressed: { opacity: 0.6 },
  note: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  small: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  link: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.action },
  danger: { color: HB_COLORS.danger },
  amber: { color: HB_COLORS.warning },
  old: { color: "#98A2B3" },
  padded: { paddingHorizontal: HB_SPACING.md, paddingTop: HB_SPACING.sm, paddingBottom: HB_SPACING.md },
  body: { fontSize: 15, lineHeight: 22, color: HB_COLORS.textPrimary },

  bar: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
  barButton: { flex: 1, minHeight: 44, flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  barAction: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
  segments: { flexDirection: "row", padding: 2, borderRadius: 8, backgroundColor: HB_COLORS.surfaceMuted },
  segment: { minHeight: 30, justifyContent: "center", paddingHorizontal: 14, borderRadius: 6 },
  segmentOn: { backgroundColor: HB_COLORS.white, boxShadow: "0 1px 2px rgba(16, 24, 40, 0.16)" },
  segmentText: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  segmentTextOn: { fontWeight: "600", color: HB_COLORS.textPrimary },
  warning: { flexDirection: "row", gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.md, paddingVertical: 10, backgroundColor: "#FFFAEB" },
  warningText: { flex: 1, fontSize: 13, lineHeight: 18, color: HB_COLORS.warning },
  parts: { gap: 22 },
  partFailed: { marginTop: HB_SPACING.xxs },
  earlier: { paddingTop: HB_SPACING.sm, borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  footer: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.md,
    borderTopWidth: 1,
    borderTopColor: HB_COLORS.outlineMuted,
  },

  switchBar: { minHeight: 48, paddingVertical: 6 },
  switchLabel: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  letter: { paddingVertical: 10, borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted, backgroundColor: "#F8FAFE" },
  letterHead: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, paddingHorizontal: HB_SPACING.sm },
  letterText: { paddingHorizontal: HB_SPACING.sm, paddingTop: 6, paddingBottom: 0, fontSize: 15, lineHeight: 22, color: HB_COLORS.textPrimary },
  meaning: { marginTop: 10, marginHorizontal: HB_SPACING.sm, paddingVertical: 10, gap: 6, borderRadius: 8, backgroundColor: HB_COLORS.surfaceMuted },
  meaningText: { paddingHorizontal: HB_SPACING.sm, fontSize: 14, lineHeight: 21, color: HB_COLORS.textSecondary },
  quote: { borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  quoteHead: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.sm },
  quoteText: { paddingHorizontal: HB_SPACING.sm, paddingBottom: HB_SPACING.sm, fontSize: 13, lineHeight: 19, color: HB_COLORS.textSecondary },
});
