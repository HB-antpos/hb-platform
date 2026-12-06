// 设备管家的展示规则（纯函数，不依赖 React Native）：标签色调、文案键、时间格式。
// 文案键都在 deviceAgent 命名空间下，与网页端 deviceAgentMessages 同一套键（电池一节 battery.* 是员工 App 自己的键，措辞照网页端）。
import {
  getDeviceAgentBatteryAlertType,
  getDeviceAgentBatteryCellState,
  getDeviceAgentBatteryCodeKey,
  getDeviceAgentBatterySummary,
  getDeviceAgentOpenBatteryAlerts,
  getDeviceAgentPlugSources,
  type DeviceAgentBatteryCodeField,
} from "./battery-logic";
import {
  DEVICE_AGENT_PHOTO_FAILURE_CODES,
  DEVICE_AGENT_PHOTO_LENS_STATUSES,
  DEVICE_AGENT_PHOTO_LENSES,
  getDeviceAgentAge,
  getDeviceAgentCommandDelivery,
  getDeviceAgentConnectivity,
  getDeviceAgentFindDeviceStatus,
  getDeviceAgentKnownValue,
  getDeviceAgentRegisterView,
  isDeviceAgentKioskOverrideInactive,
  isDeviceAgentKioskPausedByLostMode,
  type DeviceAgentAge,
  type DeviceAgentCommandStage,
  type DeviceAgentPhotoCommandState,
  type DeviceAgentPhotoPhase,
} from "./logic";
import type { DeviceAgentBatteryAlertSeverity, DeviceAgentDevice, DeviceAgentKioskOverrideMode, DeviceAgentKioskState } from "./types";

export type DeviceAgentTone = "ok" | "warn" | "info" | "muted" | "danger";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export interface DeviceAgentTagModel {
  tone: DeviceAgentTone;
  label: string;
  icon?: string;
}

/** 「3 分钟前」「刚刚」；没有时间返回「从未」。 */
export function formatDeviceAgentAge(age: DeviceAgentAge | null, t: Translate): string {
  if (!age) return t("deviceAgent:age.never");
  return age.unit === "justNow" ? t("deviceAgent:age.justNow") : t(`deviceAgent:age.${age.unit}`, { count: age.count });
}

const pad = (value: number) => String(value).padStart(2, "0");

function toDate(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === "" || value === 0) return null;
  const timestamp = typeof value === "number" ? value : Date.parse(value);
  return Number.isNaN(timestamp) ? null : new Date(timestamp);
}

/** 本机时间「12-06」；没有时间返回「—」。 */
export function formatDeviceAgentDate(value: string | number | null | undefined): string {
  const date = toDate(value);
  return date ? `${pad(date.getMonth() + 1)}-${pad(date.getDate())}` : "—";
}

/** 本机时间：今天的只写「18:42」，其余「12-05 18:42」；没有时间返回「—」。 */
export function formatDeviceAgentDateTime(value: string | number | null | undefined, now = new Date()): string {
  const date = toDate(value);
  if (!date) return "—";
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  return sameDay ? time : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
}

/** 卡片右上角的在线状态：在线绿；离线 1 小时内灰、超过 1 小时黄；未上报灰；已吊销灰。 */
export function getDeviceAgentConnectivityTag(device: DeviceAgentDevice, t: Translate, now = Date.now()): DeviceAgentTagModel {
  const connectivity = getDeviceAgentConnectivity(device, now);
  const age = formatDeviceAgentAge(getDeviceAgentAge(device.lastHeartbeatAtUtc, now), t);
  switch (connectivity) {
    case "revoked":
      return { tone: "muted", label: t("deviceAgent:connectivity.revoked"), icon: "cancel" };
    case "neverReported":
      return { tone: "muted", label: t("deviceAgent:connectivity.neverReported"), icon: "help-circle-outline" };
    case "online":
      return { tone: "ok", label: t("deviceAgent:connectivity.online", { age }), icon: "circle-medium" };
    case "offlineLong":
      return { tone: "warn", label: t("deviceAgent:connectivity.offline", { age }), icon: "alert-circle-outline" };
    default:
      return { tone: "muted", label: t("deviceAgent:connectivity.offline", { age }), icon: "circle-outline" };
  }
}

