import type { OrderSyncPort } from "@/core/contracts";

import type { SquareDirectGateway } from "./square-direct-gateway";

export type SquareDirectUploadPort = Pick<SquareDirectGateway, "settleBeforeUpload" | "uploadSucceeded">;

/**
 * 包住订单上传：传之前先登记、认领直连的收款和退款。
 * 跟着订单上传走，是因为它有自己的重试间隔，POS API 一恢复就会再试，不用另开定时器。
 * 登记和认领的失败都不影响订单上传。
 */
export function settleSquareDirectBeforeUpload(
  orderSync: OrderSyncPort,
  squareDirect: SquareDirectUploadPort | undefined,
): OrderSyncPort {
  if (!squareDirect) return orderSync;
  return {
    async sync(orderGuid, payloadJson) {
      await squareDirect.settleBeforeUpload().catch(() => undefined);
      const result = await orderSync.sync(orderGuid, payloadJson);
      if (result.kind === "synced") squareDirect.uploadSucceeded();
      return result;
    },
  };
}
