// 丢失模式的展示规则（纯函数，不依赖 React Native）：标签、平板执行情况、时间线、自动拍照的说法。
// 平板上报的代码、事件说明认识的翻成人话，不认识的原样显示，不拿去拼文案键。
import {
  DEVICE_AGENT_PHOTO_REASON_CODES,
  getDeviceAgentAge,
  getDeviceAgentKnownValue,
  getDeviceAgentPhotoUnavailableReason,
  isDeviceAgentKioskEngaged,
  isDeviceAgentLostReconnectAlert,
} from "./logic";
import {
  DEVICE_AGENT_LOST_EVENT_TYPES,
  DEVICE_AGENT_LOST_FOUND_REASONS,
  DEVICE_AGENT_LOST_NOTIFIED_TYPES,
  DEVICE_AGENT_LOST_PHOTO_SKIP_REASONS,
  DEVICE_AGENT_LOST_PIN_ERRORS,
  DEVICE_AGENT_LOST_REASON_CODES,
  DEVICE_AGENT_LOST_SERVICE_STATES,
  DEVICE_AGENT_PHOTO_AUTO_REASON_CODE,
  DEVICE_AGENT_PHOTO_AUTO_REQUESTER,
  getDeviceAgentLostAutoPhotoState,
  isDeviceAgentLostReportCurrent,
  parseDeviceAgentLostEventDetail,
  type DeviceAgentLostPhase,
} from "./lost-logic";
import { formatDeviceAgentAge, formatDeviceAgentDateTime, type DeviceAgentTagModel, type DeviceAgentTone } from "./presentation";
import type { DeviceAgentDevice, DeviceAgentLostCase, DeviceAgentLostCaseDetail, DeviceAgentLostEvent } from "./types";

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 丢失中一律红；等平板解除不再是警报，用蓝；已结案灰。 */
export const DEVICE_AGENT_LOST_PHASE_TONES: Record<DeviceAgentLostPhase, DeviceAgentTone> = {
  waiting: "danger",
  pinSet: "danger",
  locked: "danger",
  releasing: "info",
  closed: "muted",
};

export interface DeviceAgentLostCardModel {
  tag: DeviceAgentTagModel;
  /** 标签下面的一行：重新联网没处理时说这件事，否则写最近联系。 */
  line: string;
  /** 整张卡片标红：平板重新联网了，还没人点「知道了」。 */
  alert: boolean;
}

/** 列表卡片上的丢失标签；没有开着的案件返回 null。 */
export function getDeviceAgentLostCard(device: DeviceAgentDevice, t: Translate, now = Date.now()): DeviceAgentLostCardModel | null {
  const lostCase = device.lostCase;
  if (!lostCase) return null;
  const alert = isDeviceAgentLostReconnectAlert(device);
  const open = lostCase.status === "OPEN";
  return {
    tag: {
      tone: open ? "danger" : "info",
      label: t(open ? "deviceAgent:lost.tag.open" : "deviceAgent:lost.tag.releasing"),
      icon: open ? "map-marker-alert-outline" : "progress-clock",
    },
    line: alert
      ? t("deviceAgent:lost.card.reconnected", { age: formatDeviceAgentAge(getDeviceAgentAge(lostCase.lastReconnectAtUtc, now), t) })
      : t("deviceAgent:lost.card.lastContact", { age: formatDeviceAgentAge(getDeviceAgentAge(lostCase.lastContactAtUtc, now), t) }),
    alert,
  };
}

function translateKnown<T extends string>(value: string | null, known: readonly T[], keyPrefix: string, t: Translate): string | null {
  const match = getDeviceAgentKnownValue(value, known);
  return match ? t(`${keyPrefix}.${match}`) : value;
}

export function formatDeviceAgentLostReason(reasonCode: string | null, t: Translate): string {
  return translateKnown(reasonCode, DEVICE_AGENT_LOST_REASON_CODES, "deviceAgent:lost.reasons", t) ?? "—";
}

export function formatDeviceAgentLostFoundReason(reason: string | null, t: Translate): string {
  return translateKnown(reason, DEVICE_AGENT_LOST_FOUND_REASONS, "deviceAgent:lost.foundReasons", t) ?? "—";
}

function formatPinError(code: string | null, t: Translate): string {
  return translateKnown(code, DEVICE_AGENT_LOST_PIN_ERRORS, "deviceAgent:lost.pinErrors", t) ?? t("deviceAgent:lost.agent.unknownReason");
}

