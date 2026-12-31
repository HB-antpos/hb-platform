import type { TFunction } from 'i18next'
import type {
  DeviceAgentCommand,
  DeviceAgentDevice,
  DeviceAgentLocation,
  DeviceAgentPhoto,
  DeviceAgentPhotoEvent,
  DeviceAgentPhotoEventQuery,
  DeviceAgentPhotoEventType,
  DeviceAgentPhotoGroup,
  DeviceAgentPhotoLens,
  DeviceAgentPhotoNetwork,
  DeviceAgentPhotoPrecheck,
  DeviceAgentPhotoReasonCode,
  DeviceAgentPhotoUnavailableReason,
} from '../../../types/deviceAgent'
import { RequestError } from '../../../utils/request'
import {
  getDeviceAgentCommandStage,
  getDeviceAgentErrorCode,
  getDeviceAgentLocationTime,
  type DeviceAgentCommandStage,
} from './logic'

// 远程拍照（查找设备的子功能）的纯逻辑：理由校验、指令结果解析、状态文案选择、位置就近匹配、取图缓存。
// 约定见 docs/plans/2026-12-06-android-device-agent-remote-photo.md 与四端接口约定第 2、5 节。

export const DEVICE_AGENT_PHOTO_LENSES: DeviceAgentPhotoLens[] = ['front', 'back']

export const DEVICE_AGENT_PHOTO_REASON_CODES: DeviceAgentPhotoReasonCode[] = ['NOT_FOUND_IN_STORE', 'SUSPECTED_STOLEN', 'OTHER']

/** 丢失模式自动拍照：理由代码和下达人都是主后台写死的常量，不是人选的理由、也不是谁的登录名。 */
export const DEVICE_AGENT_PHOTO_AUTO_REASON_CODE = 'LOST_MODE_AUTO'
export const DEVICE_AGENT_PHOTO_AUTO_REQUESTER = 'lost-mode'

export const DEVICE_AGENT_PHOTO_UNAVAILABLE_REASONS: DeviceAgentPhotoUnavailableReason[] = [
  'REVOKED',
  'NOT_IN_SCOPE',
  'NOT_REPORTING',
  'PERMISSION_NOT_GRANTED',
  'CAMERA_DISABLED',
  'NO_CAMERA',
]

/** 选「其它」时说明至少几个字；任何时候说明最多几个字（与主后台同一口径：去首尾空格后按字符数算）。 */
export const DEVICE_AGENT_PHOTO_NOTE_MIN_LENGTH = 10
export const DEVICE_AGENT_PHOTO_NOTE_MAX_LENGTH = 200
/** 保全 / 取消保全 / 删除的理由：去首尾空格后 4–200 字。 */
export const DEVICE_AGENT_PHOTO_ACTION_REASON_MIN_LENGTH = 4
export const DEVICE_AGENT_PHOTO_ACTION_REASON_MAX_LENGTH = 200

/** 照片组里显示「拍照时刻前后多少分钟内最近的那条位置记录」。 */
export const DEVICE_AGENT_PHOTO_LOCATION_WINDOW_MS = 15 * 60 * 1000

/** 一张都没拍到时，管家回报的整体原因（约定第 2 节）；RESULT_NOT_REPORTED 是主后台判定「平板没报回结果」。 */
export const DEVICE_AGENT_PHOTO_FAILURE_CODES = [
  'DISABLED',
  'NOT_UNLOCKED',
  'PERMISSION_DENIED',
  'CAMERA_DISABLED',
  'NO_CAMERA',
  'FGS_NOT_ALLOWED',
  'BUSY',
  'RESULT_NOT_REPORTED',
] as const
export type DeviceAgentPhotoFailureCode = (typeof DEVICE_AGENT_PHOTO_FAILURE_CODES)[number]

/** 每只镜头的结果：OK 拍到了；其余没拍到（NO_CAMERA = 这台没有这一朝向的镜头）。 */
export const DEVICE_AGENT_PHOTO_LENS_STATUSES = ['OK', 'CAMERA_IN_USE', 'CAMERA_ERROR', 'TIMEOUT', 'NO_CAMERA'] as const
export type DeviceAgentPhotoLensStatus = (typeof DEVICE_AGENT_PHOTO_LENS_STATUSES)[number]

/** 下拍照指令可能被拒的错误码（约定 5.3），每个都要有中文提示。 */
export const DEVICE_AGENT_TAKE_PHOTO_ERROR_CODES = [
  'DEVICE_AGENT_DEVICE_NOT_FOUND',
  'DEVICE_AGENT_DEVICE_REVOKED',
  'DEVICE_AGENT_PHOTO_UNAVAILABLE',
  'DEVICE_AGENT_COMMAND_PENDING',
  'DEVICE_AGENT_PHOTO_QUOTA_EXCEEDED',
  'DEVICE_AGENT_INVALID_REQUEST',
  'DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE',
] as const

