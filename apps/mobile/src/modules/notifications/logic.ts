// 通知收件箱的纯逻辑：类型 → 跳转判定、已读状态写回缓存、时间展示、分页合并。不依赖 React Native，可在 Node 下测试。
import type { InfiniteData } from "@tanstack/react-query";
import {
  DEVICE_AGENT_BATTERY_LIST_FILTER,
  DEVICE_AGENT_LOST_NOTIFICATION_TYPES,
  DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT,
  DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY,
  normalizeDeviceAgentDeviceId,
  type DeviceAgentDetailTab,
  type DeviceAgentListHrefFilter,
} from "../device-agent/routes";
import { resolveAvatarNotificationHref } from "../employee-avatar/routes";
import type { FaceHubParams } from "../navigation/face-hub";
import { normalizePosMessageId, POS_MESSAGE_NOTIFICATION_TYPE_ACKNOWLEDGED } from "../pos-messages/routes";
import { resolveSeasonalCardNotificationHref } from "../seasonal-cards/routes";
import type { NotificationItem, NotificationPage } from "./types";

export const NOTIFICATION_PAGE_SIZE = 20;
/** 后端 AppNotificationTypes.FaceUnwelcomeHit：不受欢迎人员名单疑似命中（发给所属分店持 FaceMatch.Unwelcome.Notify 的人）。 */
export const NOTIFICATION_TYPE_FACE_UNWELCOME_HIT = "face.unwelcome-hit";
/**
 * 后端 AppNotificationTypes.DeviceAgentPhotoUploaded：设备管家远程拍照的第一张照片已传回，只发给下指令的人。
 * 站内通知的 data 是 { deviceId, commandId }；系统推送因 device-agent. 是敏感前缀，data 里没有 deviceId。
 */
export const NOTIFICATION_TYPE_DEVICE_AGENT_PHOTO_UPLOADED = "device-agent.photo-uploaded";
/** 后端 AppNotificationPriorities.High：需要立即注意。 */
export const NOTIFICATION_PRIORITY_HIGH = 1;

export function isUnread(item: Pick<NotificationItem, "readAtUtc">): boolean {
  return item.readAtUtc === null;
}

export function isHighPriority(item: Pick<NotificationItem, "priority">): boolean {
  return item.priority >= NOTIFICATION_PRIORITY_HIGH;
}

/** 设备管家平板详情的路由参数：哪台平板、停在哪个页签。 */
export interface DeviceAgentDetailTarget {
  deviceId: string;
  tab: DeviceAgentDetailTab;
}

/** 设备管家列表的路由参数：filter 为 battery 时打开「电池异常」筛选。 */
export interface DeviceAgentListTarget {
  filter?: DeviceAgentListHrefFilter;
}

/**
 * 点开通知后的去向（routeName 区分目的页）：
 * - face-hub：「人脸比对」合并页，页签与筛选由 tab / sub / hitStatus 指定；
 * - device-agent-detail：设备管家的平板详情，deviceId 已校验过格式，tab 指定页签；
 * - device-agent-list：设备管家列表，filter 指定筛选；
 * - pos-message-detail：收银屏消息的详情（每台设备的回执），messageId 已校验过格式；
 * - pos-messages-list：收银屏消息记录；
 * - employee-avatar：头像审核或个人信息页，路径由 employee-avatar/routes.ts 拼好；
 * - seasonal-cards：贺卡页（可带分店），路径由 seasonal-cards/routes.ts 拼好。
 */
export type NotificationTarget =
  | { kind: "route"; routeName: "face-hub"; params: FaceHubParams }
  | { kind: "route"; routeName: "device-agent-detail"; params: DeviceAgentDetailTarget }
  | { kind: "route"; routeName: "device-agent-list"; params: DeviceAgentListTarget }
  | { kind: "route"; routeName: "pos-message-detail"; params: { messageId: string } }
  | { kind: "route"; routeName: "pos-messages-list"; params: Record<string, never> }
  | { kind: "route"; routeName: "employee-avatar"; params: { href: string } }
  | { kind: "route"; routeName: "seasonal-cards"; params: { href: string } }
  | { kind: "none" };

