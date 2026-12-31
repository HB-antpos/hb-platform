// 邮件的纯逻辑：收件人解析、回复 / 转发的预填、列表展示文案。不依赖 React Native，Node 下可直接测试。
import { sortByName, sortStoresByName } from "@/shared/utils/name-sort";
import type { MailAddress, MailAccount, MailComposeMode, MailDetail, MailFolder, MailListFilter, MailPage } from "./types";

/** 单封信所有附件合计上限（字节）。与后端 MailOptions.MaxAttachmentBytes 默认值一致（20 MB）。 */
export const MAIL_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAIL_MAX_RECIPIENTS = 30;
export const MAIL_SUBJECT_MAX = 500;
export const MAIL_PAGE_SIZE = 20;
/** 批量标已读 / 未读一次请求最多几封。与后端 MailService.MaxBulkReadCount 一致。 */
export const MAIL_BULK_READ_MAX = 200;

const EMAIL_PATTERN = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** Google 生成应用专用密码的页面。 */
export const GMAIL_APP_PASSWORD_URL = "https://myaccount.google.com/apppasswords";

/** 与后端 MailServers.IsGmail 一致。 */
export const isGmailAddress = (address: string): boolean => /@(gmail|googlemail)\.com$/i.test(address.trim());

/** 应用专用密码固定 16 位；Google 页面上分四组显示，复制过来会带空格。 */
export const isGmailAppPassword = (password: string): boolean => password.replace(/\s/g, "").length === 16;

export function isValidMailAddress(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value);
}

/** 把输入框里的一串收件人拆开（逗号 / 分号 / 空白 / 换行），去重转小写；分成合法和不合法两组。 */
export function parseRecipients(input: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of input.split(/[\s,;]+/)) {
    const token = raw.trim();
    if (!token) continue;
    if (isValidMailAddress(token)) {
      const lower = token.toLowerCase();
      if (!valid.includes(lower)) valid.push(lower);
    } else if (!invalid.includes(token)) {
      invalid.push(token);
    }
  }
  return { valid, invalid };
}

export function formatMailAddress(address: MailAddress | null | undefined): string {
  if (!address) return "";
  return address.name ? `${address.name} <${address.address}>` : address.address;
}

/** 列表里显示的发件人：有名字用名字，否则用地址。 */
export function displayMailSender(address: MailAddress | null | undefined, fallback: string): string {
  return address?.name?.trim() || address?.address || fallback;
}

/** 回复 / 转发的主题：已经带前缀就不再叠加（Re: Re:）。 */
export function buildMailSubject(subject: string, mode: MailComposeMode): string {
  const base = subject.trim();
  if (mode === "new") return base;
  const prefix = mode === "forward" ? "Fwd: " : "Re: ";
  const pattern = mode === "forward" ? /^(fwd?|fw)\s*:/i : /^re\s*:/i;
  return pattern.test(base) ? base : `${prefix}${base}`;
}

