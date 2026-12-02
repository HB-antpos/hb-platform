import type { ApplicationLogDraft } from "./application-log";

import type {
  AutoParkResult,
} from "@/core/runtime/interrupted-recovery-auto-park";

/**
 * 「销售页入口自动暂存」中心日志（category = recovery.auto-park）。
 *
 * 用于事后核对：中断遗留的付款 / 分期是被自动移交到恢复中心了，还是因为什么回落到付款页。
 * 门店反馈「又被拉回付款页」时，Warning 这一条直接说明阶段与原因。
 *
 * 安全约束：只含阶段、类型、稳定错误码 / 错误名；不含金额、订单号、客户资料或任何凭据。
 * 属性键名刻意避开 card / pin / pan / voucher / token 等会被日志敏感键过滤的子串。
 */
export function toAutoParkLogDraft(result: AutoParkResult): ApplicationLogDraft {
  if (result.parked) {
    return {
      level: "Information",
      message: "Interrupted recovery auto-parked to the recovery center.",
      category: "recovery.auto-park",
      properties: {
        stage: "parked",
        kinds: result.parkedKinds.join(",").slice(0, 64),
      },
    };
  }
  return {
    level: "Warning",
    message: "Recovery auto-park fell back to the payment page.",
    category: "recovery.auto-park",
    properties: {
      stage: result.stage ?? "park",
      kind: (result.kind ?? "unknown").slice(0, 32),
      reason: (result.reason ?? "UNKNOWN").slice(0, 96),
      parkedBefore: result.parkedKinds.join(",").slice(0, 64),
    },
  };
}

/** 日志旁路绝不能影响销售页启动：写入自身抛出的任何异常都在这里吞掉。 */
export function reportAutoPark(
  record: ((draft: ApplicationLogDraft) => void) | undefined,
  result: AutoParkResult,
): void {
  if (!record) return;
  try {
    record(toAutoParkLogDraft(result));
  } catch {
    // 中文注释：日志写入失败只丢这条记录，不影响自动暂存 / 回落本身。
  }
}
