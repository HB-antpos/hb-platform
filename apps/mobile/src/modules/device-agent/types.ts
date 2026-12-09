// 设备管家（门店安卓平板的设备所有者 App）管理端类型，对应主后台 /api/device-agent/admin/*。
// 与网页端 apps/web/src/types/deviceAgent.ts 同形，只保留员工 App 用到的部分（不含策略编辑、开通码、电池曲线）。
// 心跳里的内容全部来自平板上报，属不可信内容：枚举类字段只当文本，认识的才翻成人话。

import type { DeviceAgentLostNotice } from "./lost-notice";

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

/** 单台平板的锁机设置：跟随策略（默认）/ 强制锁机 / 强制不锁。只在策略的锁机总开关打开时起作用。 */
export type DeviceAgentKioskOverrideMode = "follow" | "lock" | "unlock";

/**
 * 「总部要求这台平板锁不锁」的来源：
 * policyOff = 策略的锁机总开关关着（一律不锁，本机设置不起作用）；store = 跟随策略、按门店范围；device = 本机强制锁机 / 强制不锁。
 */
export type DeviceAgentKioskEffectiveSource = "policyOff" | "store" | "device";

/** 改本机锁机设置的请求体（PUT devices/{id}/kiosk-override，Manage）。备注去首尾空格，没填为 null，最多 200 字。 */
export interface DeviceAgentKioskOverrideRequest {
  mode: DeviceAgentKioskOverrideMode;
  note: string | null;
}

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

/** 媒体音量现状（收银提示音走媒体音量），与网页端同形。volume 是当前出声那一路的档位；outputs 读不到为 null。 */
export interface DeviceAgentHeartbeatMedia {
  volume: number | null;
  maxVolume: number | null;
  muted: boolean | null;
  masterMuted: boolean | null;
  /** SPEAKER / HDMI / BLUETOOTH / WIRED / USB / OTHER；只当文本。 */
  outputs: string[] | null;
}

/** 声音现状（只有「查找设备」开着时才报）。dnd 是勿扰档位原文：OFF / PRIORITY / ALARMS / NONE / UNKNOWN。旧版管家没有 media。 */
export interface DeviceAgentHeartbeatSound {
  dnd: string | null;
  ringing: boolean | null;
  lastRing: DeviceAgentHeartbeatLastRing | null;
  media: DeviceAgentHeartbeatMedia | null;
}

/** 唤醒通道（长轮询）现状：CONNECTED / BACKOFF / OFF。 */
export interface DeviceAgentHeartbeatWakeChannel {
  state: string | null;
  lastOkAtMs: number | null;
}

/**
 * 心跳里电池一节的当前状态（battery.current），与网页端 DeviceAgentBatteryCurrent 同形。全部来自平板，读不到的一律为 null。
 * 取值都是安卓常量原值：认识的才翻成人话，认不出的按原数字显示，不当文案键用。
 */
export interface DeviceAgentBatteryCurrent {
  /** 采这一条的时间（平板时钟 epoch 毫秒）。 */
  atMs: number | null;
  /** 电量 0–100；越界当没有。 */
  level: number | null;
  /** 1 未知、2 充电中、3 放电、4 未在充电、5 已充满。 */
  status: number | null;
  /** 位掩码：0 没插电、1 交流、2 USB、4 无线、8 底座。 */
  plugged: number | null;
  /** 1 未知、2 良好、3 过热、4 损坏、5 过压、6 未知故障、7 过冷。 */
  health: number | null;
  /** 0.1 ℃ 的整数。 */
  temperatureDeciC: number | null;
  voltageMv: number | null;
  technology: string | null;
  present: boolean | null;
  cycleCount: number | null;
  /** 1 正常、2 过冷停充、3 过热停充、4 长寿命限充、5 自适应（安卓 14+）。 */
  chargingState: number | null;
  /** −1 不支持、0 未知、1 危急、2 低、3 正常、4 高、5 满（安卓 16+）。 */
  capacityLevel: number | null;
  chargeCounterUah: number | null;
  currentNowUa: number | null;
  /** PowerManager 温控级别 0–6。 */
  thermalStatus: number | null;
  /** 机身温度，℃ 的小数。 */
  skinTemperatureC: number | null;
  stateOfHealthPercent: number | null;
}

