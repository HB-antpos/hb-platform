// 条目操作的二次确认：批准（确认）、续期（选新的到期日）、撤回（必填原因）、申诉备注（可清空）。
// 用 Paper Dialog（Portal）承载，只能在页面层使用——不要放进 BusinessSheet 这类原生 Modal 里。
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button, Dialog, HelperText, Portal, Text, TextInput } from "react-native-paper";
import { MonthDatePicker } from "@/components/attendance/MonthDatePicker";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { DISPUTE_NOTE_MAX_LENGTH, REASON_MAX_LENGTH, UNWELCOME_MAX_EXPIRY_MONTHS } from "./constants";
import { addMonthsYmd, expiryToUtcIso, formatLocalDate, maxExpiryDay, todayYmd } from "./dates";
import { isEntryInRenewalGrace, needsMultipleApprovals } from "./entries-logic";
import { isRenewAtMax, renewMinDay, validateDisputeNote, validateRenewExpiry, validateWithdrawReason } from "./entry-form";
import { useIssueText } from "./shared";
import type { FaceUnwelcomeEntry } from "./types";
import { FilterChip } from "./ui";

export type EntryAction = { kind: "approve" | "renew" | "withdraw" | "dispute"; entry: FaceUnwelcomeEntry };

/** 续期的快捷选项：今天起 N 个月（与提交条目表单一致）。 */
const RENEW_PRESET_MONTHS = [3, 6, 12] as const;

interface Props {
  action: EntryAction | null;
  busy: boolean;
  /** 上一次提交失败的提示（保留已填内容便于重试）。 */
  errorMessage?: string;
  onCancel: () => void;
  onApprove: (entry: FaceUnwelcomeEntry) => void;
  /** expiresAtUtc：所选到期日当天 0 点（手机本地时区）换成的 UTC 时刻。 */
  onRenew: (entry: FaceUnwelcomeEntry, expiresAtUtc: string) => void;
  onWithdraw: (entry: FaceUnwelcomeEntry, reason: string) => void;
  onDispute: (entry: FaceUnwelcomeEntry, note: string) => void;
}

