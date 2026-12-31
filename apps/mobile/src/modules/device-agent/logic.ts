// 设备管家的判断逻辑。前半段照搬网页端 apps/web/src/pages/PosAdmin/DeviceAgent/logic.ts（同名同义，改那边要同步这里）；
// 后半段是员工 App 才有的：在线判定、顶部计数与筛选、OSM 瓦片拼图换算、系统地图链接、错误码取值。
// 电池监控的判断在 battery-logic.ts（照网页端 batteryLogic.ts）。
import { getDeviceAgentBatteryMaxSeverity, isDeviceAgentBatteryAbnormal } from "./battery-logic";
import type {
  DeviceAgentCashierRegisterState,
  DeviceAgentCommand,
  DeviceAgentDevice,
  DeviceAgentFindCommandType,
  DeviceAgentHeartbeatApp,
  DeviceAgentHeartbeatSound,
  DeviceAgentHeartbeatWakeChannel,
  DeviceAgentKioskOverrideMode,
  DeviceAgentKioskOverrideRequest,
  DeviceAgentKioskUnlockAction,
  DeviceAgentLocation,
  DeviceAgentPhoto,
  DeviceAgentPhotoPrecheck,
  DeviceAgentPhotoReasonCode,
  DeviceAgentPhotoRequest,
} from "./types";

/** 管家只管这三个包（与管家里写死的白名单、主后台的 DeviceAgentPackages 一致），最后一个是管家自己。 */
export const DEVICE_AGENT_CASHIER_PACKAGE = "com.hbweb.posipad";
export const DEVICE_AGENT_RUSTDESK_PACKAGE = "com.hbweb.rustdesk";
export const DEVICE_AGENT_SELF_PACKAGE = "com.hbweb.deviceagent";
export const DEVICE_AGENT_MANAGED_APPS = [
  { packageName: DEVICE_AGENT_CASHIER_PACKAGE, labelKey: "columns.cashier" },
  { packageName: DEVICE_AGENT_RUSTDESK_PACKAGE, labelKey: "columns.rustdesk" },
  { packageName: DEVICE_AGENT_SELF_PACKAGE, labelKey: "columns.agent" },
] as const;

// 管家每 15 分钟同步一次，但门店闭店时平板会关机；超过一天没有心跳才算失联，避免每天早上一片红。
export const DEVICE_AGENT_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export const DEVICE_AGENT_KIOSK_UNLOCK_ACTIONS: DeviceAgentKioskUnlockAction[] = [
  "maintenance15",
  "maintenance60",
  "maintenance240",
  "suspend",
];
// 口令字母表与开通码相同（去掉 0、1、I、O），8 位。
const KIOSK_CHALLENGE_PATTERN = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;

export type DeviceAgentDeviceStatus = "revoked" | "neverReported" | "stale" | "notOwner" | "attention" | "healthy";
export type DeviceAgentAppState = "unmanaged" | "upToDate" | "failed" | "waitingWindow" | "pending";

export function findDeviceAgentApp(device: DeviceAgentDevice, packageName: string): DeviceAgentHeartbeatApp | null {
  return device.lastHeartbeat?.apps.find((app) => app.packageName === packageName) ?? null;
}

/** 一个受管应用现在的状态；失败排在等时间段之前：失败需要人去看，等待不需要。 */
export function getDeviceAgentAppState(app: DeviceAgentHeartbeatApp | null): DeviceAgentAppState {
  if (!app || app.targetVersionCode === null) return "unmanaged";
  if (app.installedVersionCode !== null && app.installedVersionCode >= app.targetVersionCode) return "upToDate";
  if (app.lastOutcome && app.lastOutcome !== "SUCCESS" && app.lastOutcome !== "IN_FLIGHT") return "failed";
  return app.waitingForUpgradeWindow ? "waitingWindow" : "pending";
}

/** 从零点算起的分钟数 → HH:mm。 */
export function formatDeviceAgentMinutes(minutes: number): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/**
 * 丢失的平板、又没在锁机时，管家故意不进锁机，报 BLOCKED +「丢失模式中」（KioskDecider.LOST_MODE_DETAIL）。这不是故障。
 * 主后台对 BLOCKED 一律判「需处理」，所以在这里认出来。只认这一句：丢失的平板因别的原因锁不上，照样要标出来。
 */
export function isDeviceAgentKioskPausedByLostMode(device: DeviceAgentDevice): boolean {
  return device.kioskState === "BLOCKED" && device.lastHeartbeat?.kiosk?.detail?.trim() === "丢失模式中";
}

/**
 * 一台平板的总体状态，按「最需要人知道的」优先：
 * 已吊销 > 从未上报 > 失联 > 不再是设备所有者 > 有应用装不上 / 策略有问题 / 锁机需处理 / 收银端登记需处理 > 正常。
 */
export function getDeviceAgentDeviceStatus(device: DeviceAgentDevice, now = Date.now()): DeviceAgentDeviceStatus {
  if (device.revokedAtUtc) return "revoked";
  const heartbeatAt = device.lastHeartbeatAtUtc ? Date.parse(device.lastHeartbeatAtUtc) : Number.NaN;
  if (Number.isNaN(heartbeatAt)) return "neverReported";
  if (now - heartbeatAt > DEVICE_AGENT_STALE_AFTER_MS) return "stale";
  if (device.isDeviceOwner === false) return "notOwner";
  const heartbeat = device.lastHeartbeat;
  if (heartbeat && (heartbeat.policyProblems.length > 0
    || heartbeat.apps.some((app) => getDeviceAgentAppState(app) === "failed"))) {
    return "attention";
  }
  if (device.kioskNeedsAttention && !isDeviceAgentKioskPausedByLostMode(device)) return "attention";
  if (device.cashierRegister?.needsAttention) return "attention";
  return "healthy";
}

