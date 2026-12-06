import type { TFunction } from 'i18next'
import type {
  DeviceAgentDevice,
  DeviceAgentLostAgentReport,
  DeviceAgentLostCase,
  DeviceAgentLostCaseSummary,
  DeviceAgentLostEvent,
  DeviceAgentLostEventType,
  DeviceAgentLostFoundReason,
  DeviceAgentLostPrecheck,
  DeviceAgentLostReasonCode,
  DeviceAgentLostUnavailableReason,
  DeviceAgentMarkLostPayload,
} from '../../../types/deviceAgent'
import { getDeviceAgentKnownValue } from './logic'
import { DEVICE_AGENT_PHOTO_UNAVAILABLE_REASONS } from './photoLogic'

// 丢失模式的纯逻辑：标记表单校验、自动拍照能不能勾、列表排序与提醒、平板执行情况、事件文案。
// 约定见 docs/plans/2026-12-06-android-device-agent-lost-mode.md 与四端接口约定第 1、3、4 节。

export const DEVICE_AGENT_LOST_REASON_CODES: DeviceAgentLostReasonCode[] = ['STOLEN', 'MISSING', 'NOT_RETURNED', 'OTHER']
export const DEVICE_AGENT_LOST_FOUND_REASONS: DeviceAgentLostFoundReason[] = ['FOUND', 'MISTAKEN']
export const DEVICE_AGENT_LOST_UNAVAILABLE_REASONS: DeviceAgentLostUnavailableReason[] = [
  'REVOKED',
  'ALREADY_LOST',
  'NOT_SUPPORTED',
  'NOT_IN_SCOPE',
]

/** 选「其它」时说明至少几个字；任何时候说明最多几个字（去首尾空格后算，与主后台同一口径）。 */
export const DEVICE_AGENT_LOST_NOTE_MIN_LENGTH = 10
export const DEVICE_AGENT_LOST_NOTE_MAX_LENGTH = 200
/** 锁屏留言最多几个字；电话原文最多几个字符。 */
export const DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH = 120
export const DEVICE_AGENT_LOST_PHONE_MAX_LENGTH = 30
export const DEVICE_AGENT_LOST_CONFIRM_CODE_LENGTH = 4
/** 锁屏留言的预填模板：Web 和员工 App 逐字一致（约定第 4 节）。给捡到平板的人看，固定中英文，不随界面语言变。 */
export const DEVICE_AGENT_LOST_MESSAGE_TEMPLATE =
  'This tablet has been reported lost. Please call the number below. 此平板已报失，请拨打下方电话。'

/** 看解锁 PIN：显示多少秒后自动隐藏并清掉。 */
export const DEVICE_AGENT_LOST_PIN_VISIBLE_SECONDS = 30
/** 自动拍照每次开 / 续多少小时。 */
export const DEVICE_AGENT_LOST_AUTO_PHOTO_HOURS = 72
// 丢失中的平板在线时最多 2 分钟就会联系一次总部；满 10 分钟没联系按离线（与主后台判「重新联网」同一个数）。
const OFFLINE_AFTER_MS = 10 * 60 * 1000

/** 标记丢失可能被拒的错误码（约定第 4 节），每个都要有中英文提示。 */
export const DEVICE_AGENT_MARK_LOST_ERROR_CODES = [
  'DEVICE_AGENT_DEVICE_NOT_FOUND',
  'DEVICE_AGENT_DEVICE_REVOKED',
  'DEVICE_AGENT_INVALID_REQUEST',
  'DEVICE_AGENT_LOST_MODE_UNAVAILABLE',
  'DEVICE_AGENT_LOST_MODE_ACTIVE',
  'DEVICE_AGENT_LOST_AUTO_PHOTO_UNAVAILABLE',
  'DEVICE_AGENT_LOST_SAVE_FAILED',
] as const

/** 看案件、改留言、看 PIN、知道了、续期 / 停止自动拍照、已找回可能被拒的错误码。 */
export const DEVICE_AGENT_LOST_CASE_ERROR_CODES = [
  'DEVICE_AGENT_INVALID_REQUEST',
  'DEVICE_AGENT_LOST_CASE_NOT_FOUND',
  'DEVICE_AGENT_LOST_CASE_STATE',
  'DEVICE_AGENT_LOST_PIN_UNAVAILABLE',
  'DEVICE_AGENT_LOST_AUTO_PHOTO_UNAVAILABLE',
  'DEVICE_AGENT_LOST_SAVE_FAILED',
] as const