const KIOSK_TONES: Record<DeviceAgentKioskState, DeviceAgentTone> = {
  OFF: "muted",
  LOCKED: "info",
  GRACE: "muted",
  PENDING_HOME: "info",
  MAINTENANCE: "warn",
  SUSPENDED: "warn",
  SELF_RELEASED: "danger",
  BLOCKED: "danger",
  FAILED: "danger",
};

/** 锁机状态标签。主后台判定「需处理」时一律红色（与网页端一致）；没上报过返回 null。 */
export function getDeviceAgentKioskTag(device: DeviceAgentDevice, t: Translate): DeviceAgentTagModel | null {
  const state = device.kioskState;
  if (!state) return null;
  // 丢失期间故意不进锁机，不是「锁不上」，不标红。
  if (isDeviceAgentKioskPausedByLostMode(device)) {
    return { tone: "muted", label: t("deviceAgent:kiosk.lostPaused"), icon: "lock-open-variant-outline" };
  }
  return {
    tone: device.kioskNeedsAttention ? "danger" : KIOSK_TONES[state],
    label: t(`deviceAgent:kiosk.state.${state}`),
    icon: state === "OFF" || state === "SUSPENDED" || state === "SELF_RELEASED" ? "lock-open-variant-outline" : "lock-outline",
  };
}

const KIOSK_OVERRIDE_TONES: Record<DeviceAgentKioskOverrideMode, DeviceAgentTone> = {
  follow: "muted",
  // 强制锁机同「已锁」的蓝；强制不锁是逃出锁机的例外，用黄提醒。
  lock: "info",
  unlock: "warn",
};

/** 本机锁机设置的标签（锁机页卡片右上角）：跟随策略灰；强制锁机蓝、强制不锁黄；总开关关着、本机设置不起作用时一律灰。 */
export function getDeviceAgentKioskOverrideModeTag(device: DeviceAgentDevice, t: Translate): DeviceAgentTagModel {
  const mode = device.kioskOverride;
  return {
    tone: isDeviceAgentKioskOverrideInactive(device) ? "muted" : KIOSK_OVERRIDE_TONES[mode],
    label: t(`deviceAgent:kioskOverride.mode.${mode}`),
    icon: mode === "unlock" ? "lock-open-variant-outline" : mode === "lock" ? "lock-outline" : "file-cog-outline",
  };
}

/** 列表卡片在锁机状态旁标「本机强制」：只有强制锁机 / 强制不锁才标；已吊销的不标（卡片本来就不显示标签）。 */
export function getDeviceAgentKioskOverrideTag(device: DeviceAgentDevice, t: Translate): DeviceAgentTagModel | null {
  if (device.revokedAtUtc || device.kioskOverride === "follow") return null;
  return {
    tone: isDeviceAgentKioskOverrideInactive(device) ? "muted" : KIOSK_OVERRIDE_TONES[device.kioskOverride],
    label: t(`deviceAgent:kioskOverride.tag.${device.kioskOverride}`),
    icon: "cellphone-cog",
  };
}

/** 「实际生效」一行（总部要求这台平板锁不锁）：「锁 · 本机强制」「不锁 · 策略里锁机总开关关着」。平板此刻锁没锁另看 kioskState。 */
export function formatDeviceAgentKioskEffective(device: DeviceAgentDevice, t: Translate): string {
  return t("deviceAgent:kioskOverride.effectiveLine", {
    value: t(`deviceAgent:kioskOverride.effectiveValue.${device.kioskEffectiveLocked ? "locked" : "unlocked"}`),
    source: t(`deviceAgent:kioskOverride.source.${device.kioskEffectiveSource}`),
  });
}

/** 卡片上的「能否查找」：可查找（唤醒通道连着时注明秒级送达）/ 未开查找 / 等上报；已吊销不显示。 */
export function getDeviceAgentFindTag(device: DeviceAgentDevice, t: Translate): DeviceAgentTagModel | null {
  const status = getDeviceAgentFindDeviceStatus(device);
  if (status === "revoked") return null;
  if (status === "ready") {
    const instant = getDeviceAgentCommandDelivery(device.lastHeartbeat?.wakeChannel) === "instant";
    return { tone: "ok", label: t(instant ? "deviceAgent:card.findInstant" : "deviceAgent:card.findReady"), icon: "map-marker-radius-outline" };
  }
  if (status === "notInScope") {
    return { tone: "muted", label: t("deviceAgent:card.findOff"), icon: "map-marker-off-outline" };
  }
  return { tone: "muted", label: t("deviceAgent:card.findWaiting"), icon: "map-marker-question-outline" };
}

