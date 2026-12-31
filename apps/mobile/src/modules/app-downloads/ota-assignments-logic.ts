import { isPolicyConflict, readApiErrorCode } from "./logic";
import type {
  IpadOtaAssignment,
  IpadOtaAssignmentForm,
  IpadOtaRelease,
  IpadOtaTargetDevice,
} from "./types";

// ---------------------------------------------------------------------------
// 大屏收银 OTA 分店 / 设备覆盖（指派）的纯逻辑：iPad（ios）与安卓平板（android）共用，数据按平台隔离。
// 口径对齐 Web apps/web/src/pages/System/AppDownloads/posIpadOtaAssignmentsLogic.ts。
// ---------------------------------------------------------------------------

export const OTA_ASSIGNMENT_RELEASE_MESSAGE_MAX_LENGTH = 1000;
export const OTA_ASSIGNMENT_NOTE_MAX_LENGTH = 200;

/** 发布对应平台的 EAS update ID：iPad 取 iosUpdateId，安卓平板取 androidUpdateId。 */
export function resolvePosOtaUpdateId(
  release: Pick<IpadOtaRelease, "platform" | "iosUpdateId" | "androidUpdateId">,
): string | null {
  return release.platform === "android"
    ? release.androidUpdateId
    : release.iosUpdateId;
}

/** 发布的一行描述：channel · runtime · update ID 前 8 位。 */
export function formatPosOtaReleaseLabel(
  release: Pick<
    IpadOtaRelease,
    "platform" | "iosUpdateId" | "androidUpdateId" | "channel" | "runtimeVersion"
  >,
) {
  const updateId = resolvePosOtaUpdateId(release);
  return `${release.channel} · ${release.runtimeVersion} · ${updateId ? updateId.slice(0, 8) : "—"}`;
}

const TIMEZONE_SUFFIX_PATTERN = /(Z|[+-]\d{2}:?\d{2})$/i;

