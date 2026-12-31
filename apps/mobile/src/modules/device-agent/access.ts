// 设备管家的权限：按主后台 DeviceAgentAdminController 逐个接口对应，没有对应权限的按钮不显示。
//   列表 / 策略（看）       DeviceRegistration.View
//   策略（改）              DeviceRegistration.Manage
//   位置历史              DeviceRegistration.DeviceAgent.ViewLocation
//   立即定位 / 响铃 / 停止  DeviceRegistration.DeviceAgent.FindDevice
//   重置锁屏密码           DeviceRegistration.DeviceAgent.ResetLockPassword
//   锁机应答码             DeviceRegistration.Manage
//   生成开通码（开通新平板） DeviceRegistration.Manage（主后台 POST enrollment-tokens 只认这个码，与网页「生成开通码」相同）
//   单台平板锁机设置（改）   DeviceRegistration.Manage（与应答码同一个码：两者都能决定一台平板锁不锁；看随设备列表返回，View 即可）
//   拍照前检查 / 远程拍照   DeviceRegistration.DeviceAgent.TakePhoto
//   远程照片列表 / 取图     DeviceRegistration.DeviceAgent.ViewPhoto（保全 / 删除也是这个码，员工 App 第 1 期不做）
//   丢失模式               DeviceRegistration.DeviceAgent.LostMode（检查 / 标记 / 看案件 / 改留言 / 知道了 / 已找回；
//                          停止自动拍照也只要它；勾自动拍照、续期还要 TakePhoto；轨迹另要 ViewLocation）
//   丢失平板的解锁 PIN      DeviceRegistration.DeviceAgent.ViewLostPin（与 LostMode 分开授权，每次查看主后台都记录）
// 最近一条拍照指令的状态随设备列表返回（View），能看查找设备的人都能看到，不需要 ViewPhoto。
// 开着的丢失案件摘要同样随设备列表返回（View）：只有 ViewLostPin 的人靠它拿到案件号，也能看 PIN。
export const DEVICE_AGENT_PERMISSIONS = {
  view: "DeviceRegistration.View",
  manage: "DeviceRegistration.Manage",
  viewLocation: "DeviceRegistration.DeviceAgent.ViewLocation",
  findDevice: "DeviceRegistration.DeviceAgent.FindDevice",
  resetLockPassword: "DeviceRegistration.DeviceAgent.ResetLockPassword",
  takePhoto: "DeviceRegistration.DeviceAgent.TakePhoto",
  viewPhoto: "DeviceRegistration.DeviceAgent.ViewPhoto",
  lostMode: "DeviceRegistration.DeviceAgent.LostMode",
  viewLostPin: "DeviceRegistration.DeviceAgent.ViewLostPin",
} as const;

export interface DeviceAgentAccess {
  canView: boolean;
  canViewLocation: boolean;
  canFindDevice: boolean;
  canResetLockPassword: boolean;
  canCreateUnlockCode: boolean;
  /**
   * 能生成开通码（列表上的「开通新平板」入口与开通页）。主后台接口只要 Manage；这里仍要求能看列表，
   * 与其余管理动作同一口径（入口在列表页上）。
   */
  canCreateEnrollmentToken: boolean;
  /** 能改单台平板的锁机设置（跟随策略 / 强制锁机 / 强制不锁），判定同 canCreateUnlockCode。 */
  canSetKioskOverride: boolean;
  /** 能改策略（整份保存）；只有 View 时策略页只读。 */
  canEditPolicy: boolean;
  /** 能下「拍照」指令（含拍照前检查）。 */
  canTakePhoto: boolean;
  /** 能看远程照片列表和照片本身。 */
  canViewPhoto: boolean;
  /** 能标记丢失、看案件、改留言、点「知道了」「已找回」。 */
  canManageLost: boolean;
  /** 能看丢失平板的解锁 PIN。 */
  canViewLostPin: boolean;
}

/**
 * 页面与按钮的可见性。前提都是能看列表（View）：其余接口要先拿到设备编号才用得上。
 * 后端菜单判定会把「设备开通码」权限当成 View 的等价（只为设备管理页的可见性），但列表接口只认 View，
 * 所以这里按 View 本身判断：只有开通码权限的账号进来看到「没有权限」，而不是一个报错的空列表。
 * iOS 审核离线会话没有演示数据，一律不可用。
 */
export function resolveDeviceAgentAccess(
  isAuthenticated: boolean,
  hasPermission: (permission: string) => boolean,
  isReview: boolean,
): DeviceAgentAccess {
  const canView = isAuthenticated && !isReview && hasPermission(DEVICE_AGENT_PERMISSIONS.view);
  const canManage = canView && hasPermission(DEVICE_AGENT_PERMISSIONS.manage);
  return {
    canView,
    canViewLocation: canView && hasPermission(DEVICE_AGENT_PERMISSIONS.viewLocation),
    canFindDevice: canView && hasPermission(DEVICE_AGENT_PERMISSIONS.findDevice),
    canResetLockPassword: canView && hasPermission(DEVICE_AGENT_PERMISSIONS.resetLockPassword),
    canCreateUnlockCode: canManage,
    canCreateEnrollmentToken: canManage,
    canSetKioskOverride: canManage,
    canEditPolicy: canManage,
    canTakePhoto: canView && hasPermission(DEVICE_AGENT_PERMISSIONS.takePhoto),
    canViewPhoto: canView && hasPermission(DEVICE_AGENT_PERMISSIONS.viewPhoto),
    canManageLost: canView && hasPermission(DEVICE_AGENT_PERMISSIONS.lostMode),
    canViewLostPin: canView && hasPermission(DEVICE_AGENT_PERMISSIONS.viewLostPin),
  };
}
