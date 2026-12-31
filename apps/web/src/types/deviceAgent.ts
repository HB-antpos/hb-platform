// 设备管家（门店安卓平板的设备所有者 App）管理端类型，对应主后台 /api/device-agent/admin/*。

export type DeviceAgentSystemUpdateType = 'none' | 'automatic' | 'postpone' | 'windowed'

/** 管家内置可接受的用户限制键（与主后台 SupportedRestrictions、管家 PolicyParser 一致）。禁调试不在这里，锁机门店走 kiosk.blockDebugging。 */
export type DeviceAgentRestriction =
  | 'no_factory_reset'
  | 'no_safe_boot'
  | 'no_add_user'
  | 'no_control_apps'
  | 'no_modify_accounts'
  | 'no_install_unknown_sources'
  | 'no_config_date_time'
  | 'no_network_reset'
  | 'no_airplane_mode'
  | 'no_usb_file_transfer'
  | 'no_config_locale'
  | 'no_config_vpn'
  | 'no_config_tethering'
  | 'no_config_screen_timeout'

/** 锁机时系统设置怎么放：full 整包放行（桌面页有「设置」入口），none 不提供。 */
export type DeviceAgentKioskSettingsAccess = 'full' | 'none'

/** 锁机时保留的系统界面。overview、notifications 要求同时有 home（系统接口本身的要求）。 */
export type DeviceAgentKioskSystemUi = 'systemInfo' | 'home' | 'overview' | 'notifications' | 'powerMenu'

/** 应答码能做的事：维护模式 15 分钟 / 1 小时 / 4 小时（锁不退，临时多放维护名单），或解除锁机（最长 24 小时，总部改动策略后的下一次同步提前恢复）。 */
export type DeviceAgentKioskUnlockAction = 'maintenance15' | 'maintenance60' | 'maintenance240' | 'suspend'

/**
 * 单台平板的锁机设置（设备级）：follow 跟随策略按门店（默认）、lock 强制锁机（门店不在范围也锁）、unlock 强制不锁（门店在范围也不锁）。
 * 策略里锁机总开关关着时，本机设置一律不起作用。
 */
export type DeviceAgentKioskOverrideMode = 'follow' | 'lock' | 'unlock'

/**
 * 总部要求这台平板锁不锁的依据（主后台按当前策略 + 本机设置算出）：
 * policyOff 策略里锁机总开关关着，本机设置不起作用；store 跟随策略按门店；device 本机强制。
 */
export type DeviceAgentKioskEffectiveSource = 'policyOff' | 'store' | 'device'

/** 本机锁机设置的一条修改记录（新的在前）。 */
export interface DeviceAgentKioskOverrideHistoryItem {
  id: number
  /** 修改时平板登记的门店号。 */
  storeCode: string | null
  fromMode: DeviceAgentKioskOverrideMode
  toMode: DeviceAgentKioskOverrideMode
  note: string | null
  changedBy: string | null
  changedAtUtc: string | null
}

export interface DeviceAgentSetKioskOverridePayload {
  mode: DeviceAgentKioskOverrideMode
  /** 选填，最多 200 字；去首尾空格后为空时提交 null。 */
  note: string | null
}

/** 管家上报的锁机状态（主后台按白名单认过的）。 */
export type DeviceAgentKioskState =
  | 'OFF'
  | 'LOCKED'
  | 'GRACE'
  | 'PENDING_HOME'
  | 'MAINTENANCE'
  | 'SUSPENDED'
  | 'SELF_RELEASED'
  | 'BLOCKED'
  | 'FAILED'

/**
 * 主后台判定锁机「需处理」的原因：
 * STATE 状态本身就要人看（解除了、自救了、拦下了、失败了）；PENDING_TOO_LONG 等回主屏超过 24 小时；
 * MAINTENANCE_EXPIRED 维护模式到期了还没收回；RUSTDESK_ACCESSIBILITY_OFF 锁着时公司版 RustDesk 的无障碍被关了（远程只能看不能点）。
 */
export type DeviceAgentKioskAttentionReason =
  | 'STATE'
  | 'PENDING_TOO_LONG'
  | 'MAINTENANCE_EXPIRED'
  | 'RUSTDESK_ACCESSIBILITY_OFF'

/** 心跳里每个受管应用的现状。全部来自平板上报，属不可信内容，只能当文本展示。 */
export interface DeviceAgentHeartbeatApp {
  packageName: string
  installedVersionCode: number | null
  installerPackage: string | null
  targetVersionCode: number | null
  /** 管家的安装结果枚举名（SUCCESS / IN_FLIGHT / DOWNLOAD_FAILED …）；没尝试过为 null。 */
  lastOutcome: string | null
  lastDetail: string | null
  failures: number
  nextAttemptAtMs: number
  /** 策略给这个应用定的升级时间段（平板本机时间）；没有限制、或旧版管家不上报时为 null。 */
  upgradeWindow: DeviceAgentHeartbeatUpgradeWindow | null
  /** 新版本要装，但平板现在不在升级时间段里，所以还没装。按计划等待，不是失败。 */
  waitingForUpgradeWindow: boolean
}

/** 从零点算起的分钟数（0–1439）；结束早于开始表示跨午夜。 */
export interface DeviceAgentHeartbeatUpgradeWindow {
  startMinutes: number
  endMinutes: number
}

/**
 * 平板上的收银 App 报给管家的收银机身份（门店号与设备号）。只用来把受管平板和收银机对上号，
 * 不是授权依据；旧版收银 App 不会报，此时为 null。
 */
export interface DeviceAgentHeartbeatCashier {
  storeCode: string
  deviceCode: string
  reportedAtMs: number | null
}

/**
 * 管家上报的「远程重置锁屏密码」准备情况。旧版管家不上报，此时为 null。
 * 重置令牌要等有人用现有密码把平板解锁过一次才生效；没生效时总部重置不了。
 */
export interface DeviceAgentHeartbeatLockReset {
  tokenRegistered: boolean
  tokenActive: boolean
}

/**
 * 管家上报的锁机现状（心跳里的 kiosk 一节）。全部来自平板，属不可信内容：
 * 枚举类的字段（state、lockTaskMode、browser、lastChange.reason 等）只当文本展示，不当文案键用。旧版管家不上报，此时为 null。
 */