/** 错误码 → 当前语言的文案，给 resolveDeviceAgentErrorMessage 用。 */
export function localizeDeviceAgentLostErrors(codes: readonly string[], t: TFunction): Record<string, string> {
  return Object.fromEntries(codes.map((code) => [code, t(`deviceAgent.errors.${code}`)]))
}

// ---------- 能不能标记 ----------

/**
 * 「标记丢失」按钮现在为什么不能点；能点返回 null。主后台给的原因优先；没给认得出的原因时为 UNAVAILABLE。
 */
export type DeviceAgentLostActionBlocker = DeviceAgentLostUnavailableReason | 'UNAVAILABLE'

export function getDeviceAgentLostActionBlocker(
  device: Pick<DeviceAgentDevice, 'revokedAtUtc' | 'lostCase' | 'canMarkLost' | 'lostUnavailableReason'>,
): DeviceAgentLostActionBlocker | null {
  if (device.revokedAtUtc) {
    return 'REVOKED'
  }
  if (device.lostCase) {
    return 'ALREADY_LOST'
  }
  return device.canMarkLost ? null : device.lostUnavailableReason ?? 'UNAVAILABLE'
}

// ---------- 电话与留言 ----------

// 澳洲号码：先去掉空格、连字符、括号，再按三种形状认（与主后台、员工 App 同一规则，约定第 3 节）。
const PHONE_PATTERNS = [/^(\+61|0)[2-478]\d{8}$/, /^1[38]00\d{6}$/, /^13\d{4}$/]

export function isValidDeviceAgentLostPhone(phone: string) {
  const compact = phone.replace(/[ ()-]/g, '')
  return PHONE_PATTERNS.some((pattern) => pattern.test(compact))
}

export type DeviceAgentLostPhoneIssue = 'required' | 'tooLong' | 'invalid'
export type DeviceAgentLostMessageIssue = 'required' | 'tooLong'

export function checkDeviceAgentLostPhone(phone: string): DeviceAgentLostPhoneIssue | null {
  const trimmed = phone.trim()
  if (!trimmed) {
    return 'required'
  }
  if (trimmed.length > DEVICE_AGENT_LOST_PHONE_MAX_LENGTH) {
    return 'tooLong'
  }
  return isValidDeviceAgentLostPhone(trimmed) ? null : 'invalid'
}

export function checkDeviceAgentLostMessage(message: string): DeviceAgentLostMessageIssue | null {
  const trimmed = message.trim()
  if (!trimmed) {
    return 'required'
  }
  return trimmed.length > DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH ? 'tooLong' : null
}

// ---------- 标记表单 ----------

/** 自动拍照为什么勾不了；能勾返回 null。按「换个办法就能勾」的难度从难到易排：没权限 → 理由不允许 → 门店不在范围。 */
export type DeviceAgentLostAutoPhotoBlocker = 'noPermission' | 'notReturned' | 'notInScope'

export function getDeviceAgentLostAutoPhotoBlocker(options: {
  reasonCode: DeviceAgentLostReasonCode | null
  canTakePhoto: boolean
  autoPhotoAvailable: boolean
}): DeviceAgentLostAutoPhotoBlocker | null {
  if (!options.canTakePhoto) {
    return 'noPermission'
  }
  if (options.reasonCode === 'NOT_RETURNED') {
    return 'notReturned'
  }
  return options.autoPhotoAvailable ? null : 'notInScope'
}

/** 二次确认要输的 4 位：序列号后 4 位；没有序列号时用设备编号后 4 位。 */
export function getDeviceAgentLostConfirmCode(
  device: Pick<DeviceAgentDevice, 'deviceId' | 'serialNumber'>,
  source: DeviceAgentLostPrecheck['confirmCodeSource'],
) {
  const text = (source === 'DEVICE_ID' ? device.deviceId : device.serialNumber ?? '').trim()
  return text.slice(-DEVICE_AGENT_LOST_CONFIRM_CODE_LENGTH)
}

