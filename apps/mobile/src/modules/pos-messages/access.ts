// 收银屏消息的权限：按主后台 PosMessagesController 逐个接口对应。
//   分店 / 设备 / 列表 / 详情            PosMessages.View
//   申请图片上传地址 / 发送 / 撤回        PosMessages.Send
// 权限码写成字面量（与后端 Permissions.PosMessages.* 一致，shared/utils/access.ts 的 PERMISSIONS 里也登记了一份）：
// 本文件要在 Node 下做纯逻辑测试，不引入带运行时依赖的模块。
export const POS_MESSAGES_PERMISSIONS = {
  view: "PosMessages.View",
  send: "PosMessages.Send",
} as const;

export interface PosMessagesAccess {
  /** 能进入口、看消息记录和每台设备的回执。 */
  canView: boolean;
  /** 能发新消息、撤回、再发一次（前提是能看）。 */
  canSend: boolean;
}

/**
 * 页面与按钮的可见性：已登录 && 非 iOS 审核离线会话 && 有 PosMessages.View；发送 / 撤回另看 PosMessages.Send。
 * 审核模式没有离线演示数据，真实门店收银屏的消息不进审核壳。
 * 只有 Send 没有 View 的账号进来看到「没有权限」：发完消息要回到详情看回执，那些接口都只认 View。
 */
export function resolvePosMessagesAccess(
  isAuthenticated: boolean,
  hasPermission: (permission: string) => boolean,
  isReview: boolean,
): PosMessagesAccess {
  const canView = isAuthenticated && !isReview && hasPermission(POS_MESSAGES_PERMISSIONS.view);
  return {
    canView,
    canSend: canView && hasPermission(POS_MESSAGES_PERMISSIONS.send),
  };
}