/** 自动拍照一行：开没开、到什么时候停、最近一次什么时候拍的。 */
export function formatDeviceAgentLostAutoPhoto(
  lostCase: Pick<DeviceAgentLostCase, "status" | "autoPhoto" | "autoPhotoUntilUtc" | "lastAutoPhotoAtUtc">,
  t: Translate,
  now = Date.now(),
): string {
  const state = getDeviceAgentLostAutoPhotoState(lostCase, now);
  return [
    t(`deviceAgent:lost.autoPhotoState.${state}`, { at: formatDeviceAgentDateTime(lostCase.autoPhotoUntilUtc) }),
    lostCase.lastAutoPhotoAtUtc ? t("deviceAgent:lost.rows.lastAutoPhoto", { at: formatDeviceAgentDateTime(lostCase.lastAutoPhotoAtUtc) }) : null,
  ].filter(Boolean).join(" · ");
}

function formatInterval(seconds: number | null, t: Translate): string | null {
  if (!seconds) return null;
  return seconds < 60
    ? t("deviceAgent:lost.agent.everySeconds", { count: seconds })
    : t("deviceAgent:lost.agent.everyMinutes", { count: Math.round(seconds / 60) });
}

export interface DeviceAgentLostAgentModel {
  /** 为空 = 平板还没回报这个案件。 */
  rows: { label: string; value: string }[];
  /** 要人注意的几句（没解锁过、锁屏可能不出来、PIN 清不掉）。 */
  warnings: string[];
}

/**
 * 平板自己报的执行情况。只有这份上报说的就是这个案件时才列（见 isDeviceAgentLostReportCurrent）：
 * 上一个案件的「已锁」不能当成这个案件的。锁屏时间以主后台案件上记的为准。
 */
export function describeDeviceAgentLostAgent(
  lostCase: DeviceAgentLostCaseDetail,
  device: DeviceAgentDevice,
  t: Translate,
  now = Date.now(),
): DeviceAgentLostAgentModel {
  const agent = lostCase.agent;
  if (!isDeviceAgentLostReportCurrent(agent, lostCase.caseId)) return { rows: [], warnings: [] };
  const key = (name: string) => `deviceAgent:lost.agent.${name}`;

  const pin = agent.pinApplied
    ? t(key("pinApplied"))
    : agent.pinError
      ? t(key("pinFailed"), { reason: formatPinError(agent.pinError, t) })
      : t(key("pinNotApplied"));
  const message = agent.lockInfoApplied === null
    ? "—"
    : !agent.lockInfoApplied
      ? t(key("messageNotShown"))
      : agent.rev !== null && agent.rev < lostCase.rev
        ? t(key("messageStale"))
        : t(key("messageShown"));
  const rows = [
    { label: t(key("reported")), value: formatDeviceAgentAge(getDeviceAgentAge(agent.reportedAtUtc, now), t) },
    { label: t(key("pin")), value: pin },
    {
      label: t(key("lock")),
      value: lostCase.lockedAtUtc ? t(key("locked"), { at: formatDeviceAgentDateTime(lostCase.lockedAtUtc) }) : t(key("notLocked")),
    },
    { label: t(key("message")), value: message },
  ];
  if (!lostCase.trackLocation) {
    rows.push({ label: t(key("service")), value: t(key("notTracked")) });
  } else {
    const service = translateKnown(agent.service, DEVICE_AGENT_LOST_SERVICE_STATES, key("services"), t);
    const interval = agent.service === "RUNNING" ? formatInterval(agent.intervalSeconds, t) : null;
    rows.push(
      { label: t(key("service")), value: [service, interval].filter(Boolean).join(" · ") || "—" },
      { label: t(key("lastFix")), value: formatDeviceAgentDateTime(agent.lastFixAtUtc) },
      {
        label: t(key("queued")),
        value: agent.queued === null
          ? "—"
          : agent.queued === 0
            ? t(key("queuedNone"))
            : agent.oldestQueuedAtUtc
              ? t(key("queuedSince"), { count: agent.queued, at: formatDeviceAgentDateTime(agent.oldestQueuedAtUtc) })
              : t(key("queuedValue"), { count: agent.queued }),
      },
    );
  }

  const warnings: string[] = [];
  if (agent.userUnlocked === false) warnings.push(t(key("notUnlocked")));
  // 锁机中不开放锁屏时，设了 PIN 屏幕也不会锁；没在锁机的平板这一项没有意义。
  if (agent.keyguardInLockTask === false && isDeviceAgentKioskEngaged(device)) warnings.push(t(key("keyguardHidden")));
  if (lostCase.status === "RELEASING" && agent.pinCleared === false) {
    warnings.push(t(key("pinNotCleared"), { reason: formatPinError(agent.pinError, t) }));
  }
  return { rows, warnings };
}

