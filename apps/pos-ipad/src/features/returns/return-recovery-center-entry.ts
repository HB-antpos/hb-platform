/**
 * 恢复中心「退货」分组里的一行（脱敏投影）。
 *
 * 刻意不含：恢复密钥 / provider 引用、行明细、支付引用、完整 actionId。
 * 放在 features 层而不是运行时，是为了让恢复中心页面只依赖这个纯类型，不依赖运行时模块。
 */
export type ReturnRecoveryCenterEntry = Readonly<{
  /** actionId 的末 8 位，仅作列表 key 与展示用的短编号，不可用来恢复任何东西。 */
  displayId: string;
  /** 原发起人姓名；账本没记录（旧行）时为 null。 */
  initiatorName: string | null;
  /** 发起人是否就是当前收银员（用于区分「我发起的」与「别人留下的」）。 */
  initiatedByCurrentCashier: boolean;
  totalRefundCents: number;
  status: "processing" | "unknown";
}>;

/** 恢复中心「退货」分组使用的只读服务（由退货运行时的 listUnfinishedForRecoveryCenter 适配）。 */
export interface UnfinishedReturnsListService {
  list(): Promise<readonly ReturnRecoveryCenterEntry[]>;
}