export interface DeviceAgentMarkLostFormValues {
  reasonCode: DeviceAgentLostReasonCode | null
  note: string
  contactPhone: string
  message: string
  autoPhoto: boolean
  acknowledgedAutoPhoto: boolean
  confirmCode: string
  acknowledged: boolean
  acknowledgedInStore: boolean
}

export interface DeviceAgentMarkLostFormContext {
  device: Pick<DeviceAgentDevice, 'deviceId' | 'serialNumber'>
  precheck: DeviceAgentLostPrecheck
  canTakePhoto: boolean
}

export interface DeviceAgentMarkLostFormCheck {
  reasonMissing: boolean
  note: 'tooShort' | 'tooLong' | null
  phone: DeviceAgentLostPhoneIssue | null
  message: DeviceAgentLostMessageIssue | null
  /** 输满 4 位仍对不上为 mismatch；没输满为 incomplete。 */
  confirmCode: 'incomplete' | 'mismatch' | null
  autoPhotoBlocker: DeviceAgentLostAutoPhotoBlocker | null
  /** 勾了、而且现在允许勾，才算真的要自动拍照（先勾后改成「员工未归还」的不算）。 */
  autoPhoto: boolean
  acknowledgementMissing: boolean
  valid: boolean
}

/** 标记丢失的本地校验（主后台同样会校验，回 DEVICE_AGENT_INVALID_REQUEST）。 */
export function checkDeviceAgentMarkLostForm(
  values: DeviceAgentMarkLostFormValues,
  context: DeviceAgentMarkLostFormContext,
): DeviceAgentMarkLostFormCheck {
  const reasonMissing = !values.reasonCode || !DEVICE_AGENT_LOST_REASON_CODES.includes(values.reasonCode)
  const noteLength = values.note.trim().length
  let note: DeviceAgentMarkLostFormCheck['note'] = null
  if (noteLength > DEVICE_AGENT_LOST_NOTE_MAX_LENGTH) {
    note = 'tooLong'
  } else if (values.reasonCode === 'OTHER' && noteLength < DEVICE_AGENT_LOST_NOTE_MIN_LENGTH) {
    note = 'tooShort'
  }
  const phone = checkDeviceAgentLostPhone(values.contactPhone)
  const message = checkDeviceAgentLostMessage(values.message)

  const expected = getDeviceAgentLostConfirmCode(context.device, context.precheck.confirmCodeSource)
  const typed = values.confirmCode.trim()
  let confirmCode: DeviceAgentMarkLostFormCheck['confirmCode'] = null
  if (!expected || typed.length < expected.length) {
    confirmCode = 'incomplete'
  } else if (typed.toUpperCase() !== expected.toUpperCase()) {
    confirmCode = 'mismatch'
  }

  const autoPhotoBlocker = getDeviceAgentLostAutoPhotoBlocker({
    reasonCode: values.reasonCode,
    canTakePhoto: context.canTakePhoto,
    autoPhotoAvailable: context.precheck.autoPhotoAvailable,
  })
  const autoPhoto = values.autoPhoto && autoPhotoBlocker === null
  const acknowledgementMissing = !values.acknowledged
    || (autoPhoto && !values.acknowledgedAutoPhoto)
    || (context.precheck.likelyInUse && !values.acknowledgedInStore)
  return {
    reasonMissing,
    note,
    phone,
    message,
    confirmCode,
    autoPhotoBlocker,
    autoPhoto,
    acknowledgementMissing,
    valid: !reasonMissing && note === null && phone === null && message === null && confirmCode === null && !acknowledgementMissing,
  }
}