/** 看照片、下载、保全、删除可能被拒的错误码（约定 5.4–5.7）。 */
export const DEVICE_AGENT_PHOTO_ACTION_ERROR_CODES = [
  'DEVICE_AGENT_DEVICE_NOT_FOUND',
  'DEVICE_AGENT_PHOTO_NOT_FOUND',
  'DEVICE_AGENT_PHOTO_HELD',
  'DEVICE_AGENT_INVALID_REQUEST',
  'DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE',
] as const

// ---------- 理由校验 ----------

export type DeviceAgentPhotoNoteIssue = 'tooShort' | 'tooLong'

export interface DeviceAgentTakePhotoFormValues {
  reasonCode: DeviceAgentPhotoReasonCode | null
  note: string
  acknowledged: boolean
}

export interface DeviceAgentTakePhotoFormCheck {
  reasonMissing: boolean
  /** 说明的问题：选「其它」时少于 10 个字；任何时候超过 200 字。 */
  note: DeviceAgentPhotoNoteIssue | null
  acknowledgedMissing: boolean
  valid: boolean
}

/** 拍照确认框的本地校验（主后台同样会校验，回 DEVICE_AGENT_INVALID_REQUEST）。 */
export function checkDeviceAgentTakePhotoForm(values: DeviceAgentTakePhotoFormValues): DeviceAgentTakePhotoFormCheck {
  const length = values.note.trim().length
  let note: DeviceAgentPhotoNoteIssue | null = null
  if (length > DEVICE_AGENT_PHOTO_NOTE_MAX_LENGTH) {
    note = 'tooLong'
  } else if (values.reasonCode === 'OTHER' && length < DEVICE_AGENT_PHOTO_NOTE_MIN_LENGTH) {
    note = 'tooShort'
  }
  const reasonMissing = !values.reasonCode || !DEVICE_AGENT_PHOTO_REASON_CODES.includes(values.reasonCode)
  const acknowledgedMissing = values.acknowledged !== true
  return { reasonMissing, note, acknowledgedMissing, valid: !reasonMissing && note === null && !acknowledgedMissing }
}

/** 保全 / 取消保全 / 删除的理由：去首尾空格后 4–200 字；合格返回 null。 */
export function checkDeviceAgentPhotoActionReason(reason: string): DeviceAgentPhotoNoteIssue | null {
  const length = reason.trim().length
  if (length < DEVICE_AGENT_PHOTO_ACTION_REASON_MIN_LENGTH) {
    return 'tooShort'
  }
  return length > DEVICE_AGENT_PHOTO_ACTION_REASON_MAX_LENGTH ? 'tooLong' : null
}

// ---------- 能不能拍 ----------

/**
 * 「拍照」按钮现在为什么不能点；能点返回 null。
 * 主后台给的原因优先（已吊销、不在范围、管家太旧或还没同步、相机权限、相机被停用、没有镜头）；
 * 主后台说不能拍却没给认得出的原因时为 UNAVAILABLE；最近一条拍照指令还在等平板时为 PENDING。
 */
export type DeviceAgentPhotoActionBlocker = DeviceAgentPhotoUnavailableReason | 'UNAVAILABLE' | 'PENDING'

export function getDeviceAgentPhotoActionBlocker(device: DeviceAgentDevice): DeviceAgentPhotoActionBlocker | null {
  if (device.revokedAtUtc) {
    return 'REVOKED'
  }
  if (!device.canTakePhoto) {
    return device.photoUnavailableReason ?? 'UNAVAILABLE'
  }
  return device.latestPhotoCommand?.status === 'Pending' ? 'PENDING' : null
}

/** 拍照前查一下的结果里拦提交的原因：不能拍 / 已有一条在等 / 24 小时内次数用完。可以提交返回 null。 */
export type DeviceAgentPhotoPrecheckBlocker = 'unavailable' | 'pending' | 'quota'

export function getDeviceAgentPhotoPrecheckBlocker(precheck: DeviceAgentPhotoPrecheck): DeviceAgentPhotoPrecheckBlocker | null {
  if (!precheck.canTakePhoto) {
    return 'unavailable'
  }
  if (precheck.commandPending) {
    return 'pending'
  }
  return precheck.quotaRemaining <= 0 ? 'quota' : null
}

/**
 * 确认框里的网络提醒：AWAY 红字（平板可能不在门店，拍到下班员工可能违反 NSW 职场监控法第 16 条）；
 * UNKNOWN 灰字（无法判断）；STORE 只给一句普通说明。
 */
