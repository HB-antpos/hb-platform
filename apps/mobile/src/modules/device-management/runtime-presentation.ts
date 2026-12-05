/**
 * 设备注册列表的运行态展示口径，与 Web 后台设备管理页保持一致
 * （对照 apps/web 的 deviceRegistrationService / deviceManagementLogic / posApiEntryLogic / deviceSystemOptions）。
 * 这里只放纯逻辑，方便用 tsx 直接测；文案键由组件自己取。
 */

/** 安卓平板上运行的大屏收银 App；业务上等同 iPadOS，不是手持端。 */
export const ANDROID_TABLET_DEVICE_SYSTEM = "AndroidTablet";

export function isAndroidTabletSystem(deviceSystem?: string | null) {
  return deviceSystem?.trim().toLowerCase() === ANDROID_TABLET_DEVICE_SYSTEM.toLowerCase();
}

/** 手机 / 平板类系统用手机图标，其余（Windows、Mac、未知）用显示器图标。 */
export function isHandheldLikeSystem(deviceSystem?: string | null) {
  const system = deviceSystem?.trim().toLowerCase();
  return system === "android" || system === "ios" || system === "ipados" || system === "androidtablet";
}

/** 交易开关只对 POS 类型的 iPad / 安卓平板 / iOS / Android 设备生效（不区分大小写，与 Web 同口径）。 */
export function supportsTransactionGate(deviceSystem?: string | null, deviceType?: string | null) {
  const system = deviceSystem?.trim().toLowerCase();
  return (
    deviceType?.trim().toLowerCase() === "pos" &&
    (system === "ipados" || system === "androidtablet" || system === "ios" || system === "android")
  );
}

/** 已启用、设备系统仍是旧值 iOS 的 POS：只允许把 iOS 单向规范化为 iPadOS。 */
export function isEnabledLegacyIosPos(status: number, deviceSystem: string, deviceType: string) {
  return status === 1 && deviceSystem.trim().toLowerCase() === "ios" && deviceType.trim().toLowerCase() === "pos";
}

export const EDITABLE_DEVICE_SYSTEM_OPTIONS = ["Android", "iOS", "iPadOS", "AndroidTablet", "Windows", "Mac"] as const;
export const EDITABLE_DEVICE_TYPE_OPTIONS = ["Mobile", "PDA", "POS", "Admin"] as const;

/** 编辑时把设备当前的历史取值（StorePDA、WarehousePDA 等）并入候选，否则它没有选中态。 */
export function withCurrentOption(options: readonly string[], current?: string | null): string[] {
  const value = current?.trim();
  if (!value || options.some((option) => option.toLowerCase() === value.toLowerCase())) return [...options];
  return [...options, value];
}

// ---------- 在线判定 ----------

export const DEVICE_RUNTIME_ONLINE_STALE_MS = 45_000;
/**
 * 收银端夜间（设备本地 22:00–06:00）把运行状态心跳从 15 秒放慢到 5 分钟。
 * 心跳本身发生在夜间窗口时，在线判定放宽到 12 分钟，否则夜里所有收银机都会显示成离线。
 */
export const DEVICE_RUNTIME_QUIET_ONLINE_STALE_MS = 12 * 60_000;
/** 窗口两侧各放宽 1 小时：门店分布在悉尼 / 墨尔本 / 布里斯班，夏令时期间本地时间最多差 1 小时。 */
const POS_QUIET_HOURS_START_HOUR = 21;
const POS_QUIET_HOURS_END_HOUR = 7;

let sydneyHourFormatter: Intl.DateTimeFormat | null | undefined;

/** 某个时刻在澳洲东部（悉尼）是几点；运行环境的 Intl 不支持时区时返回 null。 */
function getSydneyHour(timestamp: number): number | null {
  if (sydneyHourFormatter === undefined) {
    try {
      sydneyHourFormatter = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", hourCycle: "h23" });
    } catch {
      sydneyHourFormatter = null;
    }
  }
  if (!sydneyHourFormatter) return null;
  try {
    const part = sydneyHourFormatter.formatToParts(new Date(timestamp)).find((item) => item.type === "hour");
    const hour = Number(part?.value);
    return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null;
  } catch {
    return null;
  }
}