export interface DeviceAgentHeartbeatKiosk {
  desired: boolean | null
  state: string | null
  /** 系统自己报的锁定状态，与 state 对不上时以它为准排查。 */
  lockTaskMode: string | null
  homeIsAgent: boolean | null
  settingsAccess: string | null
  /** 此刻真正写进系统的放行名单；维护模式期间会多出临时放行的包。 */
  packages: string[]
  /** OFF / READY / MISSING / BLOCKED。 */
  browser: string | null
  screenLockSet: boolean | null
  rustdeskAccessibilityOn: boolean | null
  debuggingBlocked: boolean | null
  maintenanceUntilMs: number | null
  lastChangeAtMs: number | null
  lastChangeReason: string | null
  detail: string | null
}

/** 最近一次响铃。startedAtMs / endedAtMs 是平板时钟；还在响时 endedAtMs、endedBy 为 null。 */
export interface DeviceAgentHeartbeatLastRing {
  startedAtMs: number | null
  endedAtMs: number | null
  /** TIMEOUT（响满）/ LOCAL_STOP（店里按停）/ REMOTE_STOP（总部停止）/ ERROR；只当文本，认识的才翻成人话。 */
  endedBy: string | null
}

/**
 * 媒体音量现状（收银提示音走媒体音量）。安卓按输出设备分别记音量，volume 是当前出声那一路的档位；
 * outputs 是从哪里出声（SPEAKER / HDMI / BLUETOOTH / WIRED / USB / OTHER，只当文本），安卓 12 读不到为 null。
 */
export interface DeviceAgentHeartbeatMedia {
  volume: number | null
  maxVolume: number | null
  muted: boolean | null
  masterMuted: boolean | null
  outputs: string[] | null
}

/**
 * 管家上报的声音现状（心跳里的 sound 一节，只有「查找设备」开着时才报）。全部来自平板，属不可信内容：
 * dnd 是勿扰档位原文（OFF / PRIORITY / ALARMS / NONE / UNKNOWN），NONE = 完全静音，闹钟也不响。
 * media 为 null：旧版管家（vc9 及更早）不报，或平板读不到。
 */
export interface DeviceAgentHeartbeatSound {
  dnd: string | null
  ringing: boolean | null
  lastRing: DeviceAgentHeartbeatLastRing | null
  media: DeviceAgentHeartbeatMedia | null
}

/** 管家上报的唤醒通道（长轮询）现状：CONNECTED 正挂着等指令 / BACKOFF 出错在退避 / OFF 没开。只当文本。 */
export interface DeviceAgentHeartbeatWakeChannel {
  state: string | null
  /** 最近一次等待接口成功返回的时间（平板时钟）。 */
  lastOkAtMs: number | null
}

/**
 * 心跳里电池一节的当前状态（battery.current）。全部来自平板，读不到的一律为 null。
 * 取值都是安卓常量原值：status / plugged / health / chargingState / capacityLevel / thermalStatus 由网页翻成人话，
 * 认不出的值按原数字显示，不当文案键用。
 */
export interface DeviceAgentBatteryCurrent {
  /** 采这一条的时间（平板时钟 epoch 毫秒）。 */
  atMs: number | null
  /** 电量 0–100；越界当没有。 */
  level: number | null
  /** 1 未知、2 充电中、3 放电、4 未在充电、5 已充满。 */
  status: number | null
  /** 位掩码：0 没插电、1 交流、2 USB、4 无线、8 底座。 */
  plugged: number | null
  /** 1 未知、2 良好、3 过热、4 损坏、5 过压、6 未知故障、7 过冷。 */
  health: number | null
  /** 0.1 ℃ 的整数。 */
  temperatureDeciC: number | null
  voltageMv: number | null
  technology: string | null
  present: boolean | null
  cycleCount: number | null
  /** 1 正常、2 过冷停充、3 过热停充、4 长寿命限充、5 自适应（安卓 14+）。 */
  chargingState: number | null
  /** −1 不支持、0 未知、1 危急、2 低、3 正常、4 高、5 满（安卓 16+）。 */
  capacityLevel: number | null
  chargeCounterUah: number | null
  currentNowUa: number | null
  /** PowerManager 温控级别 0–6。 */
  thermalStatus: number | null
  /** 机身温度，℃ 的小数。 */
  skinTemperatureC: number | null
  stateOfHealthPercent: number | null
}

/** 能力类字段读不到的原因（管家在 battery.unavailable 里写）。 */
export type DeviceAgentBatteryUnavailableReason = 'UNSUPPORTED_SDK' | 'NOT_REPORTED' | 'PERMISSION_DENIED' | 'ERROR'

/** 只有这几个「能力类」字段会在 unavailable 里写原因。 */
export type DeviceAgentBatteryCapabilityField =
  | 'cycleCount'
  | 'chargingState'
  | 'capacityLevel'
  | 'chargeCounterUah'
  | 'currentNowUa'
  | 'skinTemperatureC'
  | 'stateOfHealthPercent'

/**
 * 心跳原文里的电池一节。主后台入库时已删掉 samples，只剩当前状态和读不到的原因。
 * 旧版管家不上报，此时整节为 null。
 */
export interface DeviceAgentHeartbeatBattery {
  /** 读不懂时为 null。 */
  current: DeviceAgentBatteryCurrent | null
  /** 读到了的字段不在这里；只认四种原因，别的值当没写。 */
  unavailable: Partial<Record<DeviceAgentBatteryCapabilityField, DeviceAgentBatteryUnavailableReason>>
}

export interface DeviceAgentHeartbeat {
  apps: DeviceAgentHeartbeatApp[]
  policyProblems: string[]
  sentAtMs: number | null
  cashier: DeviceAgentHeartbeatCashier | null
  lockReset: DeviceAgentHeartbeatLockReset | null
  kiosk: DeviceAgentHeartbeatKiosk | null
  /** 查找设备关着、或旧版管家时为 null。位置（location）不在这里：管理端接口已删掉，只能走单独权限的位置历史接口。 */
  sound: DeviceAgentHeartbeatSound | null
  wakeChannel: DeviceAgentHeartbeatWakeChannel | null
  /** 旧版管家不上报电池一节时为 null。 */
  battery: DeviceAgentHeartbeatBattery | null
}

/** 主后台判定的电池告警类型（阈值是主后台常量）。 */
export type DeviceAgentBatteryAlertType =
  | 'CHRONIC_HEAT'
  | 'OVERHEAT'
  | 'PLUGGED_DRAIN'
  | 'NOT_CHARGING'
  | 'BATTERY_HEALTH'
  | 'HIGH_CYCLE_COUNT'
  | 'LOW_BATTERY'

/** 1 关注（橙色）、2 告警（红色）。 */
export type DeviceAgentBatteryAlertSeverity = 1 | 2