export type DeviceAgentPhotoNetworkLevel = 'danger' | 'muted' | 'normal'

export function getDeviceAgentPhotoNetworkLevel(network: DeviceAgentPhotoNetwork): DeviceAgentPhotoNetworkLevel {
  if (network === 'AWAY') {
    return 'danger'
  }
  return network === 'STORE' ? 'normal' : 'muted'
}

// ---------- 指令结果解析 ----------

export interface DeviceAgentPhotoLensResult {
  /** 认得出的镜头结果；认不出为 null，此时看 raw。 */
  status: DeviceAgentPhotoLensStatus | null
  raw: string
  dark: boolean
}

export type DeviceAgentPhotoResultDetail =
  | { kind: 'lenses'; front: DeviceAgentPhotoLensResult | null; back: DeviceAgentPhotoLensResult | null }
  | { kind: 'code'; code: DeviceAgentPhotoFailureCode }
  | { kind: 'text'; text: string }

const LENS_TOKEN_PATTERN = /^(front|back):([A-Za-z_]+)(,dark)?$/

/**
 * 解析拍照指令的 resultDetail（约定第 2 节）：
 * `front:<S>[,dark] back:<S>[,dark]` → 每只镜头的结果；整体原因码（DISABLED 等）→ code；其余按原文当文本。
 * 内容来自平板，只按白名单认，不当文案键用。
 */
export function parseDeviceAgentPhotoResultDetail(detail: string | null | undefined): DeviceAgentPhotoResultDetail | null {
  const text = detail?.trim()
  if (!text) {
    return null
  }
  if ((DEVICE_AGENT_PHOTO_FAILURE_CODES as readonly string[]).includes(text)) {
    return { kind: 'code', code: text as DeviceAgentPhotoFailureCode }
  }
  const lenses: Record<DeviceAgentPhotoLens, DeviceAgentPhotoLensResult | null> = { front: null, back: null }
  for (const token of text.split(/\s+/)) {
    const match = LENS_TOKEN_PATTERN.exec(token)
    if (!match || lenses[match[1] as DeviceAgentPhotoLens]) {
      // 有一段读不懂、或同一只镜头出现两次：整段按原文显示，不猜。
      return { kind: 'text', text }
    }
    const raw = match[2].toUpperCase()
    lenses[match[1] as DeviceAgentPhotoLens] = {
      status: (DEVICE_AGENT_PHOTO_LENS_STATUSES as readonly string[]).includes(raw) ? raw as DeviceAgentPhotoLensStatus : null,
      raw,
      dark: Boolean(match[3]),
    }
  }
  return { kind: 'lenses', front: lenses.front, back: lenses.back }
}

/**
 * 一条拍照指令现在怎么说：
 * - waiting / delivered：等平板取走 / 平板正在拍；
 * - captured：拍到的都传上来了（「已拍到 N 张」）；
 * - awaitingUpload：平板说拍到了，但照片还没传全（「已拍到，等平板上传」）；
 * - failed：一张都没拍到，原因看 failureCode / lensIssues / rawDetail；
 * - unsupported / expired / unknown / cancelled：同其它指令。
 */
export type DeviceAgentPhotoCommandOutcome =
  | 'waiting'
  | 'delivered'
  | 'captured'
  | 'awaitingUpload'
  | 'failed'
  | 'unsupported'
  | 'expired'
  | 'unknown'
  | 'cancelled'

/** 拍照指令状态标签的颜色（antd Tag 预设色）。 */
export const DEVICE_AGENT_PHOTO_OUTCOME_COLORS: Record<DeviceAgentPhotoCommandOutcome, string> = {
  waiting: 'blue',
  delivered: 'blue',
  captured: 'green',
  awaitingUpload: 'blue',
  failed: 'red',
  unsupported: 'red',
  expired: 'default',
  unknown: 'gold',
  cancelled: 'default',
}

export interface DeviceAgentPhotoLensIssue {
  lens: DeviceAgentPhotoLens
  status: DeviceAgentPhotoLensStatus | null
  raw: string
}

export interface DeviceAgentPhotoCommandSummary {
  stage: DeviceAgentCommandStage
  outcome: DeviceAgentPhotoCommandOutcome
  /** 平板说拍到了几张；结果读不懂时取已经传上来的张数。 */
  capturedCount: number
  uploadedCount: number
  failureCode: DeviceAgentPhotoFailureCode | null
  /** 没拍到的镜头（含「没有这一朝向的镜头」）。 */
  lensIssues: DeviceAgentPhotoLensIssue[]
  /** 画面很暗的镜头。 */
  darkLenses: DeviceAgentPhotoLens[]
  /** 读不懂的结果原文，按文本显示。 */
  rawDetail: string | null
}

