// 邮件的权限：按主后台 MailController 对应。
//   分店邮箱    Mail.StoreUse      （店长只含主分店，范围由服务端定）
//   个人邮箱    Mail.PersonalUse   （只有本人能看自己的）
// 权限码写成字面量（与后端 Permissions.Mail.* 一致）：本文件要在 Node 下做纯逻辑测试，不引入带运行时依赖的模块。
export const MAIL_PERMISSIONS = {
  storeUse: "Mail.StoreUse",
  personalUse: "Mail.PersonalUse",
} as const;

export interface MailAccess {
  /** 能进邮件入口（分店邮箱或个人邮箱任一权限）。 */
  canView: boolean;
  canUseStore: boolean;
  /** 能接入 / 断开自己的个人工作邮箱。 */
  canUsePersonal: boolean;
}

/**
 * 已登录 && 非 iOS 审核离线会话 && 至少有一种邮件权限。
 * 审核模式没有离线演示数据，真实员工邮件不进审核壳。
 */
export function resolveMailAccess(
  isAuthenticated: boolean,
  hasPermission: (permission: string) => boolean,
  isReview: boolean,
): MailAccess {
  const allowed = isAuthenticated && !isReview;
  const canUseStore = allowed && hasPermission(MAIL_PERMISSIONS.storeUse);
  const canUsePersonal = allowed && hasPermission(MAIL_PERMISSIONS.personalUse);
  return { canView: canUseStore || canUsePersonal, canUseStore, canUsePersonal };
}