function isQuietHour(hour: number) {
  return hour >= POS_QUIET_HOURS_START_HOUR || hour < POS_QUIET_HOURS_END_HOUR;
}

/** 这个时刻是否落在收银端的夜间静默窗口（含两侧各 1 小时余量）内。 */
export function isInPosQuietHours(timestamp: number) {
  const hour = getSydneyHour(timestamp);
  if (hour !== null) return isQuietHour(hour);
  // 拿不到时区信息时按 UTC+10 / UTC+11 各算一次，任一命中即算夜间：宁可晚一点判离线，也不要夜里全店误报离线。
  const utcHour = new Date(timestamp).getUTCHours();
  return isQuietHour((utcHour + 10) % 24) || isQuietHour((utcHour + 11) % 24);
}

function parseTimestamp(value?: string | null): number | null {
  if (!value) return null;
  // 后端 UTC 时间偶尔不带时区后缀，补 Z 后再解析，避免被当成本地时间。
  const time = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
  return Number.isNaN(time) ? null : time;
}

/**
 * 设备是否真的在线：库里的「是否在线」只在心跳时写入，收银机异常断电后会一直停在 true，
 * 所以还要求最后心跳足够新（白天 45 秒内、夜间窗口 12 分钟内）。
 */
export function isDeviceRuntimeOnline(
  item: { isOnline?: boolean; lastHeartbeatAt?: string | null },
  now: number = Date.now()
) {
  if (!item.isOnline) return false;
  const heartbeatTime = parseTimestamp(item.lastHeartbeatAt);
  if (heartbeatTime === null) return false;
  const staleMs = isInPosQuietHours(heartbeatTime) ? DEVICE_RUNTIME_QUIET_ONLINE_STALE_MS : DEVICE_RUNTIME_ONLINE_STALE_MS;
  return now - heartbeatTime <= staleMs;
}

// ---------- 开机时长 ----------

/** 开机超过这么多天就提示「建议重启」：长期不重启会拖满桌面堆 / 句柄，表现为升级安装器无法启动等。 */
export const LONG_UPTIME_WARNING_DAYS = 7;

export interface UptimeParts {
  unit: "minutes" | "hours" | "days";
  count: number;
}

/** 把开机秒数换成「N 分钟 / N 小时 / N 天」；未上报或非法值返回 null（0 秒是合法值：刚开机）。 */
export function getUptimeParts(seconds: number | null | undefined): UptimeParts | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return null;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return { unit: "minutes", count: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: "hours", count: hours };
  return { unit: "days", count: Math.floor(hours / 24) };
}

/** 只有已启用的设备还在心跳；停用或改绑后的旧注册留的是最后一次上报的值，不算开机太久。 */
export function shouldWarnLongUptime(status: number, seconds: number | null | undefined) {
  const parts = getUptimeParts(seconds);
  return status === 1 && parts !== null && parts.unit === "days" && parts.count >= LONG_UPTIME_WARNING_DAYS;
}

// ---------- 远程（RustDesk）版本 ----------

/** 点分版本号按数字逐段比较（1.4.10 > 1.4.9，缺的段按 0）；任一方不是「数字.数字…」格式时返回 null。 */
export function compareDottedVersion(left: string | null | undefined, right: string | null | undefined): number | null {
  const parse = (value: string | null | undefined) => {
    const match = value?.trim().match(/^v?(\d+(?:\.\d+)*)/i);
    return match ? match[1].split(".").map(Number) : null;
  };
  const leftParts = parse(left);
  const rightParts = parse(right);
  if (!leftParts || !rightParts) return null;
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const delta = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

/** 远程版本低于远程维护下发的最新版本时标出来；没有最新版本或版本号无法比较时不标。 */
export function isRustDeskVersionOutdated(version: string | null | undefined, latest: string | null | undefined) {
  const delta = compareDottedVersion(version, latest);
  return delta !== null && delta < 0;
}

// ---------- 收银入口线路 ----------

export type PosApiEntryMode = "edge" | "aws" | "direct";

export function normalizePosApiEntryMode(value: unknown): PosApiEntryMode | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return normalized === "edge" || normalized === "aws" || normalized === "direct" ? normalized : null;
}