export interface DeviceAgentBatteryAlert {
  id: number
  /** 告警类型原文：认识的翻成人话，认不出的（新版主后台加了类型）按原文显示。 */
  alertType: string
  severity: DeviceAgentBatteryAlertSeverity
  openedAtUtc: string | null
  lastSeenAtUtc: string | null
  /** 未结案为 null。 */
  closedAtUtc: string | null
  /** 主后台写好的中文证据说明，原样显示。 */
  detail: string | null
}

/** 电池曲线接口只认 1、7、30 天。 */
export type DeviceAgentBatteryDays = 1 | 7 | 30

/** 一条原始样本（时间已由主后台按平板与服务器的时钟差校正）。 */
export interface DeviceAgentBatterySample {
  sampledAtUtc: string
  level: number | null
  status: number | null
  plugged: number | null
  temperatureDeciC: number | null
  voltageMv: number | null
  health: number | null
  chargingState: number | null
  thermalStatus: number | null
}

/** 一个悉尼日的每日汇总。计数类缺失时为 0，其余缺失为 null。 */
export interface DeviceAgentBatteryDaily {
  /** yyyy-MM-dd。 */
  statDate: string
  sampleCount: number
  pluggedMinutes: number
  minLevel: number | null
  maxLevel: number | null
  maxTemperatureDeciC: number | null
  avgTemperatureDeciC: number | null
  minutesAtOrAbove42C: number
  minutesAtOrAbove45C: number
  pluggedNotChargingMinutes: number
  maxPluggedDropIn60Min: number | null
  lastHealth: number | null
  lastCycleCount: number | null
  maxThermalStatus: number | null
  /** 估算满电容量（mAh，第 2 期）：插着电、电量 ≥ 90% 时用充电计数 ÷ 电量% 估出；那天没估出来为 null。 */
  estimatedCapacityMah: number | null
}

/**
 * 估算健康度（主后台取最近一次有估算结果的每日汇总）。只显示、不告警：
 * 有的机型电量计只是按设计容量倒推，估出来永远约等于 100%。
 */
export interface DeviceAgentBatteryHealthEstimate {
  /** 估算满电容量（mAh），一定是正数。 */
  estimatedCapacityMah: number
  /** 机型标称容量（mAh）；主后台的机型对照表里没有这个机型时为 null。 */
  nominalCapacityMah: number | null
  /** round(估算 ÷ 标称 × 100)；没有标称容量时为 null。 */
  healthPercent: number | null
  /** 来自哪一天的每日汇总（悉尼日期 yyyy-MM-dd）；读不懂为 null。 */
  statDate: string | null
}

export interface DeviceAgentBatteryHistory {
  deviceId: string
  storeCode: string
  days: DeviceAgentBatteryDays
  lastHeartbeatAtUtc: string | null
  /** days = 1 / 7 时的原始样本，按时间升序；days = 30 时为空。 */
  samples: DeviceAgentBatterySample[]
  /** 最近 days 个悉尼日的每日汇总（不含今天），按日期升序，可能缺天。 */
  daily: DeviceAgentBatteryDaily[]
  /** 未结的 + 最近 30 天内结案的。 */
  alerts: DeviceAgentBatteryAlert[]
}

/**
 * 指令状态。Expired 只出现在管理端结果里：还没被平板取走就过了有效期。
 * Cancelled：下「停止响铃」时，还没被平板取走的响铃指令被取消。
 */
export type DeviceAgentCommandStatus = 'Pending' | 'Done' | 'Failed' | 'Unsupported' | 'Unknown' | 'Expired' | 'Cancelled'

/** 「查找设备」的三种指令。 */
export type DeviceAgentFindCommandType = 'locate' | 'ring' | 'stop_ring'

/** 总部给一台平板下的一条指令（重置锁屏密码、立即定位、响铃、停止响铃）。 */
export interface DeviceAgentCommand {
  commandId: number
  /** 指令类型原文（reset_lock_password / locate / ring / stop_ring / photo）；只当文本，认识的才翻成人话。旧版主后台不返回时为 null。 */
  type: string | null
  status: DeviceAgentCommandStatus
  requestedBy: string | null
  requestedAtUtc: string | null
  expiresAtUtc: string | null
  /** 平板取走指令的时间；还没取走为 null。 */
  deliveredAtUtc: string | null
  finishedAtUtc: string | null
  /** 没做成时的原因码（平板上报或主后台判定），只当文本展示。 */
  resultDetail: string | null
}

