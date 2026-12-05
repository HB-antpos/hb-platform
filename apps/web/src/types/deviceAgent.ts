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

/** 应答码能做的事：维护模式 15 分钟 / 1 小时 / 4 小时（锁不退，临时多放维护名单），或解除锁机直到下次同步。 */
export type DeviceAgentKioskUnlockAction = 'maintenance15' | 'maintenance60' | 'maintenance240' | 'suspend'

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

export interface DeviceAgentHeartbeat {
  apps: DeviceAgentHeartbeatApp[]
  policyProblems: string[]
  sentAtMs: number | null
  cashier: DeviceAgentHeartbeatCashier | null
  lockReset: DeviceAgentHeartbeatLockReset | null
  kiosk: DeviceAgentHeartbeatKiosk | null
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
  /** 主后台从最近一次心跳读出的锁机状态；旧版管家没上报、或上报读不懂时为 null。 */
  kioskState: DeviceAgentKioskState | null
  /** 主后台按状态表判定的「需处理」；旧版主后台不返回，按不需要处理。 */
  kioskNeedsAttention: boolean
  kioskAttentionReason: DeviceAgentKioskAttentionReason | null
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
 * 锁机：把平板锁成只能用收银 App 和必要的系统设置。范围与管家自升级同一种写法：
 * 指定门店，或明确打开「全部」；门店留空不代表全部。不启用时各项照样保存（方便先配好再开），只是不下发。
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

/** 总部保存的策略正文：只写「要哪一版」，校验值和下载地址由服务端下发时现查。 */
export interface DeviceAgentPolicyDocument {
  cashier: DeviceAgentCashierPolicy
  rustdesk: DeviceAgentRustdeskPolicy
  agent: DeviceAgentSelfUpdatePolicy
  systemUpdate: DeviceAgentSystemUpdatePolicy
  restrictions: DeviceAgentRestriction[]
  screen: DeviceAgentScreenPolicy
  kiosk: DeviceAgentKioskPolicy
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
