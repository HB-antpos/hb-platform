/**
 * 分期「移交到恢复中心」（park）的共享契约：错误码、可移交类型、恢复中心展示行与服务端口。
 *
 * 背景：用户硬要求「退货等任何未处理订单都不能影响继续下一个收银」。付款恢复中心早已支持把卡支付
 * 移交出去，但分期的未结 action（续付 / 取消退款 / 作废 / 提货）没有同样机制，会让销售页启动检查
 * 强制回付款页。移交后 action 仍然是耐久未结事实（资金事实不丢），只是不再占用「本机唯一阻断位」。
 *
 * 本文件刻意不依赖任何运行时 / 数据库模块，让 store、runtime、页面三方都能引用而不产生循环依赖。
 *
 * 安全约束：展示行只含类型、金额、原收银员姓名与日期，不含客户资料、卡号、券码或冻结命令。
 */

/** 可移交的未结 action 类型。新建分期首付（create）永远不可移交，见 InstallmentParkError。 */
export type ParkableInstallmentKind =
  | "repayment"
  | "cancel-refund"
  | "void"
  | "pickup";

/** 被移交 action 的来源账本：支付 action（installment_actions）或生命周期 action（作废 / 提货）。 */
export type ParkableInstallmentLedger = "payment" | "lifecycle";

export type InstallmentParkErrorCode =
  /** 新建分期首付绑定冻结购物车指纹且首付已扣，只能在原页稳定恢复，不允许移交。 */
  | "INSTALLMENT_PARK_CREATE_NOT_ALLOWED"
  /** 目标 action 不存在、已结案或不属于本终端。 */
  | "INSTALLMENT_PARK_NOT_FOUND"
  /** 目标已经处于移交状态。 */
  | "INSTALLMENT_PARK_ALREADY_PARKED"
  /** 恢复（unpark）目标当前并未被移交。 */
  | "INSTALLMENT_UNPARK_NOT_PARKED"
  /** 恢复时本终端已有另一笔未结的分期动作占着阻断位，需先完成那一笔。 */
  | "INSTALLMENT_UNPARK_BLOCKED_BY_ACTIVE"
  /** 同一分期单已有被移交的未结动作，新动作须等它在恢复中心处理完。 */
  | "INSTALLMENT_PARKED_FOR_SAME_INSTALLMENT"
  /** 当前收银员既不是原收银员也没有对应动作权限。 */
  | "INSTALLMENT_PARK_FORBIDDEN"
  /** 当前没有可移交的阻断动作（含只剩 provider ACK 的情况）。 */
  | "INSTALLMENT_PARK_NOTHING_TO_PARK"
  /** 当前运行时 / 存储不支持移交（旧实现）。 */
  | "INSTALLMENT_PARK_UNAVAILABLE";

export class InstallmentParkError extends Error {
  public constructor(
    public readonly code: InstallmentParkErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "InstallmentParkError";
  }
}

export function isInstallmentParkError(
  error: unknown,
): error is InstallmentParkError {
  return error instanceof InstallmentParkError;
}

/** 恢复中心「分期」分组里的一行；只含展示所需的最小信息。 */
export type ParkedInstallmentRecord = Readonly<{
  /** 即 actionId / operationGuid，恢复时原样回传。 */
  id: string;
  ledger: ParkableInstallmentLedger;
  kind: ParkableInstallmentKind;
  /** 续付金额；取消退款 / 作废 / 提货没有本地金额时为 null。 */
  amountCents: number | null;
  /** 续付方式（cash / card / voucher）；其余为 null。 */
  method: "cash" | "card" | "voucher" | null;
  /** 原收银员姓名（冻结在 action 里的发起人）。 */
  cashierName: string;
  /** 动作创建时间（ISO），作为日期展示。 */
  createdAtIso: string;
}>;

/**
 * 恢复中心使用的分期移交服务（由 InstallmentsRuntimeFactory.parkedRecovery 提供）。
 * recover 只负责「把被移交的动作放回本机阻断位」；真正的恢复仍走付款页的既有入口
 * （requireRepaymentHandler、assertTakeoverClaimRegistered、现金钱箱核对都不被绕过）。
 */
export interface InstallmentParkedRecoveryService {
  list(): Promise<readonly ParkedInstallmentRecord[]>;
  recover(id: string): Promise<void>;
}