export interface DeviceAgentDevice {
  deviceId: string
  storeCode: string
  serialNumber: string | null
  manufacturer: string | null
  model: string | null
  androidRelease: string | null
  sdkInt: number | null
  securityPatch: string | null
  agentVersionCode: number | null
  agentVersionName: string | null
  isDeviceOwner: boolean | null
  appliedPolicyVersion: number | null
  enrolledAtUtc: string | null
  lastHeartbeatAtUtc: string | null
  lastHeartbeat: DeviceAgentHeartbeat | null
  revokedAtUtc: string | null
  revokedBy: string | null
  /** 主后台按最近一次上报判断：现在下达重置指令平板能不能执行。旧版主后台不返回，按不能处理。 */
  canResetLockPassword: boolean
  latestLockResetCommand: DeviceAgentCommand | null
  /** 主后台从最近一次心跳读出的锁机状态；旧版管家没上报、或上报读不懂时为 null。 */
  kioskState: DeviceAgentKioskState | null
  /** 主后台按状态表判定的「需处理」；旧版主后台不返回，按不需要处理。 */
  kioskNeedsAttention: boolean
  kioskAttentionReason: DeviceAgentKioskAttentionReason | null
  /** 本机锁机设置；旧版主后台不返回、或值认不出时按跟随策略。 */
  kioskOverride: DeviceAgentKioskOverrideMode
  /** 最近一次设置时的备注（最多 200 字）。 */
  kioskOverrideNote: string | null
  kioskOverrideChangedAtUtc: string | null
  kioskOverrideChangedBy: string | null
  /** 按当前策略 + 本机设置，总部要求这台平板锁不锁（平板实际状态看 kioskState）。旧版主后台不返回，按不锁。 */
  kioskEffectiveLocked: boolean
  /** 上面那个要求的依据；旧版主后台不返回、或值认不出时按 policyOff（与「不锁」一致）。 */
  kioskEffectiveSource: DeviceAgentKioskEffectiveSource
  /** 当前策略的「查找设备」覆盖这台平板。旧版主后台不返回，按不覆盖处理。 */
  findDeviceInScope: boolean
  /** 最近一次心跳里带着位置一节：管家支持并已开始上报。 */
  findDeviceReporting: boolean
  /** 主后台判断：现在能不能下「立即定位 / 响铃 / 停止响铃」（没吊销、在范围内、已开始上报）。 */
  canFindDevice: boolean
  /** 最近一条 locate / ring / stop_ring 指令；从没下过为 null。 */
  latestFindCommand: DeviceAgentCommand | null
  /** 最近一次心跳里带着电池一节（管家版本支持）。旧版主后台不返回，按没有处理。 */
  batteryReporting: boolean
  /** 这台平板未结案的电池告警，按严重程度、开始时间降序；没有为空。 */
  batteryAlerts: DeviceAgentBatteryAlert[]
  /** 策略的「查找设备」与「远程拍照」都覆盖这台平板的门店。旧版主后台不返回，按不覆盖处理。 */
  photoInScope: boolean
  /** 最近一次心跳带了相机一节（管家支持拍照，且已同步到打开拍照的策略）。 */
  photoReporting: boolean
  /** 主后台判断：现在能不能下拍照指令（没吊销、在范围、在上报、相机权限已授、至少一只镜头、没被策略停用）。 */
  canTakePhoto: boolean
  /** 不能拍的原因；能拍、或主后台给了认不出的原因时为 null。 */
  photoUnavailableReason: DeviceAgentPhotoUnavailableReason | null
  /** 最近一条拍照指令；从没拍过为 null。 */
  latestPhotoCommand: DeviceAgentCommand | null
  /** 最近那条拍照指令已经传上来几张（0–2）。 */
  latestPhotoUploadedCount: number
  /** 估算健康度；还没有估算结果、或旧版主后台不返回时为 null。 */
  batteryHealth: DeviceAgentBatteryHealthEstimate | null
  /** 开着的丢失案件（丢失中 / 等平板确认解除）；没有、或旧版主后台不返回时为 null。 */
  lostCase: DeviceAgentLostCaseSummary | null
  /** 现在能不能标记丢失（主后台判定）。 */
  canMarkLost: boolean
  /** 不能标记丢失的原因；能标记、或主后台给了认不出的原因时为 null。 */
  lostUnavailableReason: DeviceAgentLostUnavailableReason | null
  /** 这台平板当前注册的收银端；旧版主后台不返回时为 null。 */
  cashierRegister: DeviceAgentCashierRegister | null
}

// ---------- 收银端 ----------

/**
 * 收银端这一项的状态（主后台判定，取值与 DeviceAgentCashierRegisterStates 一致）。
 * 前九种有 ID：正常、登记在别的店、停用、锁定、待确认、登记表里没有、被更新的管家记录取代、登记状态查不到、管家记录已吊销（可能没有 ID）。
 * 后四种没有 ID：管家没上报过、没装收银 App、收银 App 太旧、没注册或没人登录过。
 */
export type DeviceAgentCashierRegisterState =
  | 'OK'
  | 'STORE_MISMATCH'
  | 'DISABLED'
  | 'LOCKED'
  | 'PENDING'
  | 'NOT_REGISTERED'
  | 'SUPERSEDED'
  | 'UNKNOWN'
  | 'REVOKED'
  | 'NO_HEARTBEAT'
  | 'APP_MISSING'
  | 'APP_TOO_OLD'
  | 'NOT_REPORTED'

export interface DeviceAgentCashierRegister {
  /** 收银端 ID（如 POS_1042_0713）；平板没报过为 null。 */
  deviceCode: string | null
  state: DeviceAgentCashierRegisterState
  needsAttention: boolean
  /** 收银端登记在哪家店。 */
  storeCode: string | null
  online: boolean
  /** 收银端最近一次连上收银后台的时间。 */
  lastSeenAtUtc: string | null
  /** 收银 App 最近一次把 ID 报给管家的时间（平板时钟）。 */
  reportedAtUtc: string | null
  installedAppVersionCode: number | null
  /** 收银 App 从哪个版本起才会报 ID。 */
  minimumAppVersionCode: number | null
}

// ---------- 丢失模式 ----------

/** 案件状态：OPEN 丢失中；RELEASING 已点「已找回」，等平板确认；CLOSED 已结案。 */
export type DeviceAgentLostCaseStatus = 'OPEN' | 'RELEASING' | 'CLOSED'

/** 标记理由：疑似被盗 / 店里找不到 / 员工未归还（只锁屏和留言）/ 其它。 */
export type DeviceAgentLostReasonCode = 'STOLEN' | 'MISSING' | 'NOT_RETURNED' | 'OTHER'

/** 找回理由：已找回 / 误标。 */
export type DeviceAgentLostFoundReason = 'FOUND' | 'MISTAKEN'

/** 主后台判定的「不能标记丢失」原因（约定第 1 节，顺序即优先级）。 */
export type DeviceAgentLostUnavailableReason = 'REVOKED' | 'ALREADY_LOST' | 'NOT_SUPPORTED' | 'NOT_IN_SCOPE'

/** 设备行里带的案件摘要：有设备注册查看权限的人都看得到，不含留言、电话、PIN。 */
export interface DeviceAgentLostCaseSummary {
  caseId: number
  status: Exclude<DeviceAgentLostCaseStatus, 'CLOSED'>
  /** 理由代码原文：认识的翻成人话，认不出的按原文显示。 */
  reasonCode: string | null
  markedAtUtc: string | null
  /** 平板确认设上 PIN 的时间；还没确认为 null。 */
  pinAppliedAtUtc: string | null
  /** 平板确认已锁屏的时间；还没确认为 null。 */
  lockedAtUtc: string | null
  lastContactAtUtc: string | null
  lastReconnectAtUtc: string | null
  /** 有一次「重新联网」还没人点「知道了」。 */
  reconnectUnacknowledged: boolean
  autoPhoto: boolean
  autoPhotoUntilUtc: string | null
}

