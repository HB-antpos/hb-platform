// 邮件接口：基础路径 /react/v1/mail（apiClient 的 baseURL 已含 /api）。
// 这里只做请求与防御式规范化：缺字段、null 都能得到类型稳定的结果，页面不用到处判空。
import type {
  MailAccount,
  MailAddress,
  MailAttachment,
  MailDetail,
  MailFolder,
  MailListFilter,
  MailPage,
  MailSendRequest,
  MailSummary,
} from "./types";
import type { TranslationTarget } from "@/modules/chat/translation";
import { chunkMailUids, MAIL_BULK_READ_MAX, MAIL_PAGE_SIZE } from "./logic";
import type { EnglishLetter } from "./translation";

const BASE_PATH = "/react/v1/mail";

type ApiRecord = Record<string, unknown>;

async function getApiClient() {
  // 延迟加载，让规范化的纯逻辑测试不必初始化 React Native 运行时。
  const { apiClient } = await import("@/shared/api/client");
  return apiClient;
}

const seg = (value: string) => encodeURIComponent(value);

function asRecord(value: unknown): ApiRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ApiRecord) : {};
}
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asString = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const asNullableString = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const asNumber = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

export function normalizeAddress(value: unknown): MailAddress | null {
  const record = asRecord(value);
  const address = asString(record.address);
  return address ? { name: asNullableString(record.name), address } : null;
}

function normalizeAddresses(value: unknown): MailAddress[] {
  return asArray(value).map(normalizeAddress).filter((item): item is MailAddress => item !== null);
}

export function normalizeMailAccounts(value: unknown): MailAccount[] {
  return asArray(value).map((raw) => {
    const item = asRecord(raw);
    const kind = item.kind === "personal" ? "personal" : "store";
    const status = item.status === "disabled" || item.status === "auth_failed" ? item.status : "active";
    return {
      id: asString(item.id),
      kind,
      storeCode: asNullableString(item.storeCode),
      storeName: asNullableString(item.storeName),
      address: asString(item.address),
      status,
      lastFailureReason: asNullableString(item.lastFailureReason),
      pushEnabled: item.pushEnabled !== false,
      signature: asNullableString(item.signature),
      canTranslate: item.canTranslate === true,
    } satisfies MailAccount;
  }).filter((item) => item.id);
}

export function normalizeMailFolders(value: unknown): MailFolder[] {
  return asArray(value).map((raw) => {
    const item = asRecord(raw);
    return { key: asString(item.key), name: asString(item.name), total: asNumber(item.total), unread: asNumber(item.unread) };
  }).filter((item) => item.key);
}

function normalizeSummary(raw: unknown): MailSummary {
  const item = asRecord(raw);
  return {
    uid: asString(item.uid),
    folder: asString(item.folder, "inbox"),
    subject: asString(item.subject),
    from: normalizeAddress(item.from),
    dateUtc: asNullableString(item.dateUtc),
    preview: asString(item.preview),
    isRead: item.isRead === true,
    hasAttachments: item.hasAttachments === true,
    isFlagged: item.isFlagged === true,
  };
}

export function normalizeMailPage(value: unknown): MailPage {
  const record = asRecord(value);
  const items = asArray(record.items).map(normalizeSummary).filter((item) => item.uid);
  return { items, total: asNumber(record.total), hasMore: record.hasMore === true };
}

export function normalizeMailDetail(value: unknown): MailDetail {
  const item = asRecord(value);
  const attachments: MailAttachment[] = asArray(item.attachments).map((raw) => {
    const att = asRecord(raw);
    return { index: asNumber(att.index), fileName: asString(att.fileName, "attachment"), contentType: asString(att.contentType, "application/octet-stream"), sizeBytes: asNumber(att.sizeBytes) };
  });
  return {
    uid: asString(item.uid),
    folder: asString(item.folder, "inbox"),
    subject: asString(item.subject),
    from: normalizeAddress(item.from),
    to: normalizeAddresses(item.to),
    cc: normalizeAddresses(item.cc),
    dateUtc: asNullableString(item.dateUtc),
    isRead: item.isRead === true,
    text: asString(item.text),
    attachments,
    messageId: asNullableString(item.messageId),
  };
}

// ───────────────────────── 请求 ─────────────────────────

export async function fetchMailAccounts(): Promise<MailAccount[]> {
  const client = await getApiClient();
  return normalizeMailAccounts((await client.get(`${BASE_PATH}/accounts`)).data);
}

/** 接入一个个人邮箱（可以有多个）；地址已经是自己的就更新密码。 */
export async function connectPersonalMailbox(address: string, password: string): Promise<MailAccount> {
  const client = await getApiClient();
  const [account] = normalizeMailAccounts([(await client.put(`${BASE_PATH}/accounts/personal`, { address, password })).data]);
  if (!account) throw new Error("mailbox response is empty");
  return account;
}

/** 从 App 移除自己的某个个人邮箱；邮件本身在邮件服务器上，不受影响。 */
export async function disconnectPersonalMailbox(accountId: string): Promise<void> {
  const client = await getApiClient();
  await client.delete(`${BASE_PATH}/accounts/personal/${seg(accountId)}`);
}

export async function updateMailPreference(accountId: string, body: { pushEnabled?: boolean; signature?: string }): Promise<void> {
  const client = await getApiClient();
  await client.put(`${BASE_PATH}/accounts/${seg(accountId)}/preference`, body);
}

