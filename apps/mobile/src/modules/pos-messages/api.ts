// 收银屏消息接口：基础路径 /react/v1/pos-messages（apiClient 的 baseURL 已含 /api）。
// apiClient 的响应拦截器已把 ApiResponse<T> 解包成 T，success=false 会直接抛错。
// 这里再做一层防御式规范化：缺字段、null、字符串数字都能得到类型稳定的结果，页面不用到处判空。
import type {
  PosMessageAckMode,
  PosMessageCounts,
  PosMessageDetail,
  PosMessageDevice,
  PosMessageImage,
  PosMessageListStatus,
  PosMessagePage,
  PosMessageReceipt,
  PosMessageReceiptState,
  PosMessageSendRequest,
  PosMessageStatus,
  PosMessageStore,
  PosMessageSummary,
  PosMessageUploadSignature,
  PosMessageUploadSignatureRequest,
} from "./types";

const BASE_PATH = "/react/v1/pos-messages";
export const POS_MESSAGE_PAGE_SIZE = 20;

type ApiRecord = Record<string, unknown>;

async function getApiClient() {
  // 延迟加载，让规范化与请求构造的纯逻辑测试不必初始化 React Native 运行时。
  const { apiClient } = await import("@/shared/api/client");
  return apiClient;
}

function path(...segments: string[]): string {
  return [BASE_PATH, ...segments.map((segment) => encodeURIComponent(segment))].join("/");
}

// ───────────────────────── 基础取值 ─────────────────────────

function asRecord(value: unknown): ApiRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ApiRecord) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return fallback;
}

function asNullableString(value: unknown): string | null {
  const text = asString(value).trim();
  return text ? text : null;
}

function asBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return fallback;
}

/** 非负整数；负数、小数、非数字都归到 fallback / 截断。 */
function asCount(value: unknown, fallback = 0): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : fallback;
}

function asNullablePositive(value: unknown): number | null {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * 时间字段约定是 UTC ISO 字符串。DateTime 的 Kind 为 Unspecified 时 .NET 序列化会漏掉末尾的 Z，
 * 客户端按本地时间解析就会整体偏移数小时，所以没有时区标记的 ISO 时间一律补 Z。
 */
function asNullableUtcString(value: unknown): string | null {
  const text = asString(value).trim();
  if (!text) return null;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text) ? `${text}Z` : text;
}

const STATUSES: readonly PosMessageStatus[] = ["active", "acked", "expired", "revoked"];
const RECEIPT_STATES: readonly PosMessageReceiptState[] = ["acked", "dismissedByPeer", "showing", "undelivered"];

// ───────────────────────── 规范化 ─────────────────────────

export function normalizePosMessageStores(raw: unknown): PosMessageStore[] {
  return asArray(raw)
    .map((item) => {
      const record = asRecord(item);
      const storeCode = asString(record.storeCode).trim();
      return { storeCode, storeName: asString(record.storeName).trim() || storeCode };
    })
    .filter((store) => store.storeCode);
}

export function normalizePosMessageDevices(raw: unknown): PosMessageDevice[] {
  return asArray(raw)
    .map((item) => {
      const record = asRecord(item);
      return {
        deviceCode: asString(record.deviceCode).trim(),
        deviceSystem: asString(record.deviceSystem).trim(),
        isOnline: asBoolean(record.isOnline),
        lastHeartbeatAt: asNullableUtcString(record.lastHeartbeatAt),
        currentCashierName: asNullableString(record.currentCashierName),
        appVersion: asNullableString(record.appVersion),
        // 缺字段按「支持」处理：宁可少提示一句，也不把正常设备标成「版本太旧」。
        supported: asBoolean(record.supported, true),
      };
    })
    .filter((device) => device.deviceCode);
}

function normalizeImages(raw: unknown): PosMessageImage[] {
  return asArray(raw)
    .map((item) => {
      const record = asRecord(item);
      return {
        id: asString(record.id).trim(),
        url: asString(record.url).trim(),
        width: asNullablePositive(record.width),
        height: asNullablePositive(record.height),
      };
    })
    // 没有地址的图没法显示，直接丢掉；id 只用作列表 key。
    .filter((image) => image.id && image.url);
}

function normalizeCounts(raw: unknown): PosMessageCounts {
  const record = asRecord(raw);
  return {
    total: asCount(record.total),
    acked: asCount(record.acked),
    showing: asCount(record.showing),
    undelivered: asCount(record.undelivered),
  };
}