/** 表单 → 提交的正文；没通过校验返回 null。确认码按设备上的原文提交（人输的大小写不影响）。 */
export function buildDeviceAgentMarkLostPayload(
  values: DeviceAgentMarkLostFormValues,
  context: DeviceAgentMarkLostFormContext,
): DeviceAgentMarkLostPayload | null {
  const check = checkDeviceAgentMarkLostForm(values, context)
  if (!check.valid || !values.reasonCode) {
    return null
  }
  return {
    reasonCode: values.reasonCode,
    reasonNote: values.note.trim() || null,
    contactPhone: values.contactPhone.trim(),
    message: values.message.trim(),
    autoPhoto: check.autoPhoto,
    acknowledgedAutoPhoto: check.autoPhoto && values.acknowledgedAutoPhoto,
    serialLast4: getDeviceAgentLostConfirmCode(context.device, context.precheck.confirmCodeSource),
    acknowledged: true,
    acknowledgedInStore: context.precheck.likelyInUse && values.acknowledgedInStore,
  }
}

// ---------- 列表与提醒 ----------

function timeOf(value: string | null | undefined) {
  const timestamp = value ? Date.parse(value) : Number.NaN
  return Number.isNaN(timestamp) ? 0 : timestamp
}

/** 丢失中、而且有一次「重新联网」还没人处理的平板，最近联网的在前。 */
export function getDeviceAgentLostReconnected(devices: DeviceAgentDevice[]): DeviceAgentDevice[] {
  return devices
    .filter((device) => device.lostCase?.reconnectUnacknowledged)
    .sort((left, right) => timeOf(right.lostCase?.lastReconnectAtUtc) - timeOf(left.lostCase?.lastReconnectAtUtc))
}

/** 没处理的「重新联网」排在列表最前，其余保持原来的顺序。 */
export function sortDeviceAgentLostFirst(devices: DeviceAgentDevice[]): DeviceAgentDevice[] {
  const reconnected = getDeviceAgentLostReconnected(devices)
  return reconnected.length === 0
    ? devices
    : [...reconnected, ...devices.filter((device) => !device.lostCase?.reconnectUnacknowledged)]
}

export function countDeviceAgentOpenLostCases(devices: DeviceAgentDevice[]) {
  return devices.filter((device) => device.lostCase).length
}

/** 平板现在算不算在线：10 分钟内联系过总部。时间读不懂按离线，提示会更保守。 */
export function isDeviceAgentLostTabletOnline(lastContactAtUtc: string | null | undefined, now = Date.now()) {
  const contactedAt = timeOf(lastContactAtUtc)
  return contactedAt > 0 && now - contactedAt < OFFLINE_AFTER_MS
}

// ---------- 自动拍照 ----------

/**
 * 案件的自动拍照现在怎么样：
 * - notEnabled：标记时没勾（不能续期）；
 * - active：生效中；expired：过了 72 小时自动停了；stopped：有人停了；
 * - ended：已点「已找回」或已结案，不会再拍。
 */
export type DeviceAgentLostAutoPhotoState = 'notEnabled' | 'active' | 'expired' | 'stopped' | 'ended'

export function getDeviceAgentLostAutoPhotoState(
  lostCase: Pick<DeviceAgentLostCase, 'status' | 'autoPhoto' | 'autoPhotoUntilUtc'>,
  now = Date.now(),
): DeviceAgentLostAutoPhotoState {
  if (!lostCase.autoPhotoUntilUtc) {
    return 'notEnabled'
  }
  if (lostCase.status !== 'OPEN') {
    return 'ended'
  }
  if (!lostCase.autoPhoto) {
    return 'stopped'
  }
  return timeOf(lostCase.autoPhotoUntilUtc) > now ? 'active' : 'expired'
}

/** 能看案件的人（已有 LostMode）现在能对自动拍照做什么：停止谁都能点；续期等于再开拍照，还要 TakePhoto。 */
export function getDeviceAgentLostAutoPhotoActions(state: DeviceAgentLostAutoPhotoState, canTakePhoto: boolean) {
  return {
    canExtend: canTakePhoto && (state === 'active' || state === 'expired' || state === 'stopped'),
    canStop: state === 'active',
  }
}

// ---------- 平板执行情况 ----------

/** 平板设 / 清锁屏 PIN 失败的原因（管家的 pinError）；认识的翻成人话，其余按原文显示。 */
export const DEVICE_AGENT_LOST_PIN_ERRORS = [
  'NO_TOKEN',
  'TOKEN_NOT_ACTIVE',
  'REJECTED_BY_SYSTEM',
  'SECURITY_EXCEPTION',
  'ILLEGAL_STATE',
  'ILLEGAL_ARGUMENT',
] as const

