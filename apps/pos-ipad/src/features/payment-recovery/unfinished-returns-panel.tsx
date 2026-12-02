import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";

import type { PaymentRecoveryLocale } from "./payment-recovery-copy";

import type {
  ReturnRecoveryCenterEntry,
  UnfinishedReturnsListService,
} from "@/features/returns/return-recovery-center-entry";
import { PosButton } from "@/ui/controls/pos-button";
import { createPosStyles, posRadius, usePosThemeVersion } from "@/ui/theme";

/**
 * 恢复中心「退货」分组：列出本机未结的退货（退款处理中 / 结果未知）。
 *
 * 取舍（最小可行）：这里只做「看得见 + 一键去处理」。点「处理退货」深链到退货页，
 * 退货页打开时会按 hydration 恢复这一笔，并提供「恢复退款」与（结果未知时）免第二人结案面板；
 * 恢复 / 结案的授权、幂等与审计都留在退货页那一套既有路径里，不在恢复中心重复实现。
 *
 * 展示内容只含金额、状态、发起人姓名与短编号，不含行明细、支付引用或任何恢复密钥。
 */
const returnsCopy = {
  en: {
    title: "Returns to finish",
    subtitle: "A return on this terminal has not finished. Open it in Returns to continue or close it out; selling can continue meanwhile.",
    "status.processing": "Refund in progress",
    "status.unknown": "Refund result unknown, needs checking",
    cashier: "Started by {{name}}",
    cashierSelf: "Started by you",
    cashierUnknown: "Started by another cashier",
    open: "Handle return",
    "error.load": "Could not load the unfinished return.",
  },
  zh: {
    title: "待处理的退货",
    subtitle: "本机有一笔退货尚未完成。点「处理退货」到退货页继续恢复或结案；期间可以照常收银。",
    "status.processing": "退款处理中",
    "status.unknown": "退款结果未知，需要核实",
    cashier: "发起人：{{name}}",
    cashierSelf: "发起人：本人",
    cashierUnknown: "发起人：其他收银员",
    open: "处理退货",
    "error.load": "无法读取待处理的退货。",
  },
} as const;

type ReturnsCopyKey = keyof (typeof returnsCopy)["en"];

export type UnfinishedReturnsPanelProps = Readonly<{
  /** 缺省（旧运行时没有该方法）时整块不渲染。 */
  service: UnfinishedReturnsListService | null;
  locale: PaymentRecoveryLocale;
  /** 恢复中心其它操作进行中时锁住入口，避免并发。 */
  disabled?: boolean;
  /** 点「处理退货」：父页深链到退货页。 */
  onOpen(): void;
}>;

export function UnfinishedReturnsPanel({
  service,
  locale,
  disabled = false,
  onOpen,
}: UnfinishedReturnsPanelProps) {
  usePosThemeVersion();
  const [entries, setEntries] = useState<readonly ReturnRecoveryCenterEntry[]>([]);
  const [failed, setFailed] = useState(false);
  const t = useCallback(
    (key: ReturnsCopyKey, values?: Readonly<Record<string, string>>) => {
      let text: string = returnsCopy[locale][key];
      for (const [name, value] of Object.entries(values ?? {})) {
        text = text.replace(`{{${name}}}`, value);
      }
      return text;
    },
    [locale],
  );

  useEffect(() => {
    if (!service) return;
    let active = true;
    service.list().then(
      (rows) => {
        if (!active) return;
        setEntries(rows);
        setFailed(false);
      },
      () => {
        if (!active) return;
        setEntries([]);
        setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [service]);

  // 没有未结退货（且读取没失败）时整块不出现，恢复中心保持原样。
  if (!service || (entries.length === 0 && !failed)) return null;

  return (
    <View style={styles.panel} testID="payment-recovery-unfinished-returns">
      <Text style={styles.title}>{t("title")}</Text>
      <Text style={styles.subtitle}>{t("subtitle")}</Text>
      {failed ? (
        <Text accessibilityRole="alert" style={styles.error} testID="payment-recovery-unfinished-returns-error">
          {t("error.load")}
        </Text>
      ) : null}
      {entries.map((entry) => (
        <View
          key={entry.displayId}
          style={styles.row}
          testID={`payment-recovery-unfinished-return-${entry.displayId}`}
        >
          <View style={styles.rowCopy}>
            <Text style={styles.kind}>{t(`status.${entry.status}` as ReturnsCopyKey)}</Text>
            <Text style={styles.meta}>
              {entry.initiatedByCurrentCashier
                ? t("cashierSelf")
                : entry.initiatorName
                  ? t("cashier", { name: entry.initiatorName })
                  : t("cashierUnknown")}
              {` · #${entry.displayId}`}
            </Text>
          </View>
          <Text style={styles.amount}>{formatAud(entry.totalRefundCents)}</Text>
          <PosButton
            disabled={disabled}
            label={t("open")}
            onPress={onOpen}
            size="small"
            testID={`payment-recovery-unfinished-return-open-${entry.displayId}`}
          />
        </View>
      ))}
    </View>
  );
}

function formatAud(cents: number): string {
  return `AU$${(cents / 100).toFixed(2)}`;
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