/** 标记丢失前查一下（GET devices/{deviceId}/lost-precheck）。 */
export interface DeviceAgentLostPrecheck {
  canMarkLost: boolean
  unavailableReason: DeviceAgentLostUnavailableReason | null
  /** 能不能在平板上设锁屏 PIN；不能时标记后只能定位、锁不住（仍可标记）。 */
  canSetPin: boolean
  lastContactAtUtc: string | null
  network: DeviceAgentPhotoNetwork
  /** 在门店网络上、且 10 分钟内联系过：很可能正在使用，要多勾一项才能标记。 */
  likelyInUse: boolean
  kioskState: DeviceAgentKioskState | null
  /** 门店在远程拍照范围内；false 时自动拍照勾不了。 */
  autoPhotoAvailable: boolean
  /** 二次确认输的是序列号后 4 位，还是（没有序列号时）设备编号后 4 位。 */
  confirmCodeSource: 'SERIAL' | 'DEVICE_ID'
  /** 策略里设的丢失提示：按理由预填电话和留言；旧版主后台不返回时用默认文字。 */
  notice: DeviceAgentLostNotice
}

/** 一套丢失提示文字：平板全屏页的大标题（英 / 中）和预填的留言。 */
export interface DeviceAgentLostNoticeText {
  titleEn: string
  titleZh: string
  message: string
}

/**
 * 平板丢失时显示什么。标题由平板直接用；电话和留言是标记丢失时的预填，每个案件仍可单独改。
 * 「本设备已锁定，可能正在定位和拍照」由平板按案件自动显示，这里改不掉。
 */
export interface DeviceAgentLostNotice {
  /** 默认联系电话；空字符串表示标记时现填。 */
  contactPhone: string
  /** 被盗、找不到、其它。 */
  lost: DeviceAgentLostNoticeText
  /** 员工未归还。 */
  notReturned: DeviceAgentLostNoticeText
}

export interface DeviceAgentMarkLostPayload {
  reasonCode: DeviceAgentLostReasonCode
  /** 去首尾空格；选「其它」时至少 10 个字，任何时候最多 200 字。空着为 null。 */
  reasonNote: string | null
  contactPhone: string
  /** 锁屏留言，最多 120 字。 */
  message: string
  autoPhoto: boolean
  /** 勾了自动拍照时必须再确认一句。 */
  acknowledgedAutoPhoto: boolean
  serialLast4: string
  acknowledged: boolean
  acknowledgedInStore: boolean
}

/** 一个丢失案件（列表与各操作返回的形状，永远不含 PIN）。 */
export interface DeviceAgentLostCase {
  caseId: number
  deviceId: string
  serialNumber: string | null
  model: string | null
  storeCode: string
  status: DeviceAgentLostCaseStatus
  reasonCode: string | null
  reasonNote: string | null
  contactPhone: string
  message: string
  /** 留言、电话每改一次加一；平板上报的 rev 小于它就是还没更新到最新留言。 */
  rev: number
  trackLocation: boolean
  /** 库里还有 PIN 可看（结案后清掉）。 */
  pinAvailable: boolean
  pinAppliedAtUtc: string | null
  lockedAtUtc: string | null
  autoPhoto: boolean
  /** 标记时没勾自动拍照为 null（不能续期）。 */
  autoPhotoUntilUtc: string | null
  lastAutoPhotoAtUtc: string | null
  lastContactAtUtc: string | null
  lastReconnectAtUtc: string | null
  reconnectCount: number
  reconnectUnacknowledged: boolean
  markedBy: string | null
  markedAtUtc: string | null
  foundBy: string | null
  foundAtUtc: string | null
  /** FOUND / MISTAKEN 原文；没点「已找回」为 null。 */
  foundReason: string | null
  foundNote: string | null
  closedAtUtc: string | null
  /** 结案后位置和自动拍的照片留到什么时候。 */
  retainUntilUtc: string | null
}

/** 最近一次心跳里平板自己报的执行情况；除时间外都是平板原文，任何一项都可能为 null。 */
export interface DeviceAgentLostAgentReport {
  /** NONE / ACTIVE。 */
  state: string | null
  caseId: number | null
  rev: number | null
  /** 平板重启后解锁过没有；false 时定位、拍照都不跑。 */
  userUnlocked: boolean | null
  pinApplied: boolean | null
  pinError: string | null
  lockInfoApplied: boolean | null
  keyguardInLockTask: boolean | null
  service: string | null
  intervalSeconds: number | null
  /** 存在平板上、还没传上来的位置条数。 */
  queued: number | null
  oldestQueuedAtUtc: string | null
  lastFixAtUtc: string | null
  pinCleared: boolean | null
  reportedAtUtc: string | null
}

/** 案件事件类型（约定第 1 节）；认不出的按 UNKNOWN（不当文案键用）。 */
export type DeviceAgentLostEventType =
  | 'MARKED'
  | 'PIN_APPLIED'
  | 'PIN_FAILED'
  | 'LOCKED'
  | 'EDITED'
  | 'RECONNECTED'
  | 'NOTIFIED'
  | 'AUTO_PHOTO_REQUESTED'
  | 'AUTO_PHOTO_SKIPPED'
  | 'AUTO_PHOTO_EXTENDED'
  | 'AUTO_PHOTO_STOPPED'
  | 'PIN_VIEWED'
  | 'ACKNOWLEDGED'
  | 'FOUND'
  | 'RELEASED'
  | 'FORCE_CLOSED'
  | 'PIN_ERASED'

export interface DeviceAgentLostEvent {
  id: number
  eventType: DeviceAgentLostEventType | 'UNKNOWN'
  /** 操作人登录名；平板上报为 device-agent，系统为 system。 */
  actor: string | null
  clientIp: string | null
  detail: string | null
  /** 自动拍照事件对应的拍照指令号。 */
  commandId: number | null
  atUtc: string | null
}

export interface DeviceAgentLostCaseDetail extends DeviceAgentLostCase {
  /** 平板还没上报过丢失模式的情况为 null。 */
  agent: DeviceAgentLostAgentReport | null
  /** 新的在前，最多 500 条。 */
  events: DeviceAgentLostEvent[]
}

/** 解锁 PIN：只活在查看弹窗的状态里，30 秒后清掉；服务端每看一次记一条。 */
export interface DeviceAgentLostPin {
  pin: string
  /** 平板确认设上的时间；null = 平板还没确认，这个 PIN 可能还用不了。 */
  pinAppliedAtUtc: string | null
}

/** 案件期间的轨迹（要 ViewLocation 权限），新的在前，最多 5000 条。 */
export interface DeviceAgentLostTrack {
  caseId: number
  deviceId: string
  storeCode: string
  items: DeviceAgentLocation[]
  /** 超过 5000 条，只回了最新的一部分。 */
  truncated: boolean
}

// ---------- 远程拍照（查找设备的子功能） ----------

/** 主后台判定的「不能拍」原因（约定 5.1）。 */
export type DeviceAgentPhotoUnavailableReason =
  | 'REVOKED'
  | 'NOT_IN_SCOPE'
  | 'NOT_REPORTING'
  | 'PERMISSION_NOT_GRANTED'
  | 'CAMERA_DISABLED'
  | 'NO_CAMERA'