export function normalizePosMessageSummary(raw: unknown): PosMessageSummary {
  const record = asRecord(raw);
  const status = asString(record.status) as PosMessageStatus;
  const ackMode = asString(record.ackMode) as PosMessageAckMode;
  const storeCode = asString(record.storeCode).trim();
  return {
    id: asString(record.id).trim(),
    storeCode,
    storeName: asString(record.storeName).trim() || storeCode,
    targetAllDevices: asBoolean(record.targetAllDevices),
    deviceCodes: asArray(record.deviceCodes).map((code) => asString(code).trim()).filter(Boolean),
    body: asString(record.body),
    isUrgent: asBoolean(record.isUrgent),
    // 不认识的取值按最保守的处理：确认方式按「一台确认即可」，状态按「已过期」（不显示撤回、不自动刷新）。
    ackMode: ackMode === "each" ? "each" : "any",
    senderName: asString(record.senderName).trim(),
    createdAtUtc: asNullableUtcString(record.createdAtUtc) ?? "",
    expiresAtUtc: asNullableUtcString(record.expiresAtUtc) ?? "",
    revokedAtUtc: asNullableUtcString(record.revokedAtUtc),
    status: STATUSES.includes(status) ? status : "expired",
    images: normalizeImages(record.images),
    counts: normalizeCounts(record.counts),
  };
}

export function normalizePosMessagePage(raw: unknown): PosMessagePage {
  const record = asRecord(raw);
  const items = asArray(record.items).map(normalizePosMessageSummary).filter((item) => item.id);
  return {
    items,
    total: asCount(record.total, items.length),
    page: Math.max(1, asCount(record.page, 1)),
    pageSize: Math.max(1, asCount(record.pageSize, POS_MESSAGE_PAGE_SIZE)),
  };
}

function normalizeReceipts(raw: unknown): PosMessageReceipt[] {
  return asArray(raw)
    .map((item) => {
      const record = asRecord(item);
      const state = asString(record.state) as PosMessageReceiptState;
      return {
        deviceCode: asString(record.deviceCode).trim(),
        deviceSystem: asNullableString(record.deviceSystem),
        // 不认识的状态按「未送达」：不会让人误以为已经有人看到。
        state: RECEIPT_STATES.includes(state) ? state : "undelivered",
        deliveredAtUtc: asNullableUtcString(record.deliveredAtUtc),
        ackedAtUtc: asNullableUtcString(record.ackedAtUtc),
        ackedByCashierName: asNullableString(record.ackedByCashierName),
        minimizeCount: asCount(record.minimizeCount),
        isOnline: asBoolean(record.isOnline),
        lastHeartbeatAt: asNullableUtcString(record.lastHeartbeatAt),
        supported: asBoolean(record.supported, true),
      };
    })
    .filter((receipt) => receipt.deviceCode);
}

export function normalizePosMessageDetail(raw: unknown): PosMessageDetail {
  const record = asRecord(raw);
  return {
    ...normalizePosMessageSummary(record),
    receipts: normalizeReceipts(record.receipts),
    canRevoke: asBoolean(record.canRevoke),
  };
}

/** 签名缺 imageId 或上传地址就没法用，直接抛错让这张图走「上传失败，点击重试」。 */
export function normalizePosMessageUploadSignature(raw: unknown): PosMessageUploadSignature {
  const record = asRecord(raw);
  const imageId = asString(record.imageId).trim();
  const uploadUrl = asString(record.uploadUrl).trim();
  if (!imageId || !uploadUrl) throw new Error("Invalid upload signature");
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(asRecord(record.headers))) {
    const text = asString(value);
    if (text) headers[name] = text;
  }
  return { imageId, uploadUrl, method: "PUT", headers, expiresAtUtc: asNullableUtcString(record.expiresAtUtc) ?? "" };
}

// ───────────────────────── 请求 ─────────────────────────

export async function fetchPosMessageStores(): Promise<PosMessageStore[]> {
  const client = await getApiClient();
  const response = await client.get(path("stores"));
  return normalizePosMessageStores(response.data);
}

export async function fetchPosMessageDevices(storeCode: string): Promise<PosMessageDevice[]> {
  const client = await getApiClient();
  const response = await client.get(path("devices"), { params: { storeCode } });
  return normalizePosMessageDevices(response.data);
}

export async function requestPosMessageUploadSignature(request: PosMessageUploadSignatureRequest): Promise<PosMessageUploadSignature> {
  const client = await getApiClient();
  const response = await client.post(path("upload-signature"), request);
  return normalizePosMessageUploadSignature(response.data);
}

export async function sendPosMessage(request: PosMessageSendRequest): Promise<PosMessageSummary> {
  const client = await getApiClient();
  const response = await client.post(BASE_PATH, request);
  return normalizePosMessageSummary(response.data);
}

export async function fetchPosMessages(status: PosMessageListStatus, page: number): Promise<PosMessagePage> {
  const client = await getApiClient();
  const response = await client.get(BASE_PATH, { params: { status, page, pageSize: POS_MESSAGE_PAGE_SIZE } });
  return normalizePosMessagePage(response.data);
}

export async function fetchPosMessageDetail(messageId: string): Promise<PosMessageDetail> {
  const client = await getApiClient();
  const response = await client.get(path(messageId));
  return normalizePosMessageDetail(response.data);
}

/** 撤回（服务端幂等：已撤回的再撤一次返回同样的详情）。 */
export async function revokePosMessage(messageId: string): Promise<PosMessageDetail> {
  const client = await getApiClient();
  const response = await client.post(path(messageId, "revoke"));
  return normalizePosMessageDetail(response.data);
}