/** 后端时间语义是 UTC，可能返回不带 Z 的字符串，缺时区时补 Z。 */
export function parseUtcTimestamp(value?: string | null): Date | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const normalized = TIMEZONE_SUFFIX_PATTERN.test(trimmed)
    ? trimmed
    : `${trimmed.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

const pad2 = (value: number) => String(value).padStart(2, "0");

/** 到期时间输入框的文本：本地时区 YYYY-MM-DD HH:mm。 */
export function formatLocalDateTimeInput(date: Date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

const LOCAL_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/;

/**
 * 解析到期时间输入：空串返回 null（长期有效）；格式不对或日期不存在返回 "invalid"。
 * 只写日期时按当天 23:59 处理，避免「今天到期」一保存就已过期。
 */
export function parseLocalDateTimeInput(text: string): Date | null | "invalid" {
  const normalized = text.trim();
  if (!normalized) return null;
  const match = LOCAL_DATE_TIME_PATTERN.exec(normalized);
  if (!match) return "invalid";
  const [year, month, day] = [match[1], match[2], match[3]].map(Number);
  const hour = match[4] === undefined ? 23 : Number(match[4]);
  const minute = match[5] === undefined ? 59 : Number(match[5]);
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  // Date 会把 2 月 30 日滚成 3 月 2 日：回读不一致即视为不存在的日期。
  return date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    date.getHours() === hour &&
    date.getMinutes() === minute
    ? date
    : "invalid";
}

/**
 * 到期时间选择器用：把文本拆成日历用的日期（YYYY-MM-DD）和时分；留空或格式不对返回 null。
 */
export function splitExpiryInput(
  text: string,
): { date: string; time: string } | null {
  const parsed = parseLocalDateTimeInput(text);
  if (!parsed || parsed === "invalid") return null;
  const [date, time] = formatLocalDateTimeInput(parsed).split(" ");
  return { date, time };
}

/**
 * 日历选了某一天：保留已选的时分；之前没有到期时间时取当天 23:59
 * （与「只写日期按当天最后一分钟」同一约定，避免选今天就立刻过期）。
 */
export function withExpiryDate(text: string, date: string): string {
  const time = splitExpiryInput(text)?.time ?? "23:59";
  const next = parseLocalDateTimeInput(`${date} ${time}`);
  return next && next !== "invalid" ? formatLocalDateTimeInput(next) : text;
}

/**
 * 步进调整时分，只在当天 00:00–23:59 内循环，不改日期（日期由日历决定）。
 * 步长不是 60 的整数倍时先对齐到步长的整数倍：23:59 加 5 分钟得 00:00，减 5 分钟得 23:55。
 */
export function shiftExpiryTime(text: string, deltaMinutes: number): string {
  const parts = splitExpiryInput(text);
  if (!parts || !deltaMinutes) return text;
  const [hour, minute] = parts.time.split(":").map(Number);
  const total = hour * 60 + minute;
  const step = Math.abs(deltaMinutes);
  const aligned =
    step % 60 === 0 || total % step === 0
      ? total + deltaMinutes
      : deltaMinutes > 0
        ? Math.ceil(total / step) * step
        : Math.floor(total / step) * step;
  const wrapped = ((aligned % 1440) + 1440) % 1440;
  return `${parts.date} ${pad2(Math.floor(wrapped / 60))}:${pad2(wrapped % 60)}`;
}

export function assignmentFormFrom(
  assignment: IpadOtaAssignment | null,
  releases: readonly Pick<IpadOtaRelease, "id">[] = [],
): IpadOtaAssignmentForm {
  if (!assignment) {
    return {
      targetType: "store",
      storeGuid: "",
      deviceRegistrationId: null,
      releaseId: "",
      forceUpdate: false,
      releaseMessage: "",
      note: "",
      expiresAt: "",
      enabled: true,
    };
  }
  const expiresAt = parseUtcTimestamp(assignment.expiresAtUtc);
  return {
    targetType: assignment.targetType,
    storeGuid: assignment.storeGuid ?? "",
    deviceRegistrationId: assignment.deviceRegistrationId,
    // 原发布已不在登记列表里（被清理 / 回滚）时不回显裸 ID，留空让管理员重新选择。
    releaseId: releases.some((item) => item.id === assignment.releaseId)
      ? assignment.releaseId
      : "",
    forceUpdate: assignment.forceUpdate,
    releaseMessage: assignment.releaseMessage ?? "",
    note: assignment.note ?? "",
    expiresAt: expiresAt ? formatLocalDateTimeInput(expiresAt) : "",
    enabled: assignment.enabled,
  };
}

function expiresAtIso(text: string) {
  const parsed = parseLocalDateTimeInput(text);
  return parsed instanceof Date ? parsed.toISOString() : null;
}

/** 创建请求：设备覆盖只带设备注册 ID，分店覆盖只带分店 GUID，避免把筛选用的分店当成目标。 */
export function buildCreateAssignmentRequest(form: IpadOtaAssignmentForm) {
  const isDevice = form.targetType === "device";
  return {
    targetType: form.targetType,
    storeGuid: isDevice ? null : form.storeGuid.trim() || null,
    deviceRegistrationId: isDevice ? form.deviceRegistrationId : null,
    releaseId: form.releaseId,
    forceUpdate: form.forceUpdate,
    releaseMessage: form.releaseMessage.trim() || null,
    note: form.note.trim() || null,
    expiresAtUtc: expiresAtIso(form.expiresAt),
    enabled: form.enabled,
  };
}

/** 修改请求：目标不可变，只带版本与投放字段；expectedPolicyVersion 必须是该行当前版本。 */
export function buildUpdateAssignmentRequest(
  form: IpadOtaAssignmentForm,
  expectedPolicyVersion: number,
) {
  return {
    expectedPolicyVersion,
    releaseId: form.releaseId,
    forceUpdate: form.forceUpdate,
    releaseMessage: form.releaseMessage.trim() || null,
    note: form.note.trim() || null,
    expiresAtUtc: expiresAtIso(form.expiresAt),
    enabled: form.enabled,
  };
}

/** 一键启停：沿用原行的全部投放字段，只翻转 enabled。 */
export function buildToggleEnabledRequest(
  assignment: IpadOtaAssignment,
  enabled: boolean,
) {
  return {
    expectedPolicyVersion: assignment.policyVersion,
    releaseId: assignment.releaseId,
    forceUpdate: assignment.forceUpdate,
    releaseMessage: assignment.releaseMessage,
    note: assignment.note,
    expiresAtUtc:
      parseUtcTimestamp(assignment.expiresAtUtc)?.toISOString() ?? null,
    enabled,
  };
}

export type AssignmentFormError =
  | "storeRequired"
  | "deviceRequired"
  | "releaseRequired"
  | "expiresAtFormat"
  | "expiresAtInvalid"
  | "messageTooLong"
  | "noteTooLong";

/**
 * 表单校验。到期时间与后端一致：只有「启用」的覆盖要求晚于当前；
 * 停用的覆盖允许保留已过去的到期时间（例如把过期覆盖先停用）。
 */
export function validateAssignmentForm(
  form: IpadOtaAssignmentForm,
  mode: "create" | "edit",
  nowMs: number,
): AssignmentFormError | null {
  if (mode === "create") {
    if (form.targetType === "store" && !form.storeGuid.trim())
      return "storeRequired";
    if (form.targetType === "device" && !form.deviceRegistrationId)
      return "deviceRequired";
  }
  if (!form.releaseId.trim()) return "releaseRequired";
  if (
    form.releaseMessage.trim().length > OTA_ASSIGNMENT_RELEASE_MESSAGE_MAX_LENGTH
  )
    return "messageTooLong";
  if (form.note.trim().length > OTA_ASSIGNMENT_NOTE_MAX_LENGTH)
    return "noteTooLong";
  const expiresAt = parseLocalDateTimeInput(form.expiresAt);
  if (expiresAt === "invalid") return "expiresAtFormat";
  if (form.enabled && expiresAt && expiresAt.getTime() <= nowMs)
    return "expiresAtInvalid";
  return null;
}

/**
 * 可选发布：runtime 与全局基线发布一致的登记发布（OTA 只能下发给同 runtime 的客户端）。
 * 全局基线没有指定发布时无从判断，列出全部；已选中的发布（编辑场景）始终保留，避免回显丢失。
 */
export function filterAssignableReleases<
  T extends Pick<IpadOtaRelease, "id" | "runtimeVersion" | "publishedAtUtc">,
>(
  releases: readonly T[],
  baselineRuntimeVersion: string | null | undefined,
  keepReleaseId?: string | null,
) {
  const runtime = baselineRuntimeVersion?.trim() || null;
  return [...releases]
    .filter(
      (release) =>
        !runtime ||
        release.runtimeVersion === runtime ||
        release.id === keepReleaseId,
    )
    .sort(
      (left, right) =>
        (parseUtcTimestamp(right.publishedAtUtc)?.getTime() ?? 0) -
        (parseUtcTimestamp(left.publishedAtUtc)?.getTime() ?? 0),
    );
}

/** 列表排序：设备覆盖在前（优先级最高），其次按分店编号、设备编号。 */
export function sortAssignments(assignments: readonly IpadOtaAssignment[]) {
  const typeRank = (item: IpadOtaAssignment) =>
    item.targetType === "device" ? 0 : 1;
  return [...assignments].sort(
    (left, right) =>
      typeRank(left) - typeRank(right) ||
      (left.storeCode ?? "").localeCompare(right.storeCode ?? "") ||
      (left.deviceNumber ?? "").localeCompare(right.deviceNumber ?? ""),
  );
}

/** 目标的一句话描述，供卡片标题与删除 / 启停确认使用。 */
export function describeAssignmentTarget(
  assignment: Pick<
    IpadOtaAssignment,
    | "targetType"
    | "storeName"
    | "storeCode"
    | "deviceNumber"
    | "deviceRegistrationId"
  >,
  unknownStore: string,
) {
  const store = assignment.storeName ?? assignment.storeCode ?? unknownStore;
  return assignment.targetType === "device"
    ? `${assignment.deviceNumber ?? `#${assignment.deviceRegistrationId ?? "?"}`} · ${store}`
    : `${store}${assignment.storeCode && assignment.storeName ? ` (${assignment.storeCode})` : ""}`;
}

/** 设备候选翻页：追加时按注册 ID 去重，保持已有顺序。 */
export function mergeDevicePages(
  current: readonly IpadOtaTargetDevice[],
  incoming: readonly IpadOtaTargetDevice[],
) {
  const known = new Set(current.map((item) => item.deviceRegistrationId));
  return [
    ...current,
    ...incoming.filter((item) => !known.has(item.deviceRegistrationId)),
  ];
}

export type AssignmentErrorKind =
  | "versionConflict"
  | "targetExists"
  | "notFound"
  | "expiresInvalid"
  | "releaseInvalid"
  | "releaseRequired"
  | "messageTooLong"
  | "noteTooLong"
  | "targetInvalid"
  | "platformMismatch"
  | "platformInvalid"
  | "unknown";

const ERROR_CODE_KINDS: Record<string, AssignmentErrorKind> = {
  APP_UPDATE_POLICY_VERSION_CONFLICT: "versionConflict",
  APP_UPDATE_POLICY_VERSION_REQUIRED: "versionConflict",
  OTA_ASSIGNMENT_TARGET_EXISTS: "targetExists",
  OTA_ASSIGNMENT_NOT_FOUND: "notFound",
  OTA_ASSIGNMENT_EXPIRES_INVALID: "expiresInvalid",
  OTA_RELEASE_INVALID: "releaseInvalid",
  OTA_RELEASE_REQUIRED: "releaseRequired",
  RELEASE_MESSAGE_TOO_LONG: "messageTooLong",
  OTA_ASSIGNMENT_NOTE_TOO_LONG: "noteTooLong",
  TARGET_STORES_REQUIRED: "targetInvalid",
  TARGET_STORES_INVALID: "targetInvalid",
  TARGET_DEVICES_REQUIRED: "targetInvalid",
  TARGET_DEVICES_INVALID: "targetInvalid",
  TARGET_SCOPE_INVALID: "targetInvalid",
  // 平台维度：所选发布与覆盖 / 基线不是同一平台，或 platform 参数非法。
  OTA_RELEASE_PLATFORM_MISMATCH: "platformMismatch",
  OTA_PLATFORM_INVALID: "platformInvalid",
};

/**
 * 错误分类：先按错误码映射（目标重复也是 HTTP 409，不能被当成版本冲突），
 * 没有可识别的错误码时才按 409 / 版本错误码判为版本冲突。
 */
export function classifyAssignmentError(error: unknown): AssignmentErrorKind {
  const code = readApiErrorCode(error);
  const mapped = code ? ERROR_CODE_KINDS[code] : undefined;
  if (mapped) return mapped;
  return isPolicyConflict(error) ? "versionConflict" : "unknown";
}

/** 基线保存失败时的平台类错误；不是平台类错误返回 null，由调用方走通用提示。 */
export function resolvePosOtaPlatformError(
  error: unknown,
): "platformMismatch" | "platformInvalid" | null {
  const code = readApiErrorCode(error);
  if (code === "OTA_RELEASE_PLATFORM_MISMATCH") return "platformMismatch";
  if (code === "OTA_PLATFORM_INVALID") return "platformInvalid";
  return null;
}

/** 这几类错误说明本地列表已过期，处理后必须重新拉取权威状态（且不自动重放写入）。 */
export function shouldReloadAfterAssignmentError(kind: AssignmentErrorKind) {
  return (
    kind === "versionConflict" || kind === "notFound" || kind === "targetExists"
  );
}

/** 版本冲突 / 已删除时表单里的版本已失效，编辑弹层应当关闭。 */
export function shouldCloseSheetAfterAssignmentError(
  kind: AssignmentErrorKind,
) {
  return kind === "versionConflict" || kind === "notFound";
}
