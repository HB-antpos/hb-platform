// 邮件（员工 App）的数据形状。与后端 BlazorApp.Api/Features/Mail/MailModels.cs 的 DTO 一一对应。
export type MailAccountKind = "store" | "personal";
export type MailAccountStatus = "active" | "disabled" | "auth_failed";

export interface MailAccount {
  id: string;
  kind: MailAccountKind;
  storeCode: string | null;
  /** 分店邮箱的分店名称；个人邮箱，或旧版后台没返回时为 null。 */
  storeName: string | null;
  address: string;
  status: MailAccountStatus;
  lastFailureReason: string | null;
  pushEnabled: boolean;
  signature: string | null;
  /** 这个邮箱能不能用中英翻译。没开放时读信、写信页都没有翻译。 */
  canTranslate: boolean;
}

export interface MailFolder {
  /** 系统文件夹是 inbox / sent …；用户自建的文件夹是 folder: 开头的编码键，原样传回后台即可。 */
  key: string;
  name: string;
  total: number;
  unread: number;
}

export interface MailAddress {
  name: string | null;
  address: string;
}

export interface MailSummary {
  uid: string;
  folder: string;
  subject: string;
  from: MailAddress | null;
  dateUtc: string | null;
  preview: string;
  isRead: boolean;
  hasAttachments: boolean;
  /** 加了星标（Gmail 星标 / 公司邮箱的旗标）。旧版后台不返回，按 false。 */
  isFlagged: boolean;
}

/** 信件列表的筛选，在邮件服务器上搜，翻页和总数都跟着筛选走。 */
export type MailListFilter = "all" | "unread" | "read" | "flagged" | "attachments";

export interface MailPage {
  items: MailSummary[];
  total: number;
  hasMore: boolean;
}

export interface MailAttachment {
  index: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
}

export interface MailDetail {
  uid: string;
  folder: string;
  subject: string;
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  dateUtc: string | null;
  isRead: boolean;
  text: string;
  attachments: MailAttachment[];
  messageId: string | null;
}

export interface MailOutgoingAttachment {
  fileName: string;
  contentType: string;
  contentBase64: string;
}

export interface MailSendRequest {
  accountId: string;
  clientRequestId: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  inReplyToMessageId?: string | null;
  attachments: MailOutgoingAttachment[];
}

export type MailComposeMode = "new" | "reply" | "replyAll" | "forward";