/**
 * 「收银端」这一项怎么显示（照网页端 registerLogic）。登记状态、要不要处理都由主后台判定，这里只决定用哪句话、什么颜色、ID 能不能点。
 * 旧版主后台没有这一项、或吊销前就没报过 ID 的返回 null：没什么可说，不显示。
 */
export type DeviceAgentRegisterTextKey = Exclude<DeviceAgentCashierRegisterState, "OK"> | "ONLINE" | "OFFLINE" | "NEVER_ONLINE";

export interface DeviceAgentRegisterView {
  deviceCode: string | null;
  /** ID 能不能点进「设备管理」。已吊销的只是历史，登记表里没有的点进去也是空的，都不能点。 */
  linkable: boolean;
  tone: "online" | "muted" | "warning";
  textKey: DeviceAgentRegisterTextKey;
}

export function getDeviceAgentRegisterView(device: DeviceAgentDevice): DeviceAgentRegisterView | null {
  const register = device.cashierRegister;
  if (!register || (register.state === "REVOKED" && !register.deviceCode)) return null;
  const textKey: DeviceAgentRegisterTextKey = register.state !== "OK"
    ? register.state
    : register.online
      ? "ONLINE"
      : register.lastSeenAtUtc ? "OFFLINE" : "NEVER_ONLINE";
  return {
    deviceCode: register.deviceCode,
    linkable: Boolean(register.deviceCode) && register.state !== "REVOKED" && register.state !== "NOT_REGISTERED",
    // 同一个 ID 有两条管家记录：不算要处理，但要看得出这条是旧的。
    tone: textKey === "ONLINE" ? "online" : register.needsAttention || register.state === "SUPERSEDED" ? "warning" : "muted",
    textKey,
  };
}

/**
 * 现在为什么不能下达重置锁屏密码；能下达返回 null。
 * lostMode：丢失案件开着时清密码等于放开丢失的平板，要用「已找回」解除（主后台也会拒）。
 */
export type DeviceAgentLockResetBlocker = "revoked" | "lostMode" | "pending" | "agentTooOld" | "tokenInactive";

export function getDeviceAgentLockResetBlocker(device: DeviceAgentDevice): DeviceAgentLockResetBlocker | null {
  if (device.revokedAtUtc) return "revoked";
  // 排在 pending 前面：「已找回」本身会下一条清密码指令，那时也该说「丢失模式」，不说「已经下达过」（与网页端一致）。
  if (device.lostCase) return "lostMode";
  if (device.latestLockResetCommand?.status === "Pending") return "pending";
  if (device.canResetLockPassword) return null;
  return device.lastHeartbeat?.lockReset ? "tokenInactive" : "agentTooOld";
}

export type DeviceAgentCommandStage =
  | "waiting"
  | "delivered"
  | "done"
  | "failed"
  | "unsupported"
  | "unknown"
  | "expired"
  | "cancelled";

export function getDeviceAgentCommandStage(command: DeviceAgentCommand): DeviceAgentCommandStage {
  switch (command.status) {
    case "Pending":
      return command.deliveredAtUtc ? "delivered" : "waiting";
    case "Done":
      return "done";
    case "Failed":
      return "failed";
    case "Unsupported":
      return "unsupported";
    case "Expired":
      return "expired";
    case "Cancelled":
      return "cancelled";
    default:
      return "unknown";
  }
}

// ---------- 单台平板锁机设置（设备级锁机）：与网页端 logic.ts 同一口径 ----------

export const DEVICE_AGENT_KIOSK_OVERRIDE_MODES: DeviceAgentKioskOverrideMode[] = ["follow", "lock", "unlock"];
/** 备注上限（与主后台 MaxKioskOverrideNoteLength 一致）。 */
export const DEVICE_AGENT_KIOSK_OVERRIDE_NOTE_MAX_LENGTH = 200;

/** 本机设了强制锁机 / 强制不锁，但策略里锁机总开关关着：本机设置暂不起作用（总开关是全局「一键全解」，本机设置越不过它）。 */
export function isDeviceAgentKioskOverrideInactive(
  device: Pick<DeviceAgentDevice, "kioskOverride" | "kioskEffectiveSource">,
): boolean {
  return device.kioskOverride !== "follow" && device.kioskEffectiveSource === "policyOff";
}

export type DeviceAgentKioskOverrideFormResult =
  | {
    ok: true;
    request: DeviceAgentKioskOverrideRequest;
    /** 算不算改动；没改动不让保存。 */
    changed: boolean;
    /** 换了模式。只改备注时确认框不讲「多久生效」，保存后提示「备注已保存」。 */
    modeChanged: boolean;
  }
  | { ok: false; error: "noteTooLong" };

/**
 * 选择面板的输入 → 请求体：备注去首尾空格，空的当 null；最多 200 字，按 string.length 算，与 C# 的 Length 一致。
 * 备注框每次从空开始，填的是「这次修改」的备注（与网页端一致；主后台每次保存整体替换备注）：
 * 换了模式就算改动（备注空着提交 null，旧备注随之清掉，免得跟着新设置留下过时的说明）；
 * 模式没换时，只有填了和现有备注不同的内容才算改动——空着不算，免得误把现有备注清掉。
 */
export function buildDeviceAgentKioskOverrideRequest(
  current: Pick<DeviceAgentDevice, "kioskOverride" | "kioskOverrideNote">,
  input: { mode: DeviceAgentKioskOverrideMode; note: string },
): DeviceAgentKioskOverrideFormResult {
  const note = input.note.trim();
  if (note.length > DEVICE_AGENT_KIOSK_OVERRIDE_NOTE_MAX_LENGTH) return { ok: false, error: "noteTooLong" };
  const request: DeviceAgentKioskOverrideRequest = { mode: input.mode, note: note || null };
  const modeChanged = request.mode !== current.kioskOverride;
  const changed = modeChanged || (request.note !== null && request.note !== (current.kioskOverrideNote?.trim() || null));
  return { ok: true, request, changed, modeChanged };
}

