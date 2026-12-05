// 设备管家（门店安卓平板的设备所有者 App）管理端类型，对应主后台 /api/device-agent/admin/*。

export type DeviceAgentSystemUpdateType = 'none' | 'automatic' | 'postpone' | 'windowed'

export type DeviceAgentRestriction = 'no_factory_reset' | 'no_safe_boot' | 'no_add_user'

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

export interface DeviceAgentHeartbeat {
  apps: DeviceAgentHeartbeatApp[]
  policyProblems: string[]
  sentAtMs: number | null
  cashier: DeviceAgentHeartbeatCashier | null
  lockReset: DeviceAgentHeartbeatLockReset | null
}

/** 指令状态。Expired 只出现在管理端结果里：还没被平板取走就过了有效期。 */
export type DeviceAgentCommandStatus = 'Pending' | 'Done' | 'Failed' | 'Unsupported' | 'Unknown' | 'Expired'

/** 总部给一台平板下的一条指令（目前只有重置锁屏密码）。 */
export interface DeviceAgentCommand {
  commandId: number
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

/** 总部保存的策略正文：只写「要哪一版」，校验值和下载地址由服务端下发时现查。 */
export interface DeviceAgentPolicyDocument {
  cashier: DeviceAgentCashierPolicy
  rustdesk: DeviceAgentRustdeskPolicy
  agent: DeviceAgentSelfUpdatePolicy
  systemUpdate: DeviceAgentSystemUpdatePolicy
  restrictions: DeviceAgentRestriction[]
  screen: DeviceAgentScreenPolicy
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