/**
 * 平板现在在不在门店（拍照前查一下的结论）：STORE 最新位置记录的 Wi-Fi 或公网 IP 与这家店常见的一致；
 * AWAY 都不一致；UNKNOWN 没有可比的记录。只给结论，不给坐标 / Wi-Fi 名。
 */
export type DeviceAgentPhotoNetwork = 'STORE' | 'AWAY' | 'UNKNOWN'

/** 拍照前查一下（GET devices/{deviceId}/photo-precheck）。 */
export interface DeviceAgentPhotoPrecheck {
  canTakePhoto: boolean
  unavailableReason: DeviceAgentPhotoUnavailableReason | null
  /** 每台平板 24 小时内最多拍几次（现在是 3）。 */
  quotaLimit: number
  /** 24 小时内还能拍几次，0 到 quotaLimit。 */
  quotaRemaining: number
  /** 计入次数的最早一条 + 24 小时；一条都没计入为 null。 */
  quotaNextSlotAtUtc: string | null
  /** 已经有一条拍照指令在等平板执行。 */
  commandPending: boolean
  network: DeviceAgentPhotoNetwork
  networkObservedAtUtc: string | null
}

/** 下拍照指令时选的理由。 */
export type DeviceAgentPhotoReasonCode = 'NOT_FOUND_IN_STORE' | 'SUSPECTED_STOLEN' | 'OTHER'

export interface DeviceAgentTakePhotoPayload {
  reasonCode: DeviceAgentPhotoReasonCode
  /** 去首尾空格；选「其它」时至少 10 个字，任何时候最多 200 字。空着为 null。 */
  reasonNote: string | null
  /** 必须为 true：「我知道照片可能拍到员工或顾客，只用于查找这台平板」。 */
  acknowledged: true
}

export type DeviceAgentPhotoLens = 'front' | 'back'

/** AVAILABLE 能取图；DELETED 有人手动删了；EXPIRED 到期自动删了。认不出的按 UNKNOWN（不能取图）。 */
export type DeviceAgentPhotoState = 'AVAILABLE' | 'DELETED' | 'EXPIRED' | 'UNKNOWN'

/** 一张远程照片的元数据（不含图片字节；看图走单独的取图接口，每次都记审计）。 */
export interface DeviceAgentPhoto {
  /** 对外的照片编号（GUID），取图、保全、删除都用它。 */
  photoId: string
  commandId: number
  lens: DeviceAgentPhotoLens
  /** 平板拍照的时间（平板时钟）。 */
  capturedAtUtc: string | null
  receivedAtUtc: string | null
  width: number | null
  height: number | null
  bytes: number | null
  /** 画面很暗（可能在包里、扣着放，或关了灯）。 */
  isDark: boolean
  /** 到期自动删的时间；保全中的不自动删。 */
  expiresAtUtc: string | null
  held: boolean
  heldBy: string | null
  heldAtUtc: string | null
  holdReason: string | null
  state: DeviceAgentPhotoState
  /** 删掉（手动或到期）的时间。 */
  removedAtUtc: string | null
}

/** 一条拍照指令和它拍到的照片（指令还在等、失败、拍到了还没传上来的也列出，photos 可为空）。 */
export interface DeviceAgentPhotoGroup {
  commandId: number
  status: DeviceAgentCommandStatus
  /** 平板回报的结果原文（如 front:OK back:CAMERA_IN_USE），只当文本解析，认识的才翻成人话。 */
  resultDetail: string | null
  requestedBy: string | null
  requestedAtUtc: string | null
  finishedAtUtc: string | null
  expiresAtUtc: string | null
  storeCode: string | null
  /** 理由代码原文：认识的翻成人话，认不出的按原文显示。 */
  reasonCode: string | null
  reasonNote: string | null
  /** 这组照片被看 + 下载的次数。 */
  viewCount: number
  /** 看过的人（去重）。 */
  viewers: string[]
  photos: DeviceAgentPhoto[]
}

export interface DeviceAgentPhotoList {
  deviceId: string
  storeCode: string
  /** 照片保留几天（到期自动删）。 */
  retentionDays: number
  /** 新的在前，最多 200 组。 */
  groups: DeviceAgentPhotoGroup[]
}

/**
 * 拍照审计的事件类型（第 2 期约定第 2 节）：下达拍照、平板上传、查看、下载、保全、取消保全、删除、到期清理。
 * 认不出的按 UNKNOWN（不当文案键用）。
 */
export type DeviceAgentPhotoEventType =
  | 'REQUESTED'
  | 'UPLOADED'
  | 'VIEWED'
  | 'DOWNLOADED'
  | 'HELD'
  | 'UNHELD'
  | 'DELETED'
  | 'PURGED'

/** 一条拍照审计记录（只读；查审计本身不记审计）。 */
export interface DeviceAgentPhotoEvent {
  id: number
  atUtc: string | null
  eventType: DeviceAgentPhotoEventType | 'UNKNOWN'
  /** 登录名；平板上传为 device-agent，到期清理为 system。 */
  actor: string | null
  clientIp: string | null
  /** 对应的拍照指令号；读不懂时为 null。 */
  commandId: number | null
  /** 设备行找不到（极少见）时为空字符串；吊销的平板照常带出。 */
  deviceId: string
  /** 平板序列号（如 HA2PLL59），店里习惯这样称呼平板；设备行找不到或没上报时为 null。 */
  serialNumber: string | null
  storeCode: string | null
  /** 理由代码原文（只有下达拍照有）：认识的翻成人话，认不出的按原文显示。 */
  reasonCode: string | null
  /** 下达时的说明 / 上传的「宽x高 字节B[ dark]」/ 保全、取消保全、删除时填的理由；其余为 null。 */
  detail: string | null
  /** 下达拍照没有对应照片，photoId / lens 都是 null。 */
  photoId: string | null
  lens: DeviceAgentPhotoLens | null
}

/** 拍照审计的查询条件（都可选）；服务层按服务端口径夹范围、去首尾空格，空的不带。 */
export interface DeviceAgentPhotoEventQuery {
  /** 1–366，默认 30。 */
  days?: number
  storeCode?: string | null
  deviceId?: string | null
  eventType?: DeviceAgentPhotoEventType | null
  /** 操作人登录名：精确匹配，不分大小写。 */
  actor?: string | null
  commandId?: number | null
  /** ≥ 1，默认 1。 */
  page?: number
  /** 1–200，默认 50。 */
  pageSize?: number
}