/** 能力类字段读不到的原因（管家在 battery.unavailable 里写）。 */
export type DeviceAgentBatteryUnavailableReason = "UNSUPPORTED_SDK" | "NOT_REPORTED" | "PERMISSION_DENIED" | "ERROR";

/** 只有这几个「能力类」字段会在 unavailable 里写原因。 */
export type DeviceAgentBatteryCapabilityField =
  | "cycleCount"
  | "chargingState"
  | "capacityLevel"
  | "chargeCounterUah"
  | "currentNowUa"
  | "skinTemperatureC"
  | "stateOfHealthPercent";

/** 心跳原文里的电池一节（主后台入库时已删掉 samples）。旧版管家不上报，此时整节为 null。 */
export interface DeviceAgentHeartbeatBattery {
  /** 读不懂时为 null。 */
  current: DeviceAgentBatteryCurrent | null;
  /** 读到了的字段不在这里；只认四种原因，别的值当没写。 */
  unavailable: Partial<Record<DeviceAgentBatteryCapabilityField, DeviceAgentBatteryUnavailableReason>>;
}

export interface DeviceAgentHeartbeat {
  apps: DeviceAgentHeartbeatApp[];
  policyProblems: string[];
  cashier: DeviceAgentHeartbeatCashier | null;
  lockReset: DeviceAgentHeartbeatLockReset | null;
  kiosk: DeviceAgentHeartbeatKiosk | null;
  sound: DeviceAgentHeartbeatSound | null;
  wakeChannel: DeviceAgentHeartbeatWakeChannel | null;
  /** 旧版管家不上报电池一节时为 null。 */
  battery: DeviceAgentHeartbeatBattery | null;
}

/** 主后台判定的电池告警类型（阈值在主后台策略里）。 */
export type DeviceAgentBatteryAlertType =
  | "CHRONIC_HEAT"
  | "OVERHEAT"
  | "PLUGGED_DRAIN"
  | "NOT_CHARGING"
  | "BATTERY_HEALTH"
  | "HIGH_CYCLE_COUNT"
  | "LOW_BATTERY";

/** 1 关注（橙色）、2 告警（红色）。 */
export type DeviceAgentBatteryAlertSeverity = 1 | 2;

export interface DeviceAgentBatteryAlert {
  id: number;
  /** 告警类型原文：认识的翻成人话，认不出的（新版主后台加了类型）按原文显示。 */
  alertType: string;
  severity: DeviceAgentBatteryAlertSeverity;
  openedAtUtc: string | null;
  lastSeenAtUtc: string | null;
  /** 未结案为 null。 */
  closedAtUtc: string | null;
  /** 主后台写好的中文证据说明，原样显示。 */
  detail: string | null;
}

/**
 * 估算的电池健康度（第 2 期）：来自某一天的每日汇总，只显示、不告警。
 * 估算 = 充电计数 ÷ 电量%（电量 ≥ 90% 且插着电时）；有的电量计只是按设计容量倒推，估出来永远约等于 100%，仅供参考。
 */
