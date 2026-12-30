// 邮件子页面的路径与参数、react-query 键。纯字符串拼装，不依赖 expo-router。
import type { MailComposeMode, MailListFilter } from "./types";

export const MAIL_ROUTES = {
  home: "/mail",
  read: "/mail/read",
  compose: "/mail/compose",
} as const;

export function buildMailReadHref(accountId: string, folder: string, uid: string): string {
  return `${MAIL_ROUTES.read}?accountId=${encodeURIComponent(accountId)}&folder=${encodeURIComponent(folder)}&uid=${encodeURIComponent(uid)}`;
}

/** 写信页：回复 / 转发要带上原信的位置，页面自己从缓存或接口取内容预填。 */
export function buildMailComposeHref(
  accountId: string,
  mode: MailComposeMode,
  source?: { folder: string; uid: string },
): string {
  const query = [`accountId=${encodeURIComponent(accountId)}`, `mode=${mode}`];
  if (source) {
    query.push(`folder=${encodeURIComponent(source.folder)}`, `uid=${encodeURIComponent(source.uid)}`);
  }
  return `${MAIL_ROUTES.compose}?${query.join("&")}`;
}

/** expo-router 的搜索参数可能是 string | string[] | undefined，统一取第一个非空值。 */
export function firstParam(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === "string" ? candidate : "";
}

// react-query 键：邮件的数据都挂在 ["mail"] 下，发信 / 读信后按需失效。
export const mailKeys = {
  all: ["mail"] as const,
  accounts: () => ["mail", "accounts"] as const,
  folders: (accountId: string) => ["mail", "folders", accountId] as const,
  lists: (accountId: string) => ["mail", "list", accountId] as const,
  list: (accountId: string, folder: string, search: string, filter: MailListFilter = "all") =>
    ["mail", "list", accountId, folder, search, filter] as const,
  detail: (accountId: string, folder: string, uid: string) => ["mail", "detail", accountId, folder, uid] as const,
  translation: (accountId: string, folder: string, uid: string) => ["mail", "translation", accountId, folder, uid] as const,
};