// ---------- 查找设备（立即定位 / 响铃 / 位置历史） ----------

export type DeviceAgentFindDeviceStatus = "revoked" | "notInScope" | "waitingReport" | "unavailable" | "ready";

export function getDeviceAgentFindDeviceStatus(device: DeviceAgentDevice): DeviceAgentFindDeviceStatus {
  if (device.revokedAtUtc) return "revoked";
  if (!device.findDeviceInScope) return "notInScope";
  if (!device.findDeviceReporting) return "waitingReport";
  return device.canFindDevice ? "ready" : "unavailable";
}

export const DEVICE_AGENT_FIND_COMMAND_TYPES: DeviceAgentFindCommandType[] = ["locate", "ring", "stop_ring"];

/** 指令类型原文 → 认识的查找类指令；别的（包括重置锁屏密码）返回 null。 */
export function getDeviceAgentFindCommandType(command: DeviceAgentCommand | null | undefined): DeviceAgentFindCommandType | null {
  const type = command?.type;
  return type && (DEVICE_AGENT_FIND_COMMAND_TYPES as string[]).includes(type) ? (type as DeviceAgentFindCommandType) : null;
}

/**
 * 某个查找按钮现在为什么不能点；能点返回 null。
 * 只知道「最近一条」：更早的同类指令是否还在等，由主后台判断（回 DEVICE_AGENT_COMMAND_PENDING）。
 */
export type DeviceAgentFindActionBlocker = "unavailable" | "pending";

export function getDeviceAgentFindActionBlocker(
  device: DeviceAgentDevice,
  action: DeviceAgentFindCommandType,
): DeviceAgentFindActionBlocker | null {
  if (device.revokedAtUtc || !device.canFindDevice) return "unavailable";
  const latest = device.latestFindCommand;
  return latest?.status === "Pending" && getDeviceAgentFindCommandType(latest) === action ? "pending" : null;
}

/** 查找类指令回报里认识的原因码；其余（如定位成功时的「fused 35m」）按原文当文本显示。 */
export const DEVICE_AGENT_FIND_RESULT_DETAILS = [
  "STARTED",
  "STOPPED",
  "NOT_RINGING",
  "NO_FIX",
  "LOCATION_OFF",
  "PERMISSION_DENIED",
  "AUDIO_ERROR",
  "DISABLED",
  "NOT_UNLOCKED",
  "RESULT_NOT_REPORTED",
  "CANCELLED_BY_STOP_RING",
] as const;

/** 重置锁屏密码回报里认识的原因码。 */
export const DEVICE_AGENT_LOCK_RESET_REASONS = ["NO_TOKEN", "TOKEN_NOT_ACTIVE", "REJECTED_BY_SYSTEM", "RESULT_NOT_REPORTED"] as const;

export const DEVICE_AGENT_LOCATION_ERRORS = ["PERMISSION_DENIED", "LOCATION_OFF", "NO_FIX"] as const;
export type DeviceAgentLocationError = (typeof DEVICE_AGENT_LOCATION_ERRORS)[number] | "other";

export function getDeviceAgentLocationError(code: string | null | undefined): DeviceAgentLocationError | null {
  if (!code) return null;
  return (DEVICE_AGENT_LOCATION_ERRORS as readonly string[]).includes(code) ? (code as DeviceAgentLocationError) : "other";
}

export const DEVICE_AGENT_DND_VALUES = ["OFF", "PRIORITY", "ALARMS", "NONE", "UNKNOWN"] as const;
export const DEVICE_AGENT_MEDIA_OUTPUTS = ["SPEAKER", "HDMI", "BLUETOOTH", "WIRED", "USB", "OTHER"] as const;
export const DEVICE_AGENT_RING_END_REASONS = ["TIMEOUT", "LOCAL_STOP", "REMOTE_STOP", "ERROR"] as const;
export const DEVICE_AGENT_WAKE_CHANNEL_STATES = ["CONNECTED", "BACKOFF", "OFF"] as const;
export const DEVICE_AGENT_LOCATION_REASONS = ["periodic", "locate", "lost"] as const;
export const DEVICE_AGENT_KIOSK_CHANGE_REASONS = ["POLICY", "UNLOCK_CODE", "MAINTENANCE_EXPIRED", "SELF_RELEASE", "UNAUTHORIZED", "BOOT"] as const;
export const DEVICE_AGENT_APP_OUTCOMES = [
  "SUCCESS",
  "IN_FLIGHT",
  "DOWNLOAD_FAILED",
  "ARTIFACT_REJECTED",
  "BLOCKED_BY_VERIFIER",
  "TIMED_OUT",
  "NEEDS_USER_ACTION",
  "INSTALL_FAILED",
  "UNINSTALL_FAILED",
] as const;

/** 平板上报的原文：认识的返回本身（拿去拼文案键），不认识的返回 null（调用方按原文显示，不当文案键用）。 */
export function getDeviceAgentKnownValue<T extends string>(value: string | null | undefined, known: readonly T[]): T | null {
  return value && (known as readonly string[]).includes(value) ? (value as T) : null;
}

/** 勿扰开到「完全静音」（NONE）：闹钟也不响，远程响铃很可能听不到。 */
export function isDeviceAgentSilentDnd(sound: DeviceAgentHeartbeatSound | null | undefined): boolean {
  return sound?.dnd === "NONE";
}

export type DeviceAgentRingState = "notReported" | "ringing" | "ended" | "never";

export function getDeviceAgentRingState(sound: DeviceAgentHeartbeatSound | null | undefined): DeviceAgentRingState {
  if (!sound) return "notReported";
  if (sound.ringing === true) return "ringing";
  return sound.lastRing ? "ended" : "never";
}

/**
 * 媒体音量（收银提示音走这一路）：没上报 / 静音（调到 0、媒体静音或整机静音，任一成立就听不到）/ 有声音和百分比。
 * 依据是最近一次心跳，只当提示。
 */