export function getDeviceAgentPhotoCommandSummary(
  command: Pick<DeviceAgentCommand, 'status' | 'resultDetail'> & { deliveredAtUtc?: string | null },
  uploadedCount: number,
): DeviceAgentPhotoCommandSummary {
  // 照片组里没有「平板取走的时间」：还在等时一律算「等平板取走」。
  const stage = getDeviceAgentCommandStage({ ...command, deliveredAtUtc: command.deliveredAtUtc ?? null } as DeviceAgentCommand)
  const parsed = parseDeviceAgentPhotoResultDetail(command.resultDetail)
  const uploaded = Math.max(0, Math.floor(uploadedCount))
  const lensIssues: DeviceAgentPhotoLensIssue[] = []
  const darkLenses: DeviceAgentPhotoLens[] = []
  let okCount: number | null = null
  if (parsed?.kind === 'lenses') {
    okCount = 0
    for (const lens of DEVICE_AGENT_PHOTO_LENSES) {
      const result = parsed[lens]
      if (!result) {
        continue
      }
      if (result.status === 'OK') {
        okCount += 1
      } else {
        lensIssues.push({ lens, status: result.status, raw: result.raw })
      }
      if (result.dark) {
        darkLenses.push(lens)
      }
    }
  }
  const failureCode = parsed?.kind === 'code' ? parsed.code : null
  const rawDetail = parsed?.kind === 'text' ? parsed.text : null
  // 平板说拍到几张就等几张；读不懂（或说拍到 0 张却回了 DONE）时以已经传上来的为准。
  const capturedCount = okCount !== null && okCount > 0 ? okCount : uploaded
  let outcome: DeviceAgentPhotoCommandOutcome
  switch (stage) {
    case 'waiting':
    case 'delivered':
    case 'failed':
    case 'unsupported':
    case 'expired':
    case 'unknown':
    case 'cancelled':
      outcome = stage
      break
    default:
      // 至少拍到一张（DONE）：照片还没传全就是「等平板上传」。
      outcome = capturedCount > 0 && uploaded >= capturedCount ? 'captured' : 'awaitingUpload'
  }
  return { stage, outcome, capturedCount, uploadedCount: uploaded, failureCode, lensIssues, darkLenses, rawDetail }
}

export interface DeviceAgentPhotoSummaryText {
  /** 主状态：「已拍到 2 张」「已拍到，等平板上传」「拍照失败：相机被占用」等。 */
  headline: string
  /** 补充行：上传进度、单只镜头没拍到、画面很暗、读不懂的结果原文。 */
  details: string[]
}

/** 一只镜头没拍到的原因文案：认得出的按白名单翻译，认不出的照原文。 */
export function formatDeviceAgentPhotoLensStatus(status: DeviceAgentPhotoLensStatus | null, raw: string, t: TFunction) {
  return status ? t(`deviceAgent.photo.lensStatus.${status}`) : raw
}

/**
 * 把拍照指令的结果摘要转成给人看的文字（设备抽屉「最近一次拍照」与照片组共用）。
 * 一张没拍到时：整体原因码优先；否则用镜头原因（两只一样就只说一次）；再否则用原文。
 */
export function describeDeviceAgentPhotoSummary(
  summary: DeviceAgentPhotoCommandSummary,
  t: TFunction,
  options: { lensIssues?: boolean } = {},
): DeviceAgentPhotoSummaryText {
  const lensName = (lens: DeviceAgentPhotoLens) => t(`deviceAgent.photo.lens.${lens}`)
  const issueTexts = summary.lensIssues.map((issue) => formatDeviceAgentPhotoLensStatus(issue.status, issue.raw, t))
  const issueLines = summary.lensIssues.map((issue, index) => t('deviceAgent.photo.lensIssue', {
    lens: lensName(issue.lens),
    status: issueTexts[index],
  }))
  const failureText = summary.failureCode ? t(`deviceAgent.photo.failure.${summary.failureCode}`) : null
  const details: string[] = []
  let headline: string
  if (summary.outcome === 'failed') {
    let reason: string | null = failureText
    if (!reason && issueTexts.length > 0) {
      reason = new Set(issueTexts).size === 1 ? issueTexts[0] : issueLines.join('; ')
    }
    reason = reason ?? summary.rawDetail
    headline = reason ? t('deviceAgent.photo.failedWith', { reason }) : t('deviceAgent.photo.outcome.failed')
  } else {
    headline = summary.outcome === 'captured'
      ? t('deviceAgent.photo.outcome.captured', { count: summary.capturedCount })
      : t(`deviceAgent.photo.outcome.${summary.outcome}`)
    if (summary.outcome === 'awaitingUpload' && summary.capturedCount > 0) {
      details.push(t('deviceAgent.photo.uploadProgress', { uploaded: summary.uploadedCount, captured: summary.capturedCount }))
    }
    // 只拍到一只镜头时，另一只为什么没拍到（照片组里每格自己会写，可以关掉）。
    if (options.lensIssues !== false) {
      details.push(...issueLines)
    }
    // 「平板没有报回结果」已经是 unknown 的主状态，不再重复。
    if (failureText && !(summary.outcome === 'unknown' && summary.failureCode === 'RESULT_NOT_REPORTED')) {
      details.push(failureText)
    }
    if (summary.rawDetail) {
      details.push(t('deviceAgent.photo.resultRaw', { detail: summary.rawDetail }))
    }
  }
  if (summary.darkLenses.length > 0) {
    details.push(t('deviceAgent.photo.darkLine', { lenses: summary.darkLenses.map(lensName).join(' / ') }))
  }
  return { headline, details }
}

