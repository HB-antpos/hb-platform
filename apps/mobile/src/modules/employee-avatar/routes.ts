// 头像相关的页面路径与通知类型。不依赖 React Native。
export const AVATAR_ROUTES = {
  capture: "/(shell)/employee-avatar",
  reviews: "/(shell)/employee-avatar-review",
  profile: "/(shell)/employee-profile",
} as const;

/** 后端 AppNotificationTypes.AvatarSubmitted / AvatarDecided。 */
export const NOTIFICATION_TYPE_AVATAR_SUBMITTED = "approval.avatar-submitted";
export const NOTIFICATION_TYPE_AVATAR_DECIDED = "approval.avatar-decided";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 编号来自通知或路由参数，先校验再拼路径。 */
export function normalizeSubmissionId(value: unknown): string | null {
  return typeof value === "string" && GUID.test(value.trim()) ? value.trim().toLowerCase() : null;
}

export const buildAvatarReviewHref = (id: string) => `${AVATAR_ROUTES.reviews}/${encodeURIComponent(id)}`;

/**
 * 点通知去哪：有照片待审 → 那张照片（编号缺失就去列表）；审核结果 → 自己的个人信息页。
 * 锁屏推送按敏感类型处理，data 里没有编号，所以从推送点进来是列表。其他类型返回 null。
 */
export function resolveAvatarNotificationHref(type: string, data?: unknown): string | null {
  if (type === NOTIFICATION_TYPE_AVATAR_DECIDED) return AVATAR_ROUTES.profile;
  if (type !== NOTIFICATION_TYPE_AVATAR_SUBMITTED) return null;
  const id = normalizeSubmissionId((data as Record<string, unknown> | null | undefined)?.submissionId);
  return id ? buildAvatarReviewHref(id) : AVATAR_ROUTES.reviews;
}