/** custom=true：连用户自己建的文件夹（Gmail 标签、公司邮箱的文件夹）一起返回（旧版后台不认这个参数，只返回系统文件夹）。 */
export async function fetchMailFolders(accountId: string): Promise<MailFolder[]> {
  const client = await getApiClient();
  return normalizeMailFolders((await client.get(`${BASE_PATH}/accounts/${seg(accountId)}/folders`, { params: { custom: true } })).data);
}

export async function fetchMailMessages(
  accountId: string,
  folder: string,
  search: string,
  filter: MailListFilter,
  offset: number,
): Promise<MailPage> {
  const client = await getApiClient();
  const response = await client.get(`${BASE_PATH}/accounts/${seg(accountId)}/messages`, {
    // 「全部」不传 filter，和旧版请求完全一样。
    params: { folder, search: search || undefined, filter: filter === "all" ? undefined : filter, offset, limit: MAIL_PAGE_SIZE },
  });
  return normalizeMailPage(response.data);
}

/**
 * 同一个文件夹里的几封信一起标已读 / 未读。后台一次最多收 MAIL_BULK_READ_MAX 封，
 * 选得更多（全选后又往下翻了很多页）就分几批依次发。
 */
export async function markMailMessagesRead(accountId: string, folder: string, uids: readonly string[], read: boolean): Promise<void> {
  const client = await getApiClient();
  for (const batch of chunkMailUids(uids, MAIL_BULK_READ_MAX)) {
    await client.post(`${BASE_PATH}/accounts/${seg(accountId)}/messages/read`, { folder, uids: batch, read });
  }
}

/** 读一封信，服务端同时把它标成已读。 */
export async function fetchMailDetail(accountId: string, folder: string, uid: string): Promise<MailDetail> {
  const client = await getApiClient();
  const response = await client.get(`${BASE_PATH}/accounts/${seg(accountId)}/messages/${seg(uid)}`, { params: { folder } });
  return normalizeMailDetail(response.data);
}

/** 移到「已删除」（可恢复），不做永久删除。 */
export async function trashMailMessage(accountId: string, folder: string, uid: string): Promise<void> {
  const client = await getApiClient();
  await client.post(`${BASE_PATH}/accounts/${seg(accountId)}/messages/${seg(uid)}/trash`, undefined, { params: { folder } });
}

export async function sendMail(request: MailSendRequest): Promise<{ jobId: string; status: string; sentCopySaved: boolean }> {
  const client = await getApiClient();
  const record = asRecord((await client.post(`${BASE_PATH}/send`, request)).data);
  return { jobId: asString(record.jobId), status: asString(record.status), sentCopySaved: record.sentCopySaved === true };
}

/** 服务端最多翻 20 秒，多留几秒给网络。 */
const TRANSLATE_TIMEOUT_MS = 25_000;

const asStrings = (value: unknown): string[] => asArray(value).filter((item): item is string => typeof item === "string");

/** 看信：把信里的一份翻成中文或英文。正文由 App 传，服务端不用再登录一次邮箱去取。 */
export async function translateMailPart(
  accountId: string,
  body: { target: TranslationTarget; subject: string; text: string },
  signal: AbortSignal,
): Promise<{ subject: string; text: string; missing: string[] }> {
  const client = await getApiClient();
  const response = await client.post(`${BASE_PATH}/accounts/${seg(accountId)}/translation`, body, { signal, timeout: TRANSLATE_TIMEOUT_MS });
  const record = asRecord(response.data);
  const text = asString(record.text);
  if (!text) throw new Error("translation response is empty");
  return { subject: asString(record.subject), text, missing: asStrings(record.missing) };
}

/** 写信：把要说的中文写成一封完整的英文信。original 是要回的那封信，只用来定称呼和语气。 */
export async function translateMailDraft(
  accountId: string,
  body: { text: string; subject?: string; original?: string },
  signal: AbortSignal,
): Promise<EnglishLetter> {
  const client = await getApiClient();
  const response = await client.post(`${BASE_PATH}/accounts/${seg(accountId)}/draft-translation`, body, { signal, timeout: TRANSLATE_TIMEOUT_MS });
  const record = asRecord(response.data);
  const text = asString(record.text);
  if (!text) throw new Error("translation response is empty");
  return { subject: asString(record.subject), text, missing: asStrings(record.missing), extra: asStrings(record.extra) };
}

/** 下载附件到本机文档目录，并调起系统分享 / 预览（PDF 在 iOS 上直接预览，安卓交给系统应用）。 */
export async function downloadAndOpenMailAttachment(
  accountId: string,
  folder: string,
  uid: string,
  attachment: MailAttachment,
): Promise<void> {
  const client = await getApiClient();
  const response = await client.get(
    `${BASE_PATH}/accounts/${seg(accountId)}/messages/${seg(uid)}/attachments/${attachment.index}`,
    { params: { folder }, responseType: "arraybuffer" },
  );
  const { fromByteArray } = await import("base64-js");
  const data = response.data as ArrayBuffer | ArrayBufferView;
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const FileSystem = await import("expo-file-system/legacy");
  const Sharing = await import("expo-sharing");
  // 文件名里不允许出现路径分隔符，防止被写到别的目录。
  const safeName = attachment.fileName.replace(/[\\/:\u0000-\u001f]/g, "_") || "attachment";
  const fileUri = `${FileSystem.cacheDirectory ?? FileSystem.documentDirectory ?? ""}${safeName}`;
  await FileSystem.writeAsStringAsync(fileUri, fromByteArray(bytes), { encoding: FileSystem.EncodingType.Base64 });
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(fileUri, { mimeType: attachment.contentType, dialogTitle: safeName });
  }
}