/** 平板的定位服务状态。 */
export const DEVICE_AGENT_LOST_SERVICE_STATES = [
  'RUNNING',
  'NOT_STARTED',
  'NO_PERMISSION',
  'LOCATION_OFF',
  'FGS_NOT_ALLOWED',
  'DISABLED',
] as const

export function formatDeviceAgentLostPinError(code: string | null | undefined, t: TFunction): string {
  const known = getDeviceAgentKnownValue(code, DEVICE_AGENT_LOST_PIN_ERRORS)
  return known ? t(`deviceAgent.lost.pinError.${known}`) : code || t('deviceAgent.lost.unknownReason')
}

/**
 * 最近一次心跳说的是不是这个案件：
 * - notReported：平板没报过丢失模式的情况；
 * - otherCase：报过，但还没套用这个案件（刚标记、或平板离线）；
 * - current：正在执行这个案件。
 * 平板说的是别的案件时，它那份 PIN / 定位 / 排队都不能安到这个案件头上。
 */
export type DeviceAgentLostAgentStage = 'notReported' | 'otherCase' | 'current'

export function getDeviceAgentLostAgentStage(
  caseId: number,
  agent: DeviceAgentLostAgentReport | null,
): DeviceAgentLostAgentStage {
  if (!agent) {
    return 'notReported'
  }
  return agent.caseId === caseId ? 'current' : 'otherCase'
}

/**
 * 锁屏 PIN 走到哪一步：
 * - applied：平板确认设上了；failed：平板报告没设上（锁不住）；waiting：等平板确认；
 * - clearFailed：点了「已找回」，平板清 PIN 没成功、每轮重试；erased：结案，PIN 已清掉。
 */
export type DeviceAgentLostPinStage = 'applied' | 'failed' | 'waiting' | 'clearFailed' | 'erased'

export function getDeviceAgentLostPinStage(
  lostCase: Pick<DeviceAgentLostCase, 'caseId' | 'status' | 'pinAppliedAtUtc'>,
  agent: DeviceAgentLostAgentReport | null,
): DeviceAgentLostPinStage {
  if (lostCase.status === 'CLOSED') {
    return 'erased'
  }
  const current = getDeviceAgentLostAgentStage(lostCase.caseId, agent) === 'current' ? agent : null
  if (lostCase.status === 'RELEASING' && current?.pinCleared === false && current.pinError) {
    return 'clearFailed'
  }
  if (lostCase.pinAppliedAtUtc) {
    return 'applied'
  }
  return current?.pinError ? 'failed' : 'waiting'
}

/** 平板上的留言是不是旧的：总部改过留言或电话，平板上报的版本还没跟上。没报过或说的是别的案件时不判断。 */
export function isDeviceAgentLostMessageOutdated(
  lostCase: Pick<DeviceAgentLostCase, 'caseId' | 'rev'>,
  agent: DeviceAgentLostAgentReport | null,
) {
  return getDeviceAgentLostAgentStage(lostCase.caseId, agent) === 'current'
    && typeof agent?.rev === 'number'
    && agent.rev < lostCase.rev
}

// ---------- 轨迹 ----------

/**
 * 地图上最多画多少个点：丢失几天的轨迹能有几千个，每个点一个图形会让页面卡住。
 * 超出时等间隔抽稀，首尾（最早、最新）一定保留；下面的列表仍是全部记录。
 */
export const DEVICE_AGENT_LOST_MAP_MAX_POINTS = 600

export function thinDeviceAgentLostTrack<T>(points: T[], maxPoints = DEVICE_AGENT_LOST_MAP_MAX_POINTS): T[] {
  if (points.length <= maxPoints || maxPoints < 2) {
    return points
  }
  const step = (points.length - 1) / (maxPoints - 1)
  return Array.from({ length: maxPoints }, (_, index) => points[Math.round(index * step)])
}

// ---------- 文案 ----------

/** 标记理由：认识的翻成人话，认不出的按原文显示（不当文案键用）；没有为 null。 */
export function formatDeviceAgentLostReason(code: string | null, t: TFunction): string | null {
  const known = getDeviceAgentKnownValue(code, DEVICE_AGENT_LOST_REASON_CODES)
  return known ? t(`deviceAgent.lost.reasons.${known}`) : code || null
}

