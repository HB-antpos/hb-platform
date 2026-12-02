import type { PaymentRecoveryStatus } from "@/features/payment-recovery/payment-recovery-types";
import { isPendingPaymentRecoveryStatus } from "@/features/payment-recovery/recovery-pending-status";

/**
 * 销售页「恢复中心」入口的未结数量汇总（只读）。
 *
 * 用户总原则：付款、分期、退货出现异常后统一进入恢复中心暂存，收银员可直接继续收银；
 * 角标只是「看得见」的提示，不是门禁——任何一路读取失败都不能阻断销售页。
 *
 * 三路来源（都由组合根注入，缺省 = 本端不支持该来源，按 0 处理）：
 * - 付款：恢复中心里「待恢复」的记录（与恢复中心「待恢复」分段同一套归类）。
 * - 分期：被移交到恢复中心的动作 + 仍占着本机阻断位的未结动作。
 *   被移交后阻断位已释放、取回后才重新占用，所以两项不会重复计数。
 * - 退货：本机未结退货（同一台机器至多一笔）。
 */
export type RecoveryCenterPendingSources = Readonly<{
  payments?: (() => Promise<readonly Readonly<{ status: PaymentRecoveryStatus }>[]>) | undefined;
  installmentsParked?: (() => Promise<readonly unknown[]>) | undefined;
  installmentsBlocking?: (() => Promise<boolean>) | undefined;
  returns?: (() => Promise<readonly unknown[]>) | undefined;
}>;

export type PosRecoveryCenterSummaryService = Readonly<{
  /**
   * 付款 + 分期 + 退货的未结合计。
   * 任何一路读取失败即整体失败（reject）：宁可不显示角标，也不显示一个偏小的数字让人以为没事。
   */
  countPending(): Promise<number>;
}>;

export function createRecoveryCenterSummary(
  sources: RecoveryCenterPendingSources,
): PosRecoveryCenterSummaryService {
  return Object.freeze({
    async countPending(): Promise<number> {
      // 各来源并行读取；Promise.all 任一失败即整体失败。
      const [payments, parked, blocking, returns] = await Promise.all([
        sources.payments
          ? sources.payments().then(
              (records) =>
                records.filter((record) =>
                  isPendingPaymentRecoveryStatus(record.status),
                ).length,
            )
          : 0,
        sources.installmentsParked
          ? sources.installmentsParked().then((rows) => rows.length)
          : 0,
        sources.installmentsBlocking
          ? sources.installmentsBlocking().then((blocked) => (blocked ? 1 : 0))
          : 0,
        sources.returns
          ? sources.returns().then((rows) => rows.length)
          : 0,
      ]);
      return payments + parked + blocking + returns;
    },
  });
}