export type DeviceAgentMediaVolume =
  | { state: "notReported" }
  | { state: "silent" }
  | { state: "audible"; percent: number };

export function getDeviceAgentMediaVolume(sound: DeviceAgentHeartbeatSound | null | undefined): DeviceAgentMediaVolume {
  const media = sound?.media;
  if (!media) return { state: "notReported" };
  if (media.muted === true || media.masterMuted === true || media.volume === 0) return { state: "silent" };
  if (media.volume === null || media.maxVolume === null || media.volume < 0 || media.maxVolume <= 0) return { state: "notReported" };
  return { state: "audible", percent: Math.min(100, Math.round((media.volume / media.maxVolume) * 100)) };
}

/** 指令多快能到平板：唤醒通道连着时几秒内；其余要等下一轮同步，最长 15 分钟。依据是最近一次心跳，只当提示。 */
export type DeviceAgentCommandDelivery = "instant" | "nextSync";

export function getDeviceAgentCommandDelivery(
  wakeChannel: DeviceAgentHeartbeatWakeChannel | null | undefined,
): DeviceAgentCommandDelivery {
  return wakeChannel?.state === "CONNECTED" ? "instant" : "nextSync";
}

/** 一条位置记录的时间：优先平板取到位置的时间，没有就用主后台收到的时间。 */
export function getDeviceAgentLocationTime(location: DeviceAgentLocation): string | null {
  return location.capturedAtUtc ?? location.receivedAtUtc;
}

/** 最新一条带坐标的记录（接口给的是新的在前）。 */
export function findLatestDeviceAgentFix(items: DeviceAgentLocation[]): DeviceAgentLocation | null {
  return items.find((item) => item.latitude !== null && item.longitude !== null) ?? null;
}

/** 地图画不出来时的原因（有任何一条带坐标时返回 null）。 */
export type DeviceAgentNoCoordinatesReason = "noRecords" | DeviceAgentLocationError;

export function getDeviceAgentNoCoordinatesReason(items: DeviceAgentLocation[]): DeviceAgentNoCoordinatesReason | null {
  if (items.length === 0) return "noRecords";
  if (items.some((item) => item.latitude !== null && item.longitude !== null)) return null;
  return getDeviceAgentLocationError(items[0].errorCode) ?? "other";
}

export type DeviceAgentAge =
  | { unit: "justNow" }
  | { unit: "minutes" | "hours" | "days"; count: number };

/** 距今多久；没有时间或解析不了返回 null。 */
export function getDeviceAgentAge(value: string | null | undefined, now = Date.now()): DeviceAgentAge | null {
  const timestamp = value ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(timestamp)) return null;
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000);
  if (minutes < 1) return { unit: "justNow" };
  if (minutes < 60) return { unit: "minutes", count: minutes };
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? { unit: "hours", count: hours } : { unit: "days", count: Math.floor(hours / 24) };
}

/** 把店员报过来的口令收成服务端要的形状：去掉空白和连字符、转大写；不是 8 位合法字符返回 null。 */
export function normalizeDeviceAgentKioskChallenge(input: string): string | null {
  const normalized = input.replace(/[\s-]/g, "").toUpperCase();
  return KIOSK_CHALLENGE_PATTERN.test(normalized) ? normalized : null;
}

/** 应答码分成两组念：「4827 1936」。 */
export function formatDeviceAgentUnlockCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code;
}

/** 平板的型号显示：厂商 + 型号；都没有返回空串。 */
export function formatDeviceAgentModel(device: Pick<DeviceAgentDevice, "manufacturer" | "model">): string {
  return [device.manufacturer, device.model].filter(Boolean).join(" ");
}

// ---------- 查找设备 · 远程拍照 ----------

/** 主后台给的「不能拍」原因码（设备行 photoUnavailableReason、拍照前检查 unavailableReason）。 */
export const DEVICE_AGENT_PHOTO_UNAVAILABLE_REASONS = [
  "REVOKED",
  "NOT_IN_SCOPE",
  "NOT_REPORTING",
  "PERMISSION_NOT_GRANTED",
  "CAMERA_DISABLED",
  "NO_CAMERA",
] as const;
export type DeviceAgentPhotoUnavailableReason = (typeof DEVICE_AGENT_PHOTO_UNAVAILABLE_REASONS)[number];

/** 原因码 → 认识的原因；没给或认不出（含旧版主后台根本不返回）一律 other。 */
export function getDeviceAgentPhotoUnavailableReason(reason: string | null | undefined): DeviceAgentPhotoUnavailableReason | "other" {
  return getDeviceAgentKnownValue(reason, DEVICE_AGENT_PHOTO_UNAVAILABLE_REASONS) ?? "other";
}

/** 最近一条拍照指令；类型不是 photo 的不认（和 latestFindCommand 一样按类型收）。 */
export function getDeviceAgentLatestPhotoCommand(device: DeviceAgentDevice): DeviceAgentCommand | null {
  return device.latestPhotoCommand?.type === "photo" ? device.latestPhotoCommand : null;
}

/** 「拍照」按钮为什么不能点；能点返回 null。上一条还在等排在主后台的判定之前（与重置锁屏密码一致）。 */
export type DeviceAgentPhotoBlocker = "pending" | DeviceAgentPhotoUnavailableReason | "other";

export function getDeviceAgentPhotoBlocker(device: DeviceAgentDevice): DeviceAgentPhotoBlocker | null {
  if (device.revokedAtUtc) return "REVOKED";
  if (getDeviceAgentLatestPhotoCommand(device)?.status === "Pending") return "pending";
  if (device.canTakePhoto) return null;
  return getDeviceAgentPhotoUnavailableReason(device.photoUnavailableReason);
}

/** 拍照前检查之后还能不能提交：不能拍 > 已有一条在等 > 24 小时次数用完。 */
export type DeviceAgentPhotoPrecheckBlocker = "unavailable" | "pending" | "quota";