export function formatDeviceAgentLostFoundReason(code: string | null, t: TFunction): string | null {
  const known = getDeviceAgentKnownValue(code, DEVICE_AGENT_LOST_FOUND_REASONS)
  return known ? t(`deviceAgent.lost.foundReasons.${known}`) : code || null
}

/** 「理由（说明）」；没有说明只写理由。 */
export function joinDeviceAgentLostNote(reason: string | null, note: string | null, t: TFunction): string | null {
  if (!reason) {
    return note
  }
  return note ? t('deviceAgent.lost.reasonWithNote', { reason, note }) : reason
}

/** 时间线圆点 / 标签的颜色：要人注意的红色，平板确认的绿色，人做的蓝色，其余灰色。 */
export const DEVICE_AGENT_LOST_EVENT_COLORS: Record<DeviceAgentLostEventType | 'UNKNOWN', string> = {
  MARKED: 'red',
  PIN_APPLIED: 'green',
  PIN_FAILED: 'red',
  LOCKED: 'green',
  EDITED: 'blue',
  RECONNECTED: 'red',
  NOTIFIED: 'default',
  AUTO_PHOTO_REQUESTED: 'cyan',
  AUTO_PHOTO_SKIPPED: 'default',
  AUTO_PHOTO_EXTENDED: 'gold',
  AUTO_PHOTO_STOPPED: 'default',
  PIN_VIEWED: 'gold',
  ACKNOWLEDGED: 'blue',
  FOUND: 'blue',
  RELEASED: 'green',
  FORCE_CLOSED: 'volcano',
  PIN_ERASED: 'default',
  UNKNOWN: 'default',
}

/** 没自动拍的原因（AUTO_PHOTO_SKIPPED 的 detail）。 */
export const DEVICE_AGENT_LOST_AUTO_PHOTO_SKIP_REASONS = [
  'EXPIRED',
  'NOT_UNLOCKED',
  'IN_STORE',
  'RECENT',
  'COMMAND_PENDING',
  'STORAGE',
] as const

const SKIP_UNAVAILABLE_PREFIX = 'UNAVAILABLE:'

function formatAutoPhotoSkipReason(detail: string, t: TFunction) {
  const known = getDeviceAgentKnownValue(detail, DEVICE_AGENT_LOST_AUTO_PHOTO_SKIP_REASONS)
  if (known) {
    return t(`deviceAgent.lost.autoPhotoSkipped.${known}`)
  }
  if (detail.startsWith(SKIP_UNAVAILABLE_PREFIX)) {
    const reason = getDeviceAgentKnownValue(detail.slice(SKIP_UNAVAILABLE_PREFIX.length), DEVICE_AGENT_PHOTO_UNAVAILABLE_REASONS)
    return t(`deviceAgent.photo.blocked.${reason ?? 'UNAVAILABLE'}`)
  }
  return detail
}

// 「代码」或「代码：说明」：代码认得出就翻成人话，说明原样接上；认不出整段按原文。
function formatCodeWithNote(detail: string, format: (code: string) => string | null, t: TFunction) {
  const separator = detail.indexOf('：')
  const code = separator < 0 ? detail : detail.slice(0, separator)
  const label = format(code)
  if (!label || label === code) {
    return detail
  }
  return joinDeviceAgentLostNote(label, separator < 0 ? null : detail.slice(separator + 1).trim() || null, t) ?? detail
}

// 主后台在「标记丢失」的说明末尾用这一句记下勾了自动拍照。
const MARKED_AUTO_PHOTO_SUFFIX = '；自动拍照 72 小时'

function formatMarkedDetail(detail: string, t: TFunction) {
  const autoPhoto = detail.endsWith(MARKED_AUTO_PHOTO_SUFFIX)
  const reason = formatCodeWithNote(
    autoPhoto ? detail.slice(0, -MARKED_AUTO_PHOTO_SUFFIX.length) : detail,
    (code) => formatDeviceAgentLostReason(code, t),
    t,
  )
  return autoPhoto ? `${reason} · ${t('deviceAgent.lost.events.detail.autoPhoto', { hours: DEVICE_AGENT_LOST_AUTO_PHOTO_HOURS })}` : reason
}