// ---------- 照片组 ----------

/**
 * 照片组里前摄 / 后摄各一格现在显示什么：
 * - photo：有这张照片（看 photo.state 是否还能取图）；
 * - awaitingUpload：平板说拍到了，照片还没传上来；
 * - notCaptured：这只镜头没拍到（看 lens 里的原因）；
 * - noCamera：这台平板没有这一朝向的镜头；
 * - none：没有这张（指令还在等、整条失败、或结果读不懂）。
 */
export type DeviceAgentPhotoSlotKind = 'photo' | 'awaitingUpload' | 'notCaptured' | 'noCamera' | 'none'

export interface DeviceAgentPhotoSlot {
  lens: DeviceAgentPhotoLens
  kind: DeviceAgentPhotoSlotKind
  photo: DeviceAgentPhoto | null
  result: DeviceAgentPhotoLensResult | null
}

export function getDeviceAgentPhotoSlots(group: Pick<DeviceAgentPhotoGroup, 'status' | 'resultDetail' | 'photos'>): DeviceAgentPhotoSlot[] {
  const parsed = parseDeviceAgentPhotoResultDetail(group.resultDetail)
  return DEVICE_AGENT_PHOTO_LENSES.map((lens) => {
    const photo = group.photos.find((item) => item.lens === lens) ?? null
    const result = parsed?.kind === 'lenses' ? parsed[lens] : null
    if (photo) {
      return { lens, kind: 'photo', photo, result }
    }
    if (result) {
      if (result.status === 'NO_CAMERA') {
        return { lens, kind: 'noCamera', photo: null, result }
      }
      if (result.status !== 'OK') {
        return { lens, kind: 'notCaptured', photo: null, result }
      }
      // 平板说这只拍到了：照片迟到的补传主后台 24 小时内都收，所以显示「等平板上传」。
      return { lens, kind: group.status === 'Done' ? 'awaitingUpload' : 'none', photo: null, result }
    }
    // 指令做完了但结果读不懂（或没写结果）：说不清这只拍没拍到，按「等平板上传」显示，照片到了自然替换。
    const unreadable = !parsed || parsed.kind !== 'lenses'
    return { lens, kind: group.status === 'Done' && unreadable ? 'awaitingUpload' : 'none', photo: null, result: null }
  })
}

/** 照片组的「拍照时刻」：最早那张照片的拍摄时间；还没有照片时用指令完成时间，再没有用下达时间。 */
export function getDeviceAgentPhotoGroupTime(group: Pick<DeviceAgentPhotoGroup, 'photos' | 'finishedAtUtc' | 'requestedAtUtc'>) {
  const captured = group.photos
    .map((photo) => (photo.capturedAtUtc ? Date.parse(photo.capturedAtUtc) : Number.NaN))
    .filter((value) => !Number.isNaN(value))
  if (captured.length > 0) {
    return new Date(Math.min(...captured)).toISOString()
  }
  return group.finishedAtUtc ?? group.requestedAtUtc
}

/**
 * 拍照时刻前后 windowMs 内、时间最近的那条位置记录（用来在照片组里显示当时连的 Wi-Fi）。
 * 没有时间、或窗口里没有记录返回 null。只在有 ViewLocation 权限、且位置记录已经加载时调用。
 */