/** WPF 从该版本起才认后台下发的首选入口；更低版本仍按旧默认走 EdgeOne。 */
export const MIN_ENTRY_SETTING_WPF_VERSION = "1.0.89";
/** 入口回显的新鲜窗口：POS API 约每 10 分钟刷新一次写入时间，超过 15 分钟按「未知」处理，不展示过期线路。 */
export const ENTRY_FRESH_WINDOW_MS = 15 * 60_000;

export type DeviceRouteState =
  /** 没有入口记录（从未请求 / 记录已过期） */
  | { kind: "unknown" }
  | { kind: "normal"; actual: PosApiEntryMode }
  /** 在线且实际入口 ≠ 所属分店首选 */
  | { kind: "fallback"; actual: PosApiEntryMode; preferred: PosApiEntryMode }
  /** 版本过低：仍按旧默认走 EdgeOne，不参与回退判断 */
  | { kind: "unsupported"; actual: PosApiEntryMode };

interface RouteDeviceFields {
  deviceSystem?: string | null;
  appVersion?: string | null;
  lastApiEntry?: PosApiEntryMode | null;
  lastApiEntryAt?: string | null;
}

/** Windows 收银端版本低于 1.0.89（含从未上报 / 版本无法解析）→ 不认后台设置；手持 / 平板不下结论。 */
export function isEntrySettingUnsupported(item: Pick<RouteDeviceFields, "deviceSystem" | "appVersion">) {
  if (item.deviceSystem?.trim().toLowerCase() !== "windows") return false;
  const delta = compareDottedVersion(item.appVersion, MIN_ENTRY_SETTING_WPF_VERSION);
  return delta === null || delta < 0;
}

/**
 * 设备「线路」状态，与 Web 设备列表的线路列同一规则：
 * - 版本过低优先：它本来就不认设置，没有新鲜入口记录时按旧默认 EdgeOne 展示；
 * - 入口记录过期按未知处理；
 * - 回退只对在线设备下结论；查不到所属分店首选时只显示实际入口。
 */
export function getDeviceRouteState(
  item: RouteDeviceFields,
  preferred: PosApiEntryMode | undefined,
  online: boolean,
  now: number = Date.now()
): DeviceRouteState {
  const entryTime = parseTimestamp(item.lastApiEntryAt);
  const fresh = entryTime !== null && now - entryTime <= ENTRY_FRESH_WINDOW_MS;
  const actual = fresh ? item.lastApiEntry ?? null : null;
  if (isEntrySettingUnsupported(item)) return { kind: "unsupported", actual: actual ?? "edge" };
  if (!actual) return { kind: "unknown" };
  if (online && preferred && actual !== preferred) return { kind: "fallback", actual, preferred };
  return { kind: "normal", actual };
}

export interface PosApiEntryStorePreference {
  storeCode: string;
  /** 生效首选：分店从未设置过时按 EdgeOne（与客户端「没收到过设置」的行为一致）。 */
  effectiveMode: PosApiEntryMode;
}

/** 分店代码 → 生效首选，供设备卡片对照；大小写与首尾空白不敏感。 */
export function buildPreferredModeMap(stores: readonly PosApiEntryStorePreference[]): ReadonlyMap<string, PosApiEntryMode> {
  const result = new Map<string, PosApiEntryMode>();
  for (const store of stores) {
    const code = store.storeCode.trim().toLowerCase();
    if (code) result.set(code, store.effectiveMode);
  }
  return result;
}

export function getPreferredMode(lookup: ReadonlyMap<string, PosApiEntryMode>, storeCode?: string | null) {
  const code = storeCode?.trim().toLowerCase();
  return code ? lookup.get(code) : undefined;
}

// ---------- 状态操作 ----------

export type DeviceStatusAction = "activate" | "disable" | "lock";

const ACTION_TARGET_STATUS: Record<DeviceStatusAction, number> = { activate: 1, disable: 0, lock: 2 };

/** 只给当前状态能做的动作：已经处于目标状态的动作不再出现（已启用不能再启用，已禁用不能再禁用…）。 */
export function getAvailableStatusActions(status: number): DeviceStatusAction[] {
  return (["activate", "disable", "lock"] as const).filter((action) => ACTION_TARGET_STATUS[action] !== status);
}