export function getDeviceAgentPhotoPrecheckBlocker(precheck: DeviceAgentPhotoPrecheck): DeviceAgentPhotoPrecheckBlocker | null {
  if (!precheck.canTakePhoto) return "unavailable";
  if (precheck.commandPending) return "pending";
  return precheck.quotaRemaining > 0 ? null : "quota";
}

export const DEVICE_AGENT_PHOTO_REASON_CODES: DeviceAgentPhotoReasonCode[] = ["NOT_FOUND_IN_STORE", "SUSPECTED_STOLEN", "OTHER"];
export const DEVICE_AGENT_PHOTO_NOTE_MIN_LENGTH = 10;
export const DEVICE_AGENT_PHOTO_NOTE_MAX_LENGTH = 200;

export type DeviceAgentPhotoFormError = "reasonRequired" | "noteTooShort" | "noteTooLong" | "acknowledgeRequired";

export type DeviceAgentPhotoFormResult =
  | { ok: true; request: DeviceAgentPhotoRequest }
  | { ok: false; errors: DeviceAgentPhotoFormError[] };

/**
 * 拍照弹层的输入 → 请求体（与主后台、网页端同一口径）：
 * 理由必选；选「其它」时说明去首尾空格后至少 10 个字，其余理由说明选填；说明任何时候最多 200 字；必须勾选知情确认。
 * 说明去首尾空格后提交，没填为 null。字数按 string.length 算，与 C# 的 Length 一致。
 */
export function buildDeviceAgentPhotoRequest(input: {
  reasonCode: DeviceAgentPhotoReasonCode | null;
  reasonNote: string;
  acknowledged: boolean;
}): DeviceAgentPhotoFormResult {
  const errors: DeviceAgentPhotoFormError[] = [];
  const reasonCode = input.reasonCode && DEVICE_AGENT_PHOTO_REASON_CODES.includes(input.reasonCode) ? input.reasonCode : null;
  const note = input.reasonNote.trim();
  if (!reasonCode) errors.push("reasonRequired");
  if (reasonCode === "OTHER" && note.length < DEVICE_AGENT_PHOTO_NOTE_MIN_LENGTH) errors.push("noteTooShort");
  if (note.length > DEVICE_AGENT_PHOTO_NOTE_MAX_LENGTH) errors.push("noteTooLong");
  if (input.acknowledged !== true) errors.push("acknowledgeRequired");
  if (errors.length > 0 || !reasonCode) return { ok: false, errors };
  return { ok: true, request: { reasonCode, reasonNote: note || null, acknowledged: true } };
}

export const DEVICE_AGENT_PHOTO_LENSES = ["front", "back"] as const;
export type DeviceAgentPhotoLens = (typeof DEVICE_AGENT_PHOTO_LENSES)[number];
/** 每只镜头的结果：拍到 / 相机被占用 / 相机出错 / 超时 / 这台没有这一朝向的镜头。 */
export const DEVICE_AGENT_PHOTO_LENS_STATUSES = ["OK", "CAMERA_IN_USE", "CAMERA_ERROR", "TIMEOUT", "NO_CAMERA"] as const;
/** 一张都没拍到时的整体原因码（RESULT_NOT_REPORTED 是主后台判定平板没报回结果）。 */
export const DEVICE_AGENT_PHOTO_FAILURE_CODES = [
  "DISABLED",
  "NOT_UNLOCKED",
  "PERMISSION_DENIED",
  "CAMERA_DISABLED",
  "NO_CAMERA",
  "FGS_NOT_ALLOWED",
  "BUSY",
  "RESULT_NOT_REPORTED",
] as const;
export interface DeviceAgentPhotoLensResult {
  lens: DeviceAgentPhotoLens;
  /** 镜头结果原文（OK / CAMERA_IN_USE …）；只当文本，认识的才翻成人话。 */
  status: string;
  dark: boolean;
}

export type DeviceAgentPhotoResultDetail =
  | { kind: "lenses"; lenses: DeviceAgentPhotoLensResult[] }
  | { kind: "code"; code: string };

const PHOTO_LENS_TOKEN = /^(front|back):([A-Z_]+)(,dark)?$/;
const PHOTO_RESULT_CODE = /^[A-Z_]+$/;

/**
 * 解析拍照指令的结果原文（平板上报，不可信）：
 * - 按镜头写：`front:OK back:CAMERA_IN_USE`、`front:OK,dark back:OK`（每只镜头最多出现一次）；
 * - 整体原因码：`DISABLED`、`NOT_UNLOCKED` …；
 * 两种都对不上返回 null，调用方按原文显示。
 */
export function parseDeviceAgentPhotoResultDetail(detail: string | null | undefined): DeviceAgentPhotoResultDetail | null {
  const text = detail?.trim();
  if (!text) return null;
  const tokens = text.split(/\s+/);
  const lenses: DeviceAgentPhotoLensResult[] = [];
  for (const token of tokens) {
    const match = PHOTO_LENS_TOKEN.exec(token);
    if (!match || lenses.some((item) => item.lens === match[1])) {
      return tokens.length === 1 && PHOTO_RESULT_CODE.test(text) ? { kind: "code", code: text } : null;
    }
    lenses.push({ lens: match[1] as DeviceAgentPhotoLens, status: match[2], dark: Boolean(match[3]) });
  }
  // 前摄在前，与管家的拍照顺序一致。
  lenses.sort((left, right) => DEVICE_AGENT_PHOTO_LENSES.indexOf(left.lens) - DEVICE_AGENT_PHOTO_LENSES.indexOf(right.lens));
  return { kind: "lenses", lenses };
}

/**
 * 拍照指令现在到哪一步（Web 同一规则）：
 * - 等平板取走 / 平板正在拍；
 * - 已拍到，照片都到了（uploaded）/ 已拍到但还有照片没传上来（waitingUpload）：照片到没到以主后台照片表为准；
 * - 拍照失败（一张都没拍到）、平板不支持、已过期、结果不明、已取消。
 */
