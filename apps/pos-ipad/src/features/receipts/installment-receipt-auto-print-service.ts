import type { PreparedLastReceiptReprint } from "@hb/pos-domain/features/fulfilment/fulfilment-service";

import type { InstallmentDetails } from "@/features/installments/installment-models";

/** 分期小票自动打印任务号前缀，须与迁移中放行外部订单身份的触发器保持一致。 */
export const INSTALLMENT_RECEIPT_AUTO_PRINT_JOB_PREFIX = "installment-receipt:";

export type InstallmentReceiptAutoPrintQueuePort = Readonly<{
  enqueueInstallmentReceiptPrintJob(input: Readonly<{
    jobId: string;
    installmentGuid: string;
    printerId: string;
    receiptBytes: Uint8Array;
  }>): Promise<"created" | "existing">;
}>;

export type InstallmentReceiptAutoPrintServiceOptions = Readonly<{
  /** 用服务端刚返回的分期事实渲染一张不带重打标记的分期小票；不满足出票条件时返回 null。 */
  receipts: Readonly<{
    prepareAutomatic(
      details: InstallmentDetails,
    ): Promise<PreparedLastReceiptReprint | null>;
  }>;
  printQueue: InstallmentReceiptAutoPrintQueuePort;
  requestPrintDrain(): Promise<unknown>;
}>;

/**
 * 分期动作（新建首付、还款、取消、作废）提交成功后自动出一张分期小票，与 WPF 对齐。
 * 不看设置页的「打印」开关，只要求配了打印机。打印只是收尾，任何失败都不能改变动作结果。
 */
export class InstallmentReceiptAutoPrintService {
  public constructor(
    private readonly options: InstallmentReceiptAutoPrintServiceOptions,
  ) {}

  /**
   * 任务号由本次动作的标识派生：一个动作只出一张，崩溃恢复重放同一动作时任务已存在即视为完成。
   * 入队后只「请求」排空打印队列、不等打印机，避免打印机慢或离线时拖住收银界面。
   */
  public async printAfterAction(
    details: InstallmentDetails,
    actionKey: string,
  ): Promise<"queued" | "existing" | "none"> {
    const key = typeof actionKey === "string" ? actionKey.trim() : "";
    if (!key) return "none";
    const prepared = await this.options.receipts.prepareAutomatic(details);
    if (!prepared) return "none";
    const result = await this.options.printQueue.enqueueInstallmentReceiptPrintJob({
      jobId: `${INSTALLMENT_RECEIPT_AUTO_PRINT_JOB_PREFIX}${key}`,
      installmentGuid: details.installmentGuid,
      printerId: prepared.printerId,
      receiptBytes: prepared.receiptBytes,
    });
    if (result === "created") {
      try {
        void this.options.requestPrintDrain().catch(() => undefined);
      } catch {
        // 任务已经耐久入队；唤醒打印失败交给启动、回前台或人工重试恢复。
      }
    }
    return result === "created" ? "queued" : "existing";
  }
}
