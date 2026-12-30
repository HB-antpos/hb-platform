import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";

import type { PaymentRecoveryLocale } from "./payment-recovery-copy";
import { reportRecoveryError } from "./recovery-error-report";

import {
  isInstallmentParkError,
  type InstallmentParkedRecoveryService,
  type ParkedInstallmentRecord,
} from "@/features/installments/installment-parking";
import { PosButton } from "@/ui/controls/pos-button";
import { createPosStyles, posRadius, usePosThemeVersion } from "@/ui/theme";

/**
 * 恢复中心「分期」分组：列出被移交的分期动作（续付 / 取消退款 / 作废 / 提货），并提供「恢复」。
 *
 * 「恢复」只做一件事：把这笔动作从恢复中心取回本机阻断位，然后交给父页进入付款页的既有恢复流程。
 * 真正的恢复仍由付款页完成，所以接手守卫（requireRepaymentHandler）与现金钱箱核对都不会被绕过。
 * 本机已有另一笔未结分期动作时取回会被拒绝，页面提示先完成当前那一笔。
 *
 * 展示内容只含类型、金额、方式、原收银员姓名与日期，不含客户资料、卡号、券码或冻结命令。
 */
const parkedCopy = {
  en: {
    title: "Lay-by actions set aside",
    subtitle: "Unfinished lay-by actions moved here so selling can continue. Recover one to finish it.",
    "kind.repayment": "Lay-by repayment",
    "kind.cancel-refund": "Lay-by cancellation and refund",
    "kind.void": "Void lay-by",
    "kind.pickup": "Lay-by pickup",
    "method.cash": "Cash",
    "method.card": "Card",
    "method.voucher": "Gift card",
    cashier: "Started by {{name}}",
    recover: "Recover",
    recovering: "Recovering…",
    "error.blocked": "Another lay-by action is still unfinished on this terminal. Finish that one first.",
    "error.forbidden": "You do not have permission to recover this action. Ask the cashier who started it or a supervisor.",
    "error.generic": "Could not recover this action. Refresh and try again.",
    "error.load": "Could not load the set-aside lay-by actions.",
  },
  zh: {
    title: "已移交的分期操作",
    subtitle: "未完成的分期操作已移到这里，不影响继续收银；需要时点「恢复」继续处理。",
    "kind.repayment": "分期续付",
    "kind.cancel-refund": "分期取消退款",
    "kind.void": "作废分期",
    "kind.pickup": "分期提货",
    "method.cash": "现金",
    "method.card": "银行卡",
    "method.voucher": "购物券",
    cashier: "发起人：{{name}}",
    recover: "恢复",
    recovering: "正在恢复…",
    "error.blocked": "本机还有另一笔未完成的分期操作，请先完成那一笔。",
    "error.forbidden": "您没有恢复这笔操作的权限，请联系原收银员或主管。",
    "error.generic": "无法恢复这笔操作，请刷新后重试。",
    "error.load": "无法读取已移交的分期操作。",
  },
} as const;

type ParkedCopyKey = keyof (typeof parkedCopy)["en"];

export type ParkedInstallmentsPanelProps = Readonly<{
  /** 缺省（旧运行时不支持移交）时整块不渲染。 */
  service: InstallmentParkedRecoveryService | null;
  locale: PaymentRecoveryLocale;
  /** 恢复中心其它操作进行中时锁住「恢复」，避免并发。 */
  disabled?: boolean;
  /** 取回成功后调用：父页据此进入付款页的既有恢复流程。 */
  onRecovered(): void;
}>;