export type DeviceAgentPhotoPhase =
  | "waiting"
  | "delivered"
  | "uploaded"
  | "waitingUpload"
  | "failed"
  | "unsupported"
  | "expired"
  | "unknown"
  | "cancelled";

export interface DeviceAgentPhotoCommandState {
  phase: DeviceAgentPhotoPhase;
  /** 平板报告拍到几张；结果原文读不懂时为 null。 */
  capturedCount: number | null;
  /** 主后台已经收到几张。 */
  uploadedCount: number;
  /** 没拍到的镜头与原因（原文）。 */
  missedLenses: { lens: DeviceAgentPhotoLens; status: string }[];
  /** 拍到了、但是黑的镜头。 */
  darkLenses: DeviceAgentPhotoLens[];
  /** 整体原因码（一张都没拍到、且不是按镜头写的）；没有为 null。 */
  failureCode: string | null;
  /** 结果原文两种格式都对不上时的原文，按文本显示。 */
  rawDetail: string | null;
}

export function getDeviceAgentPhotoCommandState(
  command: Pick<DeviceAgentCommand, "status" | "resultDetail"> & { deliveredAtUtc?: string | null },
  uploadedCount: number,
): DeviceAgentPhotoCommandState {
  const parsed = parseDeviceAgentPhotoResultDetail(command.resultDetail);
  const lenses = parsed?.kind === "lenses" ? parsed.lenses : [];
  const capturedCount = parsed?.kind === "lenses" ? lenses.filter((item) => item.status === "OK").length : null;
  const uploaded = Math.max(0, Math.floor(uploadedCount));
  const base = {
    capturedCount,
    uploadedCount: uploaded,
    missedLenses: lenses.filter((item) => item.status !== "OK").map(({ lens, status }) => ({ lens, status })),
    darkLenses: lenses.filter((item) => item.status === "OK" && item.dark).map((item) => item.lens),
    failureCode: parsed?.kind === "code" ? parsed.code : null,
    rawDetail: parsed ? null : command.resultDetail?.trim() || null,
  };
  switch (command.status) {
    case "Pending":
      return { ...base, phase: command.deliveredAtUtc ? "delivered" : "waiting" };
    case "Done": {
      // 读得懂拍到几张时，传上来的张数够了才算「已拍到」；读不懂时只要有照片到了就算。
      const complete = uploaded > 0 && (capturedCount === null || uploaded >= capturedCount);
      return { ...base, phase: complete ? "uploaded" : "waitingUpload" };
    }
    case "Failed":
      return { ...base, phase: "failed" };
    case "Unsupported":
      return { ...base, phase: "unsupported" };
    case "Expired":
      return { ...base, phase: "expired" };
    case "Cancelled":
      return { ...base, phase: "cancelled" };
    default:
      return { ...base, phase: "unknown" };
  }
}

/** 照片能不能取图看：只有 AVAILABLE 的能；删掉、到期、认不出的只列元数据。 */
export function isDeviceAgentPhotoViewable(photo: Pick<DeviceAgentPhoto, "state">): boolean {
  return photo.state === "AVAILABLE";
}

/** 一组里的照片排序：前摄在前、后摄在后，认不出的镜头放最后（保持原顺序）。 */
export function sortDeviceAgentPhotos<T extends Pick<DeviceAgentPhoto, "lens">>(photos: T[]): T[] {
  const rank = (lens: string) => {
    const index = (DEVICE_AGENT_PHOTO_LENSES as readonly string[]).indexOf(lens);
    return index === -1 ? DEVICE_AGENT_PHOTO_LENSES.length : index;
  };
  return photos
    .map((photo, index) => ({ photo, index }))
    .sort((left, right) => rank(left.photo.lens) - rank(right.photo.lens) || left.index - right.index)
    .map((item) => item.photo);
}

// ---------- 员工 App：在线判定、计数与筛选 ----------

// 管家每 15 分钟同步一次心跳：20 分钟内（一轮 + 5 分钟余量）有心跳算在线。
export const DEVICE_AGENT_ONLINE_WITHIN_MS = 20 * 60 * 1000;
// 设计稿：离线超过 1 小时标黄，1 小时内的离线（多半只是错过一两轮同步）用灰色。
export const DEVICE_AGENT_OFFLINE_WARN_AFTER_MS = 60 * 60 * 1000;

export type DeviceAgentConnectivity = "revoked" | "neverReported" | "online" | "offline" | "offlineLong";

export function getDeviceAgentConnectivity(device: DeviceAgentDevice, now = Date.now()): DeviceAgentConnectivity {
  if (device.revokedAtUtc) return "revoked";
  const heartbeatAt = device.lastHeartbeatAtUtc ? Date.parse(device.lastHeartbeatAtUtc) : Number.NaN;
  if (Number.isNaN(heartbeatAt)) return "neverReported";
  const elapsed = now - heartbeatAt;
  if (elapsed <= DEVICE_AGENT_ONLINE_WITHIN_MS) return "online";
  return elapsed > DEVICE_AGENT_OFFLINE_WARN_AFTER_MS ? "offlineLong" : "offline";
}

/** 「锁机中」：锁着（LOCKED），或凭应答码进了维护模式（锁不退）。已吊销的平板状态是旧的，不算。 */
export function isDeviceAgentKioskEngaged(device: DeviceAgentDevice): boolean {
  return !device.revokedAtUtc && (device.kioskState === "LOCKED" || device.kioskState === "MAINTENANCE");
}

/**
 * 丢失平板刚重新联网、还没人点「知道了」：这时最可能找回来，列表整张卡片标红、排最前。
 * 已点「已找回」（RELEASING）的不再提醒：只剩等平板确认。
 */
