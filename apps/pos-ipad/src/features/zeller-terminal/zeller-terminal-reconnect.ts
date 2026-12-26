import { zellerErrorTypeFromSdkName } from "@hb/pos-payments-core/features/payments/zeller/zeller-sdk-mapper";

import type {
  ZellerProbeOperation,
  ZellerProbeTerminal,
} from "@/features/zeller-probe/zeller-probe-runner";

/**
 * 给 SDK 客户端加上「断网后自动重连」。
 *
 * 中文注释：SDK 的网页在断网时没加载成功的话，隐藏窗口的调用（配对检查、查询）之后会一直返回
 * Network Failure，网络恢复了也不会自己重新加载；而每笔收款前都要先过配对检查，于是一直收不了款，
 * 只能重启 App（Windows 收银端 2026-12-26 门店 1025 遇到的是同一个问题）。
 * 1. 任何调用返回 Network Failure 后只做标记，不马上重新加载：那一刻网络多半还断着，加载了也是坏的。
 * 2. 下一次配对检查、配对或查询之前先重新加载 SDK，再发请求。这几种调用都不动钱。
 * 3. 扣款、退款原样交给 SDK，绝不因此推迟、拦截或重发。收款适配器在它们之前总会先做配对检查，重连在那一步完成。
 * 4. 还有调用没返回时不重新加载：那会把正在刷卡的窗口拆掉，这笔的结果就收不到了。
 */
export function createReconnectingZellerTerminal(
  ports: Readonly<{
    /** 当前 SDK 客户端；重新加载之后是新的一个。 */
    current(): ZellerProbeTerminal;
    /** 重新加载 SDK，新客户端就绪后完成；必须有时限，且不 reject。 */
    reload(): Promise<void>;
  }>,
): ZellerProbeTerminal {
  let needsReload = false;
  let inFlight = 0;

  /** 旁观一次调用的结果，不改动它：返回的仍是 SDK 自己的操作对象（取消、事件都在上面）。 */
  const track = (operation: ZellerProbeOperation): ZellerProbeOperation => {
    inFlight += 1;
    void operation.then(
      (result) => {
        inFlight -= 1;
        if (isNetworkFailure(result)) needsReload = true;
      },
      () => {
        inFlight -= 1;
      },
    );
    return operation;
  };

  const reconnectFirst = (
    call: (terminal: ZellerProbeTerminal) => ZellerProbeOperation,
  ): ZellerProbeOperation => {
    if (!needsReload || inFlight > 0) return track(call(ports.current()));
    needsReload = false;
    // 重新加载期间也算占用，别的调用不会再触发一次重新加载。
    inFlight += 1;
    return ports
      .reload()
      .finally(() => {
        inFlight -= 1;
      })
      .then(() => track(call(ports.current())));
  };

  return {
    initialise: () => reconnectFirst((terminal) => terminal.initialise()),
    setup: () => reconnectFirst((terminal) => terminal.setup()),
    getTransactions: (options) => reconnectFirst((terminal) => terminal.getTransactions(options)),
    purchase: (options) => track(ports.current().purchase(options)),
    refund: (options) => track(ports.current().refund(options)),
  };
}

function isNetworkFailure(result: unknown): boolean {
  return (
    result instanceof Error &&
    zellerErrorTypeFromSdkName((result as { type?: unknown }).type) === "NetworkFailure"
  );
}