/**
 * 打开目的页所需的权限：
 * - 人脸合并页：命中页签（Images.View / Hits.View / Review / Notify 任一）与名单页签（名单 Manage / Approve / Review 任一）；
 * - 设备管家：能进设备管家（device-agent/access.ts 的 canView：已登录、非 iOS 审核离线会话、持 DeviceRegistration.View）；
 * - 收银屏消息：能进收银屏消息（pos-messages/access.ts 的 canView：已登录、非 iOS 审核离线会话、持 PosMessages.View）。不传按不能进处理。
 */
export interface NotificationTargetAccess {
  canViewHits: boolean;
  canViewList: boolean;
  canOpenDeviceAgent: boolean;
  canOpenPosMessages?: boolean;
}

/**
 * 点击后的去向：
 * 疑似命中通知进「人脸比对」合并页——
 * - 能看命中流：「命中」页签并只看未读（命中通知只发给持 Notify 的人，Notify 隐含查看命中；数字也是这类通知的未读数）；
 * - 否则有名单页签权限：「名单」页签的「命中复核」（兜底，正常不会走到）；
 * - 两者都没有（权限被收回）就不跳转，只标已读。
 * 远程拍照已传回照片：进这台平板详情的「查找设备」页签（远程照片在这一页）——
 * - 当前账号进不了设备管家（权限被收回 / 换了账号），或 data.deviceId 缺失、不是合法设备编号：不跳转，只标已读；
 * - 能进设备管家但没有看照片权限时照样跳转：查找设备页签自己按权限隐藏照片区，这里不做第二套判断。
 * 丢失模式三种通知（平板已锁 / 重新联网 / 自动拍的照片已传回）：规则与远程拍照完全相同，也进「查找设备」页签（丢失案件在这一页最上面）。
 * 电池告警：能进设备管家时，data.deviceId 合法 → 这台平板详情的「电池」页签；缺失或不合法 → 设备管家列表
 * （电池告警发给持「接收电池提醒」权限的人，一般知道去列表找）。进不了设备管家只标已读。
 * 电池每日汇总：能进设备管家就去列表并打开「电池异常」筛选（不看 data）；进不了只标已读。
 * 收银屏消息被确认（发给发送人）：能进收银屏消息时，data.messageId 合法 → 这条消息的详情；缺失或不合法 → 消息记录。进不了只标已读。
 * 员工头像：有照片待审 → 那张照片；审核结果 → 自己的个人信息页。
 * 贺卡填报任务（新任务、催办、截止前提醒）：进贺卡页，data 带分店就停在那家店；没有权限时由页面自己显示。
 * 其他类型（含将来新增的）一律是未知类型，只标已读、不跳转。
 */
export function resolveNotificationTarget(
  item: Pick<NotificationItem, "type"> & Partial<Pick<NotificationItem, "data">>,
  access: NotificationTargetAccess,
): NotificationTarget {
  if (item.type === NOTIFICATION_TYPE_FACE_UNWELCOME_HIT) {
    if (access.canViewHits) {
      return { kind: "route", routeName: "face-hub", params: { tab: "hits", hitStatus: "unread" } };
    }
    if (access.canViewList) {
      return { kind: "route", routeName: "face-hub", params: { tab: "list", sub: "review" } };
    }
    return { kind: "none" };
  }
  if (item.type === NOTIFICATION_TYPE_DEVICE_AGENT_PHOTO_UPLOADED || DEVICE_AGENT_LOST_NOTIFICATION_TYPES.includes(item.type)) {
    if (!access.canOpenDeviceAgent) return { kind: "none" };
    // data 来自服务端但仍按不可信输入处理：先校验设备编号格式，不合法就不拼进路由。
    const deviceId = normalizeDeviceAgentDeviceId(item.data?.deviceId);
    if (!deviceId) return { kind: "none" };
    return { kind: "route", routeName: "device-agent-detail", params: { deviceId, tab: "find" } };
  }
  if (item.type === DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT) {
    if (!access.canOpenDeviceAgent) return { kind: "none" };
    const deviceId = normalizeDeviceAgentDeviceId(item.data?.deviceId);
    return deviceId
      ? { kind: "route", routeName: "device-agent-detail", params: { deviceId, tab: "battery" } }
      : { kind: "route", routeName: "device-agent-list", params: {} };
  }
  if (item.type === DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY) {
    if (!access.canOpenDeviceAgent) return { kind: "none" };
    return { kind: "route", routeName: "device-agent-list", params: { filter: DEVICE_AGENT_BATTERY_LIST_FILTER } };
  }
  if (item.type === POS_MESSAGE_NOTIFICATION_TYPE_ACKNOWLEDGED) {
    if (!access.canOpenPosMessages) return { kind: "none" };
    // data 来自服务端但仍按不可信输入处理：先校验消息编号格式，不合法就不拼进路由。
    const messageId = normalizePosMessageId(item.data?.messageId);
    return messageId
      ? { kind: "route", routeName: "pos-message-detail", params: { messageId } }
      : { kind: "route", routeName: "pos-messages-list", params: {} };
  }
  // 头像：有照片待审进那张照片，审核结果进自己的个人信息页；没有审核权限时由页面自己显示。
  const avatarHref = resolveAvatarNotificationHref(item.type, item.data);
  if (avatarHref) return { kind: "route", routeName: "employee-avatar", params: { href: avatarHref } };
  const seasonalCardsHref = resolveSeasonalCardNotificationHref(item.type, item.data);
  return seasonalCardsHref
    ? { kind: "route", routeName: "seasonal-cards", params: { href: seasonalCardsHref } }
    : { kind: "none" };
}

