// 开通新平板（生成开通码）的纯逻辑：表单校验与请求、有效期选项、两种扫码方式、到期判断、分享文字。
// 不依赖 React Native，可在 Node 下测试。规则与网页端 EnrollmentTokenModal 一致（门店必填、有效期四档、备注最多 200 字）。
import type { DeviceAgentCreateEnrollmentTokenRequest, DeviceAgentEnrollmentToken } from "./types";

/** 有效期选项（分钟），与网页端 DEVICE_AGENT_TOKEN_VALIDITY_MINUTES 相同；主后台接受 5 分钟到 7 天。 */
export const DEVICE_AGENT_ENROLL_VALIDITY_MINUTES = [60, 1440, 4320, 10080] as const;
export type DeviceAgentEnrollValidity = (typeof DEVICE_AGENT_ENROLL_VALIDITY_MINUTES)[number];
export const DEVICE_AGENT_ENROLL_DEFAULT_VALIDITY: DeviceAgentEnrollValidity = 1440;
/** 备注上限与主后台一致（超过会被拒）。 */
export const DEVICE_AGENT_ENROLL_NOTE_MAX = 200;

export interface DeviceAgentEnrollForm {
  storeCode: string | null;
  validMinutes: DeviceAgentEnrollValidity;
  note: string;
}

export type DeviceAgentEnrollFormError = "storeRequired" | "noteTooLong";

export const EMPTY_DEVICE_AGENT_ENROLL_FORM: DeviceAgentEnrollForm = {
  storeCode: null,
  validMinutes: DEVICE_AGENT_ENROLL_DEFAULT_VALIDITY,
  note: "",
};

/** 表单 → 请求体：门店去空白后必填；备注去空白，空的不带。 */
export function buildDeviceAgentEnrollRequest(
  form: DeviceAgentEnrollForm,
): { request: DeviceAgentCreateEnrollmentTokenRequest; error: null } | { request: null; error: DeviceAgentEnrollFormError } {
  const storeCode = form.storeCode?.trim() ?? "";
  if (!storeCode) return { request: null, error: "storeRequired" };
  const note = form.note.trim();
  if (note.length > DEVICE_AGENT_ENROLL_NOTE_MAX) return { request: null, error: "noteTooLong" };
  return {
    request: { storeCode, validMinutes: form.validMinutes, ...(note ? { note } : {}) },
    error: null,
  };
}

/**
 * 两种扫码方式，顺序即页签顺序：
 * - provision：全新或恢复出厂的平板，在开机欢迎页扫大码（服务器没放管家安装包时没有这一种）；
 * - code：已装好管家的平板，在管家里扫只含开通码的小码，或手填开通码。
 */
export type DeviceAgentEnrollMode = "provision" | "code";

export function listDeviceAgentEnrollModes(token: Pick<DeviceAgentEnrollmentToken, "provisioningQrPayload">): DeviceAgentEnrollMode[] {
  return token.provisioningQrPayload ? ["provision", "code"] : ["code"];
}

/** 门店显示成「Glendale (1012)」；读不到名称（或名称就是编号）时只写编号。 */
export function formatDeviceAgentEnrollStore(
  storeCode: string,
  stores: readonly { storeCode: string; storeName?: string | null }[] | null | undefined,
): string {
  const code = storeCode.trim();
  const name = stores?.find((store) => store.storeCode.trim().toUpperCase() === code.toUpperCase())?.storeName?.trim();
  return name && name.toUpperCase() !== code.toUpperCase() ? `${name} (${code})` : code;
}

/** 门店搜索：名称或编号包含关键字（不分大小写），按名称排序；空关键字返回全部。 */
export function filterDeviceAgentEnrollStores<T extends { storeCode: string; storeName?: string | null }>(
  stores: readonly T[],
  keyword: string,
): T[] {
  const query = keyword.trim().toLowerCase();
  const matched = query
    ? stores.filter((store) => store.storeCode.toLowerCase().includes(query) || (store.storeName ?? "").toLowerCase().includes(query))
    : [...stores];
  return matched.sort((left, right) => (left.storeName || left.storeCode).localeCompare(right.storeName || right.storeCode));
}

function toTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** 到期了没有：读不懂失效时间就当没到期（服务端照样会拒，页面不替它下结论）。 */
export function isDeviceAgentEnrollmentExpired(expiresAtUtc: string | null | undefined, now: number): boolean {
  const time = toTime(expiresAtUtc);
  return time !== null && now >= time;
}

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * 失效时间一律写成「12-10 17:42」（本机时间）：这串字会被分享给别人、过后再看，
 * 不能像列表那样今天的只写时分。读不懂返回「—」。
 */
export function formatDeviceAgentEnrollExpiry(expiresAtUtc: string | null | undefined): string {
  const time = toTime(expiresAtUtc);
  if (time === null) return "—";
  const date = new Date(time);
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * 分享出去的文字：只有开通码、门店、失效时间和手填步骤，不含开机向导的大二维码内容
 * （大码只能在开机欢迎页用相机扫，转成文字没用）。
 */
export function buildDeviceAgentEnrollShareMessage(
  t: Translate,
  token: Pick<DeviceAgentEnrollmentToken, "token" | "expiresAtUtc">,
  storeLabel: string,
): string {
  return t("enroll.shareMessage", {
    store: storeLabel,
    token: token.token,
    expires: formatDeviceAgentEnrollExpiry(token.expiresAtUtc),
  });
}