export interface DeviceAgentBatteryHealth {
  estimatedCapacityMah: number;
  /** 机型标称容量；主后台对照表里没有这个机型为 null。 */
  nominalCapacityMah: number | null;
  /** round(估算 ÷ 标称 × 100)；没有标称为 null。 */
  healthPercent: number | null;
  /** 来自哪一天的每日汇总（悉尼日期 yyyy-MM-dd）；读不懂为 null。 */
  statDate: string | null;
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
  /** 本机锁机设置。旧版主后台不返回，按跟随策略。 */
  kioskOverride: DeviceAgentKioskOverrideMode;
  /** 最近一次设置时写的备注；没写为 null。 */
  kioskOverrideNote: string | null;
  kioskOverrideChangedAtUtc: string | null;
  kioskOverrideChangedBy: string | null;
  /** 按当前策略 + 本机设置，总部要求这台平板锁机吗。平板实际锁没锁仍看 kioskState。 */
  kioskEffectiveLocked: boolean;
  /** 上一项的来源。 */
  kioskEffectiveSource: DeviceAgentKioskEffectiveSource;
  /** 当前策略的「查找设备」覆盖这台平板。 */
  findDeviceInScope: boolean;
  /** 最近一次心跳里带着位置一节：管家支持并已开始上报。 */
  findDeviceReporting: boolean;
  /** 主后台判断：现在能不能下「立即定位 / 响铃 / 停止响铃」。 */
  canFindDevice: boolean;
  latestFindCommand: DeviceAgentCommand | null;
  /** 策略的「查找设备」与「远程拍照」都覆盖这台平板的门店。旧版主后台不返回，按 false。 */
  photoInScope: boolean;
  /** 最近一次心跳带了相机一节（管家支持拍照并已同步到新策略）。 */
  photoReporting: boolean;
  /** 主后台判断：现在能不能下「拍照」。 */
  canTakePhoto: boolean;
  /** 不能拍的原因码（REVOKED / NOT_IN_SCOPE / …，见 DEVICE_AGENT_PHOTO_UNAVAILABLE_REASONS）；能拍为 null。只当文本，认识的才翻成人话。 */
  photoUnavailableReason: string | null;
  /** 最近一条「拍照」指令（type = photo）；不在 latestFindCommand 里。 */
  latestPhotoCommand: DeviceAgentCommand | null;
  /** 最近那条拍照指令已经传上来几张（0–2）。 */
  latestPhotoUploadedCount: number;
  /** 最近一次心跳带着电池一节：管家版本支持电池监控。 */
  batteryReporting: boolean;
  /** 未结的电池告警（主后台按级别降序给）。 */
  batteryAlerts: DeviceAgentBatteryAlert[];
  /** 估算健康度；没有估算结果为 null。 */
  batteryHealth: DeviceAgentBatteryHealth | null;
  /** 开着的丢失案件（丢失中 / 等平板确认解除）；没有、或旧版主后台不返回时为 null。 */
  lostCase: DeviceAgentLostCaseSummary | null;
  /** 主后台判断：现在能不能标记丢失。旧版主后台不返回，按 false。 */
  canMarkLost: boolean;
  /** 不能标记的原因码（见 lost-logic.ts 的 DEVICE_AGENT_LOST_UNAVAILABLE_REASONS）；能标记为 null。只当文本，认识的才翻成人话。 */
  lostUnavailableReason: string | null;
  /** 这台平板当前注册的收银端；旧版主后台不返回时为 null。 */
  cashierRegister: DeviceAgentCashierRegister | null;
}

/**
 * 收银端这一项的状态（主后台判定，取值与 DeviceAgentCashierRegisterStates、网页端一致）。
 * 前九种有 ID：正常、登记在别的店、停用、锁定、待确认、登记表里没有、被更新的管家记录取代、登记状态查不到、管家记录已吊销（可能没有 ID）。
 * 后四种没有 ID：管家没上报过、没装收银 App、收银 App 太旧、没注册或没人登录过。
 */
export type DeviceAgentCashierRegisterState =
  | "OK"
  | "STORE_MISMATCH"
  | "DISABLED"
  | "LOCKED"
  | "PENDING"
  | "NOT_REGISTERED"
  | "SUPERSEDED"
  | "UNKNOWN"
  | "REVOKED"
  | "NO_HEARTBEAT"
  | "APP_MISSING"
  | "APP_TOO_OLD"
  | "NOT_REPORTED";

export interface DeviceAgentCashierRegister {
  /** 收银端 ID（如 POS_1042_0713）；平板没报过为 null。 */
  deviceCode: string | null;
  state: DeviceAgentCashierRegisterState;
  /** 主后台判断：登记有问题、要人处理。 */
  needsAttention: boolean;
  /** 收银端登记在哪家店。 */
  storeCode: string | null;
  online: boolean;
  /** 收银端最近一次连上收银后台的时间。 */
  lastSeenAtUtc: string | null;
  /** 收银 App 最近一次把 ID 报给管家的时间（平板时钟）。 */
  reportedAtUtc: string | null;
  installedAppVersionCode: number | null;
  /** 收银 App 从哪个版本起才会报 ID。 */
  minimumAppVersionCode: number | null;
}