/** 拍照审计的一页（服务端分页，新的在前）。 */
export interface DeviceAgentPhotoEventPage {
  days: number
  page: number
  pageSize: number
  total: number
  items: DeviceAgentPhotoEvent[]
}

/**
 * 一条位置记录（主后台按「位置变了、换了 Wi-Fi / 公网 IP、满 1 小时、立即定位」才写一行）。
 * 坐标属于敏感信息，只走要 ViewLocation 权限的接口。除了 clientIp（主后台记的）都来自平板，只当文本展示。
 */
export interface DeviceAgentLocation {
  id: number
  /** periodic（定时上报）/ locate（总部「立即定位」）/ lost（丢失模式的高频定位）。 */
  reason: string | null
  /** 平板取到位置的时间（平板时钟）；没取到位置为 null。 */
  capturedAtUtc: string | null
  /** 主后台收到的时间（服务器时钟）。 */
  receivedAtUtc: string | null
  /** 经纬度要么都有、要么都是 null（越界或只有一半的当没有）。 */
  latitude: number | null
  longitude: number | null
  accuracyMeters: number | null
  provider: string | null
  /** 平板这一轮没取到新位置，报的是系统缓存的旧位置。 */
  isStale: boolean
  wifiSsid: string | null
  wifiBssid: string | null
  clientIp: string | null
  batteryPercent: number | null
  charging: boolean | null
  /** PERMISSION_DENIED / LOCATION_OFF / NO_FIX；取到位置为 null。 */
  errorCode: string | null
}

export interface DeviceAgentLocationHistory {
  deviceId: string
  storeCode: string
  /** 平板最近一次心跳的时间。位置没变时不会每次都写记录，「最后在线」看这一项。 */
  lastHeartbeatAtUtc: string | null
  /** 新的在前，最多 2000 条。 */
  items: DeviceAgentLocation[]
}

/** 版本发布中心里能选的收银正式包，口径与主后台保存策略时的校验一致。 */
export interface DeviceAgentCashierBuild {
  versionCode: number
  /** 包的版本名（如 1.0.14），只用于显示。 */
  appVersion: string | null
  completedAtUtc: string | null
}

export interface DeviceAgentCashierPolicy {
  enabled: boolean
  targetVersionCode: number | null
  pilotVersionCode: number | null
  pilotStoreCodes: string[]
  blockUninstall: boolean
  runtimePermissions: string[]
  upgradeWindow: DeviceAgentUpgradeWindowPolicy
}

/**
 * 收银中不升级：只在每天这个时间段里升级收银 App，按每台平板的本机时间，允许跨午夜。
 * 覆盖安装会直接结束正在运行的收银进程，管家不知道是否正在交易，所以用时间段把升级挡在营业时间之外。
 * 新平板的第一次安装不受它限制。
 */
export interface DeviceAgentUpgradeWindowPolicy {
  enabled: boolean
  /** 从零点算起的分钟数（0–1439），只在 enabled 时有值。 */
  startMinutes: number | null
  endMinutes: number | null
}

export interface DeviceAgentRustdeskPolicy {
  enabled: boolean
  blockUninstall: boolean
  reinstallIfForeignInstaller: boolean
  /** 试点门店：装服务器上的 RustDesk 试点安装包（比正式包新时），其余门店装正式包。 */
  pilotStoreCodes: string[]
  /** 只在这个时间段里覆盖升级 RustDesk（会断开正在进行的远程协助）；全新安装不受限。 */
  upgradeWindow: DeviceAgentUpgradeWindowPolicy
}

/**
 * 管家升级自己。升到哪一版不在策略里写：永远是服务器上放着的那个管家安装包。
 * 管家升级后不能退回旧版，所以范围必须明确二选一：指定门店，或明确打开「全部」；门店留空不代表全部。
 */
export interface DeviceAgentSelfUpdatePolicy {
  enabled: boolean
  allStores: boolean
  storeCodes: string[]
}

export interface DeviceAgentSystemUpdatePolicy {
  type: DeviceAgentSystemUpdateType
  /** 从零点算起的分钟数（0–1439），只在 windowed 时有值；允许跨午夜。 */
  startMinutes: number | null
  endMinutes: number | null
}

/**
 * 屏幕相关的基线，为远程协助而设：安卓 16 平板一上锁屏，系统就强制结束所有录屏，远程随即黑屏。
 * 两项都只撤销管家自己改过的；旧版管家不认识这一项，会直接忽略。
 */
export interface DeviceAgentScreenPolicy {
  /** 关掉锁屏。平板设了锁屏密码 / PIN 时安卓不允许，管家会在心跳里上报。 */
  keyguardDisabled: boolean
  /** 插着电时屏幕不熄灭；关掉后平板还原成管家改之前的设置。 */
  stayOnWhilePluggedIn: boolean
}

export interface DeviceAgentKioskBrowserPolicy {
  /** 浏览器进不进放行名单、桌面页有没有「浏览器」入口。锁机总开关关着时没有效果。 */
  enabled: boolean
  packageName: string
  /** 点「浏览器」入口时打开的网址；空着就打开浏览器本身。 */
  startUrl: string
  /** 只允许访问这些网站；空着是不限制。只对 Chrome 有效。 */
  allowedUrls: string[]
}

/**
 * 锁机：把平板锁成只能用收银 App 和必要的系统设置。按门店的范围：指定门店，或明确打开「全部」；
 * 门店留空不代表全部，而是没有门店按门店锁、只锁在平板详情里设成「强制锁机」的平板（单台平板可设强制锁机 / 强制不锁）。
 * enabled 是总开关：关着时任何本机设置都不起作用。不启用时各项照样保存（方便先配好再开），只是不下发。
 */
export interface DeviceAgentKioskPolicy {
  enabled: boolean
  allStores: boolean
  storeCodes: string[]
  settingsAccess: DeviceAgentKioskSettingsAccess
  systemUi: DeviceAgentKioskSystemUi[]
  /** 桌面页无人操作时自动进收银。 */
  autoLaunchCashier: boolean
  /** 新登记的平板在这段时间内不锁（0–1440 分钟）。表单清空时为 null，保存前拦下。 */
  enrollGraceMinutes: number | null
  /** 锁着时禁用 USB 调试、无线调试和开发者选项；解除锁机时管家撤掉。 */
  blockDebugging: boolean
  browser: DeviceAgentKioskBrowserPolicy
  /** 额外常驻放行的包名（只进名单，桌面页不给入口）。默认带 com.android.systemui：USB 授权框要用。 */
  extraPackages: string[]
  /** 维护模式期间临时放行的包名。 */
  maintenancePackages: string[]
}

