// 设备管家的权限：按主后台 DeviceAgentAdminController 逐个接口对应，没有对应权限的按钮不显示。
//   列表 / 策略版本        DeviceRegistration.View
//   位置历史              DeviceRegistration.DeviceAgent.ViewLocation
//   立即定位 / 响铃 / 停止  DeviceRegistration.DeviceAgent.FindDevice
//   重置锁屏密码           DeviceRegistration.DeviceAgent.ResetLockPassword
//   锁机应答码             DeviceRegistration.Manage
export const DEVICE_AGENT_PERMISSIONS = {
  view: "DeviceRegistration.View",
  manage: "DeviceRegistration.Manage",
  viewLocation: "DeviceRegistration.DeviceAgent.ViewLocation",
  findDevice: "DeviceRegistration.DeviceAgent.FindDevice",
  resetLockPassword: "DeviceRegistration.DeviceAgent.ResetLockPassword",
} as const;

export interface DeviceAgentAccess {
  canView: boolean;
  canViewLocation: boolean;
  canFindDevice: boolean;
  canResetLockPassword: boolean;
  canCreateUnlockCode: boolean;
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
  return {
    canView,
    canViewLocation: canView && hasPermission(DEVICE_AGENT_PERMISSIONS.viewLocation),
    canFindDevice: canView && hasPermission(DEVICE_AGENT_PERMISSIONS.findDevice),
    canResetLockPassword: canView && hasPermission(DEVICE_AGENT_PERMISSIONS.resetLockPassword),
    canCreateUnlockCode: canView && hasPermission(DEVICE_AGENT_PERMISSIONS.manage),
  };
}