/** 指令阶段的色调：做成绿；没做成 / 平板不支持红；过期 / 结果不明黄；等待中蓝；取消灰。 */
export const DEVICE_AGENT_COMMAND_STAGE_TONES: Record<DeviceAgentCommandStage, DeviceAgentTone> = {
  waiting: "info",
  delivered: "info",
  done: "ok",
  failed: "danger",
  unsupported: "danger",
  unknown: "warn",
  expired: "warn",
  cancelled: "muted",
};

/** 「1042 · Lenovo」；厂商没报时用型号，都没有只写门店号。 */
export function formatDeviceAgentTitle(device: DeviceAgentDevice): string {
  const name = device.manufacturer || device.model;
  return name ? `${device.storeCode} · ${name}` : device.storeCode;
}

/** 主后台的业务错误码 → 文案键（errors.*）；没有列出的回退到各动作自己的「失败，请稍后重试」。 */
export const DEVICE_AGENT_ERROR_KEYS: Record<string, string> = Object.fromEntries(
  [
    "DEVICE_AGENT_INVALID_REQUEST",
    "DEVICE_AGENT_DEVICE_NOT_FOUND",
    "DEVICE_AGENT_DEVICE_REVOKED",
    "DEVICE_AGENT_LOCK_RESET_UNAVAILABLE",
    "DEVICE_AGENT_COMMAND_PENDING",
    "DEVICE_AGENT_FIND_DEVICE_UNAVAILABLE",
    // 远程拍照（下指令、取图）
    "DEVICE_AGENT_PHOTO_UNAVAILABLE",
    "DEVICE_AGENT_PHOTO_QUOTA_EXCEEDED",
    "DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE",
    "DEVICE_AGENT_PHOTO_NOT_FOUND",
    // 本机锁机设置没存进去（可重试）
    "DEVICE_AGENT_KIOSK_OVERRIDE_SAVE_FAILED",
    // 丢失模式
    "DEVICE_AGENT_LOST_MODE_UNAVAILABLE",
    "DEVICE_AGENT_LOST_MODE_ACTIVE",
    "DEVICE_AGENT_LOST_CASE_NOT_FOUND",
    "DEVICE_AGENT_LOST_CASE_STATE",
    "DEVICE_AGENT_LOST_PIN_UNAVAILABLE",
    "DEVICE_AGENT_LOST_AUTO_PHOTO_UNAVAILABLE",
    "DEVICE_AGENT_LOST_SAVE_FAILED",
  ].map((code) => [code, `deviceAgent:errors.${code}`]),
);

/** 拍照指令阶段的色调：照片都到了绿；等待 / 正在拍 / 等上传蓝；失败、不支持红；过期、结果不明黄；取消灰。 */
export const DEVICE_AGENT_PHOTO_PHASE_TONES: Record<DeviceAgentPhotoPhase, DeviceAgentTone> = {
  waiting: "info",
  delivered: "info",
  uploaded: "ok",
  waitingUpload: "info",
  failed: "danger",
  unsupported: "danger",
  expired: "warn",
  unknown: "warn",
  cancelled: "muted",
};

export interface DeviceAgentPhotoSummary {
  tone: DeviceAgentTone;
  /** 一句话结论：「已拍到 2 张」「已拍到，等平板上传」「拍照失败：相机被占用」等。 */
  label: string;
  /** 补充说明：哪只镜头没拍到、哪张是黑的、读不懂的结果原文。 */
  lines: string[];
}

