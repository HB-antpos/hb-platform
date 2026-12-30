import type { ZellerTerminalSource } from "./zeller-terminal-registry";

/**
 * 「SDK 是否正忙」的闸门，按终端来源共享。
 *
 * 中文注释：销售和分期各有一套通道注册表，也就各有一个适配器实例，但刷卡机和 SDK 只有一份。
 * 闸门如果每个实例各记各的，一边在扣款时另一边还会去查询，SDK 并发时会串结果。
 * 后台的迟到批准复核（zeller-late-recheck.ts）也走同一个闸门。
 */
export type ZellerSdkGate = {
  /** 正在占用 SDK 的调用数（扣款、退款、配对检查或查询）。大于 0 时不再向 SDK 发任何请求。 */
  calls: number;
  /**
   * 正在占用 SDK 的那次后台复核查询；没有时为 null。到点一定完成，永不 reject。
   * 收银员发起收款时先等它让出来，不能因为后台查询把这一笔判成「刷卡机忙」。
   */
  lateRecheck: Promise<void> | null;
};

const sdkGates = new WeakMap<ZellerTerminalSource, ZellerSdkGate>();

export function zellerSdkGateOf(terminals: ZellerTerminalSource): ZellerSdkGate {
  let gate = sdkGates.get(terminals);
  if (gate === undefined) {
    gate = { calls: 0, lateRecheck: null };
    sdkGates.set(terminals, gate);
  }
  return gate;
}
