import { deriveZellerAttemptReference } from "@hb/pos-payments-core/features/payments/zeller/zeller-payment-reference";
import { classifyZellerLateRecheck } from "@hb/pos-payments-core/features/payments/zeller/zeller-result-classifier";
import { mapZellerSdkQueryResponse } from "@hb/pos-payments-core/features/payments/zeller/zeller-sdk-mapper";
import type { ZellerQueryResult } from "@hb/pos-payments-core/features/payments/zeller/zeller-terminal-models";

import { zellerSdkGateOf } from "./zeller-sdk-gate";
import type { ZellerTerminalSource } from "./zeller-terminal-registry";

import type { ZellerProbeTerminal } from "@/features/zeller-probe/zeller-probe-runner";

/**
 * Zeller 迟到批准复核（对齐 WPF 的 ZellerCardTerminalClient.RecheckAsync）。
 *
 * 中文注释：一笔扣款或退款按「没付款」收尾时，Zeller 那边可能还没有入账，断网时尤其明显。
 * 收尾约 60 秒后按同一个 reference 再只读查一次：查到批准，说明顾客其实已经被扣款（或已经收到退款），
 * 记下来交恢复中心。这里绝不发起扣款、退款或取消，也不改原来的付款记录和订单。
 */

/** 后台多久看一次有没有到期的记录。到期条件是收尾满 60 秒，所以实际复核发生在收尾后 60～90 秒。 */
export const ZELLER_LATE_RECHECK_POLL_INTERVAL_MS = 30_000;

/**
 * 一次复核查询最多占用 SDK 多久。
 * 中文注释：SDK 的查询没有自带超时，后台查询卡住会让收银员刷不了卡。到点就让出闸门、按没查成记，下次再查；
 * 这时 SDK 里那次查询可能还没结束，收款若撞上会得到 Operation Busy，按「没有发出」收尾，不会重复扣款。
 */
export const ZELLER_LATE_RECHECK_QUERY_TIMEOUT_MS = 8_000;

export type ZellerLateRecheckCandidate = Readonly<{
  attemptId: string;
  operation: "purchase" | "refund";
  /** 正数分。 */
  amountCents: number;
}>;

export type ZellerLateRecheckObservation =
  /** 查到了可信答复，确实没有批准。 */
  | Readonly<{ kind: "cleared" }>
  /** 查到批准（LateApproval），或查到多笔批准、金额不符等需要人核对的情况。 */
  | Readonly<{ kind: "flagged"; reason: string }>
  /** 没查成（断网、超时等）：不下结论，之后再查。 */
  | Readonly<{ kind: "check-failed"; errorCode: string }>;

/** 登记表的最小持久化面；SQLite 实现见 SqliteZellerLateRecheckStore。 */
export interface ZellerLateRecheckStorePort {
  listDue(): Promise<readonly ZellerLateRecheckCandidate[]>;
  /** 只在记录仍在等待复核时生效，返回是否真的写入。 */
  recordObservation(attemptId: string, observation: ZellerLateRecheckObservation): Promise<boolean>;
}

export class ZellerLateRecheckRunner {
  private inFlight: Promise<void> | null = null;

  public constructor(
    private readonly options: Readonly<{
      store: ZellerLateRecheckStorePort;
      terminals: ZellerTerminalSource;
      /** 查到迟到的批准（或需要核对的情况）并落库之后调用一次。 */
      onFlagged?: (candidate: ZellerLateRecheckCandidate, reason: string) => void;
      /** 测试可注入。 */
      queryTimeoutMs?: number;
    }>,
  ) {}

  /** 复核所有到期的记录。上一轮还没结束时复用同一轮，不会并发查询。 */
  public checkDue(): Promise<void> {
    this.inFlight ??= this.checkOnce().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async checkOnce(): Promise<void> {
    const due = await this.options.store.listDue();
    for (const candidate of due) {
      const terminal = this.options.terminals.current();
      if (terminal === null) {
        // 有记录要复核但 SDK 还没加载（比如重启后）：先让界面层加载，下一轮再查。
        this.options.terminals.request?.();
        return;
      }
      const observation = await this.query(terminal, candidate);
      // SDK 正在收款或查询：这一轮让路，不算查询失败。
      if (observation === null) return;
      const recorded = await this.options.store.recordObservation(candidate.attemptId, observation);
      if (recorded && observation.kind === "flagged") {
        this.options.onFlagged?.(candidate, observation.reason);
      }
      // 没查成多半是断网，后面的也查不成：这一轮到此为止，少占用 SDK。
      if (observation.kind === "check-failed") return;
    }
  }

  private async query(
    terminal: ZellerProbeTerminal,
    candidate: ZellerLateRecheckCandidate,
  ): Promise<ZellerLateRecheckObservation | null> {
    const reference = deriveZellerAttemptReference(candidate);
    // 派生不出 reference 的 attempt 当初就发不出请求，不可能有迟到的批准。
    if (reference === null) return { kind: "cleared" };
    const gate = zellerSdkGateOf(this.options.terminals);
    if (gate.calls > 0) return null;

    gate.calls += 1;
    const pending = queryWithTimeout(
      terminal,
      reference,
      this.options.queryTimeoutMs ?? ZELLER_LATE_RECHECK_QUERY_TIMEOUT_MS,
    );
    const released = pending.then(() => {
      gate.calls -= 1;
      gate.lateRecheck = null;
    });
    gate.lateRecheck = released;
    const query = await pending;
    await released;
    if (query === null) return { kind: "check-failed", errorCode: "ZELLER_QUERY_TIMEOUT" };

    const recheck = classifyZellerLateRecheck(query, {
      type: candidate.operation === "refund" ? "Refund" : "Purchase",
      amountCents: candidate.amountCents,
      reference,
    });
    if (recheck.decision === "KeepUnknown") return { kind: "flagged", reason: recheck.unknownReason };
    return recheck.unknownReason === "VerificationFailed"
      ? { kind: "check-failed", errorCode: query.errorType ?? "ZELLER_QUERY_FAILED" }
      : { kind: "cleared" };
  }
}

/** 只读查询一次；超时返回 null，SDK 抛错按查询失败返回。永不 reject。 */
async function queryWithTimeout(
  terminal: ZellerProbeTerminal,
  reference: string,
  timeoutMs: number,
): Promise<ZellerQueryResult | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const query = (async (): Promise<ZellerQueryResult> => {
    try {
      return mapZellerSdkQueryResponse(await terminal.getTransactions({ reference }));
    } catch {
      return { succeeded: false, transactions: [], errorType: "Unrecognised" };
    }
  })();
  try {
    return await Promise.race([query, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