/** 通知类型（NOTIFIED 的说明是「类型:人数」）。 */
const NOTIFICATION_TYPES = ['lost-locked', 'lost-reconnected', 'lost-photo-uploaded'] as const

// 机器写的说明翻成当前语言；格式和主后台写的对不上时返回 null，调用方按原文显示。
function formatSystemDetail(
  eventType: DeviceAgentLostEvent['eventType'],
  detail: string,
  t: TFunction,
  formatDateTime: (value: string) => string,
): string | null {
  if (eventType === 'RECONNECTED') {
    const matched = /^OFFLINE_MINUTES:(\d{1,9})$/.exec(detail)?.[1]
    if (!matched) return null
    // 丢失的平板一断常是大半天，满 1 小时就换成「几小时几分钟」，不让人自己除。
    const total = Number(matched)
    return total < 60
      ? t('deviceAgent.lost.events.detail.offline', { minutes: total })
      : t('deviceAgent.lost.events.detail.offlineHours', { hours: Math.floor(total / 60), minutes: total % 60 })
  }
  if (eventType === 'NOTIFIED') {
    const matched = /^device-agent\.([a-z-]+):(\d{1,6})$/.exec(detail)
    const type = getDeviceAgentKnownValue(matched?.[1], NOTIFICATION_TYPES)
    return matched && type
      ? t('deviceAgent.lost.events.detail.notified', { type: t(`deviceAgent.lost.events.notification.${type}`), people: Number(matched[2]) })
      : null
  }
  if (eventType === 'EDITED') {
    const matched = /^电话：([^；]*)；留言：([\s\S]*)$/.exec(detail)
    return matched ? t('deviceAgent.lost.events.detail.edited', { phone: matched[1], message: matched[2] }) : null
  }
  if (eventType === 'AUTO_PHOTO_EXTENDED') {
    return Number.isNaN(Date.parse(detail)) ? null : t('deviceAgent.lost.events.detail.until', { at: formatDateTime(detail) })
  }
  return null
}

/**
 * 一条案件事件的说明：代码和机器写的格式翻成当前语言，其余按原文；自动拍照带上指令号（能到「拍照审计」里对上）。
 * 没有可说的为 null。
 */
export function formatDeviceAgentLostEventDetail(
  event: Pick<DeviceAgentLostEvent, 'eventType' | 'detail' | 'commandId'>,
  t: TFunction,
  formatDateTime: (value: string) => string,
): string | null {
  const detail = event.detail?.trim() || null
  let text = detail
  if (detail) {
    if (event.eventType === 'AUTO_PHOTO_SKIPPED') {
      text = formatAutoPhotoSkipReason(detail, t)
    } else if (event.eventType === 'PIN_FAILED') {
      text = formatDeviceAgentLostPinError(detail, t)
    } else if (event.eventType === 'FOUND') {
      text = formatCodeWithNote(detail, (code) => formatDeviceAgentLostFoundReason(code, t), t)
    } else if (event.eventType === 'MARKED') {
      text = formatMarkedDetail(detail, t)
    } else {
      text = formatSystemDetail(event.eventType, detail, t, formatDateTime) ?? detail
    }
  }
  // 「已找回」也会带一条清密码指令的编号，对看案件的人没用；只给自动拍照标指令号。
  const command = event.commandId === null || event.eventType !== 'AUTO_PHOTO_REQUESTED'
    ? null
    : t('deviceAgent.lost.events.command', { id: event.commandId })
  return [text, command].filter(Boolean).join(' · ') || null
}

/** 详情顶部要不要提醒「平板还没锁上」：丢失中、平板还没确认过锁屏。 */
export function isDeviceAgentLostWaitingForLock(
  lostCase: Pick<DeviceAgentLostCaseSummary, 'status' | 'lockedAtUtc'> | Pick<DeviceAgentLostCase, 'status' | 'lockedAtUtc'>,
) {
  return lostCase.status === 'OPEN' && !lostCase.lockedAtUtc
}