export function isDeviceAgentLostReconnectAlert(device: Pick<DeviceAgentDevice, "lostCase">): boolean {
  return device.lostCase?.status === "OPEN" && device.lostCase.reconnectUnacknowledged;
}

/**
 * 列表里的先后：重新联网没处理 > 丢失中 > 等平板确认解除 > 其余 > 已吊销。
 * 吊销了但案件还开着的照样按丢失排：它仍然是一台丢了的平板，不能沉底。
 */
function getDeviceAgentListRank(device: DeviceAgentDevice): number {
  if (isDeviceAgentLostReconnectAlert(device)) return 0;
  if (device.lostCase) return device.lostCase.status === "OPEN" ? 1 : 2;
  return device.revokedAtUtc ? 4 : 3;
}

/** 顶部计数（等于筛选）：全部 / 丢失（有开着的案件）/ 在线 / 离线 / 锁机中 / 电池异常（有未结电池告警）。 */
export const DEVICE_AGENT_LIST_FILTERS = ["all", "lost", "online", "offline", "locked", "battery"] as const;
export type DeviceAgentListFilter = (typeof DEVICE_AGENT_LIST_FILTERS)[number];

/** 列表页搜索参数 filter（如推送「每日电池汇总」带来的 filter=battery）：认识的才用，其余返回 null（按默认「全部」）。 */
export function parseDeviceAgentListFilter(value: string | null | undefined): DeviceAgentListFilter | null {
  return value && (DEVICE_AGENT_LIST_FILTERS as readonly string[]).includes(value) ? (value as DeviceAgentListFilter) : null;
}

export function matchesDeviceAgentListFilter(device: DeviceAgentDevice, filter: DeviceAgentListFilter, now = Date.now()): boolean {
  if (filter === "all") return true;
  if (filter === "lost") return device.lostCase !== null;
  if (filter === "locked") return isDeviceAgentKioskEngaged(device);
  if (filter === "battery") return isDeviceAgentBatteryAbnormal(device);
  const connectivity = getDeviceAgentConnectivity(device, now);
  if (filter === "online") return connectivity === "online";
  // 离线含从未上报：都是「现在联系不上」；已吊销的不算在线也不算离线，只在「全部」里。
  return connectivity === "offline" || connectivity === "offlineLong" || connectivity === "neverReported";
}

export function countDeviceAgentListFilters(devices: DeviceAgentDevice[], now = Date.now()): Record<DeviceAgentListFilter, number> {
  return {
    all: devices.length,
    lost: devices.filter((device) => matchesDeviceAgentListFilter(device, "lost", now)).length,
    online: devices.filter((device) => matchesDeviceAgentListFilter(device, "online", now)).length,
    offline: devices.filter((device) => matchesDeviceAgentListFilter(device, "offline", now)).length,
    locked: devices.filter((device) => matchesDeviceAgentListFilter(device, "locked", now)).length,
    battery: devices.filter((device) => matchesDeviceAgentListFilter(device, "battery", now)).length,
  };
}

/** 列表里出现过的门店号（去重、按号排序），给门店筛选用。 */
export function listDeviceAgentStoreCodes(devices: DeviceAgentDevice[]): string[] {
  return [...new Set(devices.map((device) => device.storeCode).filter(Boolean))].sort((left, right) =>
    left.localeCompare(right, "en", { numeric: true }),
  );
}

export interface DeviceAgentListQuery {
  filter: DeviceAgentListFilter;
  storeCode: string | null;
  /** 收银端 ID 或序列号的一部分。 */
  keyword: string;
}

/**
 * 筛选 + 排序：顶部计数筛选、门店、关键字（收银端 ID 或序列号，忽略大小写与空白）。
 * 有丢失案件的排最前（重新联网没处理的在最上面），已吊销的沉到最后（多半是同一台平板的旧登记），其余保持主后台的顺序（门店号、登记时间）。
 * 「电池异常」按最高级别降序（告警在前、关注在后），同级保持原顺序（与网页端一致），不按丢失排。
 */
