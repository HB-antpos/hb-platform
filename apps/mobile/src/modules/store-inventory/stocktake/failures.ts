// 和服务器没说上话、或者它不收，接下来怎么办。录入一律还在手机上，这里只决定要不要自己再试、怎么跟人说。
import { isNetworkUnavailableError } from "@/shared/network/network-error";
import { inventoryErrorCode } from "../errors";

export type FailureKind =
  /** 没连上：过一会儿自己再试 */
  | "offline"
  /** 服务器忙或临时出错：也自己再试，但不说成断网 */
  | "busy"
  /** 没权限，多半是已经下班：不再自己试，录的留在手机上 */
  | "denied"
  /** 看不到这张盘点单：已经不在了，或者人换了店上班、现在看不到那家店 */
  | "gone"
  /** 别的原因：停下来，把原因告诉人 */
  | "other";

export interface SyncFailure {
  kind: FailureKind;
  error: unknown;
}

const DENIED_CODES: ReadonlySet<string | null> = new Set(["INVENTORY_NOT_ALLOWED", "INVENTORY_STORE_NOT_ALLOWED"]);

export function failureOf(error: unknown): SyncFailure {
  return { kind: kindOf(error), error };
}

function kindOf(error: unknown): FailureKind {
  if (isNetworkUnavailableError(error)) return "offline";
  const code = inventoryErrorCode(error);
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  // 只认这个错误码：没带错误码的 404 可能是线路或旧接口的问题，不能让人把录的清掉。
  if (code === "COUNT_NOT_FOUND") return "gone";
  if (code === "INVENTORY_BUSY") return "busy";
  if (DENIED_CODES.has(code) || status === 401 || status === 403) return "denied";
  return status === 429 || (status !== undefined && status >= 500) ? "busy" : "other";
}

/** 会自己再试的。 */
export function isRetryable(failure: SyncFailure): boolean {
  return failure.kind === "offline" || failure.kind === "busy";
}