/** 一条位置记录。坐标属于敏感信息，只走要 ViewLocation 权限的接口；除 clientIp 外都来自平板。 */
export interface DeviceAgentLocation {
  id: number;
  /** periodic（定时上报）/ locate（总部「立即定位」）/ lost（丢失模式的高频定位）。 */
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

// ───────────────────────── 远程拍照（查找设备 · 第 1 期） ─────────────────────────

/** 下拍照指令时必须选的理由。 */
export type DeviceAgentPhotoReasonCode = "NOT_FOUND_IN_STORE" | "SUSPECTED_STOLEN" | "OTHER";

/** 主后台按位置记录判断平板现在在不在门店：只给结论，不给坐标 / Wi-Fi 名。 */
export type DeviceAgentPhotoNetwork = "STORE" | "AWAY" | "UNKNOWN";

/** 拍照前检查（GET devices/{id}/photo-precheck，TakePhoto）。 */
export interface DeviceAgentPhotoPrecheck {
  canTakePhoto: boolean;
  /** 同设备行的 photoUnavailableReason；能拍为 null。 */
  unavailableReason: string | null;
  /** 每台每 24 小时最多几次（现为 3）。 */
  quotaLimit: number;
  /** 24 小时内还剩几次（按下达时间滚动，失败的也算），最小 0。 */
  quotaRemaining: number;
  /** 计入的最早一条 + 24 小时：到这个时间多出一次；一条都没计入为 null。 */
  quotaNextSlotAtUtc: string | null;
  /** 已经有一条拍照指令在等平板执行。 */
  commandPending: boolean;
  network: DeviceAgentPhotoNetwork;
  networkObservedAtUtc: string | null;
}

/** 下拍照指令的请求体（POST devices/{id}/photo，TakePhoto）。 */
export interface DeviceAgentPhotoRequest {
  reasonCode: DeviceAgentPhotoReasonCode;
  /** 去首尾空格后的说明；选「其它」时至少 10 个字，任何时候最多 200 字；没填为 null。 */
  reasonNote: string | null;
  acknowledged: true;
}

/** 一张远程照片的状态：可看 / 有人手动删了 / 到期自动删了；认不出的当 UNKNOWN（不能取图）。 */
export type DeviceAgentPhotoState = "AVAILABLE" | "DELETED" | "EXPIRED" | "UNKNOWN";

/** 一张远程照片的元数据（不含字节；字节只经 GET photos/{photoId} 取）。 */
export interface DeviceAgentPhoto {
  photoId: string;
  commandId: number;
  /** front / back；只当文本，认识的才翻成人话。 */
  lens: string;
  capturedAtUtc: string | null;
  receivedAtUtc: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  /** 管家判断拍到的是黑的（在包里、扣着放、关了灯）。 */
  isDark: boolean;
  /** 到期自动删除的时间（保全的不自动删）。 */
  expiresAtUtc: string | null;
  held: boolean;
  heldBy: string | null;
  heldAtUtc: string | null;
  holdReason: string | null;
  state: DeviceAgentPhotoState;
  removedAtUtc: string | null;
}

/** 一条拍照指令及其照片（等待中、失败、拍到没传上来的也列出，photos 可为空）。 */
export interface DeviceAgentPhotoGroup {
  commandId: number;
  status: DeviceAgentCommandStatus;
  /** 平板回报的结果原文（front:OK back:CAMERA_IN_USE 或整体原因码）。 */
  resultDetail: string | null;
  requestedBy: string | null;
  requestedAtUtc: string | null;
  finishedAtUtc: string | null;
  expiresAtUtc: string | null;
  storeCode: string | null;
  reasonCode: string | null;
  reasonNote: string | null;
  /** 这组照片被看 + 下载的次数。 */
  viewCount: number;
  /** 看过的人（去重）。 */
  viewers: string[];
  photos: DeviceAgentPhoto[];
}

/** 远程照片列表（GET devices/{id}/photos?days=30，ViewPhoto），新的在前，最多 200 组。 */
export interface DeviceAgentPhotoList {
  deviceId: string;
  storeCode: string;
  retentionDays: number | null;
  groups: DeviceAgentPhotoGroup[];
}

// ───────────────────────── 丢失模式（查找设备的子功能） ─────────────────────────

/** 案件状态：OPEN 丢失中；RELEASING 已点「已找回」，等平板确认；CLOSED 已结案。 */
export type DeviceAgentLostCaseStatus = "OPEN" | "RELEASING" | "CLOSED";

/** 标记理由：疑似被盗 / 店里找不到 / 员工未归还（只锁屏和留言）/ 其它。 */
export type DeviceAgentLostReasonCode = "STOLEN" | "MISSING" | "NOT_RETURNED" | "OTHER";

/** 找回理由：已找回 / 误标。 */
export type DeviceAgentLostFoundReason = "FOUND" | "MISTAKEN";

/** 设备行里的案件摘要：有设备注册查看权限的人都看得到，不含留言、电话、PIN。 */
export interface DeviceAgentLostCaseSummary {
  caseId: number;
  status: Exclude<DeviceAgentLostCaseStatus, "CLOSED">;
  /** 理由代码原文：认识的翻成人话，认不出的按原文显示。 */
  reasonCode: string | null;
  markedAtUtc: string | null;
  /** 平板确认设上解锁 PIN 的时间；还没确认为 null。 */
  pinAppliedAtUtc: string | null;
  /** 平板确认已锁屏的时间；还没确认为 null。 */
  lockedAtUtc: string | null;
  lastContactAtUtc: string | null;
  lastReconnectAtUtc: string | null;
  /** 有一次「重新联网」还没人点「知道了」。 */
  reconnectUnacknowledged: boolean;
  autoPhoto: boolean;
  autoPhotoUntilUtc: string | null;
}

/** 标记丢失前检查（GET devices/{id}/lost-precheck，LostMode）。 */
export interface DeviceAgentLostPrecheck {
  canMarkLost: boolean;
  /** 同设备行的 lostUnavailableReason；能标记为 null。 */
  unavailableReason: string | null;
  /** 能不能远程设锁屏 PIN；不能时标记后只能定位、锁不住（仍可标记）。 */
  canSetPin: boolean;
  lastContactAtUtc: string | null;
  network: DeviceAgentPhotoNetwork;
  /** 在门店网络上、且 10 分钟内联系过：很可能正在使用，要多勾一项。 */
  likelyInUse: boolean;
  /** 门店在远程拍照范围内；false 时不能勾自动拍照。 */
  autoPhotoAvailable: boolean;
  /** 二次确认输的是序列号后 4 位，还是（平板没报序列号时）设备编号后 4 位。 */
  confirmCodeSource: "SERIAL" | "DEVICE_ID";
  /** 策略里设的默认电话和两套文字：标记时按理由预填。 */
  notice: DeviceAgentLostNotice;
}

/** 标记丢失的请求体（POST devices/{id}/lost，LostMode；autoPhoto 还要 TakePhoto）。 */
export interface DeviceAgentMarkLostRequest {
  reasonCode: DeviceAgentLostReasonCode;
  /** 去首尾空格后的说明；选「其它」时至少 10 个字，任何时候最多 200 字；没填为 null。 */
  reasonNote: string | null;
  contactPhone: string;
  /** 锁屏留言，最多 120 字。 */
  message: string;
  autoPhoto: boolean;
  /** 勾了自动拍照时必须再确认一句。 */
  acknowledgedAutoPhoto: boolean;
  serialLast4: string;
  acknowledged: true;
  acknowledgedInStore: boolean;
}

export interface DeviceAgentEditLostCaseRequest {
  contactPhone: string;
  message: string;
}

export interface DeviceAgentLostFoundRequest {
  reasonCode: DeviceAgentLostFoundReason;
  note: string | null;
}

/** 强制结案：不等平板确认。会删掉解锁 PIN，所以要写原因并再确认一次。 */
export interface DeviceAgentLostForceCloseRequest {
  note: string;
  acknowledged: boolean;
}

export type DeviceAgentLostAutoPhotoAction = "extend" | "stop";

/** 一个丢失案件（各操作返回的形状，永远不含 PIN）。 */
export interface DeviceAgentLostCase extends Omit<DeviceAgentLostCaseSummary, "status"> {
  deviceId: string;
  status: DeviceAgentLostCaseStatus;
  reasonNote: string | null;
  contactPhone: string;
  message: string;
  /** 留言、电话每改一次加一；平板上报的 rev 比它小，就是还没更新到最新留言。 */
  rev: number;
  /** 要不要高频定位；「员工未归还」为 false，只锁屏和留言。 */
  trackLocation: boolean;
  /** 库里还有 PIN 可看（结案后清掉）。 */
  pinAvailable: boolean;
  lastAutoPhotoAtUtc: string | null;
  reconnectCount: number;
  markedBy: string | null;
  foundBy: string | null;
  foundAtUtc: string | null;
  /** FOUND / MISTAKEN 原文；没点「已找回」为 null。 */
  foundReason: string | null;
  foundNote: string | null;
  closedAtUtc: string | null;
  /** 结案后位置和自动拍的照片留到什么时候。 */
  retainUntilUtc: string | null;
}

/** 最近一次心跳里平板自己报的执行情况；任何一项都可能为 null（没报、报了读不懂）。 */
export interface DeviceAgentLostAgentReport {
  /** NONE / ACTIVE。 */
  state: string | null;
  caseId: number | null;
  rev: number | null;
  /** 平板重启后解锁过没有；false 时定位、拍照都不跑。 */
  userUnlocked: boolean | null;
  pinApplied: boolean | null;
  pinError: string | null;
  lockInfoApplied: boolean | null;
  keyguardInLockTask: boolean | null;
  service: string | null;
  intervalSeconds: number | null;
  /** 存在平板上、还没传上来的位置条数。 */
  queued: number | null;
  oldestQueuedAtUtc: string | null;
  lastFixAtUtc: string | null;
  pinCleared: boolean | null;
  reportedAtUtc: string | null;
}

/** 案件时间线的一条；事件类型与说明都当文本，认识的才翻成人话。 */
export interface DeviceAgentLostEvent {
  id: number;
  eventType: string;
  /** 操作人登录名；平板上报为 device-agent，系统为 system。 */
  actor: string | null;
  detail: string | null;
  atUtc: string | null;
}

/** 案件详情（GET lost-cases/{caseId}，LostMode）。 */
export interface DeviceAgentLostCaseDetail extends DeviceAgentLostCase {
  /** 平板还没上报过丢失模式的情况为 null。 */
  agent: DeviceAgentLostAgentReport | null;
  /** 新的在前，最多 500 条。 */
  events: DeviceAgentLostEvent[];
}

/** 解锁 PIN（POST lost-cases/{caseId}/pin，ViewLostPin）：只活在查看弹层的内存里，30 秒后清掉；服务端每看一次记一条。 */
export interface DeviceAgentLostPin {
  pin: string;
  /** 平板确认设上的时间；null = 平板还没确认，这个 PIN 可能还用不了。 */
  pinAppliedAtUtc: string | null;
}

/** 案件期间的轨迹（GET lost-cases/{caseId}/locations，ViewLocation），新的在前，最多 5000 条。 */
export interface DeviceAgentLostTrack {
  caseId: number;
  items: DeviceAgentLocation[];
  /** 超过 5000 条，只给了最新的一部分。 */
  truncated: boolean;
}

// ───────────── 开通码（开通新平板） ─────────────

/** 生成开通码（POST enrollment-tokens，DeviceRegistration.Manage）：门店必填，有效期分钟数与备注选填。 */
export interface DeviceAgentCreateEnrollmentTokenRequest {
  storeCode: string;
  validMinutes: number;
  note?: string;
}

/**
 * 刚生成的开通码。明文只在这一次响应里出现（主后台只存哈希），只放在开通页的组件状态里：
 * 不进查询缓存、不存本机，离开页面就丢。
 */
export interface DeviceAgentEnrollmentToken {
  /** 主后台已按「5 位一组、连字符分隔」格式化好，原样显示、原样放进小二维码（管家两种写法都认）。 */
  token: string;
  storeCode: string;
  expiresAtUtc: string | null;
  /** 安卓开机向导用的大二维码内容，由服务端拼好、原样交给二维码组件；服务器没放管家安装包时为 null。 */
  provisioningQrPayload: string | null;
}