export function findDeviceAgentPhotoLocation(
  items: readonly DeviceAgentLocation[],
  at: string | null | undefined,
  windowMs = DEVICE_AGENT_PHOTO_LOCATION_WINDOW_MS,
): DeviceAgentLocation | null {
  const target = at ? Date.parse(at) : Number.NaN
  if (Number.isNaN(target)) {
    return null
  }
  let best: DeviceAgentLocation | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const item of items) {
    const time = getDeviceAgentLocationTime(item)
    const timestamp = time ? Date.parse(time) : Number.NaN
    if (Number.isNaN(timestamp)) {
      continue
    }
    const distance = Math.abs(timestamp - target)
    // 距离一样时留先遇到的（接口给的是新的在前）。
    if (distance <= windowMs && distance < bestDistance) {
      best = item
      bestDistance = distance
    }
  }
  return best
}

/** 下载时的文件名，与主后台 Content-Disposition 同一格式；设备编号里不能进文件名的字符换成下划线。 */
export function buildDeviceAgentPhotoFileName(deviceId: string, commandId: number, lens: DeviceAgentPhotoLens) {
  const safeDeviceId = deviceId.replace(/[^0-9A-Za-z_-]/g, '_').slice(0, 64) || 'device'
  return `device-${safeDeviceId}-${commandId}-${lens}.jpg`
}

/** 用服务端回的一张照片替换组里的旧对象（保全、取消保全、删除之后）；别的组原样返回。 */
export function replaceDeviceAgentPhoto(groups: DeviceAgentPhotoGroup[], updated: DeviceAgentPhoto): DeviceAgentPhotoGroup[] {
  return groups.map((group) => (group.photos.some((photo) => photo.photoId === updated.photoId)
    ? { ...group, photos: group.photos.map((photo) => (photo.photoId === updated.photoId ? updated : photo)) }
    : group))
}

// ---------- 取图失败的分类 ----------

/** gone：照片已删除 / 已过期 / 不存在；storage：照片存储暂时读不出来；failed：其余（网络、登录、权限）。 */
export type DeviceAgentPhotoImageError = 'gone' | 'storage' | 'failed'

export function getDeviceAgentPhotoImageError(error: unknown): DeviceAgentPhotoImageError {
  const code = getDeviceAgentErrorCode(error)
  if (code === 'DEVICE_AGENT_PHOTO_NOT_FOUND' || (error instanceof RequestError && error.status === 404)) {
    return 'gone'
  }
  if (code === 'DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE' || (error instanceof RequestError && error.status === 503)) {
    return 'storage'
  }
  return 'failed'
}

// ---------- 取图缓存（blob: 地址） ----------

export type DeviceAgentPhotoImageState =
  | { status: 'loading' }
  | { status: 'loaded'; url: string }
  | { status: 'error'; error: DeviceAgentPhotoImageError }

export interface DeviceAgentPhotoUrlApi {
  createObjectURL: (blob: Blob) => string
  revokeObjectURL: (url: string) => void
}

export interface DeviceAgentPhotoImageCache {
  get: (photoId: string) => DeviceAgentPhotoImageState | undefined
  /** 取这张图：已经取到或正在取的不重复请求（每次请求服务端都记一条「查看」）；失败过的要 retry 才再取。 */
  load: (photoId: string, options?: { retry?: boolean }) => Promise<void>
  /** 照片被删掉：释放这张的 blob: 地址。 */
  remove: (photoId: string) => void
  /** 列表刷新后只留还能看的照片，其余的 blob: 地址释放掉。 */
  retain: (photoIds: Iterable<string>) => void
  /** 卸载 / 换平板：中止在途请求，释放全部 blob: 地址，之后不再回调。 */
  dispose: () => void
}

export interface DeviceAgentPhotoImageCacheOptions {
  fetchBlob: (photoId: string, signal: AbortSignal) => Promise<Blob>
  onChange: () => void
  urlApi?: DeviceAgentPhotoUrlApi
}

/**
 * 照片字节只以 blob: 地址的形式活在这个缓存里：缩略图取过的直接给大图用，不再请求；
 * 照片删了、列表刷新后不在了、组件卸载时都立刻 revoke，不写浏览器存储。
 */