export function filterDeviceAgentDevices(devices: DeviceAgentDevice[], query: DeviceAgentListQuery, now = Date.now()): DeviceAgentDevice[] {
  const normalize = (value: string | null | undefined) => (value ?? "").replace(/\s/g, "").toUpperCase();
  const keyword = normalize(query.keyword);
  const matched = devices.filter((device) =>
    matchesDeviceAgentListFilter(device, query.filter, now)
    && (!query.storeCode || device.storeCode === query.storeCode)
    && (!keyword || [device.cashierRegister?.deviceCode, device.serialNumber].some((value) => normalize(value).includes(keyword))),
  );
  if (query.filter === "battery") {
    const ordered = matched
      .map((device, index) => ({ device, index, severity: getDeviceAgentBatteryMaxSeverity(device) }))
      .sort((left, right) => right.severity - left.severity || left.index - right.index)
      .map((entry) => entry.device);
    return [...ordered.filter((device) => !device.revokedAtUtc), ...ordered.filter((device) => device.revokedAtUtc)];
  }
  return matched
    .map((device, index) => ({ device, index, rank: getDeviceAgentListRank(device) }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map((entry) => entry.device);
}

/** 已吊销的平板取不到新策略，落后是必然的，不再标出来（与网页端一致）。 */
export function isDeviceAgentPolicyBehind(device: DeviceAgentDevice, currentPolicyVersion: number | null | undefined): boolean {
  return Boolean(
    !device.revokedAtUtc
      && device.appliedPolicyVersion
      && currentPolicyVersion
      && device.appliedPolicyVersion < currentPolicyVersion,
  );
}

// ---------- 员工 App：OSM 瓦片拼图 ----------

export const OSM_TILE_SIZE = 256;
const OSM_MAX_ZOOM = 19;
// Web Mercator 赤道处 0 级每像素对应的米数（256 像素瓦片）。
const METERS_PER_PIXEL_AT_ZOOM_0 = 156543.03392;

/** 按精度挑缩放级别：精度越差看得越远，让精度圈落在 3×3 拼图里。没有精度按 16 级。 */
export function pickOsmZoom(accuracyMeters: number | null): number {
  if (accuracyMeters === null) return 16;
  if (accuracyMeters <= 50) return 17;
  if (accuracyMeters <= 150) return 16;
  if (accuracyMeters <= 400) return 15;
  if (accuracyMeters <= 1000) return 14;
  if (accuracyMeters <= 3000) return 13;
  return 12;
}

export interface OsmTile {
  key: string;
  url: string;
  /** 在拼图里的位置（瓦片显示尺寸的整数倍）。 */
  left: number;
  top: number;
}

export interface OsmMosaic {
  zoom: number;
  /** 单块瓦片的显示边长：不小于 256，也要够大，3×3 才能盖满视口。 */
  tileSize: number;
  /** 拼图左上角相对视口的偏移：让定位点正好落在视口中心。 */
  offsetLeft: number;
  offsetTop: number;
  tiles: OsmTile[];
  /** 精度圈半径（显示像素）；没有精度为 0。 */
  accuracyRadius: number;
}

/**
 * 以定位点为中心拼 3×3 张 OSM 瓦片（tile.openstreetmap.org，Web Mercator）。
 * 纯计算：不发请求。横向越过 ±180° 时瓦片号取模回绕；纵向越界的瓦片不画（底色露出来）。
 */
export function buildOsmMosaic(input: {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  viewportWidth: number;
  viewportHeight: number;
  zoom?: number;
}): OsmMosaic {
  const zoom = Math.min(OSM_MAX_ZOOM, Math.max(0, Math.round(input.zoom ?? pickOsmZoom(input.accuracyMeters))));
  const tileCount = 2 ** zoom;
  // 3×3 拼图中心那块的任意位置都要能放到视口中心，所以瓦片边长至少是视口宽高的一半。
  const tileSize = Math.max(OSM_TILE_SIZE, Math.ceil(input.viewportWidth / 2), Math.ceil(input.viewportHeight / 2));
  const scale = tileSize / OSM_TILE_SIZE;

  // 世界像素坐标（以 256 像素瓦片计）。
  const latRad = (Math.max(-85.05112878, Math.min(85.05112878, input.latitude)) * Math.PI) / 180;
  const worldX = ((input.longitude + 180) / 360) * OSM_TILE_SIZE * tileCount;
  const worldY = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * OSM_TILE_SIZE * tileCount;
  const centerTileX = Math.floor(worldX / OSM_TILE_SIZE);
  const centerTileY = Math.floor(worldY / OSM_TILE_SIZE);

  // 定位点在拼图里的位置（显示像素）：拼图从 (中心瓦片 - 1) 开始。
  const pointX = (worldX - (centerTileX - 1) * OSM_TILE_SIZE) * scale;
  const pointY = (worldY - (centerTileY - 1) * OSM_TILE_SIZE) * scale;

  const tiles: OsmTile[] = [];
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      const tileY = centerTileY - 1 + row;
      if (tileY < 0 || tileY >= tileCount) continue;
      const tileX = (((centerTileX - 1 + column) % tileCount) + tileCount) % tileCount;
      tiles.push({
        key: `${zoom}/${tileX}/${tileY}`,
        url: `https://tile.openstreetmap.org/${zoom}/${tileX}/${tileY}.png`,
        left: column * tileSize,
        top: row * tileSize,
      });
    }
  }

  const metersPerPixel = (METERS_PER_PIXEL_AT_ZOOM_0 * Math.cos(latRad)) / tileCount / scale;
  return {
    zoom,
    tileSize,
    offsetLeft: input.viewportWidth / 2 - pointX,
    offsetTop: input.viewportHeight / 2 - pointY,
    tiles,
    accuracyRadius: input.accuracyMeters && metersPerPixel > 0 ? input.accuracyMeters / metersPerPixel : 0,
  };
}

// ---------- 员工 App：系统地图导航 ----------

/**
 * 「用地图 App 导航」的链接：iOS 走 Apple 地图，安卓走 geo: 让系统挑地图 App；打不开时退回网页版 Google 地图。
 * 只带坐标，不带门店名之类的文字。
 */
export function buildDeviceAgentMapLinks(platform: string, latitude: number, longitude: number): { primary: string; fallback: string } {
  const coordinate = `${latitude.toFixed(6)},${longitude.toFixed(6)}`;
  const fallback = `https://www.google.com/maps/search/?api=1&query=${coordinate}`;
  if (platform === "ios") {
    return { primary: `http://maps.apple.com/?ll=${coordinate}&q=${coordinate}`, fallback };
  }
  return { primary: `geo:${coordinate}?q=${coordinate}`, fallback };
}

// ---------- 员工 App：错误码 ----------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/**
 * 取出错误里的业务错误码（DEVICE_AGENT_*）：
 * - 200 + success=false 由信封解包抛出，错误码在 error.code；
 * - 400 / 403 / 404 / 409 走 axios 错误，错误码在 response.data.errorCode。
 */
export function getDeviceAgentErrorCode(error: unknown): string | null {
  const record = asRecord(error);
  if (!record) return null;
  const direct = record.code ?? record.errorCode;
  if (typeof direct === "string" && direct.startsWith("DEVICE_AGENT_")) return direct;
  const body = asRecord(asRecord(record.response)?.data);
  const fromBody = body?.errorCode ?? body?.ErrorCode ?? body?.code;
  return typeof fromBody === "string" && fromBody.trim() ? fromBody.trim() : null;
}

/** 错误码 → 文案键；没有对应文案的回退到调用方给的通用提示，不把服务端文案和错误码透传到界面（与网页端一致）。 */
export function resolveDeviceAgentErrorKey(error: unknown, fallbackKey: string, knownKeys: Record<string, string>): string {
  const code = getDeviceAgentErrorCode(error);
  return (code && knownKeys[code]) || fallbackKey;
}