// ───────────── 已读状态写回缓存 ─────────────

/** 收件箱列表的 react-query 缓存形状：页参数是游标（第一页为 null）。 */
export type NotificationInfiniteData = InfiniteData<NotificationPage, string | null>;

/** 把指定通知标成已读并刷新各页的未读总数（以服务端返回为准）；已读的保留原已读时间。 */
export function applyMarkRead(
  data: NotificationInfiniteData | undefined,
  ids: readonly string[],
  unreadCount: number,
  nowIso: string,
): NotificationInfiniteData | undefined {
  if (!data) return data;
  const target = new Set(ids);
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      unreadCount,
      items: page.items.map((item) => (target.has(item.id) && item.readAtUtc === null ? { ...item, readAtUtc: nowIso } : item)),
    })),
  };
}

/** 全部已读：已加载的各页全部标成已读，未读总数取服务端返回。 */
export function applyMarkAllRead(
  data: NotificationInfiniteData | undefined,
  unreadCount: number,
  nowIso: string,
): NotificationInfiniteData | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      unreadCount,
      items: page.items.map((item) => (item.readAtUtc === null ? { ...item, readAtUtc: nowIso } : item)),
    })),
  };
}

/** 合并分页结果并按通知编号去重（翻页期间有新通知写入时，游标分页本身不会重复，这里只是第二道防线）。 */
export function mergeNotificationPages(pages: readonly Pick<NotificationPage, "items">[]): NotificationItem[] {
  const seen = new Set<string>();
  const merged: NotificationItem[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

/** 当前未读数：以最新一页的服务端未读总数为准；还没加载时为 0。 */
export function currentUnreadCount(pages: readonly Pick<NotificationPage, "unreadCount">[] | undefined): number {
  return pages && pages.length > 0 ? pages[0].unreadCount : 0;
}

// ───────────── 时间展示（手机本地时区） ─────────────

export type NotificationTime = { kind: "time"; text: string } | { kind: "yesterday" } | { kind: "date"; text: string };

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 当天显示 HH:mm、昨天显示「昨天」、更早显示 MM-dd（跨年带年份）；无效时间返回 null。 */
export function describeNotificationTime(utcIso: string, now: Date): NotificationTime | null {
  const date = new Date(utcIso);
  if (!utcIso || Number.isNaN(date.getTime())) return null;
  const dayStart = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const dayDiff = Math.round((dayStart(now) - dayStart(date)) / 86_400_000);
  if (dayDiff === 0) return { kind: "time", text: `${pad2(date.getHours())}:${pad2(date.getMinutes())}` };
  if (dayDiff === 1) return { kind: "yesterday" };
  const monthDay = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  return { kind: "date", text: date.getFullYear() === now.getFullYear() ? monthDay : `${date.getFullYear()}-${monthDay}` };
}