export function createDeviceAgentPhotoImageCache(options: DeviceAgentPhotoImageCacheOptions): DeviceAgentPhotoImageCache {
  const urlApi: DeviceAgentPhotoUrlApi = options.urlApi ?? {
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
  }
  const states = new Map<string, DeviceAgentPhotoImageState>()
  const controllers = new Map<string, AbortController>()
  let disposed = false

  const forget = (photoId: string) => {
    controllers.get(photoId)?.abort()
    controllers.delete(photoId)
    const state = states.get(photoId)
    if (state?.status === 'loaded') {
      urlApi.revokeObjectURL(state.url)
    }
    states.delete(photoId)
  }

  return {
    get: (photoId) => states.get(photoId),
    load: async (photoId, loadOptions) => {
      const current = states.get(photoId)
      if (disposed || current?.status === 'loading' || current?.status === 'loaded'
        || (current?.status === 'error' && !loadOptions?.retry)) {
        return
      }
      const controller = new AbortController()
      controllers.set(photoId, controller)
      states.set(photoId, { status: 'loading' })
      options.onChange()
      try {
        const blob = await options.fetchBlob(photoId, controller.signal)
        // 等的过程中被删掉、被刷新掉、或组件卸载了：这份字节不再要。
        if (disposed || controllers.get(photoId) !== controller) {
          return
        }
        states.set(photoId, { status: 'loaded', url: urlApi.createObjectURL(blob) })
      } catch (error) {
        if (disposed || controllers.get(photoId) !== controller) {
          return
        }
        states.set(photoId, { status: 'error', error: getDeviceAgentPhotoImageError(error) })
      }
      controllers.delete(photoId)
      options.onChange()
    },
    remove: (photoId) => {
      if (disposed || !states.has(photoId)) {
        return
      }
      forget(photoId)
      options.onChange()
    },
    retain: (photoIds) => {
      if (disposed) {
        return
      }
      const keep = new Set(photoIds)
      const stale = [...states.keys()].filter((photoId) => !keep.has(photoId))
      stale.forEach(forget)
      if (stale.length > 0) {
        options.onChange()
      }
    },
    dispose: () => {
      if (disposed) {
        return
      }
      for (const photoId of [...states.keys()]) {
        forget(photoId)
      }
      disposed = true
    },
  }
}

// ---------- 拍照审计明细（第 2 期约定第 2、3 节） ----------

/** 审计抽屉的天数选项（服务端认 1–366）；默认 30。 */
export const DEVICE_AGENT_PHOTO_AUDIT_DAY_OPTIONS = [7, 30, 90, 366] as const
export const DEVICE_AGENT_PHOTO_AUDIT_DEFAULT_DAYS = 30
export const DEVICE_AGENT_PHOTO_AUDIT_PAGE_SIZES = [20, 50, 100, 200]

/** 审计事件标签的颜色（antd Tag 预设色）：看 / 清理这类常规动作用灰，下载、删除这类要留意的用醒目色。 */
export const DEVICE_AGENT_PHOTO_EVENT_COLORS: Record<DeviceAgentPhotoEventType | 'UNKNOWN', string> = {
  REQUESTED: 'blue',
  UPLOADED: 'cyan',
  VIEWED: 'default',
  DOWNLOADED: 'gold',
  HELD: 'purple',
  UNHELD: 'geekblue',
  DELETED: 'red',
  PURGED: 'default',
  UNKNOWN: 'default',
}

/** 操作人：主后台把平板上传记作 device-agent、到期清理记作 system，显示成「平板」「系统」；其余登录名原样；没有为 null。 */
export function formatDeviceAgentPhotoAuditActor(actor: string | null, t: TFunction): string | null {
  if (actor === 'device-agent') {
    return t('deviceAgent.photoAudit.actors.device')
  }
  if (actor === 'system') {
    return t('deviceAgent.photoAudit.actors.system')
  }
  return actor || null
}

/** 拍照指令的下达人：丢失模式自动下的显示成「系统（丢失模式）」，其余登录名原样；没有为 null。 */
export function formatDeviceAgentPhotoRequester(requestedBy: string | null, t: TFunction): string | null {
  return requestedBy === DEVICE_AGENT_PHOTO_AUTO_REQUESTER ? t('deviceAgent.photo.autoRequester') : requestedBy || null
}

/** 下达拍照的理由代码：认识的翻成人话，认不出的按原文显示（不当文案键用）；没有为 null。 */
export function formatDeviceAgentPhotoReasonCode(code: string | null, t: TFunction): string | null {
  if (!code) {
    return null
  }
  if (code === DEVICE_AGENT_PHOTO_AUTO_REASON_CODE) {
    return t('deviceAgent.photo.autoReason')
  }
  const known = DEVICE_AGENT_PHOTO_REASON_CODES.find((item) => item === code)
  return known ? t(`deviceAgent.photo.confirm.reasons.${known}`) : code
}

// 上传事件的说明是主后台拼的「宽x高 字节B[ dark]」，例如 1600x1200 234567B dark。
const UPLOAD_DETAIL_PATTERN = /^(\d{1,6})x(\d{1,6}) (\d{1,12})B( dark)?$/

