import type { SqliteConnectionPort } from "@hb/pos-db/core/db/types";
import { auditActorPayload, type AuditActorSnapshot } from "@hb/pos-domain/core/contracts/audit-actor";
import { deriveZellerAttemptReference } from "@hb/pos-payments-core/features/payments/zeller/zeller-payment-reference";

import type {
  ZellerLateRecheckCandidate,
  ZellerLateRecheckObservation,
  ZellerLateRecheckStorePort,
} from "@/features/payments/zeller/zeller-late-recheck";

/** 收尾后等多久才复核，与 WPF 的 LateRecheckDelay 一致。 */
export const ZELLER_LATE_RECHECK_DELAY_MS = 60_000;

/** 查不成时的重试间隔上限：1、2、4、8 分钟，之后固定 10 分钟。门店断网恢复后最多再等这么久。 */
const MAX_RETRY_DELAY_MS = 10 * 60_000;

/** 收尾超过这么久还没查成的不再查，避免停用 Zeller 的机器永远去加载 SDK。 */
const GIVE_UP_AFTER_MS = 7 * 24 * 60 * 60_000;

/** 恢复中心要显示的一笔：本机按没付款收尾，之后 Zeller 查到了批准或需要核对的记录。 */
export type ZellerLateApprovalRecord = Readonly<{
  attemptId: string;
  sourceKind: "order" | "installment";
  sourceGuid: string;
  operation: "purchase" | "refund";
  amountCents: number;
  /** 本机判没付款的时间。 */
  closedAtIso: string;
  /** LateApproval 表示明确查到一笔批准；其余（MultipleApproved、AmountMismatch 等）表示要人核对。 */
  reason: string;
  /** 当初发给 Zeller 的单号（HBZ-… / HBZR-…），供在 Zeller 后台核对。 */
  reference: string | null;
}>;

type Scope = Readonly<{ storeCode: string; deviceCode: string }>;

type Row = Readonly<{
  attempt_id: string;
  source_kind: "order" | "installment";
  source_guid: string;
  operation: "purchase" | "refund";
  amount_cents: number;
  closed_at_iso: string;
  flag_reason: string | null;
}>;

/** Zeller 迟到批准复核登记表（M65）。登记由触发器完成，这里只负责到期查询、记结果和主管结案。 */
export class SqliteZellerLateRecheckStore implements ZellerLateRecheckStorePort {
  public constructor(
    private readonly connection: SqliteConnectionPort,
    private readonly scope: Scope,
    private readonly nowIso: () => string,
  ) {}

  public async listDue(): Promise<readonly ZellerLateRecheckCandidate[]> {
    const nowMs = Date.parse(this.nowIso());
    const rows = await this.connection.getAll<Row>(
      `SELECT attempt_id, source_kind, source_guid, operation, amount_cents, closed_at_iso, flag_reason
       FROM zeller_late_rechecks
       WHERE store_code = ? AND device_code = ? AND status = 'waiting'
         AND closed_at_iso BETWEEN ? AND ?
         AND (next_check_at_iso IS NULL OR next_check_at_iso <= ?)
       ORDER BY closed_at_iso ASC, attempt_id ASC
       LIMIT 20`,
      [
        this.scope.storeCode,
        this.scope.deviceCode,
        new Date(nowMs - GIVE_UP_AFTER_MS).toISOString(),
        new Date(nowMs - ZELLER_LATE_RECHECK_DELAY_MS).toISOString(),
        new Date(nowMs).toISOString(),
      ],
    );
    return rows.map((row) => ({
      attemptId: row.attempt_id,
      operation: row.operation,
      amountCents: Number(row.amount_cents),
    }));
  }

  public async recordObservation(
    attemptId: string,
    observation: ZellerLateRecheckObservation,
  ): Promise<boolean> {
    const nowIso = this.nowIso();
    if (observation.kind === "check-failed") {
      const row = await this.connection.getFirst<{ failed_checks: number }>(
        "SELECT failed_checks FROM zeller_late_rechecks WHERE attempt_id = ? AND status = 'waiting'",
        [attemptId],
      );
      if (!row) return false;
      const failedChecks = Number(row.failed_checks);
      const delayMs = Math.min(60_000 * 2 ** Math.min(failedChecks, 10), MAX_RETRY_DELAY_MS);
      const changed = await this.connection.run(
        `UPDATE zeller_late_rechecks
         SET failed_checks = failed_checks + 1, next_check_at_iso = ?, last_checked_at_iso = ?, last_error_code = ?
         WHERE attempt_id = ? AND status = 'waiting'`,
        [
          new Date(Date.parse(nowIso) + delayMs).toISOString(),
          nowIso,
          observation.errorCode.slice(0, 80),
          attemptId,
        ],
      );
      return changed.changes === 1;
    }
    const flagged = observation.kind === "flagged";
    const changed = await this.connection.run(
      `UPDATE zeller_late_rechecks
       SET status = ?, flag_reason = ?, last_checked_at_iso = ?, last_error_code = NULL, next_check_at_iso = NULL
       WHERE attempt_id = ? AND status = 'waiting'`,
      [flagged ? "flagged" : "cleared", flagged ? observation.reason.slice(0, 80) : null, nowIso, attemptId],
    );
    return changed.changes === 1;
  }

  /** 还没处理的迟到批准，最近的在前。 */
  public async listFlagged(): Promise<readonly ZellerLateApprovalRecord[]> {
    const rows = await this.connection.getAll<Row>(
      `SELECT attempt_id, source_kind, source_guid, operation, amount_cents, closed_at_iso, flag_reason
       FROM zeller_late_rechecks
       WHERE store_code = ? AND device_code = ? AND status = 'flagged'
       ORDER BY closed_at_iso DESC, attempt_id DESC
       LIMIT 200`,
      [this.scope.storeCode, this.scope.deviceCode],
    );
    return rows.map((row) =>
      Object.freeze({
        attemptId: row.attempt_id,
        sourceKind: row.source_kind,
        sourceGuid: row.source_guid,
        operation: row.operation,
        amountCents: Number(row.amount_cents),
        closedAtIso: row.closed_at_iso,
        reason: row.flag_reason ?? "",
        reference: deriveZellerAttemptReference({
          attemptId: row.attempt_id,
          operation: row.operation,
        }),
      }),
    );
  }

  /** 主管核对处理完：只记说明和处理人，不调用 Zeller，也不改付款记录和订单。 */
  public async acknowledge(
    input: Readonly<{ attemptId: string; note: string; actor: AuditActorSnapshot }>,
  ): Promise<void> {
    const note = input.note.replace(/\s+/gu, " ").trim();
    if (!note || note.length > 1000) throw new Error("ZELLER_LATE_APPROVAL_NOTE_REQUIRED");
    const changed = await this.connection.run(
      `UPDATE zeller_late_rechecks
       SET status = 'acknowledged', resolution_note = ?, resolution_actor_json = ?, resolved_at_iso = ?
       WHERE attempt_id = ? AND store_code = ? AND device_code = ? AND status = 'flagged'`,
      [
        note,
        JSON.stringify(auditActorPayload(input.actor)),
        this.nowIso(),
        input.attemptId,
        this.scope.storeCode,
        this.scope.deviceCode,
      ],
    );
    if (changed.changes !== 1) throw new Error("ZELLER_LATE_APPROVAL_NOT_OPEN");
  }
}