/** 拍照指令状态 → 结论与补充说明（Web 同一规则）。平板上报的原文认识的翻成人话，不认识的原样显示。 */
export function describeDeviceAgentPhotoState(state: DeviceAgentPhotoCommandState, t: Translate): DeviceAgentPhotoSummary {
  const lensName = (lens: string) => {
    const known = getDeviceAgentKnownValue(lens, DEVICE_AGENT_PHOTO_LENSES);
    return known ? t(`deviceAgent:photo.lens.${known}`) : lens;
  };
  const lensStatus = (status: string) => {
    const known = getDeviceAgentKnownValue(status, DEVICE_AGENT_PHOTO_LENS_STATUSES);
    return known ? t(`deviceAgent:photo.lensStatus.${known}`) : status;
  };
  const failureText = (code: string) => {
    const known = getDeviceAgentKnownValue(code, DEVICE_AGENT_PHOTO_FAILURE_CODES);
    return known ? t(`deviceAgent:photo.failure.${known}`) : code;
  };

  let label: string;
  switch (state.phase) {
    case "uploaded":
      label = t("deviceAgent:photo.phase.uploaded", { count: state.uploadedCount });
      break;
    case "waitingUpload":
      label = state.uploadedCount > 0 && state.capturedCount !== null
        ? t("deviceAgent:photo.phase.partialUpload", { uploaded: state.uploadedCount, captured: state.capturedCount })
        : t("deviceAgent:photo.phase.waitingUpload");
      break;
    case "failed": {
      // 一张都没拍到：整体原因码 > 每只镜头各自的原因 > 原文 > 原因不明。
      const reason = state.failureCode
        ? failureText(state.failureCode)
        : state.missedLenses.length > 0
          ? state.missedLenses
            .map((item) => t("deviceAgent:photo.lensLine", { lens: lensName(item.lens), status: lensStatus(item.status) }))
            .join(t("deviceAgent:photo.listSeparator"))
          : state.rawDetail ?? t("deviceAgent:photo.unknownReason");
      label = t("deviceAgent:photo.phase.failed", { reason });
      break;
    }
    default:
      label = t(`deviceAgent:photo.phase.${state.phase}`);
  }

  const lines: string[] = [];
  if (state.phase !== "failed") {
    for (const item of state.missedLenses) {
      lines.push(t("deviceAgent:photo.missedLine", { lens: lensName(item.lens), status: lensStatus(item.status) }));
    }
    const detail = state.failureCode ? failureText(state.failureCode) : state.rawDetail;
    if (detail) lines.push(t("deviceAgent:photo.rawLine", { detail }));
  }
  if (state.darkLenses.length > 0) {
    lines.push(t("deviceAgent:photo.darkLine", { lenses: state.darkLenses.map(lensName).join(t("deviceAgent:photo.lensJoiner")) }));
  }
  return { tone: DEVICE_AGENT_PHOTO_PHASE_TONES[state.phase], label, lines };
}

// ---------- 电池 ----------

/** 电池告警级别的色调：1 关注橙色、2 告警红色（与网页端 orange / red 对应）。 */
export const DEVICE_AGENT_BATTERY_SEVERITY_TONES: Record<DeviceAgentBatteryAlertSeverity, DeviceAgentTone> = {
  1: "warn",
  2: "danger",
};

/** 告警类型的文字：认识的翻成人话，认不出的（新版主后台加了类型）按原文显示。 */
export function formatDeviceAgentBatteryAlertType(alertType: string, t: Translate): string {
  const known = getDeviceAgentBatteryAlertType(alertType);
  return known ? t(`deviceAgent:battery.alertType.${known}`) : alertType;
}

/** 枚举字段：认识的取值翻成人话，认不出的写「未知取值（n）」，不把平板上报的数字当文案键用。 */
export function formatDeviceAgentBatteryCode(field: DeviceAgentBatteryCodeField, value: number, t: Translate): string {
  const key = getDeviceAgentBatteryCodeKey(field, value);
  return key ? t(`deviceAgent:battery.values.${field}.${key}`) : t("deviceAgent:battery.unknownCode", { value });
}

/** 插电类型：「交流」「USB + 无线」；0 为「未插电」；读不到返回 null。 */
export function formatDeviceAgentPlugType(plugged: number | null | undefined, t: Translate): string | null {
  const sources = getDeviceAgentPlugSources(plugged);
  if (sources === null) return null;
  return sources.length === 0
    ? t("deviceAgent:battery.plugSource.none")
    : sources.map((source) => t(`deviceAgent:battery.plugSource.${source}`)).join(" + ");
}

export interface DeviceAgentBatteryLineModel {
  text: string;
  icon: string;
  /** 没有电池数据（管家过旧 / 读不懂）时灰字。 */
  muted: boolean;
}

/**
 * 卡片上的电池一行：「87% · 插电 · 34.5 ℃」；管家版本过旧写「无电池数据（管家版本过旧）」，读不懂写「电池数据读不懂」。
 * 已吊销、从未上报的不显示（返回 null）。
 */