/** 「说明」一列：上传事件的尺寸 / 大小 / 很暗翻成人话；其余（下达说明、保全删除理由）与读不懂的按原文。 */
export function formatDeviceAgentPhotoAuditDetail(
  event: Pick<DeviceAgentPhotoEvent, 'eventType' | 'detail'>,
  t: TFunction,
): string | null {
  const detail = event.detail?.trim()
  if (!detail) {
    return null
  }
  const match = event.eventType === 'UPLOADED' ? UPLOAD_DETAIL_PATTERN.exec(detail) : null
  if (!match) {
    return detail
  }
  const size = t('deviceAgent.photo.list.size', {
    width: Number(match[1]),
    height: Number(match[2]),
    kb: Math.max(1, Math.round(Number(match[3]) / 1024)),
  })
  return match[4] ? `${size} · ${t('deviceAgent.photo.dark')}` : size
}

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

/**
 * 从照片组点「审计」时用几天：盖得住这条指令下达时间的最小选项。之后的上传、查看、删除都晚于下达，一并在内。
 * 留 1 小时余量（从点开到请求到达服务端时间还在走，边界上的下达记录不能刚好漏掉）；下达时间读不懂时用最大的 366 天。
 */
export function pickDeviceAgentPhotoAuditDays(requestedAtUtc: string | null | undefined, now = Date.now()): number {
  const largest = DEVICE_AGENT_PHOTO_AUDIT_DAY_OPTIONS[DEVICE_AGENT_PHOTO_AUDIT_DAY_OPTIONS.length - 1]
  const requested = requestedAtUtc ? Date.parse(requestedAtUtc) : Number.NaN
  if (Number.isNaN(requested)) {
    return largest
  }
  const needed = now - requested + HOUR_MS
  return DEVICE_AGENT_PHOTO_AUDIT_DAY_OPTIONS.find((days) => days * DAY_MS >= needed) ?? largest
}

/** 审计抽屉的筛选条件（界面状态）。 */
export interface DeviceAgentPhotoAuditFilters {
  days: number
  /** null = 全部门店。 */
  storeCode: string | null
  deviceId: string
  /** null = 全部事件。 */
  eventType: DeviceAgentPhotoEventType | null
  actor: string
  /** 指令号输入框原文；查询时才解析，格式不对不发请求。 */
  commandId: string
}

/** 打开审计抽屉时的预设：工具栏按钮不带；照片组的「审计」带上指令号和盖得住它的天数。 */
export interface DeviceAgentPhotoAuditOpenOptions {
  commandId?: number | null
  days?: number
}

export function createDeviceAgentPhotoAuditFilters(options: DeviceAgentPhotoAuditOpenOptions = {}): DeviceAgentPhotoAuditFilters {
  const { commandId, days } = options
  return {
    days: days !== undefined && (DEVICE_AGENT_PHOTO_AUDIT_DAY_OPTIONS as readonly number[]).includes(days)
      ? days
      : DEVICE_AGENT_PHOTO_AUDIT_DEFAULT_DAYS,
    storeCode: null,
    deviceId: '',
    eventType: null,
    actor: '',
    commandId: typeof commandId === 'number' && Number.isSafeInteger(commandId) && commandId > 0 ? String(commandId) : '',
  }
}

/** 指令号输入框：空着为 null（不按指令号筛）；正整数为数值；其余为 'invalid'（界面提示，不发请求）。 */
export function parseDeviceAgentPhotoAuditCommandId(text: string): number | null | 'invalid' {
  const trimmed = text.trim()
  if (!trimmed) {
    return null
  }
  if (!/^\d{1,15}$/.test(trimmed)) {
    return 'invalid'
  }
  const value = Number(trimmed)
  return value > 0 ? value : 'invalid'
}

/** 除天数外有没有设筛选（决定空状态说「没有记录」还是「没有符合条件的记录」）。 */
export function isDeviceAgentPhotoAuditFiltered(filters: DeviceAgentPhotoAuditFilters) {
  return Boolean(
    filters.storeCode
      || filters.deviceId.trim()
      || filters.eventType
      || filters.actor.trim()
      || filters.commandId.trim(),
  )
}

/** 筛选 + 分页 → 查询条件（服务层还会再夹一遍范围）；指令号格式不对返回 null。 */
export function toDeviceAgentPhotoEventQuery(
  filters: DeviceAgentPhotoAuditFilters,
  page: number,
  pageSize: number,
): DeviceAgentPhotoEventQuery | null {
  const commandId = parseDeviceAgentPhotoAuditCommandId(filters.commandId)
  if (commandId === 'invalid') {
    return null
  }
  return {
    days: filters.days,
    storeCode: filters.storeCode,
    deviceId: filters.deviceId,
    eventType: filters.eventType,
    actor: filters.actor,
    commandId,
    page,
    pageSize,
  }
}