/** 回复 = 发件人；回复全部 = 发件人 + 其他收件人 + 抄送，去掉自己。转发不预填收件人。 */
export function buildReplyRecipients(
  detail: Pick<MailDetail, "from" | "to" | "cc">,
  ownAddress: string,
  mode: MailComposeMode,
): { to: string[]; cc: string[] } {
  if (mode === "new" || mode === "forward") return { to: [], cc: [] };
  const own = ownAddress.trim().toLowerCase();
  const unique = (items: (string | null | undefined)[]) => {
    const result: string[] = [];
    for (const item of items) {
      const lower = item?.trim().toLowerCase();
      if (lower && lower !== own && !result.includes(lower)) result.push(lower);
    }
    return result;
  };
  const to = unique([detail.from?.address]);
  if (mode === "reply") return { to, cc: [] };
  return {
    to: unique([detail.from?.address, ...detail.to.map((item) => item.address)]),
    cc: unique(detail.cc.map((item) => item.address)).filter((item) => !to.includes(item)),
  };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * 引用行里的时间，如「Wed, 16 Dec 2026 at 9:32 am」。按手机所在的时区写：收件人多半在同一个城市，
 * 写 UTC 会差十个小时，连日期都可能不对。星期和月份自己拼，不随手机语言变成中文。
 */
export function formatQuoteTime(dateUtc: string | null): string {
  const date = new Date(dateUtc ?? "");
  if (Number.isNaN(date.getTime())) return "";
  const hour = date.getHours();
  const time = `${hour % 12 || 12}:${String(date.getMinutes()).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`;
  return `${WEEKDAYS[date.getDay()]}, ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()} at ${time}`;
}

/** 引用原文：回复每行前加 "> "；转发保留原文并附上原信头部。signature 放在引用之前。 */
export function buildQuotedBody(
  detail: Pick<MailDetail, "from" | "to" | "dateUtc" | "subject" | "text">,
  mode: MailComposeMode,
  signature: string | null,
): string {
  const head = signature ? `\n\n${signature.trim()}` : "";
  if (mode === "new") return head;
  const when = formatQuoteTime(detail.dateUtc);
  if (mode === "forward") {
    const lines = [
      "---------- Forwarded message ----------",
      `From: ${formatMailAddress(detail.from)}`,
      `Date: ${when}`,
      `Subject: ${detail.subject}`,
      `To: ${detail.to.map(formatMailAddress).join(", ")}`,
      "",
      detail.text,
    ];
    return `${head}\n\n${lines.join("\n")}`;
  }
  const quoted = detail.text.split("\n").map((line) => `> ${line}`).join("\n");
  const sender = displayMailSender(detail.from, "");
  const line = [when && `On ${when}`, sender].filter(Boolean).join(", ");
  return `${head}\n\n${line} wrote:\n${quoted}`;
}

export function sumAttachmentBytes(attachments: readonly { sizeBytes: number }[]): number {
  return attachments.reduce((sum, item) => sum + item.sizeBytes, 0);
}

/** base64 字符串对应的原始字节数。 */
export function base64ByteLength(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 列表时间：今天显示时分，今年显示月日，更早显示年月日。now 可注入，便于测试。
 * 按本机时区显示（员工在哪个时区就按哪个时区看）。
 */
export function formatMailTime(dateUtc: string | null, now: Date = new Date()): string {
  if (!dateUtc) return "";
  const date = new Date(dateUtc);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  if (date.toDateString() === now.toDateString()) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.getFullYear() === now.getFullYear()) return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

type MailAccountName = Pick<MailAccount, "kind" | "storeCode" | "storeName" | "address">;

/**
 * 账号切换条上的名字：分店邮箱用分店名称（没有名称才退回代码）；个人邮箱只有一个时叫「我的邮箱」，
 * 有几个时用地址 @ 前面的部分区分，前面部分也一样就显示完整地址。
 */
export function describeMailAccount(account: MailAccountName, mineLabel: string, all: readonly MailAccountName[] = []): string {
  if (account.kind !== "personal") return account.storeName || account.storeCode || account.address;
  const others = all.filter((item) => item.kind === "personal" && item.address !== account.address);
  if (others.length === 0) return mineLabel;
  const nameOf = (address: string) => address.split("@")[0].toLowerCase();
  const clash = others.some((item) => nameOf(item.address) === nameOf(account.address));
  return clash ? account.address : account.address.split("@")[0];
}

/**
 * 切换条怎么摆：个人邮箱一直是按钮；分店邮箱只有一个时也是按钮，两个以上收进下拉（按名称排序，和 App 里其他选分店的列表一致）。
 */
export function splitMailAccounts<T extends MailAccountName>(accounts: readonly T[], language?: string): { buttons: T[]; menu: T[] } {
  const stores = accounts.filter((item) => item.kind !== "personal");
  if (stores.length < 2) return { buttons: [...accounts], menu: [] };
  return {
    buttons: accounts.filter((item) => item.kind === "personal"),
    menu: sortStoresByName(stores.map((item) => ({ item, storeCode: item.storeCode ?? "", storeName: item.storeName })), language).map((entry) => entry.item),
  };
}

/** 用户自己建的文件夹：Gmail 标签、公司邮箱（个人 / 分店）里建的文件夹。后台给的键以 folder: 开头。 */
export const isCustomMailFolder = (key: string): boolean => key.startsWith("folder:");

/** 文件夹标签：名称 + 未读数（收件箱以外的文件夹不显示未读数，免得「已发送」里出现奇怪的数字）。 */
export function describeMailFolder(folder: MailFolder): string {
  return folder.key === "inbox" && folder.unread > 0 ? `${folder.name} ${folder.unread}` : folder.name;
}

/** 按钮上放不下子文件夹的全名，只显示最后一级（Suppliers/Toys → Toys）；全名在下拉列表里看。 */
export function shortMailFolderName(name: string): string {
  const parts = name.split("/").filter((part) => part.trim());
  return parts.at(-1) ?? name;
}

/**
 * 系统文件夹做成页签；自建文件夹可能有几十个，收进「分类文件夹」下拉，按名称排（子文件夹带全名，如 Suppliers/Toys，排在一起）。
 */
export function splitMailFolders(folders: readonly MailFolder[], language?: string): { tabs: MailFolder[]; custom: MailFolder[] } {
  return {
    tabs: sortMailFolders(folders.filter((item) => !isCustomMailFolder(item.key))),
    custom: sortByName(folders.filter((item) => isCustomMailFolder(item.key)), (item) => ({ name: item.name }), language),
  };
}

/** 固定的文件夹顺序；服务器没有的文件夹（后端不返回）自然不出现。 */
const FOLDER_ORDER = ["inbox", "sent", "drafts", "archive", "junk", "trash"];
export function sortMailFolders(folders: readonly MailFolder[]): MailFolder[] {
  return [...folders].sort((a, b) => FOLDER_ORDER.indexOf(a.key) - FOLDER_ORDER.indexOf(b.key));
}

// ───────────────────────── 列表筛选 / 多选 ─────────────────────────

/** 筛选下拉里的顺序和图标；文案键是 filter.<值>。 */
export const MAIL_LIST_FILTERS: readonly { value: MailListFilter; icon: string }[] = [
  { value: "all", icon: "email-multiple-outline" },
  { value: "unread", icon: "email-mark-as-unread" },
  { value: "read", icon: "email-open-outline" },
  { value: "flagged", icon: "star-outline" },
  { value: "attachments", icon: "paperclip" },
];

/** 把编号切成每批最多 size 个。 */
export function chunkMailUids(uids: readonly string[], size: number): string[][] {
  const batches: string[][] = [];
  for (let start = 0; start < uids.length; start += size) batches.push(uids.slice(start, start + size));
  return batches;
}

/** 多选里点一封：选中的取消，没选中的加上。返回新的集合，不改原来的。 */
export function toggleMailSelection(selected: ReadonlySet<string>, uid: string): Set<string> {
  const next = new Set(selected);
  if (next.has(uid)) next.delete(uid);
  else next.add(uid);
  return next;
}

/**
 * 选中的信里有几封已读、几封未读：全是已读时「标为已读」没意义就置灰，反过来也一样。
 * 只数还在列表里的（刷新后有的信可能已经不在了）。
 */
export function summarizeMailSelection(items: readonly { uid: string; isRead: boolean }[], selected: ReadonlySet<string>): { count: number; read: number; unread: number } {
  let read = 0;
  let unread = 0;
  for (const item of items) {
    if (!selected.has(item.uid)) continue;
    if (item.isRead) read += 1;
    else unread += 1;
  }
  return { count: read + unread, read, unread };
}

/**
 * 标记成功后先在手机上的缓存里把这几封改掉，列表立刻变粗 / 变细，不用等重新读邮件服务器。
 * pages 是 react-query 无限列表缓存里的 pages；没有改动的页原样返回，减少重绘。
 */
export function applyMailReadState(pages: readonly MailPage[], uids: ReadonlySet<string>, read: boolean): MailPage[] {
  return pages.map((page) => {
    if (!page.items.some((item) => uids.has(item.uid) && item.isRead !== read)) return page;
    return { ...page, items: page.items.map((item) => (uids.has(item.uid) ? { ...item, isRead: read } : item)) };
  });
}

/** 写信页是否「动过」：动过就在离开前确认一次。 */
export function isMailDraftDirty(draft: { to: string; cc: string; subject: string; body: string; attachmentCount: number }, baselineBody: string): boolean {
  return Boolean(draft.to.trim() || draft.cc.trim() || draft.subject.trim() || draft.attachmentCount > 0 || draft.body !== baselineBody);
}