/**
 * 查找设备（定位上报、立即定位、远程响铃）。范围与管家自升级同一种写法：指定门店，或明确打开「全部」；门店留空不代表全部。
 * 旧策略正文里没有这一节时按不启用处理。
 */
export interface DeviceAgentFindDevicePolicy {
  enabled: boolean
  allStores: boolean
  storeCodes: string[]
  /** 远程拍照子开关；旧策略正文没有这一节时按关。 */
  photo: DeviceAgentFindDevicePhotoPolicy
  /** 丢失提示；旧策略正文没有这一节时是默认文字、没有默认电话。 */
  lostNotice: DeviceAgentLostNotice
}

/**
 * 远程拍照：自己的门店范围，写法同上（指定门店，或明确打开「全部」）。只有同时在查找设备范围里的门店才生效；
 * 启用拍照要求查找设备也启用。
 */
export interface DeviceAgentFindDevicePhotoPolicy {
  enabled: boolean
  allStores: boolean
  storeCodes: string[]
  /** 拍完立刻在平板上弹 10 秒提示「总部刚才用这台平板拍了照片」，默认开。 */
  noticeAfterCapture: boolean
}

/**
 * 电池告警的判定阈值（第 2 期挪到策略页可调）。只给主后台判定用，不下发给管家。
 * 各项都是整数；表单清空时为 null，保存前拦下。取值范围与跨项约束见页面的 batteryPolicyLogic。
 */
export interface DeviceAgentBatteryThresholds {
  /** 过热：连续 2 个样本 ≥ 该温度（℃）为告警。 */
  overheatC: number | null
  /** 一天里电池 ≥ 45 ℃ 累计满这么多分钟算一个「发热日」。 */
  hotDayMinutes: number | null
  /** 近 7 天发热日 ≥ 该值为关注。 */
  chronicHeatWatchDays: number | null
  /** 近 7 天发热日 ≥ 该值为告警（不少于关注天数）。 */
  chronicHeatAlertDays: number | null
  /** 插着电 60 分钟内掉 ≥ 该百分点为关注。 */
  drainWatch60MinPercent: number | null
  /** 插着电 4 小时内掉 ≥ 该百分点为关注。 */
  drainWatch4HourPercent: number | null
  /** 插着电 2 小时内掉 ≥ 该百分点为告警。 */
  drainAlert2HourPercent: number | null
  /** 插电掉电时电量低于该值直接升告警；0 = 不升。 */
  drainCriticalLevel: number | null
  /** 插着电不充连续满该分钟为关注。 */
  notChargingWatchMinutes: number | null
  /** 插着电不充连续满该分钟为告警（不少于关注分钟数）。 */
  notChargingAlertMinutes: number | null
  /** 电量 ≥ 该值不判「充不进电」。 */
  notChargingLevelCeiling: number | null
  /** 没插电且电量 ≤ 该值为关注（只在网页 / App 标出，不推送）。 */
  lowBatteryWatchLevel: number | null
  /** 没插电且电量 ≤ 该值为告警（不高于关注电量）。 */
  lowBatteryAlertLevel: number | null
  /** 循环次数 ≥ 该值为关注。 */
  cycleCountWatch: number | null
  /** 循环次数 ≥ 该值为告警（不少于关注次数）。 */
  cycleCountAlert: number | null
}

export type DeviceAgentBatteryThresholdKey = keyof DeviceAgentBatteryThresholds

/** 电池提醒（站内通知 + 推送，含每天 8 点汇总与告警级即时推送）总开关。只给主后台用，不下发给管家。 */
export interface DeviceAgentBatteryNotifyPolicy {
  enabled: boolean
}

/**
 * 电池：采样间隔下发给管家（插着电按这个间隔采样；没插电至少 15 分钟一次；0 表示只在每次同步时采一条）；
 * 提醒开关与判定阈值只在主后台用。旧策略正文没有这一节时按 5 分钟、提醒开、默认阈值。
 */
export interface DeviceAgentBatteryPolicy {
  /** 0–60 的整数。表单清空时为 null，保存前拦下。 */
  sampleIntervalMinutes: number | null
  notify: DeviceAgentBatteryNotifyPolicy
  thresholds: DeviceAgentBatteryThresholds
}

/** 总部保存的策略正文：只写「要哪一版」，校验值和下载地址由服务端下发时现查。 */
export interface DeviceAgentPolicyDocument {
  cashier: DeviceAgentCashierPolicy
  rustdesk: DeviceAgentRustdeskPolicy
  agent: DeviceAgentSelfUpdatePolicy
  systemUpdate: DeviceAgentSystemUpdatePolicy
  restrictions: DeviceAgentRestriction[]
  screen: DeviceAgentScreenPolicy
  kiosk: DeviceAgentKioskPolicy
  findDevice: DeviceAgentFindDevicePolicy
  battery: DeviceAgentBatteryPolicy
}

export interface DeviceAgentPolicy {
  /** 0 = 还没保存过策略，此时平板取不到策略、什么都不做。 */
  policyVersion: number
  document: DeviceAgentPolicyDocument
  updatedAtUtc: string | null
  updatedBy: string | null
  /** 按当前策略现在下发会遇到的问题；非空时平板取策略失败并沿用上一份。 */
  problems: string[]
  /** 服务器上现在放着的管家安装包版本号；没有（或没通过校验）为 null，此时不能启用管家自升级。 */
  availableAgentVersionCode: number | null
  /** 服务器上公司版 RustDesk 正式包 / 试点包的版本号；没有（或没通过校验）为 null。 */
  availableRustdeskVersionCode: number | null
  availableRustdeskPilotVersionCode: number | null
  /** 版本号下拉的选项（版本号从新到旧）。旧版主后台不返回，此时为空。 */
  availableCashierBuilds: DeviceAgentCashierBuild[]
}

export interface DeviceAgentCreateEnrollmentTokenPayload {
  storeCode: string
  validMinutes: number
  note?: string
}

/** 开通码明文只在生成时返回这一次。 */
export interface DeviceAgentEnrollmentTokenCreated {
  token: string
  storeCode: string
  expiresAtUtc: string | null
  /** 开机向导扫码开通用的二维码内容（带着同一个开通码）；服务器没放管家安装包时为 null。 */
  provisioningQrPayload: string | null
}