export interface DeviceAgentLostEventModel {
  title: string;
  detail: string | null;
  /** 「谁 · 什么时候」。 */
  line: string;
}

export function describeDeviceAgentLostEvent(event: DeviceAgentLostEvent, t: Translate): DeviceAgentLostEventModel {
  const actor = event.actor === "device-agent"
    ? t("deviceAgent:lost.timeline.device")
    : event.actor === "system" || !event.actor
      ? t("deviceAgent:lost.timeline.system")
      : event.actor;
  return {
    title: translateKnown(event.eventType, DEVICE_AGENT_LOST_EVENT_TYPES, "deviceAgent:lost.events", t) || "—",
    detail: formatEventDetail(event, t),
    line: t("deviceAgent:lost.timeline.line", { actor, at: formatDeviceAgentDateTime(event.atUtc) }),
  };
}

function withNote(reason: string, note: string | null, t: Translate): string {
  return note ? t("deviceAgent:lost.timeline.reasonWithNote", { reason, note }) : reason;
}

function formatEventDetail(event: DeviceAgentLostEvent, t: Translate): string | null {
  const detail = parseDeviceAgentLostEventDetail(event.eventType, event.detail);
  switch (detail?.kind) {
    case "photoSkipped":
      return translateKnown(detail.code, DEVICE_AGENT_LOST_PHOTO_SKIP_REASONS, "deviceAgent:lost.photoSkip", t);
    case "photoUnavailable": {
      const reason = getDeviceAgentPhotoUnavailableReason(detail.code);
      return reason === "other" ? detail.code || null : t(`deviceAgent:photo.unavailable.${reason}`);
    }
    case "pinError":
      return formatPinError(detail.code, t);
    case "found":
      return withNote(formatDeviceAgentLostFoundReason(detail.reason, t), detail.note, t);
    case "marked": {
      const reason = withNote(formatDeviceAgentLostReason(detail.reason, t), detail.note, t);
      return detail.autoPhoto ? `${reason} · ${t("deviceAgent:lost.timeline.markedAutoPhoto")}` : reason;
    }
    case "edited":
      return t("deviceAgent:lost.timeline.edited", { phone: detail.phone, message: detail.message });
    case "offline":
      return t("deviceAgent:lost.timeline.offline", { minutes: detail.minutes });
    case "notified": {
      const type = getDeviceAgentKnownValue(detail.type, DEVICE_AGENT_LOST_NOTIFIED_TYPES);
      return type
        ? t("deviceAgent:lost.timeline.notified", { type: t(`deviceAgent:lost.timeline.notification.${type}`), people: detail.people })
        : event.detail;
    }
    case "until":
      return t("deviceAgent:lost.timeline.until", { at: formatDeviceAgentDateTime(detail.atUtc) });
    case "text":
      return detail.text;
    default:
      return null;
  }
}

/** 拍照指令的下达人：丢失模式自动下的显示成「系统（丢失模式）」，其余登录名原样。 */
export function formatDeviceAgentPhotoRequester(requestedBy: string | null, t: Translate): string {
  return requestedBy === DEVICE_AGENT_PHOTO_AUTO_REQUESTER ? t("deviceAgent:photo.autoRequester") : requestedBy || "—";
}

/** 拍照理由：丢失模式自动拍的单独说明，认识的理由翻成人话，其余原样；没有为 null。 */
export function formatDeviceAgentPhotoReason(reasonCode: string | null, t: Translate): string | null {
  return reasonCode === DEVICE_AGENT_PHOTO_AUTO_REASON_CODE
    ? t("deviceAgent:photo.autoReason")
    : translateKnown(reasonCode, DEVICE_AGENT_PHOTO_REASON_CODES, "deviceAgent:photo.reasons", t);
}
