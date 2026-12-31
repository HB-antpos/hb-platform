// 点击推送后的去向：把推送 data.type 映射成路由目标。纯函数，不依赖 React Native。
//
// 规则：
// - face.unwelcome-hit（疑似命中）→ 「人脸比对」合并入口的「命中」页签 · 未读命中，与通知收件箱点同一条通知的去向一致
//   （推送只发给持 Notify 的人，Notify 隐含查看命中，所以一定有命中页签；万一没有，合并页退回「名单」页签，sub=review 让它落在「命中复核」）。
//   不能直接去「命中复核 · 待复核」：高相似度命中会在提示发出后被系统自动确认（FaceMatchMaintenance.AutoConfirmHitsAsync），
//   用户点开推送时待复核往往已是空的，刚推送的那条在「已确认」里；「未读命中」按通知是否已读列出，不论它此刻是什么复核状态都能看到；
// - face.unwelcome-expiring（名单条目将到期）→ 「名单」页签 · 名单条目；
// - 其它 face.* → 合并入口（不指定页签，由合并页按各页签权限退回第一个可见页签）；
// - device-agent.battery-daily（电池每日汇总）→ 设备管家列表，打开「电池异常」筛选：落点不依赖 data，与收件箱点同一条一致；
// - device-agent.battery-alert（电池告警）→ 该平板详情的「电池」页签：后端把电池两类列在推送豁免表
//   （ExpoPushOptions.DefaultNonSensitiveTypes）里，推送锁屏显示原文、data 带 deviceId / storeCode / alertType；
//   deviceId 先按 32 位十六进制校验，缺失或不合法（如仍按敏感处理、只带 notificationId 与 type 的旧后端）→ 通知收件箱，
//   在收件箱点同一条通知仍由 notifications/logic.ts 的 resolveNotificationTarget 读站内 data.deviceId 进「电池」页签；
// - 其它 device-agent.*（device-agent.photo-uploaded 远程拍照已传回照片、device-agent.lost-* 丢失模式三种）→ 通知收件箱：
//   仍命中后端推送敏感前缀，推送 data 只有 notificationId 与 type，没有 deviceId；用户在收件箱里点这条通知再进该平板详情
//   （都是「查找设备」页签）。拍照、丢失都属于监控类信息，即使将来推送 data 里多带了 deviceId 也不在这里跳；
// - pos-message.acknowledged（收银设备上有人确认了你发的收银屏消息）→ 这条消息的详情（每台设备的回执）：
//   不在后端推送敏感前缀里，推送 data 带 messageId；messageId 先按 guid 校验，缺失或不合法 → 通知收件箱；
// - chat.message（群聊）→ data 带 missedCallId 的是未接来电，去通话记录：电话还在就能从那里加入，结束了能回拨；
//   其余是群里的新消息，data 带合法 conversationId → 那个群；都没有 → 通知收件箱；
// - approval.avatar-submitted（有员工头像待审）→ 头像审核列表；approval.avatar-decided（我的头像审核结果）→ 个人信息页：
//   属于敏感前缀，data 里没有照片编号，但这两个落点都不需要；
// - seasonal-card.task（贺卡填报任务：新任务、催办、截止前提醒）→ 贺卡页；data 带合法 storeCode 就停在那家店，
//   管几家店的没有 storeCode，由页面停在第一家没填完的店；
// - 其它类型（其余 approval.* / store.* / container.* / system.* / 将来新增的）与缺字段 → 通知收件箱。
// 本函数看不到权限：目标页签没有权限时，合并页自己的 resolveFaceHubActiveTab 会兜底到第一个可见页签，
// 没有任何页签权限则显示既有的「无权限」提示；设备管家、收银屏消息页面没有查看权限时同样由页面自己显示「没有权限」，不会在这里做第二套权限判断。
import {
  buildDeviceAgentDetailHref,
  buildDeviceAgentListHref,
  DEVICE_AGENT_BATTERY_LIST_FILTER,
  DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT,
  DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY,
  normalizeDeviceAgentDeviceId,
} from "../device-agent/routes";
import { buildChatRoomHref, CHAT_ROUTES, normalizeConversationId } from "../chat/routes";
import type { FaceHubParams } from "../navigation/face-hub";
import { resolveAvatarNotificationHref } from "../employee-avatar/routes";
import { buildPosMessageDetailHref, normalizePosMessageId, POS_MESSAGE_NOTIFICATION_TYPE_ACKNOWLEDGED } from "../pos-messages/routes";
import { resolveSeasonalCardNotificationHref } from "../seasonal-cards/routes";

/** 后端 AppNotificationTypes.FaceUnwelcomeHit / FaceUnwelcomeExpiring。 */
export const PUSH_TYPE_FACE_UNWELCOME_HIT = "face.unwelcome-hit";
export const PUSH_TYPE_FACE_UNWELCOME_EXPIRING = "face.unwelcome-expiring";
/** 后端 AppNotificationTypes 里设备管家类通知的前缀（ExpoPushOptions.DefaultSensitiveTypePrefixes 之一）。 */
export const PUSH_TYPE_DEVICE_AGENT_PREFIX = "device-agent.";

/** 后端 AppNotificationTypes.ChatMessage：群聊新消息、未接来电都是这一类。 */
export const PUSH_TYPE_CHAT_MESSAGE = "chat.message";