export function EntryActionDialogs({ action, busy, errorMessage, onCancel, onApprove, onRenew, onWithdraw, onDispute }: Props) {
  const { t } = useAppTranslation(["faceMatch", "common"]);
  const issueText = useIssueText();
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  // 续期：选中的新到期日（yyyy-MM-dd，手机本地时区）与日历是否展开。
  const [expiresOn, setExpiresOn] = useState("");
  const [dateOpen, setDateOpen] = useState(false);
  // 每次打开操作时取一次「现在」：可选范围在弹框存续期间保持不变，提交时再按当时的时刻换算。
  const [now, setNow] = useState(() => new Date());
  const { height: windowHeight } = useWindowDimensions();

  // 每次打开新的操作都从空白（或已有申诉备注）重新开始。
  useEffect(() => {
    setTouched(false);
    setText(action?.kind === "dispute" ? (action.entry.disputeNote ?? "") : "");
    setExpiresOn("");
    setDateOpen(false);
    setNow(new Date());
  }, [action]);

  if (!action) return null;
  const { entry } = action;

  if (action.kind === "renew") {
    const minDate = renewMinDay(entry.expiresAtUtc, now);
    const maxDate = maxExpiryDay(now);
    // 原到期日已经顶到上限：没有可选日期，只说明原因，不给确认。
    const atMax = isRenewAtMax(entry.expiresAtUtc, now);
    const issue = validateRenewExpiry(expiresOn, entry.expiresAtUtc, now);
    const showIssue = touched && issue != null;
    return (
      <Portal>
        <Dialog visible onDismiss={busy ? undefined : onCancel} dismissable={!busy}>
          <Dialog.Title>{t("unwelcome.renew.title")}</Dialog.Title>
          <Dialog.Content>
            {/*
              日历展开后内容会超过小屏高度：内容区按屏幕高度给一个像素上限并在内部滚动，标题和底部按钮始终可见。
              上限必须是像素值——给 Dialog 本身设百分比 maxHeight 会让 Paper 的 Surface 各层高度算不一致（内容被裁、底部多出一块底色）。
            */}
            <ScrollView
              style={{ maxHeight: Math.round(windowHeight * 0.62) }}
              contentContainerStyle={styles.renewContent}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={styles.renewDescription}>
                {isEntryInRenewalGrace(entry)
                  ? t("unwelcome.renew.contentExpired", { until: formatLocalDate(entry.renewableUntilUtc) })
                  : t("unwelcome.renew.contentActive", { months: UNWELCOME_MAX_EXPIRY_MONTHS })}
              </Text>
              <Text style={styles.currentExpiry}>{t("unwelcome.renew.currentExpiry", { date: formatLocalDate(entry.expiresAtUtc) })}</Text>
              {atMax ? (
                <HelperText type="info" visible style={styles.helper}>
                  {t("unwelcome.renew.atMax")}
                </HelperText>
              ) : (
                <>
                  <View style={styles.chips}>
                    {RENEW_PRESET_MONTHS.map((months) => {
                      const preset = addMonthsYmd(todayYmd(now), months);
                      const target = preset > maxDate ? maxDate : preset;
                      return (
                        <FilterChip
                          key={months}
                          label={t("form.expiresPreset", { months })}
                          selected={expiresOn === target}
                          // 这个快捷日期不晚于原到期日：选了也续不了，直接禁用。
                          disabled={busy || target < minDate}
                          onPress={() => {
                            setExpiresOn(target);
                            setTouched(true);
                            setDateOpen(false);
                          }}
                        />
                      );
                    })}
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: dateOpen, disabled: busy }}
                    disabled={busy}
                    onPress={() => setDateOpen((open) => !open)}
                    style={[styles.dateField, showIssue ? styles.dateFieldError : null]}
                  >
                    <Text style={expiresOn ? styles.dateValue : styles.datePlaceholder}>{expiresOn || t("form.expiresPlaceholder")}</Text>
                    <MaterialCommunityIcons name="calendar-month-outline" size={20} color={HB_COLORS.textSecondary} />
                  </Pressable>
                  {dateOpen ? (
                    <MonthDatePicker
                      allowEmpty
                      value={expiresOn}
                      minDate={minDate}
                      maxDate={maxDate}
                      disabled={busy}
                      onChange={(value) => {
                        setExpiresOn(value);
                        setTouched(true);
                        setDateOpen(false);
                      }}
                    />
                  ) : null}
                  {showIssue ? (
                    <HelperText type="error" visible style={styles.helper}>
                      {issueText(issue)}
                    </HelperText>
                  ) : null}
                </>
              )}
              {errorMessage ? (
                <HelperText type="error" visible style={styles.helper}>
                  {errorMessage}
                </HelperText>
              ) : null}
            </ScrollView>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={onCancel} disabled={busy}>{t("common:actions.cancel")}</Button>
            <Button
              mode="contained"
              loading={busy}
              disabled={busy || atMax || issue != null}
              onPress={() => {
                setTouched(true);
                if (atMax || issue) return;
                // 提交时按此刻换算：弹框开了一阵子后，上限仍以现在为准（见 expiryToUtcIso 的收敛规则）。
                onRenew(entry, expiryToUtcIso(expiresOn, new Date()));
              }}
            >
              {t("unwelcome.renew.ok")}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    );
  }

  if (action.kind === "approve") {
    return (
      <Portal>
        <Dialog visible onDismiss={busy ? undefined : onCancel} dismissable={!busy}>
          <Dialog.Title>{t("unwelcome.approve.title")}</Dialog.Title>
          <Dialog.Content>
            <Text style={styles.description}>
              {needsMultipleApprovals(entry)
                ? t("unwelcome.approve.contentTwo", { done: entry.approvalsDone, needed: entry.approvalsNeeded })
                : t("unwelcome.approve.content")}
            </Text>
            {errorMessage ? <HelperText type="error" visible>{errorMessage}</HelperText> : null}
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={onCancel} disabled={busy}>{t("common:actions.cancel")}</Button>
            <Button mode="contained" onPress={() => onApprove(entry)} loading={busy} disabled={busy}>
              {t("unwelcome.approve.ok")}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    );
  }

  const isWithdraw = action.kind === "withdraw";
  const issue = isWithdraw ? validateWithdrawReason(text) : validateDisputeNote(text);
  const showIssue = touched && issue != null;
  const maxLength = isWithdraw ? REASON_MAX_LENGTH : DISPUTE_NOTE_MAX_LENGTH;
  return (
    <Portal>
      <Dialog visible onDismiss={busy ? undefined : onCancel} dismissable={!busy}>
        <Dialog.Title>{isWithdraw ? t("unwelcome.withdraw.title") : t("unwelcome.dispute.title")}</Dialog.Title>
        <Dialog.Content>
          <Text style={styles.description}>
            {isWithdraw ? t("unwelcome.withdraw.warning") : t("unwelcome.dispute.description")}
          </Text>
          <TextInput
            mode="outlined"
            label={isWithdraw ? t("unwelcome.withdraw.reasonLabel") : t("unwelcome.dispute.label")}
            value={text}
            onChangeText={(value) => {
              setText(value);
              setTouched(true);
            }}
            multiline
            numberOfLines={3}
            maxLength={maxLength}
            error={showIssue}
            disabled={busy}
            style={styles.input}
          />
          <HelperText type={showIssue ? "error" : "info"} visible>
            {showIssue ? issueText(issue) : `${text.length} / ${maxLength}`}
          </HelperText>
          {errorMessage ? <HelperText type="error" visible>{errorMessage}</HelperText> : null}
        </Dialog.Content>
        <Dialog.Actions>
          <Button onPress={onCancel} disabled={busy}>{t("common:actions.cancel")}</Button>
          <Button
            mode="contained"
            buttonColor={isWithdraw ? HB_COLORS.danger : undefined}
            loading={busy}
            disabled={busy || issue != null}
            onPress={() => {
              setTouched(true);
              if (issue) return;
              if (isWithdraw) onWithdraw(entry, text.trim());
              else onDispute(entry, text.trim());
            }}
          >
            {isWithdraw ? t("unwelcome.withdraw.ok") : t("unwelcome.dispute.ok")}
          </Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
}

const styles = StyleSheet.create({
  description: { color: HB_COLORS.textSecondary, marginBottom: 8 },
  renewDescription: { color: HB_COLORS.textSecondary },
  input: { backgroundColor: HB_COLORS.white },
  renewContent: { gap: HB_SPACING.xs },
  currentExpiry: { fontSize: 14, fontWeight: "600", color: HB_COLORS.textPrimary },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  // 与提交条目表单的到期日输入框同样的样式。
  dateField: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: HB_SPACING.sm,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.white,
  },
  dateFieldError: { borderColor: HB_COLORS.danger },
  dateValue: { fontSize: 15, color: HB_COLORS.textPrimary },
  datePlaceholder: { fontSize: 15, color: HB_COLORS.textSecondary },
  helper: { paddingHorizontal: 0 },
});
