// 设备管家（门店安卓平板的设备所有者 App）管理端类型，对应主后台 /api/device-agent/admin/*。
// 与网页端 apps/web/src/types/deviceAgent.ts 同形，只保留员工 App 第 1 期用到的部分（不含策略编辑、开通码）。
// 心跳里的内容全部来自平板上报，属不可信内容：枚举类字段只当文本，认识的才翻成人话。

/** 应答码能做的事：维护模式 15 分钟 / 1 小时 / 4 小时（锁不退，临时多放维护名单），或解除锁机（最长 24 小时，总部改动策略后的下一次同步提前恢复）。 */
export type DeviceAgentKioskUnlockAction = "maintenance15" | "maintenance60" | "maintenance240" | "suspend";

/** 管家上报的锁机状态（主后台按白名单认过的）。 */
export type DeviceAgentKioskState =
  | "OFF"
  | "LOCKED"
  | "GRACE"
  | "PENDING_HOME"
  | "MAINTENANCE"
  | "SUSPENDED"
  | "SELF_RELEASED"
  | "BLOCKED"
  | "FAILED";

/** 主后台判定锁机「需处理」的原因。 */
export type DeviceAgentKioskAttentionReason =
  | "STATE"
  | "PENDING_TOO_LONG"
  | "MAINTENANCE_EXPIRED"
  | "RUSTDESK_ACCESSIBILITY_OFF";

export interface DeviceAgentHeartbeatUpgradeWindow {
  startMinutes: number;
  endMinutes: number;
}

/** 心跳里每个受管应用的现状。 */
export interface DeviceAgentHeartbeatApp {
  packageName: string;
  installedVersionCode: number | null;
  targetVersionCode: number | null;
  /** 管家的安装结果枚举名（SUCCESS / IN_FLIGHT / DOWNLOAD_FAILED …）；没尝试过为 null。 */
  lastOutcome: string | null;
  lastDetail: string | null;
  failures: number;
  upgradeWindow: DeviceAgentHeartbeatUpgradeWindow | null;
  /** 新版本要装，但平板现在不在升级时间段里：按计划等待，不是失败。 */
  waitingForUpgradeWindow: boolean;
}

/** 平板上的收银 App 报给管家的收银机身份，只用来对号，不是授权依据。 */
export interface DeviceAgentHeartbeatCashier {
  storeCode: string;
  deviceCode: string;
}

/** 「远程重置锁屏密码」准备情况；旧版管家不上报。 */
export interface DeviceAgentHeartbeatLockReset {
  tokenRegistered: boolean;
  tokenActive: boolean;
}

/** 心跳里的锁机一节（只取详情要显示的几项）。 */
export interface DeviceAgentHeartbeatKiosk {
  state: string | null;
  maintenanceUntilMs: number | null;
  lastChangeAtMs: number | null;
  lastChangeReason: string | null;
  detail: string | null;
}

export interface DeviceAgentHeartbeatLastRing {
  startedAtMs: number | null;
  endedAtMs: number | null;
  /** TIMEOUT / LOCAL_STOP / REMOTE_STOP / ERROR；只当文本。 */
  endedBy: string | null;
}

/** 声音现状（只有「查找设备」开着时才报）。dnd 是勿扰档位原文：OFF / PRIORITY / ALARMS / NONE / UNKNOWN。 */
export interface DeviceAgentHeartbeatSound {
  dnd: string | null;
  ringing: boolean | null;
  lastRing: DeviceAgentHeartbeatLastRing | null;
}

/** 唤醒通道（长轮询）现状：CONNECTED / BACKOFF / OFF。 */
export interface DeviceAgentHeartbeatWakeChannel {
  state: string | null;
  lastOkAtMs: number | null;
}

export interface DeviceAgentHeartbeat {
  apps: DeviceAgentHeartbeatApp[];
  policyProblems: string[];
  cashier: DeviceAgentHeartbeatCashier | null;
  lockReset: DeviceAgentHeartbeatLockReset | null;
  kiosk: DeviceAgentHeartbeatKiosk | null;
  sound: DeviceAgentHeartbeatSound | null;
  wakeChannel: DeviceAgentHeartbeatWakeChannel | null;
}

export type DeviceAgentCommandStatus = "Pending" | "Done" | "Failed" | "Unsupported" | "Unknown" | "Expired" | "Cancelled";

/** 「查找设备」的三种指令。 */
export type DeviceAgentFindCommandType = "locate" | "ring" | "stop_ring";

/** 总部给一台平板下的一条指令（重置锁屏密码、立即定位、响铃、停止响铃）。 */
export interface DeviceAgentCommand {
  commandId: number;
  /** 指令类型原文；只当文本，认识的才翻成人话。 */
  type: string | null;
  status: DeviceAgentCommandStatus;
  requestedBy: string | null;
  requestedAtUtc: string | null;
  expiresAtUtc: string | null;
  deliveredAtUtc: string | null;
  finishedAtUtc: string | null;
  /** 没做成时的原因码（平板上报或主后台判定），只当文本展示。 */
  resultDetail: string | null;
}

export interface DeviceAgentDevice {
  deviceId: string;
  storeCode: string;
  serialNumber: string | null;
  manufacturer: string | null;
  model: string | null;
  androidRelease: string | null;
  securityPatch: string | null;
  agentVersionCode: number | null;
  agentVersionName: string | null;
  isDeviceOwner: boolean | null;
  appliedPolicyVersion: number | null;
  enrolledAtUtc: string | null;
  lastHeartbeatAtUtc: string | null;
  lastHeartbeat: DeviceAgentHeartbeat | null;
  revokedAtUtc: string | null;
  revokedBy: string | null;
  /** 主后台按最近一次上报判断：现在下达重置指令平板能不能执行。 */
  canResetLockPassword: boolean;
  latestLockResetCommand: DeviceAgentCommand | null;
  kioskState: DeviceAgentKioskState | null;
  kioskNeedsAttention: boolean;
  kioskAttentionReason: DeviceAgentKioskAttentionReason | null;
  /** 当前策略的「查找设备」覆盖这台平板。 */
  findDeviceInScope: boolean;
  /** 最近一次心跳里带着位置一节：管家支持并已开始上报。 */
  findDeviceReporting: boolean;
  /** 主后台判断：现在能不能下「立即定位 / 响铃 / 停止响铃」。 */
  canFindDevice: boolean;
  latestFindCommand: DeviceAgentCommand | null;
}

/** 一条位置记录。坐标属于敏感信息，只走要 ViewLocation 权限的接口；除 clientIp 外都来自平板。 */
export interface DeviceAgentLocation {
  id: number;
  /** periodic（定时上报）/ locate（总部「立即定位」）。 */
  reason: string | null;
  capturedAtUtc: string | null;
  receivedAtUtc: string | null;
  /** 经纬度要么都有、要么都是 null。 */
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  provider: string | null;
  isStale: boolean;
  wifiSsid: string | null;
  clientIp: string | null;
  batteryPercent: number | null;
  charging: boolean | null;
  /** PERMISSION_DENIED / LOCATION_OFF / NO_FIX；取到位置为 null。 */
  errorCode: string | null;
}

export interface DeviceAgentLocationHistory {
  deviceId: string;
  lastHeartbeatAtUtc: string | null;
  /** 新的在前，最多 2000 条。 */
  items: DeviceAgentLocation[];
}