export type PushTarget =
  | { kind: "face-hub"; params: FaceHubParams }
  /** 设备管家的页面路径（含搜索参数），由 device-agent/routes.ts 拼好。 */
  | { kind: "device-agent"; href: string }
  /** 收银屏消息的页面路径（含搜索参数），由 pos-messages/routes.ts 拼好。 */
  | { kind: "pos-messages"; href: string }
  /** 群聊的页面路径（含搜索参数），由 chat/routes.ts 拼好。 */
  | { kind: "chat"; href: string }
  /** 员工头像审核列表或个人信息页，由 employee-avatar/routes.ts 拼好。 */
  | { kind: "employee-avatar"; href: string }
  /** 贺卡页（可带分店），由 seasonal-cards/routes.ts 拼好。 */
  | { kind: "seasonal-cards"; href: string }
  | { kind: "notifications" };

const INBOX: PushTarget = { kind: "notifications" };

/**
 * 疑似命中推送的落点参数。本函数看不到权限，所以把两种落点一起带上，交给合并页按权限选：
 * 有命中页签 → tab/hitStatus 生效（命中 · 未读）；没有 → 退回第一个可见页签，若是名单页签则 sub=review 生效（命中复核）。
 * 与 notifications/logic.ts 的 resolveNotificationTarget 在各权限组合下的最终落点一致（有测试守着）。
 */
export const FACE_HIT_PUSH_PARAMS: FaceHubParams = Object.freeze({
  tab: "hits",
  hitStatus: "unread",
  sub: "review",
});

/** 从推送 data 里取 deviceId 并校验；data 不是对象、没有该字段或不是 32 位十六进制都返回 null。 */
function readPushDeviceId(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  return normalizeDeviceAgentDeviceId((data as Record<string, unknown>).deviceId);
}

/** 从推送 data 里取 messageId 并校验；data 不是对象、没有该字段或不是 guid 都返回 null。 */
function readPushMessageId(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  return normalizePosMessageId((data as Record<string, unknown>).messageId);
}

/** 未接来电去通话记录，新消息进那个群。没有群聊权限时由页面自己显示「没有权限」。 */
function resolveChatTarget(data: unknown): PushTarget {
  if (typeof data !== "object" || data === null) return INBOX;
  const { missedCallId, conversationId } = data as Record<string, unknown>;
  const asId = (value: unknown) => (typeof value === "string" ? normalizeConversationId(value) : null);
  if (asId(missedCallId)) return { kind: "chat", href: CHAT_ROUTES.calls };
  const id = asId(conversationId);
  return id ? { kind: "chat", href: buildChatRoomHref(id) } : INBOX;
}

/**
 * @param type 推送 data.type（敏感类型的推送 data 只有 notificationId 与 type 两个字段）
 * @param data 推送 data；电池告警读其中的 deviceId、收银屏消息确认读其中的 messageId（非敏感类型才会带上），其余类型只靠 type 决定去向
 */
export function resolvePushTarget(type: unknown, data?: unknown): PushTarget {
  if (typeof type !== "string") return INBOX;
  const normalized = type.trim();
  if (!normalized) return INBOX;
  // 电池每日汇总的落点不需要 data（不指向某台平板），直接进列表的「电池异常」筛选；没有设备管家权限时由页面自己显示「没有权限」。
  if (normalized === DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY) {
    return { kind: "device-agent", href: buildDeviceAgentListHref(DEVICE_AGENT_BATTERY_LIST_FILTER) };
  }
  // 电池告警：data 带合法 deviceId → 直达该平板的「电池」页签（权限同样由页面自己判断）；否则退回收件箱。
  if (normalized === DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT) {
    const deviceId = readPushDeviceId(data);
    return deviceId ? { kind: "device-agent", href: buildDeviceAgentDetailHref(deviceId, "battery") } : INBOX;
  }
  // 收银屏消息被确认：data 带合法 messageId → 直达这条消息的详情（权限由页面自己判断）；否则退回收件箱。
  if (normalized === POS_MESSAGE_NOTIFICATION_TYPE_ACKNOWLEDGED) {
    const messageId = readPushMessageId(data);
    return messageId ? { kind: "pos-messages", href: buildPosMessageDetailHref(messageId) } : INBOX;
  }
  if (normalized === PUSH_TYPE_CHAT_MESSAGE) return resolveChatTarget(data);
  const avatarHref = resolveAvatarNotificationHref(normalized, data);
  if (avatarHref) return { kind: "employee-avatar", href: avatarHref };
  const seasonalCardsHref = resolveSeasonalCardNotificationHref(normalized, data);
  if (seasonalCardsHref) return { kind: "seasonal-cards", href: seasonalCardsHref };
  if (normalized === PUSH_TYPE_FACE_UNWELCOME_HIT) return { kind: "face-hub", params: FACE_HIT_PUSH_PARAMS };
  if (normalized === PUSH_TYPE_FACE_UNWELCOME_EXPIRING) return { kind: "face-hub", params: { tab: "list", sub: "entries" } };
  if (normalized.startsWith("face.")) return { kind: "face-hub", params: {} };
  // 其它设备管家类（如远程拍照）：推送 data 里没有 deviceId，明确落到收件箱，由收件箱按站内通知的 data 再跳（见文件头规则）。
  if (normalized.startsWith(PUSH_TYPE_DEVICE_AGENT_PREFIX)) return INBOX;
  return INBOX;
}