export function ParkedInstallmentsPanel({
  service,
  locale,
  disabled = false,
  onRecovered,
}: ParkedInstallmentsPanelProps) {
  usePosThemeVersion();
  const [records, setRecords] = useState<readonly ParkedInstallmentRecord[]>([]);
  const [errorKey, setErrorKey] = useState<ParkedCopyKey | null>(null);
  const [recoveringId, setRecoveringId] = useState<string | null>(null);
  const t = useCallback(
    (key: ParkedCopyKey, values?: Readonly<Record<string, string>>) => {
      let text: string = parkedCopy[locale][key];
      for (const [name, value] of Object.entries(values ?? {})) {
        text = text.replace(`{{${name}}}`, value);
      }
      return text;
    },
    [locale],
  );

  const refresh = useCallback(async (options?: Readonly<{ keepError?: boolean }>) => {
    if (!service) return;
    try {
      setRecords(await service.list());
      // 取回失败后的重读不能把刚显示的失败原因清掉。
      if (!options?.keepError) setErrorKey(null);
    } catch (error) {
      setErrorKey("error.load");
      // 被移交的分期列表读不出来：原始异常写中心日志。
      reportRecoveryError({ action: "list-parked-installments", errorCode: "error.load", error });
    }
  }, [service]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!service || (records.length === 0 && errorKey === null)) return null;
  const busy = disabled || recoveringId !== null;

  const recover = async (record: ParkedInstallmentRecord) => {
    setRecoveringId(record.id);
    setErrorKey(null);
    try {
      await service.recover(record.id);
      onRecovered();
    } catch (error) {
      setErrorKey(recoverErrorKey(error));
      // 取回分期动作失败（本机已有未结分期 / 权限不足 / 其他）：原始异常写中心日志。
      reportRecoveryError({
        action: "recover-parked-installment",
        errorCode: recoverErrorKey(error),
        error,
        context: { parkedId: record.id },
      });
      // 失败后重读：列表可能已被别处处理，避免留下过期条目。
      await refresh({ keepError: true });
    } finally {
      setRecoveringId(null);
    }
  };

  return (
    <View style={styles.panel} testID="payment-recovery-parked-installments">
      <Text style={styles.title}>{t("title")}</Text>
      <Text style={styles.subtitle}>{t("subtitle")}</Text>
      {errorKey ? (
        <Text accessibilityRole="alert" style={styles.error} testID="payment-recovery-parked-installments-error">
          {t(errorKey)}
        </Text>
      ) : null}
      {records.map((record) => (
        <View
          key={record.id}
          style={styles.row}
          testID={`payment-recovery-parked-installment-${record.id}`}
        >
          <View style={styles.rowCopy}>
            <Text style={styles.kind}>
              {t(`kind.${record.kind}` as ParkedCopyKey)}
              {record.method ? ` · ${t(`method.${record.method}` as ParkedCopyKey)}` : ""}
            </Text>
            <Text style={styles.meta}>{t("cashier", { name: record.cashierName })}</Text>
            <Text style={styles.meta}>{formatDateTime(record.createdAtIso, locale)}</Text>
          </View>
          {record.amountCents !== null ? (
            <Text style={styles.amount}>{formatAud(record.amountCents)}</Text>
          ) : null}
          <PosButton
            disabled={busy}
            label={recoveringId === record.id ? t("recovering") : t("recover")}
            onPress={() => void recover(record)}
            size="small"
            testID={`payment-recovery-parked-installment-recover-${record.id}`}
          />
        </View>
      ))}
    </View>
  );
}

function recoverErrorKey(error: unknown): ParkedCopyKey {
  if (isInstallmentParkError(error)) {
    return error.code === "INSTALLMENT_UNPARK_BLOCKED_BY_ACTIVE"
      ? "error.blocked"
      : "error.generic";
  }
  // 权限不足由 runtime 抛 authorization-declined（InstallmentWorkflowError.code）。
  if (
    error instanceof Error &&
    (error as { code?: unknown }).code === "authorization-declined"
  ) {
    return "error.forbidden";
  }
  return "error.generic";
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

const styles = createPosStyles((colors) => ({
  panel: { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: posRadius.large, borderWidth: 1, flexShrink: 0, gap: 8, padding: 12 },
  title: { color: colors.ink, fontSize: 16, fontWeight: "900" },
  subtitle: { color: colors.mutedInk, fontSize: 12.5, lineHeight: 17 },
  error: { color: colors.red, fontSize: 13.5, fontWeight: "800", lineHeight: 18 },
  row: { alignItems: "center", backgroundColor: colors.surfaceAlt, borderLeftColor: colors.yellow, borderLeftWidth: 4, borderRadius: posRadius.medium, flexDirection: "row", gap: 10, padding: 12 },
  rowCopy: { flex: 1, gap: 2, minWidth: 0 },
  kind: { color: colors.ink, fontSize: 14.5, fontWeight: "800" },
  meta: { color: colors.mutedInk, fontSize: 12.5 },
  amount: { color: colors.ink, fontSize: 17, fontVariant: ["tabular-nums"], fontWeight: "900" },
}));
