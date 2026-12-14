import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";

import type { PaymentRecoveryLocale } from "./payment-recovery-copy";
import { reportRecoveryError } from "./recovery-error-report";

import type { ZellerLateApprovalRecord } from "@/core/db/sqlite-zeller-late-recheck-store";
import { PosButton } from "@/ui/controls/pos-button";
import {
  PosKeyboardAwareScrollView,
  PosKeyboardAwareTextInput,
} from "@/ui/controls/pos-keyboard-aware-scroll-view";
import {
  createPosStyles,
  posColors,
  posRadius,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

/**
 * 恢复中心「迟到的刷卡结果」分组：本机已按没付款收尾、约一分钟后 Zeller 却查到批准（或需要核对）的刷卡。
 *
 * 取舍：这里只让人看见、核对后由主管填写说明结案，不自动建单、不自动退款。
 * 那一单多半已经用现金或再刷一次收过钱，系统分不清该补单还是该退款，只有对照 Zeller 后台的人能定。
 */
const lateApprovalsCopy = {
  en: {
    title: "Late card results to check",
    subtitle:
      "These were closed as not paid here, but Zeller showed a result about a minute later. Find the time and amount in Zeller. If the customer also paid another way, refund this one. Then write what you did and have a supervisor confirm.",
    "status.purchase": "Charged after all",
    "status.refund": "Refunded after all",
    "status.review": "Result unclear, needs checking",
    closedAt: "Closed as not paid {{time}}",
    reference: "Zeller reference {{reference}}",
    installment: "Lay-by payment",
    noteLabel: "What was done",
    notePlaceholder: "e.g. paid cash as well, refunded the card in Zeller",
    resolve: "Verify supervisor · dealt with",
    resolving: "Saving…",
    "error.load": "Could not load the late card results.",
    "error.resolve": "Not saved. A supervisor must confirm; try again.",
  },
  zh: {
    title: "迟到的刷卡结果（需核对）",
    subtitle:
      "本机已按没付款处理，约一分钟后 Zeller 却查到了结果。请到 Zeller 后台按时间和金额找到这笔：顾客如果又用别的方式付过，要把这笔退给顾客。处理完填写说明，由主管确认。",
    "status.purchase": "后来查到已扣款",
    "status.refund": "后来查到已退款",
    "status.review": "结果对不上，需要核对",
    closedAt: "判没付款的时间 {{time}}",
    reference: "单号（Zeller 后台可查）{{reference}}",
    installment: "分期付款",
    noteLabel: "实际怎么处理的",
    notePlaceholder: "例如：顾客已付现金，已在后台退回刷卡",
    resolve: "主管验证 · 已处理",
    resolving: "保存中…",
    "error.load": "无法读取迟到的刷卡结果。",
    "error.resolve": "没有保存成功。需要主管确认，请再试一次。",
  },
} as const;

type LateApprovalsCopyKey = keyof (typeof lateApprovalsCopy)["en"];

export type LateApprovalsService = Readonly<{
  list(): Promise<readonly ZellerLateApprovalRecord[]>;
  acknowledge(input: Readonly<{ attemptId: string; note: string }>): Promise<void>;
}>;

export type LateApprovalsPanelProps = Readonly<{
  service: LateApprovalsService;
  locale: PaymentRecoveryLocale;
  /** 恢复中心其它操作进行中时锁住结案，避免并发。 */
  disabled?: boolean;
}>;

export function LateApprovalsPanel({ service, locale, disabled = false }: LateApprovalsPanelProps) {
  usePosThemeVersion();
  const [records, setRecords] = useState<readonly ZellerLateApprovalRecord[]>([]);
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({});
  const [errorKey, setErrorKey] = useState<LateApprovalsCopyKey | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const t = useCallback(
    (key: LateApprovalsCopyKey, values?: Readonly<Record<string, string>>) => {
      let text: string = lateApprovalsCopy[locale][key];
      for (const [name, value] of Object.entries(values ?? {})) {
        text = text.replace(`{{${name}}}`, value);
      }
      return text;
    },
    [locale],
  );

  const refresh = useCallback(async () => {
    try {
      setRecords(await service.list());
      setErrorKey(null);
    } catch (error) {
      setErrorKey("error.load");
      reportRecoveryError({ action: "list-late-approvals", errorCode: "error.load", error });
    }
  }, [service]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 没有要核对的（且读取没失败）时整块不出现，恢复中心保持原样。
  if (records.length === 0 && errorKey === null) return null;
  const busy = disabled || resolvingId !== null;

  const resolve = async (attemptId: string) => {
    setResolvingId(attemptId);
    setErrorKey(null);
    try {
      await service.acknowledge({ attemptId, note: (notes[attemptId] ?? "").trim() });
      await refresh();
    } catch (error) {
      // 主管取消授权也会到这里：保留已填的说明，可以直接再试。
      setErrorKey("error.resolve");
      reportRecoveryError({
        action: "acknowledge-late-approval",
        errorCode: "error.resolve",
        error,
        context: { attemptId },
      });
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <View style={styles.panel} testID="payment-recovery-late-approvals">
      <Text style={styles.title}>{t("title")}</Text>
      <Text style={styles.subtitle}>{t("subtitle")}</Text>
      {errorKey ? (
        <Text accessibilityRole="alert" style={styles.error} testID="payment-recovery-late-approvals-error">
          {t(errorKey)}
        </Text>
      ) : null}
      {/* 说明输入需置于键盘感知滚动容器内，软键盘弹出时才不会遮挡。 */}
      <PosKeyboardAwareScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={styles.list}>
        {records.map((record) => {
          const note = notes[record.attemptId] ?? "";
          return (
            <View
              key={record.attemptId}
              style={styles.row}
              testID={`payment-recovery-late-approval-${record.attemptId}`}
            >
              <View style={styles.topLine}>
                <Text style={styles.status}>
                  {t(record.reason === "LateApproval" ? `status.${record.operation}` : "status.review")}
                </Text>
                <Text style={styles.amount}>{formatAud(record.amountCents)}</Text>
              </View>
              <Text style={styles.meta}>
                {t("closedAt", { time: formatDateTime(record.closedAtIso, locale) })}
                {record.sourceKind === "installment" ? ` · ${t("installment")}` : ""}
              </Text>
              {record.reference ? (
                <Text selectable style={styles.meta}>
                  {t("reference", { reference: record.reference })}
                </Text>
              ) : null}
              <View style={styles.resolve}>
                <PosKeyboardAwareTextInput
                  accessibilityLabel={t("noteLabel")}
                  editable={!busy}
                  maxLength={1000}
                  onChangeText={(value) =>
                    setNotes((current) => ({ ...current, [record.attemptId]: value }))
                  }
                  placeholder={t("notePlaceholder")}
                  placeholderTextColor={posColors.placeholder}
                  style={styles.input}
                  testID={`payment-recovery-late-approval-note-${record.attemptId}`}
                  value={note}
                />
                <PosButton
                  disabled={busy || note.trim().length === 0}
                  label={resolvingId === record.attemptId ? t("resolving") : t("resolve")}
                  onPress={() => void resolve(record.attemptId)}
                  size="medium"
                  testID={`payment-recovery-late-approval-resolve-${record.attemptId}`}
                />
              </View>
            </View>
          );
        })}
      </PosKeyboardAwareScrollView>
    </View>
  );
}

function formatAud(cents: number): string {
  return `AU$${(cents / 100).toFixed(2)}`;
}

function formatDateTime(value: string, locale: PaymentRecoveryLocale): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-AU", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}

// 与同页「Square 退款结算」「分期」「退货」三块用同一套尺寸和颜色；顾客可能多付了钱，左边条用红色。
const styles = createPosStyles((colors) => ({
  panel: { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: posRadius.large, borderWidth: 1, flexShrink: 0, gap: 8, padding: 12 },
  title: { color: colors.ink, fontSize: 16, fontWeight: "900" },
  subtitle: { color: colors.mutedInk, fontSize: 12.5, lineHeight: 17 },
  error: { color: colors.red, fontSize: 13.5, fontWeight: "800", lineHeight: 18 },
  list: { flexGrow: 0, maxHeight: 260 },
  row: { backgroundColor: colors.surfaceAlt, borderLeftColor: colors.red, borderLeftWidth: 4, borderRadius: posRadius.medium, gap: 3, marginBottom: 8, padding: 12 },
  topLine: { alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between" },
  status: { color: colors.red, flex: 1, fontSize: 14.5, fontWeight: "800" },
  amount: { color: colors.ink, fontSize: 17, fontVariant: ["tabular-nums"], fontWeight: "900" },
  meta: { color: colors.mutedInk, fontSize: 12.5, lineHeight: 18 },
  resolve: { gap: 8, marginTop: 8 },
  input: { backgroundColor: colors.surface, borderColor: colors.borderStrong, borderRadius: posRadius.medium, borderWidth: 1.5, color: colors.ink, fontSize: 16, minHeight: posTouch.medium, paddingHorizontal: 14, paddingVertical: 10 },
}));
