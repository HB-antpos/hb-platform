import type { RecallActiveBinding } from "@hb/pos-domain/core/contracts/terminal-cart";

import { decodeRecallBinding } from "./sqlite-manual-payment-committer";
import type { SqliteConnectionPort } from "./types";

/**
 * 这次取单是不是已经随异常付款移交给恢复中心（订单还没完成，也没有交回付款页）。
 *
 * 移交会清空购物车，但挂单仍占着本机唯一的取单围栏，等恢复中心结案时一起收尾。
 * 这段时间围栏只说明「这张挂单有主了」，不代表购物车被占用，不能拿它拦后面的普通销售。
 *
 * 与 findBlockingRecovery 同口径：同一订单只要还有没移交的未决刷卡，就仍算占用付款页。
 * 草稿指纹读不出取单绑定的一律不算，调用方按原来的规则拦截。
 */
export async function isRecallParkedInRecoveryCenter(
  connection: Pick<SqliteConnectionPort, "getAll">,
  binding: RecallActiveBinding,
  /** 正在入账的普通单：它自己若就是那张取单订单，说明取单信息丢了，不能放行。 */
  completingOrderGuid: string | null = null,
): Promise<boolean> {
  const rows = await connection.getAll<{ order_guid: unknown; request_fingerprint: unknown }>(
    `SELECT o.order_guid, d.request_fingerprint
     FROM local_orders o
     INNER JOIN payment_order_draft_bindings d
       ON d.order_guid = o.order_guid AND d.state = 'Active'
     WHERE o.store_code = ? AND o.device_code = ?
       AND o.state IN ('Draft', 'Completing')
       AND EXISTS (
         SELECT 1 FROM payment_recovery_cases parked
         WHERE parked.order_guid = o.order_guid AND parked.is_parked = 1
       )
       AND NOT EXISTS (
         SELECT 1 FROM payment_attempts p
         WHERE p.order_guid = o.order_guid
           AND p.state IN ('Created', 'Submitted', 'Pending', 'Unknown', 'Approved')
           AND NOT EXISTS (
             SELECT 1 FROM order_tenders t WHERE t.payment_attempt_id = p.attempt_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM payment_recovery_cases settled
             WHERE settled.attempt_id = p.attempt_id
               AND (settled.is_parked = 1 OR settled.state = 'manual-unpaid')
           )
       )`,
    [binding.scope.storeCode, binding.scope.deviceCode],
  );
  return rows.some((row) =>
    row.order_guid !== completingOrderGuid &&
    sameRecall(row.request_fingerprint, binding));
}

function sameRecall(fingerprint: unknown, binding: RecallActiveBinding): boolean {
  let draft: RecallActiveBinding | null;
  try {
    draft = decodeRecallBinding(fingerprint);
  } catch {
    return false;
  }
  return draft !== null &&
    draft.scope.storeCode === binding.scope.storeCode &&
    draft.scope.deviceCode === binding.scope.deviceCode &&
    draft.holdId === binding.holdId &&
    draft.recallAttemptId === binding.recallAttemptId;
}