export function getDeviceAgentBatteryLine(device: DeviceAgentDevice, t: Translate): DeviceAgentBatteryLineModel | null {
  if (device.revokedAtUtc) return null;
  const state = getDeviceAgentBatteryCellState(device);
  if (state === "neverReported") return null;
  const current = device.lastHeartbeat?.battery?.current ?? null;
  if (state !== "ok" || !current) {
    return {
      text: t(state === "unreadable" ? "deviceAgent:battery.unreadable" : "deviceAgent:battery.notReported"),
      icon: "battery-unknown",
      muted: true,
    };
  }
  const summary = getDeviceAgentBatterySummary(current);
  const text = [
    summary.level,
    summary.plugged === null ? null : t(`deviceAgent:battery.plugged.${summary.plugged ? "yes" : "no"}`),
    summary.temperature,
  ].filter(Boolean).join(" · ");
  return {
    text: text || "—",
    icon: summary.plugged ? "battery-charging-outline" : "battery-outline",
    muted: false,
  };
}

/** 卡片上的告警标签：取最严重的一条（类型 + 颜色），多条时写「+N」；没有未结告警或已吊销返回 null。 */
export function getDeviceAgentBatteryAlertTag(device: DeviceAgentDevice, t: Translate): DeviceAgentTagModel | null {
  if (device.revokedAtUtc) return null;
  const alerts = getDeviceAgentOpenBatteryAlerts(device);
  const top = alerts[0];
  if (!top) return null;
  const label = formatDeviceAgentBatteryAlertType(top.alertType, t);
  return {
    tone: DEVICE_AGENT_BATTERY_SEVERITY_TONES[top.severity],
    label: alerts.length > 1 ? `${label} +${alerts.length - 1}` : label,
    icon: "battery-alert-variant-outline",
  };
}

// ───────────── 收银端 ─────────────

export interface DeviceAgentRegisterCardModel {
  deviceCode: string | null;
  tone: "online" | "muted" | "warning";
  text: string;
}

/**
 * 卡片上的收银端一行：ID + 一句很短的状态（手机窄，整句解释在详情「状态」页签）。
 * 还没报上来的不分原因，只写「收银端还没报上来」；没什么可说的返回 null。
 */
export function getDeviceAgentRegisterCard(device: DeviceAgentDevice, t: Translate, now = Date.now()): DeviceAgentRegisterCardModel | null {
  const view = getDeviceAgentRegisterView(device);
  if (!view) return null;
  return {
    deviceCode: view.deviceCode,
    tone: view.tone,
    text: view.deviceCode
      ? t(`deviceAgent:register.card.${view.textKey}`, {
        age: formatDeviceAgentAge(getDeviceAgentAge(device.cashierRegister?.lastSeenAtUtc, now), t),
      })
      : t("deviceAgent:register.notReported"),
  };
}

export interface DeviceAgentRegisterDetailModel extends DeviceAgentRegisterCardModel {
  linkable: boolean;
  /** 「收银 App 08:21 报给管家」；没报过为 null。 */
  reportedAt: string | null;
}

/** 详情「收银端 ID」一行：ID、整句状态（哪里不对、去哪里改）、收银 App 什么时候报的。 */
export function getDeviceAgentRegisterDetail(device: DeviceAgentDevice, t: Translate, now = Date.now()): DeviceAgentRegisterDetailModel | null {
  const view = getDeviceAgentRegisterView(device);
  const register = device.cashierRegister;
  if (!view || !register) return null;
  return {
    deviceCode: view.deviceCode,
    linkable: view.linkable,
    tone: view.tone,
    text: t(`deviceAgent:register.detail.${view.textKey}`, {
      age: formatDeviceAgentAge(getDeviceAgentAge(register.lastSeenAtUtc, now), t),
      registerStore: register.storeCode || "—",
      deviceStore: device.storeCode || "—",
      installed: register.installedAppVersionCode ?? "—",
      minimum: register.minimumAppVersionCode ?? "—",
    }),
    reportedAt: register.reportedAtUtc
      ? t("deviceAgent:register.reportedAt", { time: formatDeviceAgentDateTime(register.reportedAtUtc, new Date(now)) })
      : null,
  };
}
