// 收银屏消息的数据结构：与主后台 api/react/v1/pos-messages 的 camelCase 响应一一对应（见 api.ts 的规范化）。
// 所有时间字段都是 UTC ISO 字符串（规范化时没有时区标记的会补 Z）。

/** 收银设备的系统：手持机（Android / iOS）不在本功能范围内，接口不会返回。 */
export type PosMessageDeviceSystem = "Windows" | "AndroidTablet" | "iPadOS";

export interface PosMessageStore {
  storeCode: string;
  storeName: string;
}

export interface PosMessageDevice {
  /** 设备编号，如 POS_1013_0256。 */
  deviceCode: string;
  /** 正常是 PosMessageDeviceSystem 之一；后端将来多出别的值时原样保留，界面按原文显示。 */
  deviceSystem: string;
  isOnline: boolean;
  lastHeartbeatAt: string | null;
  currentCashierName: string | null;
  appVersion: string | null;
  /** false = 收银程序版本太旧，暂时收不到（上线并更新后才会显示）。 */
  supported: boolean;
}

export type PosMessageAckMode = "any" | "each";
export type PosMessageExpiry = "today" | "24h" | "untilRevoked";
export type PosMessageStatus = "active" | "acked" | "expired" | "revoked";
export type PosMessageListStatus = "active" | "ended";

export interface PosMessageImage {
  id: string;
  /** 给 App 看的短时效签名地址：过期后重新取详情 / 列表即可。 */
  url: string;
  width: number | null;
  height: number | null;
}

export interface PosMessageCounts {
  /** 目标设备数。 */
  total: number;
  acked: number;
  showing: number;
  undelivered: number;
}

export interface PosMessageSummary {
  id: string;
  storeCode: string;
  storeName: string;
  targetAllDevices: boolean;
  deviceCodes: string[];
  body: string;
  isUrgent: boolean;
  ackMode: PosMessageAckMode;
  senderName: string;
  createdAtUtc: string;
  expiresAtUtc: string;
  revokedAtUtc: string | null;
  status: PosMessageStatus;
  images: PosMessageImage[];
  counts: PosMessageCounts;
}

export interface PosMessagePage {
  items: PosMessageSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * 每台设备的回执状态：
 * acked = 这台有人确认；dismissedByPeer = 「一台确认即可」时同店别的设备已确认，这台随之收起；
 * showing = 已送达、还在屏幕上；undelivered = 还没送达（离线或版本太旧）。
 */
export type PosMessageReceiptState = "acked" | "dismissedByPeer" | "showing" | "undelivered";

export interface PosMessageReceipt {
  deviceCode: string;
  deviceSystem: string | null;
  state: PosMessageReceiptState;
  deliveredAtUtc: string | null;
  ackedAtUtc: string | null;
  ackedByCashierName: string | null;
  /** 店员点「先收银」把消息缩成消息条的次数。 */
  minimizeCount: number;
  isOnline: boolean;
  lastHeartbeatAt: string | null;
  supported: boolean;
}

export interface PosMessageDetail extends PosMessageSummary {
  receipts: PosMessageReceipt[];
  canRevoke: boolean;
}

export type PosMessageImageContentType = "image/jpeg" | "image/png" | "image/webp";

export interface PosMessageUploadSignatureRequest {
  fileName: string;
  contentType: PosMessageImageContentType;
  sizeBytes: number;
  width?: number;
  height?: number;
}

/** 客户端用 method + headers 把文件 PUT 到 uploadUrl，成功后发送时带上 imageId。 */
export interface PosMessageUploadSignature {
  imageId: string;
  uploadUrl: string;
  method: "PUT";
  headers: Record<string, string>;
  expiresAtUtc: string;
}

export interface PosMessageSendRequest {
  /** 客户端生成的 uuid：重复提交返回同一条消息，失败重试必须沿用同一个。 */
  clientRequestId: string;
  storeCode: string;
  targetAllDevices: boolean;
  /** targetAllDevices = false 时 1–50 台。 */
  deviceCodes: string[];
  /** trim 后 1–300 个字符。 */
  body: string;
  isUrgent: boolean;
  ackMode: PosMessageAckMode;
  expiry: PosMessageExpiry;
  /** 0–3 张，本人上传、还没用过的图片。 */
  imageIds: string[];
}
