import type { ApiResponse } from '../types/api'
import type {
  CreateFaceConsentInput,
  CreateFaceEnrollmentInput,
  CreateFaceUnwelcomeEntryInput,
  FaceAuditItem,
  FaceCaptureResult,
  FaceCaptureResultHit,
  FaceCaptureResultQuery,
  FaceConsent,
  FaceConsentWithdrawResult,
  FaceEnrollment,
  FaceEntryThumbnail,
  FaceGateFacet,
  FaceGateReport,
  FaceHitDetail,
  FaceHitRecipient,
  FaceHitResult,
  FaceHitResultQuery,
  FaceHitStatus,
  FaceHitSummary,
  FaceHitThumbnail,
  FaceMatchConfig,
  FaceMatchPage,
  FaceMatchPermissionFlags,
  FaceReviewVerdict,
  FaceStaffCandidate,
  FaceStoreProfile,
  FaceStoreProfileListItem,
  FaceStoreProfileUpdateRequest,
  FaceTraffic,
  FaceTrafficCounts,
  FaceUnwelcomeBand,
  FaceUnwelcomeEntry,
  FaceUnwelcomeStats,
  FaceUnwelcomeStatsBucket,
  FaceUnwelcomeStatsEntry,
  FaceUnwelcomeTask,
} from '../types/faceMatch'
import request, { RequestError, unwrapApiData } from '../utils/request'

// 门店人脸比对服务管理接口。返回 ApiResponse 信封，字段 camelCase；权限见各函数注释（Admin 靠角色放行）。
const API_BASE = '/api/react/v1/face-match'
/** 通知收件箱接口：「名单命中」视图的「全部标为已读」只用它的 read-all（带 type，只标命中通知）。 */
const NOTIFICATIONS_API_BASE = '/api/react/v1/notifications'
/** 命中通知类型，与后端 AppNotificationTypes.FaceUnwelcomeHit、App FACE_HIT_NOTIFICATION_TYPE 一致。 */
export const FACE_HIT_NOTIFICATION_TYPE = 'face.unwelcome-hit'

/**
 * 安全约定：
 * 1. 接口响应不含对象键、COS 地址、腾讯云凭据、PersonId、FaceId；图片只能经专用内容接口由服务端转发字节。
 * 2. 请求统一带 cache: 'no-store'，不让浏览器 HTTP 缓存保留含生物识别信息的响应（服务端同样返回 no-store）。
 * 3. 抛出的错误不得带上传文件内容、图片字节或响应体里的敏感内容；本文件禁止出现 console.*，由 sourceContract 测试静态守住。
 */
const NO_STORE = { cache: 'no-store' } as const

/** 命中任务自动确认阈值的默认值（与后端一致）：档案行不存在、字段缺失或不是数字时使用。 */
export const DEFAULT_UNWELCOME_AUTO_CONFIRM_SCORE = 90
const API_BASE_URL = (((import.meta as ImportMeta & { env?: ImportMetaEnv }).env?.VITE_API_BASE_URL) || '').trim()

// ───────────── 归一化小工具（后端字段缺失 / 类型漂移时界面不崩） ─────────────

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asArray<T>(value: unknown, map: (item: unknown) => T): T[] {
  return Array.isArray(value) ? value.map(map) : []
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []
}

// ───────────── 归一化 ─────────────

export function normalizeFaceMatchConfig(value: unknown): FaceMatchConfig {
  const raw = asRecord(value)
  const permissions = asRecord(raw.permissions)
  const flags: FaceMatchPermissionFlags = {
    manage: permissions.manage === true,
    trafficView: permissions.trafficView === true,
    unwelcomeManage: permissions.unwelcomeManage === true,
    unwelcomeApprove: permissions.unwelcomeApprove === true,
    unwelcomeReview: permissions.unwelcomeReview === true,
    // 老后端没有这个字段：按没有「抓拍与比对」权限处理。
    resultsView: permissions.resultsView === true,
    // 2026-11-30 权限拆分新增的四个标志：老后端没有这些字段时按拆分前的口径回退（档案仍归 Manage、命中流仍归看图权限、
    // 通知仍归复核），页面不因后端先后上线而丢页签；参考照片新接口老后端没有，回退为 false。
    settingsManage: typeof permissions.settingsManage === 'boolean' ? permissions.settingsManage : permissions.manage === true,
    hitsView: typeof permissions.hitsView === 'boolean' ? permissions.hitsView : permissions.resultsView === true,
    hitsNotify: typeof permissions.hitsNotify === 'boolean' ? permissions.hitsNotify : permissions.unwelcomeReview === true,
    referenceView: permissions.referenceView === true,
  }
  return {
    enabled: raw.enabled === true,
    disabledReason: asNullableString(raw.disabledReason),
    region: asNullableString(raw.region),
    allowedRegions: asStringArray(raw.allowedRegions),
    objectStoreConfigured: raw.objectStoreConfigured === true,
    highBandScore: asNumber(raw.highBandScore),
    captureRetentionDays: asNumber(raw.captureRetentionDays),
    permissions: flags,
  }
}

function normalizeGateFacet(value: unknown): FaceGateFacet {
  const raw = asRecord(value)
  // warnings / hasWarnings 是 2026-10-13 新增字段：老后端没有，缺省为空数组 / false，页面不崩。
  return {
    facet: asString(raw.facet),
    requested: raw.requested === true,
    missing: asStringArray(raw.missing),
    warnings: asStringArray(raw.warnings),
  }
}

export function normalizeFaceGateReport(value: unknown): FaceGateReport {
  const raw = asRecord(value)
  const facets = asArray(raw.facets, normalizeGateFacet)
  // 报告没带 hasWarnings 时按各 facet 的 warnings 推断（始终以实际警告条目为准，避免标志位与列表不一致）。
  const hasWarnings = raw.hasWarnings === true || facets.some((facet) => facet.warnings.length > 0)
  return { facets, canSave: raw.canSave === true, hasWarnings }
}

export function normalizeFaceStoreProfile(value: unknown): FaceStoreProfile {
  const raw = asRecord(value)
  return {
    storeCode: asString(raw.storeCode),
    storeName: asNullableString(raw.storeName),
    exists: raw.exists === true,
    mode: asNumber(raw.mode),
    evaluateMatch: raw.evaluateMatch === true,
    staffExclusionEnabled: raw.staffExclusionEnabled === true,
    trafficDedupEnabled: raw.trafficDedupEnabled === true,
    unwelcomeListEnabled: raw.unwelcomeListEnabled === true,
    allowedSubjects: asNullableString(raw.allowedSubjects),
    piaReference: asNullableString(raw.piaReference),
    signageInstalledOn: asNullableString(raw.signageInstalledOn),
    staffNoticeDate: asNullableString(raw.staffNoticeDate),
    legalSignoffBy: asNullableString(raw.legalSignoffBy),
    legalSignoffAt: asNullableString(raw.legalSignoffAt),
    dedupLegalSignoffBy: asNullableString(raw.dedupLegalSignoffBy),
    dedupLegalSignoffAt: asNullableString(raw.dedupLegalSignoffAt),
    crossBorderRegion: asNullableString(raw.crossBorderRegion),
    crossBorderReviewRef: asNullableString(raw.crossBorderReviewRef),
    crossBorderReviewedBy: asNullableString(raw.crossBorderReviewedBy),
    crossBorderReviewedAt: asNullableString(raw.crossBorderReviewedAt),
    timeZoneId: asNullableString(raw.timeZoneId),
    unwelcomeAssessmentRef: asNullableString(raw.unwelcomeAssessmentRef),
    unwelcomeLegalSignoffBy: asNullableString(raw.unwelcomeLegalSignoffBy),
    unwelcomeLegalSignoffAt: asNullableString(raw.unwelcomeLegalSignoffAt),
    staffTrainingDate: asNullableString(raw.staffTrainingDate),
    privacyContact: asNullableString(raw.privacyContact),
    // 生效值：老后端没有这个字段 / 不是数字时按默认 90（0 是合法值，表示不自动确认，不能被当成缺失）。
    unwelcomeAutoConfirmScore: asNumber(raw.unwelcomeAutoConfirmScore, DEFAULT_UNWELCOME_AUTO_CONFIRM_SCORE),
    // 老后端没有这个字段时按 0（跟随系统配置）；不认识的数字原样保留，由表单按「不改动」处理。
    engine: asNumber(raw.engine),
    updatedAtUtc: asNullableString(raw.updatedAtUtc),
    updatedBy: asNullableString(raw.updatedBy),
    effectiveTimeZoneId: asString(raw.effectiveTimeZoneId),
    jurisdiction: asNullableString(raw.jurisdiction),
    crossBorderReviewValid: raw.crossBorderReviewValid === true,
    gates: normalizeFaceGateReport(raw.gates),
  }
}

function normalizeProfileListItem(value: unknown): FaceStoreProfileListItem {
  const raw = asRecord(value)
  return {
    storeCode: asString(raw.storeCode),
    storeName: asNullableString(raw.storeName),
    mode: asNumber(raw.mode),
    evaluateMatch: raw.evaluateMatch === true,
    staffExclusionEnabled: raw.staffExclusionEnabled === true,
    trafficDedupEnabled: raw.trafficDedupEnabled === true,
    unwelcomeListEnabled: raw.unwelcomeListEnabled === true,
    engine: asNumber(raw.engine),
    crossBorderReviewValid: raw.crossBorderReviewValid === true,
    gateWarningCount: Math.max(0, Math.trunc(asNumber(raw.gateWarningCount))),
    updatedAtUtc: asNullableString(raw.updatedAtUtc),
  }
}

export function normalizeFaceStaffCandidate(value: unknown): FaceStaffCandidate {
  const raw = asRecord(value)
  return {
    userGuid: asString(raw.userGuid),
    displayName: asString(raw.displayName),
    email: asNullableString(raw.email),
    enrollmentState: asString(raw.enrollmentState, 'none'),
    requiresNswNotice: raw.requiresNswNotice === true,
  }
}

export function normalizeFaceConsent(value: unknown): FaceConsent {
  const raw = asRecord(value)
  return {
    consentId: asString(raw.consentId),
    userGuid: asString(raw.userGuid),
    userName: asNullableString(raw.userName),
    consentVersion: asString(raw.consentVersion),
    signedAtUtc: asString(raw.signedAtUtc),
    method: asString(raw.method),
    hasEvidence: raw.hasEvidence === true,
    nswNoticeDate: asNullableString(raw.nswNoticeDate),
    withdrawnAtUtc: asNullableString(raw.withdrawnAtUtc),
    withdrawnReason: asNullableString(raw.withdrawnReason),
    createdAtUtc: asString(raw.createdAtUtc),
    createdBy: asString(raw.createdBy),
    active: raw.active === true,
  }
}

export function normalizeFaceConsentWithdrawResult(value: unknown): FaceConsentWithdrawResult {
  const raw = asRecord(value)
  return {
    consent: normalizeFaceConsent(raw.consent),
    withdrawnEnrollmentCount: asNumber(raw.withdrawnEnrollmentCount),
    pendingRemoteDeletionCount: asNumber(raw.pendingRemoteDeletionCount),
  }
}

export function normalizeFaceEnrollment(value: unknown): FaceEnrollment {
  const raw = asRecord(value)
  return {
    enrollmentId: asString(raw.enrollmentId),
    userGuid: asString(raw.userGuid),
    userName: asNullableString(raw.userName),
    consentId: asString(raw.consentId),
    photoCount: asNumber(raw.photoCount),
    status: asNumber(raw.status),
    statusName: asString(raw.statusName),
    enrolledAtUtc: asString(raw.enrolledAtUtc),
    enrolledBy: asString(raw.enrolledBy),
    withdrawnAtUtc: asNullableString(raw.withdrawnAtUtc),
    pendingRemoteDeletion: raw.pendingRemoteDeletion === true,
  }
}

function normalizeTrafficCounts(value: unknown): FaceTrafficCounts {
  const raw = asRecord(value)
  return {
    captureCount: asNumber(raw.captureCount),
    staffMatchCount: asNumber(raw.staffMatchCount),
    uniqueVisitorCount: asNumber(raw.uniqueVisitorCount),
    repeatCount: asNumber(raw.repeatCount),
    lowQualityCount: asNumber(raw.lowQualityCount),
    apiFailureCount: asNumber(raw.apiFailureCount),
  }
}

export function normalizeFaceTraffic(value: unknown): FaceTraffic {
  const raw = asRecord(value)
  return {
    storeCode: asString(raw.storeCode),
    storeName: asNullableString(raw.storeName),
    timeZoneId: asString(raw.timeZoneId),
    from: asString(raw.from),
    to: asString(raw.to),
    days: asArray(raw.days, (item) => {
      const day = asRecord(item)
      return { date: asString(day.date), counts: normalizeTrafficCounts(day.counts) }
    }),
    hours: asArray(raw.hours, (item) => {
      const hour = asRecord(item)
      return { hour: asNumber(hour.hour), counts: normalizeTrafficCounts(hour.counts) }
    }),
    total: normalizeTrafficCounts(raw.total),
    // 估算标注是硬要求：即使后端漏了字段也按「估算」处理。
    uniqueVisitorIsEstimate: raw.uniqueVisitorIsEstimate !== false,
  }
}

function normalizeAuditItem(value: unknown): FaceAuditItem {
  const raw = asRecord(value)
  return {
    auditId: asNumber(raw.auditId),
    atUtc: asString(raw.atUtc),
    actorId: asString(raw.actorId),
    actorName: asString(raw.actorName),
    action: asString(raw.action),
    storeCode: asNullableString(raw.storeCode),
    targetRef: asNullableString(raw.targetRef),
    result: asString(raw.result),
  }
}

function normalizePage<T>(value: unknown, map: (item: unknown) => T): FaceMatchPage<T> {
  const raw = asRecord(value)
  return {
    items: asArray(raw.items, map),
    page: asNumber(raw.page) || 1,
    pageSize: asNumber(raw.pageSize) || 20,
    hasMore: raw.hasMore === true,
  }
}

export function normalizeFaceUnwelcomeEntry(value: unknown): FaceUnwelcomeEntry {
  const raw = asRecord(value)
  return {
    entryId: asString(raw.entryId),
    incidentCategory: asNumber(raw.incidentCategory),
    incidentCategoryName: asString(raw.incidentCategoryName),
    categoryNote: asNullableString(raw.categoryNote),
    evidenceRef: asString(raw.evidenceRef),
    storeScope: asStringArray(raw.storeScope),
    submittedById: asString(raw.submittedById),
    submittedByName: asString(raw.submittedByName),
    submittedAtUtc: asString(raw.submittedAtUtc),
    approvedByName: asNullableString(raw.approvedByName),
    approvedAtUtc: asNullableString(raw.approvedAtUtc),
    secondApprovedByName: asNullableString(raw.secondApprovedByName),
    secondApprovedAtUtc: asNullableString(raw.secondApprovedAtUtc),
    approvalsNeeded: asNumber(raw.approvalsNeeded),
    approvalsDone: asNumber(raw.approvalsDone),
    reviewDueAtUtc: asString(raw.reviewDueAtUtc),
    expiresAtUtc: asString(raw.expiresAtUtc),
    status: asNumber(raw.status),
    statusName: asString(raw.statusName),
    photoCount: asNumber(raw.photoCount),
    disputeNote: asNullableString(raw.disputeNote),
    expiringSoon: raw.expiringSoon === true,
    daysToExpiry: asNumber(raw.daysToExpiry),
    canApprove: raw.canApprove === true,
    cleanupPending: raw.cleanupPending === true,
    activationNotices: asStringArray(raw.activationNotices),
    localPhotosUnusable: raw.localPhotosUnusable === true,
    // 续期：能否续期只认服务端的 canRenew；renewableUntilUtc 只有「已到期、照片还留着等续期」的条目才有值。
    // 老后端没有这两个字段时按「不能续期 / 不在保留期内」处理。
    canRenew: raw.canRenew === true,
    renewableUntilUtc: asNullableString(raw.renewableUntilUtc),
  }
}

/** 档位只认 high；未知值一律当「一般」（页面不自己算阈值，也不把未知档位抬高）。 */
function asBand(value: unknown): FaceUnwelcomeBand {
  return value === 'high' ? 'high' : 'normal'
}

/** 命中通知的四个字段（复核任务与抓拍结果的命中摘要共用）：缺失按「排队中、0 人」，计数不为负。 */
function normalizeNotifyFields(raw: Record<string, unknown>) {
  return {
    notifyState: asNullableString(raw.notifyState) ?? 'pending',
    notifiedAtUtc: asNullableString(raw.notifiedAtUtc),
    notifyRecipientCount: Math.max(0, Math.trunc(asNumber(raw.notifyRecipientCount))),
    notifyReadCount: Math.max(0, Math.trunc(asNumber(raw.notifyReadCount))),
  }
}

export function normalizeFaceUnwelcomeTask(value: unknown): FaceUnwelcomeTask {
  const raw = asRecord(value)
  const score = asNumber(raw.score)
  return {
    taskId: asString(raw.taskId),
    storeCode: asString(raw.storeCode),
    storeName: asNullableString(raw.storeName),
    cameraId: asString(raw.cameraId),
    capturedAtUtc: asString(raw.capturedAtUtc),
    entryId: asString(raw.entryId),
    score,
    // 百分比以后端的整数为准；缺失时由 score 四舍五入。
    scorePercent: asNullableNumber(raw.scorePercent) ?? Math.round(score),
    band: asBand(raw.band),
    reviewStatus: asNumber(raw.reviewStatus),
    reviewStatusName: asString(raw.reviewStatusName),
    firstReviewerName: asNullableString(raw.firstReviewerName),
    firstReviewedAtUtc: asNullableString(raw.firstReviewedAtUtc),
    secondReviewerName: asNullableString(raw.secondReviewerName),
    secondReviewedAtUtc: asNullableString(raw.secondReviewedAtUtc),
    imageAvailable: raw.imageAvailable === true,
    imageDeleteAtUtc: asString(raw.imageDeleteAtUtc),
    referencePhotoCount: Math.max(0, Math.trunc(asNumber(raw.referencePhotoCount))),
    nextStep: asString(raw.nextStep, 'none'),
    canReview: raw.canReview === true,
    // 老后端没有这个字段：按「人工复核的任务」处理。
    autoConfirmed: raw.autoConfirmed === true,
    ...normalizeNotifyFields(raw),
  }
}

/** 相似度百分比：不是有限数字时为 null（页面显示「—」），否则四舍五入并夹在 0-100。 */
function asPercent(value: unknown): number | null {
  const number = asNullableNumber(value)
  return number === null ? null : Math.min(100, Math.max(0, Math.round(number)))
}

function normalizeCaptureResultHit(value: unknown): FaceCaptureResultHit | null {
  // 没有命中：null / 缺失 / 不是对象；没有任务编号的命中无法定位，也当作没有。
  if (!value || typeof value !== 'object') return null
  const raw = asRecord(value)
  const taskId = asString(raw.taskId)
  if (!taskId) return null
  return {
    taskId,
    scorePercent: asPercent(raw.scorePercent) ?? 0,
    // 档位只认后端明确给出的值；当前接口不返回，页面不自己用阈值划档。
    band: raw.band === 'high' ? 'high' : raw.band === 'normal' ? 'normal' : null,
    reviewStatus: asNumber(raw.reviewStatus),
    reviewStatusName: asString(raw.reviewStatusName),
    imageAvailable: raw.imageAvailable === true,
    ...normalizeNotifyFields(raw),
    // 老后端没有这两个字段：按「人工复核」「已读」处理（不凭空显示未读标记）。
    autoConfirmed: raw.autoConfirmed === true,
    unread: raw.unread === true,
  }
}

export function normalizeFaceCaptureResult(value: unknown): FaceCaptureResult {
  const raw = asRecord(value)
  const evaluated = raw.evaluated === true
  return {
    captureId: asString(raw.captureId),
    storeCode: asString(raw.storeCode),
    storeName: asNullableString(raw.storeName),
    cameraId: asString(raw.cameraId),
    capturedAtUtc: asString(raw.capturedAtUtc),
    faceCount: Math.max(0, Math.trunc(asNumber(raw.faceCount))),
    isDuplicate: raw.isDuplicate === true,
    evaluated,
    // 判定保留原始取值（未知取值由页面兜底展示）；未评估一律没有判定。
    decision: evaluated ? asNullableString(raw.decision) : null,
    staffScorePercent: asPercent(raw.staffScorePercent),
    visitScorePercent: asPercent(raw.visitScorePercent),
    faceImageId: asNullableString(raw.faceImageId),
    sceneImageId: asNullableString(raw.sceneImageId),
    hit: normalizeCaptureResultHit(raw.hit),
  }
}

/** 命中流一条：缺字段按安全默认值（不未读、不可复核、命中图不在）；百分比夹在 0-100。 */
export function normalizeFaceHitResult(value: unknown): FaceHitResult {
  const raw = asRecord(value)
  return {
    taskId: asString(raw.taskId),
    captureId: asNullableString(raw.captureId),
    storeCode: asString(raw.storeCode),
    storeName: asNullableString(raw.storeName),
    cameraId: asString(raw.cameraId),
    capturedAtUtc: asString(raw.capturedAtUtc),
    scorePercent: asPercent(raw.scorePercent) ?? 0,
    band: raw.band === 'high' ? 'high' : raw.band === 'normal' ? 'normal' : null,
    reviewStatus: asNumber(raw.reviewStatus),
    reviewStatusName: asString(raw.reviewStatusName),
    autoConfirmed: raw.autoConfirmed === true,
    imageAvailable: raw.imageAvailable === true,
    unread: raw.unread === true,
    notificationId: asNullableString(raw.notificationId),
    ...normalizeNotifyFields(raw),
    canReview: raw.canReview === true,
    decision: asNullableString(raw.decision),
    staffScorePercent: asPercent(raw.staffScorePercent),
    visitScorePercent: asPercent(raw.visitScorePercent),
    faceCount: asNullableNumber(raw.faceCount) === null ? null : Math.max(0, Math.trunc(asNumber(raw.faceCount))),
  }
}

export function normalizeFaceHitSummary(value: unknown): FaceHitSummary {
  const raw = asRecord(value)
  const count = (field: unknown) => Math.max(0, Math.trunc(asNumber(field)))
  return {
    total: count(raw.total),
    unread: count(raw.unread),
    pending: count(raw.pending),
    autoConfirmed: count(raw.autoConfirmed),
    confirmed: count(raw.confirmed),
    dismissed: count(raw.dismissed),
  }
}

/** 展示名缺失（后端没给或是空白）时的占位，与后端 FaceHitResultService.UnknownDisplayName 一致。 */
const UNKNOWN_RECIPIENT_NAME = '-'

function normalizeFaceHitRecipient(value: unknown): FaceHitRecipient {
  const raw = asRecord(value)
  const read = raw.read === true
  return {
    displayName: asNullableString(raw.displayName)?.trim() ?? UNKNOWN_RECIPIENT_NAME,
    read,
    // 已读时间只在已读时有意义；未读却带了时间的脏数据按没有时间处理。
    readAtUtc: read ? asNullableString(raw.readAtUtc) : null,
  }
}

/**
 * 命中详情归一化：缺字段按安全默认值——收件人缺失 / 不是数组为空、目标图张数非法为 0（不显示目标图）、未撤回。
 * 张数夹在读取函数允许的下标范围内（最多 MAX_REFERENCE_INDEX + 1 张），避免点到永远读不了的下标。
 */
export function normalizeFaceHitDetail(value: unknown): FaceHitDetail {
  const raw = asRecord(value)
  return {
    taskId: asString(raw.taskId),
    targetPhotoCount: Math.min(MAX_REFERENCE_INDEX + 1, Math.max(0, Math.trunc(asNumber(raw.targetPhotoCount)))),
    notificationRevoked: raw.notificationRevoked === true,
    // 不是对象的数组项（null、字符串等）直接丢弃，不当成「-」收件人显示。
    recipients: Array.isArray(raw.recipients)
      ? raw.recipients.filter((item) => item !== null && typeof item === 'object').map(normalizeFaceHitRecipient)
      : [],
  }
}

function normalizeStatsEntry(value: unknown): FaceUnwelcomeStatsEntry {
  const raw = asRecord(value)
  return {
    entryId: asString(raw.entryId),
    statusName: asString(raw.statusName),
    taskCount: asNumber(raw.taskCount),
    pendingCount: asNumber(raw.pendingCount),
    dismissedCount: asNumber(raw.dismissedCount),
    confirmedCount: asNumber(raw.confirmedCount),
    // 系统自动确认的任务单独计数（不再算进「人工确认」）；老后端没有这个字段，缺失或不是数字按 0。
    autoConfirmedCount: Math.max(0, asNumber(raw.autoConfirmedCount)),
    dismissRate: asNullableNumber(raw.dismissRate),
    suggestReview: raw.suggestReview === true,
  }
}

function normalizeStatsBucket(value: unknown): FaceUnwelcomeStatsBucket {
  const raw = asRecord(value)
  return {
    from: asNumber(raw.from),
    to: asNumber(raw.to),
    total: asNumber(raw.total),
    dismissedCount: asNumber(raw.dismissedCount),
    confirmedCount: asNumber(raw.confirmedCount),
    // 系统自动确认的任务单独计数（不再算进「人工确认」）；老后端没有这个字段，缺失或不是数字按 0。
    autoConfirmedCount: Math.max(0, asNumber(raw.autoConfirmedCount)),
  }
}

export function normalizeFaceUnwelcomeStats(value: unknown): FaceUnwelcomeStats {
  const raw = asRecord(value)
  return {
    taskCount: asNumber(raw.taskCount),
    pendingCount: asNumber(raw.pendingCount),
    dismissedCount: asNumber(raw.dismissedCount),
    confirmedCount: asNumber(raw.confirmedCount),
    // 系统自动确认的任务单独计数（不再算进「人工确认」）；老后端没有这个字段，缺失或不是数字按 0。
    autoConfirmedCount: Math.max(0, asNumber(raw.autoConfirmedCount)),
    dismissRate: asNullableNumber(raw.dismissRate),
    entries: asArray(raw.entries, normalizeStatsEntry),
    scoreBuckets: asArray(raw.scoreBuckets, normalizeStatsBucket),
  }
}

// ───────────── 请求 ─────────────

function profilePath(storeCode: string) {
  return `${API_BASE}/profiles/${encodeURIComponent(storeCode)}`
}

type Envelope = ApiResponse<unknown> | unknown

/** 配置与权限标志（任何持有 FaceMatch.* 权限的账号）。 */
export async function getFaceMatchConfig(signal?: AbortSignal): Promise<FaceMatchConfig> {
  const response = await request.get<Envelope>(`${API_BASE}/config`, { signal, ...NO_STORE })
  return normalizeFaceMatchConfig(unwrapApiData(response))
}

// ----- 门店档案（Manage） -----

export async function getFaceStoreProfiles(signal?: AbortSignal): Promise<FaceStoreProfileListItem[]> {
  const response = await request.get<Envelope>(`${API_BASE}/profiles`, { signal, ...NO_STORE })
  return asArray(unwrapApiData(response), normalizeProfileListItem)
}

export async function getFaceStoreProfile(storeCode: string, signal?: AbortSignal): Promise<FaceStoreProfile> {
  const response = await request.get<Envelope>(profilePath(storeCode), { signal, ...NO_STORE })
  return normalizeFaceStoreProfile(unwrapApiData(response))
}

/**
 * 档案请求体（PUT 与 POST .../check 共用）：unwelcomeAutoConfirmScore 与 engine 始终出现在 JSON 里。
 * 后端把「省略」和 null 都当作「保持库里原值」，所以这里把缺失 / 非数字统一写成 null，绝不静默改写成别的数字；
 * 保存前页面一定先校验过阈值，真正保存时这里就是用户填的数字。
 */
export function buildProfileRequestBody(payload: FaceStoreProfileUpdateRequest): FaceStoreProfileUpdateRequest {
  const score = payload.unwelcomeAutoConfirmScore
  const engine = payload.engine
  return {
    ...payload,
    unwelcomeAutoConfirmScore: typeof score === 'number' && Number.isFinite(score) ? score : null,
    // 引擎决定人脸发往哪里：只发 0 / 1 / 2，其余一律 null（保持原值），不猜。
    engine: engine === 0 || engine === 1 || engine === 2 ? engine : null,
  }
}

/** 只检查闸门，不保存：用于表单实时提示「缺哪一项」。 */
export async function checkFaceStoreProfile(
  storeCode: string,
  payload: FaceStoreProfileUpdateRequest,
  signal?: AbortSignal,
): Promise<FaceGateReport> {
  const response = await request.post<Envelope>(`${profilePath(storeCode)}/check`, buildProfileRequestBody(payload), { signal, ...NO_STORE })
  return normalizeFaceGateReport(unwrapApiData(response))
}

/** 保存失败时闸门未满足返回 409 FACE_MATCH_GATE_NOT_MET，details 为闸门报告（见 logic.getGateReportFromError）。 */
export async function updateFaceStoreProfile(
  storeCode: string,
  payload: FaceStoreProfileUpdateRequest,
): Promise<FaceStoreProfile> {
  const response = await request.put<Envelope>(profilePath(storeCode), buildProfileRequestBody(payload), NO_STORE)
  return normalizeFaceStoreProfile(unwrapApiData(response))
}

// ----- 员工同意与登记（Manage） -----

export async function getFaceStaff(storeCode: string, keyword: string, signal?: AbortSignal): Promise<FaceStaffCandidate[]> {
  const response = await request.get<Envelope>(`${API_BASE}/staff`, {
    params: { storeCode, keyword: keyword.trim() || undefined },
    signal,
    ...NO_STORE,
  })
  return asArray(unwrapApiData(response), normalizeFaceStaffCandidate)
}

export async function getFaceConsents(userGuid: string, includeWithdrawn: boolean, signal?: AbortSignal): Promise<FaceConsent[]> {
  const response = await request.get<Envelope>(`${API_BASE}/consents`, {
    params: { userGuid, includeWithdrawn },
    signal,
    ...NO_STORE,
  })
  return asArray(unwrapApiData(response), normalizeFaceConsent)
}

/** multipart：scan 为同意书扫描件（pdf/jpg/png，≤10MB，纸质必传）。 */
export function buildFaceConsentFormData(input: CreateFaceConsentInput): FormData {
  const form = new FormData()
  form.append('userGuid', input.userGuid)
  form.append('consentVersion', input.consentVersion)
  form.append('signedAtUtc', input.signedAtUtc)
  form.append('method', input.method)
  if (input.nswNoticeDate) form.append('nswNoticeDate', input.nswNoticeDate)
  if (input.scan) form.append('scan', input.scan, input.scan.name)
  return form
}

export async function createFaceConsent(input: CreateFaceConsentInput): Promise<FaceConsent> {
  const response = await request.post<Envelope>(`${API_BASE}/consents`, buildFaceConsentFormData(input), NO_STORE)
  return normalizeFaceConsent(unwrapApiData(response))
}

export async function withdrawFaceConsent(consentId: string, reason: string): Promise<FaceConsentWithdrawResult> {
  const response = await request.post<Envelope>(
    `${API_BASE}/consents/${encodeURIComponent(consentId)}/withdraw`,
    { reason },
    NO_STORE,
  )
  return normalizeFaceConsentWithdrawResult(unwrapApiData(response))
}

export async function getFaceEnrollments(userGuid: string, activeOnly: boolean, signal?: AbortSignal): Promise<FaceEnrollment[]> {
  const response = await request.get<Envelope>(`${API_BASE}/enrollments`, {
    params: { userGuid, activeOnly },
    signal,
    ...NO_STORE,
  })
  return asArray(unwrapApiData(response), normalizeFaceEnrollment)
}

/** multipart：photos 重复 3–5 次，每张 jpeg/png ≤5MB。 */
export function buildFaceEnrollmentFormData(input: CreateFaceEnrollmentInput): FormData {
  const form = new FormData()
  form.append('userGuid', input.userGuid)
  form.append('consentId', input.consentId)
  for (const photo of input.photos) form.append('photos', photo, photo.name)
  return form
}

export async function createFaceEnrollment(input: CreateFaceEnrollmentInput): Promise<FaceEnrollment> {
  const response = await request.post<Envelope>(`${API_BASE}/enrollments`, buildFaceEnrollmentFormData(input), NO_STORE)
  return normalizeFaceEnrollment(unwrapApiData(response))
}

export async function withdrawFaceEnrollment(enrollmentId: string, reason: string): Promise<FaceEnrollment> {
  const response = await request.post<Envelope>(
    `${API_BASE}/enrollments/${encodeURIComponent(enrollmentId)}/withdraw`,
    { reason },
    NO_STORE,
  )
  return normalizeFaceEnrollment(unwrapApiData(response))
}

// ----- 客流统计（StoreTraffic.View，页面 /pos-admin/store-traffic）与审计（Manage） -----

/** from / to 为 yyyy-MM-dd；单日（from == to）时返回分小时明细。 */
export async function getFaceTraffic(store: string, from: string, to: string, signal?: AbortSignal): Promise<FaceTraffic> {
  const response = await request.get<Envelope>(`${API_BASE}/traffic`, { params: { store, from, to }, signal, ...NO_STORE })
  return normalizeFaceTraffic(unwrapApiData(response))
}

export interface FaceAuditQuery {
  store?: string
  action?: string
  from?: string
  to?: string
  page: number
  pageSize: number
}

export async function getFaceAudit(query: FaceAuditQuery, signal?: AbortSignal): Promise<FaceMatchPage<FaceAuditItem>> {
  const response = await request.get<Envelope>(`${API_BASE}/audit`, {
    params: { ...query, store: query.store || undefined, action: query.action?.trim() || undefined },
    signal,
    ...NO_STORE,
  })
  return normalizePage(unwrapApiData(response), normalizeAuditItem)
}

// ----- 不受欢迎人员名单：条目（Manage / Approve） -----

export interface FaceUnwelcomeListQuery {
  /** 状态数值：条目 0-3、任务 0-2；不传为全部。 */
  status?: number
  storeCode?: string
  page: number
  pageSize: number
}

function listParams(query: FaceUnwelcomeListQuery) {
  return {
    status: query.status === undefined ? undefined : String(query.status),
    storeCode: query.storeCode || undefined,
    page: query.page,
    pageSize: query.pageSize,
  }
}

export async function getUnwelcomeEntries(
  query: FaceUnwelcomeListQuery,
  signal?: AbortSignal,
): Promise<FaceMatchPage<FaceUnwelcomeEntry>> {
  const response = await request.get<Envelope>(`${API_BASE}/unwelcome/entries`, {
    params: listParams(query),
    signal,
    ...NO_STORE,
  })
  return normalizePage(unwrapApiData(response), normalizeFaceUnwelcomeEntry)
}

/** multipart：photos 1–5 张（jpeg/png ≤5MB）；storeScope 逗号分隔门店编码。 */
export function buildUnwelcomeEntryFormData(input: CreateFaceUnwelcomeEntryInput): FormData {
  const form = new FormData()
  form.append('incidentCategory', String(input.incidentCategory))
  if (input.categoryNote) form.append('categoryNote', input.categoryNote)
  form.append('evidenceRef', input.evidenceRef)
  form.append('storeScope', input.storeScope.join(','))
  form.append('expiresAtUtc', input.expiresAtUtc)
  for (const photo of input.photos) form.append('photos', photo, photo.name)
  return form
}

export async function createUnwelcomeEntry(input: CreateFaceUnwelcomeEntryInput): Promise<FaceUnwelcomeEntry> {
  const response = await request.post<Envelope>(`${API_BASE}/unwelcome/entries`, buildUnwelcomeEntryFormData(input), NO_STORE)
  return normalizeFaceUnwelcomeEntry(unwrapApiData(response))
}

function entryPath(entryId: string) {
  return `${API_BASE}/unwelcome/entries/${encodeURIComponent(entryId)}`
}

export async function approveUnwelcomeEntry(entryId: string): Promise<FaceUnwelcomeEntry> {
  const response = await request.post<Envelope>(`${entryPath(entryId)}/approve`, undefined, NO_STORE)
  return normalizeFaceUnwelcomeEntry(unwrapApiData(response))
}

export async function withdrawUnwelcomeEntry(entryId: string, reason: string): Promise<FaceUnwelcomeEntry> {
  const response = await request.post<Envelope>(`${entryPath(entryId)}/withdraw`, { reason }, NO_STORE)
  return normalizeFaceUnwelcomeEntry(unwrapApiData(response))
}

export async function setUnwelcomeDisputeNote(entryId: string, note: string): Promise<FaceUnwelcomeEntry> {
  const response = await request.post<Envelope>(`${entryPath(entryId)}/dispute-note`, { note }, NO_STORE)
  return normalizeFaceUnwelcomeEntry(unwrapApiData(response))
}

/**
 * 续期：POST /unwelcome/entries/{entryId}/renew，请求体 { expiresAtUtc }（需 Unwelcome.Approve）。
 * 生效中的条目只是把到期日往后延；已到期且仍在保留期内的条目会用留着的参考照片重新建档并恢复生效。
 * 新到期时刻必须晚于现在、严格晚于原到期时刻、且不超过现在起 12 个月（服务端强制，页面先按同样规则校验）。
 */
export async function renewUnwelcomeEntry(entryId: string, expiresAtUtc: string): Promise<FaceUnwelcomeEntry> {
  const response = await request.post<Envelope>(`${entryPath(entryId)}/renew`, { expiresAtUtc }, NO_STORE)
  return normalizeFaceUnwelcomeEntry(unwrapApiData(response))
}

// ----- 不受欢迎人员名单：复核任务（Review）与误报统计 -----

export async function getUnwelcomeTasks(
  query: FaceUnwelcomeListQuery,
  signal?: AbortSignal,
): Promise<FaceMatchPage<FaceUnwelcomeTask>> {
  const response = await request.get<Envelope>(`${API_BASE}/unwelcome/tasks`, {
    params: listParams(query),
    signal,
    ...NO_STORE,
  })
  return normalizePage(unwrapApiData(response), normalizeFaceUnwelcomeTask)
}

/** 单人复核：一个有复核权限的人判断一次即结束。match = 是同一个人 → 已确认；notMatch = 不是 → 已驳回。能否复核由后端 canReview 决定。 */
export async function reviewUnwelcomeTask(taskId: string, verdict: FaceReviewVerdict): Promise<FaceUnwelcomeTask> {
  const response = await request.post<Envelope>(
    `${API_BASE}/unwelcome/tasks/${encodeURIComponent(taskId)}/review`,
    { verdict },
    NO_STORE,
  )
  return normalizeFaceUnwelcomeTask(unwrapApiData(response))
}

export async function getUnwelcomeStats(signal?: AbortSignal): Promise<FaceUnwelcomeStats> {
  const response = await request.get<Envelope>(`${API_BASE}/unwelcome/stats`, { signal, ...NO_STORE })
  return normalizeFaceUnwelcomeStats(unwrapApiData(response))
}

// ───────────── 复核图片（敏感生物识别信息）：二进制取图 ─────────────

// 路径里的编号发请求前先校验，避免 ".." 之类被浏览器当成路径穿越而指向别的接口（编号来自服务端数据，这是第二道防线）。
const IMAGE_PATH_TASK_ID = /^[A-Za-z0-9-]{1,64}$/
const IMAGE_CONTENT_TYPES = ['image/jpeg', 'image/png']
/** 参考照片最多 5 张（下标 0-4）；多留余量，真实上限以任务的 referencePhotoCount 为准。 */
const MAX_REFERENCE_INDEX = 9

/**
 * 按需读取一张图片字节。1. request 只解析 JSON / 文本会弄坏二进制，所以单独用 fetch（带登录 Cookie）；
 * 2. 成功时只认 image/jpeg、image/png，返回 Blob 由调用方转 objectURL；响应体绝不写入缓存、存储、日志；
 * 3. 失败时抛 RequestError（status + 统一信封 payload），由 imageLogic.classifyReviewImageError 按状态码 / 错误码分类。
 */
async function fetchImageBlob(path: string, signal?: AbortSignal): Promise<Blob> {
  const url = `${API_BASE_URL}${path}`.replace(/([^:]\/)\/+/g, '$1')
  const response = await fetch(url, {
    method: 'GET',
    credentials: 'include',
    headers: { Accept: IMAGE_CONTENT_TYPES.join(', ') },
    signal,
    ...NO_STORE,
  })
  const contentType = (response.headers.get('content-type') || '').toLowerCase()
  if (response.ok && IMAGE_CONTENT_TYPES.some((type) => contentType.startsWith(type))) {
    return await response.blob()
  }
  const payload: unknown = contentType.includes('json') ? await response.json().catch(() => null) : null
  const message = asString(asRecord(payload).message) || `请求失败 (${response.status})`
  throw new RequestError(message, response.ok ? 502 : response.status, payload)
}

function invalidImageTarget(): RequestError {
  return new RequestError('FACE_MATCH_IMAGE_GONE', 404, { success: false, errorCode: 'FACE_MATCH_IMAGE_GONE' })
}

/** 命中抓拍：GET /unwelcome/tasks/{id}/image（需 Review 权限，服务端写审计）。 */
export async function fetchUnwelcomeTaskImage(taskId: string, signal?: AbortSignal): Promise<Blob> {
  if (!IMAGE_PATH_TASK_ID.test(taskId)) throw invalidImageTarget()
  return fetchImageBlob(`${API_BASE}/unwelcome/tasks/${taskId}/image`, signal)
}

/** 条目参考照片：GET /unwelcome/tasks/{id}/reference/{index}（index 从 0 起，张数见任务的 referencePhotoCount）。 */
export async function fetchUnwelcomeReferenceImage(taskId: string, index: number, signal?: AbortSignal): Promise<Blob> {
  if (!IMAGE_PATH_TASK_ID.test(taskId) || !Number.isInteger(index) || index < 0 || index > MAX_REFERENCE_INDEX) {
    throw invalidImageTarget()
  }
  return fetchImageBlob(`${API_BASE}/unwelcome/tasks/${taskId}/reference/${index}`, signal)
}

/**
 * 名单条目的参考照片：GET /unwelcome/entries/{entryId}/photos/{index}（index 从 0 起，张数见条目的 photoCount）。
 * 权限同「名单条目」列表（Unwelcome.Manage / Approve 任一），服务端每次读取写审计 unwelcome.entry.view-photo；
 * 待批准 / 生效中 / 到期后仍在保留期内的条目能看，已撤回或保留期已过的返回 FACE_MATCH_IMAGE_GONE。
 * 只由「查看照片」弹框在切到某张时按需调用，不预取；
 * 编号与下标发请求前先校验，非法值不发请求。
 */
export async function fetchFaceEntryPhoto(entryId: string, index: number, signal?: AbortSignal): Promise<Blob> {
  if (!IMAGE_PATH_TASK_ID.test(entryId) || !Number.isInteger(index) || index < 0 || index > MAX_REFERENCE_INDEX) {
    throw invalidImageTarget()
  }
  return fetchImageBlob(`${API_BASE}/unwelcome/entries/${entryId}/photos/${index}`, signal)
}

/** 条目缩略图接口一批最多 30 个条目编号（与后端一致）。 */
export const ENTRY_THUMBNAIL_BATCH_MAX = 30

/**
 * 名单条目列表的缩略图批量读取：POST /unwelcome/entries/thumbnails，请求体 { entryIds }，每个条目取第 1 张参考照片。
 * 权限与条目列表 / 「查看照片」一致（Unwelcome.Manage / Approve 任一）；服务端每个请求只写一条审计 unwelcome.entry.thumbnails.view。
 * 与命中图缩略图（fetchFaceHitThumbnails，走 results/thumbnails）是两个接口、两批权限：条目编号只发到这里，两边的编号不混发。
 * 编号不合法的项不发给服务端，结果按 denied 返回；全不合法 / 入参为空不发请求；超过 30 项属于调用方错误，直接抛错。
 * 返回值是最长边 ≤128 的 JPEG base64：只能交给调用方转成 objectURL 放内存，不得写缓存、存储或日志。
 */
export async function fetchFaceEntryThumbnails(entryIds: readonly string[], signal?: AbortSignal): Promise<FaceEntryThumbnail[]> {
  if (entryIds.length > ENTRY_THUMBNAIL_BATCH_MAX) throw new Error('FACE_MATCH_THUMBNAIL_BATCH_TOO_LARGE')
  const valid = [...new Set(entryIds.filter((id) => IMAGE_PATH_TASK_ID.test(id)))]
  const returned = new Map<string, FaceEntryThumbnail>()
  if (valid.length > 0) {
    const response = await request.post<Envelope>(
      `${API_BASE}/unwelcome/entries/thumbnails`,
      { entryIds: valid },
      { signal, ...NO_STORE },
    )
    for (const item of asArray(asRecord(unwrapApiData(response)).items, asRecord)) {
      // 这个接口只会返回 kind=entry；别的种类一律丢弃，不当成条目缩略图。
      if (item.kind !== 'entry') continue
      const entryId = asString(item.id)
      const status = asString(item.status, 'denied')
      returned.set(entryId, { entryId, status, imageBase64: status === 'ok' ? asNullableString(item.imageBase64) : null })
    }
  }
  return entryIds.map((entryId) => returned.get(entryId) ?? { entryId, status: 'denied', imageBase64: null })
}

// ───────────── 抓拍与比对结果 ─────────────

/** 后端单页上限 50。 */
export const RESULTS_PAGE_SIZE_MAX = 50

/**
 * 抓拍与比对结果列表（需要 FaceCapture.Images.View）。列表只有图片编号，没有任何图片字节。
 * 条件里的空串 / false 不带上；fromUtc 含、toUtc 不含。
 */
export async function getFaceCaptureResults(
  query: FaceCaptureResultQuery,
  signal?: AbortSignal,
): Promise<FaceMatchPage<FaceCaptureResult>> {
  const response = await request.get<Envelope>(`${API_BASE}/results`, {
    params: {
      storeCode: query.storeCode || undefined,
      cameraId: query.cameraId || undefined,
      decision: query.decision || undefined,
      hitOnly: query.hitOnly ? 'true' : undefined,
      fromUtc: query.fromUtc || undefined,
      toUtc: query.toUtc || undefined,
      page: query.page,
      pageSize: Math.min(RESULTS_PAGE_SIZE_MAX, Math.max(1, query.pageSize)),
    },
    signal,
    ...NO_STORE,
  })
  return normalizePage(unwrapApiData(response), normalizeFaceCaptureResult)
}

/**
 * 抓拍详情抽屉的补充信息：GET /results/hits/{taskId}/detail（能看命中流 hitsView 即可，门店范围同命中流）。
 * 名单目标图张数 + 命中通知的收件人姓名与已读状态；不含图片、不含账号标识，服务端不写审计。
 * 只在抽屉打开且这条抓拍有命中时调用一次；任务编号发请求前先校验，非法编号不发请求（按「任务不存在」处理）。
 */
export async function fetchFaceHitDetail(taskId: string, signal?: AbortSignal): Promise<FaceHitDetail> {
  if (!IMAGE_PATH_TASK_ID.test(taskId)) {
    throw new RequestError('FACE_MATCH_NOT_FOUND', 404, { success: false, errorCode: 'FACE_MATCH_NOT_FOUND' })
  }
  const response = await request.get<Envelope>(`${API_BASE}/results/hits/${taskId}/detail`, { signal, ...NO_STORE })
  return normalizeFaceHitDetail(unwrapApiData(response))
}

/**
 * 抓拍结果里的一张图片：GET /results/{captureId}/images/{imageId}（需 FaceCapture.Images.View，服务端每次读取都写审计）。
 * 只能由用户点「查看」或打开详情后按需调用；编号发请求前先校验，非法编号不发请求。
 */
export async function fetchFaceCaptureResultImage(captureId: string, imageId: string, signal?: AbortSignal): Promise<Blob> {
  if (!IMAGE_PATH_TASK_ID.test(captureId) || !IMAGE_PATH_TASK_ID.test(imageId)) throw invalidImageTarget()
  return fetchImageBlob(`${API_BASE}/results/${captureId}/images/${imageId}`, signal)
}

// ───────────── 名单命中流（以命中任务为主表，hitsView = Images.View / Hits.View / Review / Notify 任一） ─────────────

const HIT_STATUSES: readonly FaceHitStatus[] = ['all', 'unread', 'pending', 'autoConfirmed', 'confirmed', 'dismissed']

/** 命中流列表：空条件不带；hitStatus=all 等于不带；不认识的状态不发给后端（会 400）。列表只有结构化数据，没有图片。 */
export async function getFaceHits(query: FaceHitResultQuery, signal?: AbortSignal): Promise<FaceMatchPage<FaceHitResult>> {
  const status = query.hitStatus && HIT_STATUSES.includes(query.hitStatus) && query.hitStatus !== 'all' ? query.hitStatus : undefined
  const response = await request.get<Envelope>(`${API_BASE}/results/hits`, {
    params: {
      storeCode: query.storeCode || undefined,
      hitStatus: status,
      fromUtc: query.fromUtc || undefined,
      toUtc: query.toUtc || undefined,
      page: query.page,
      pageSize: Math.min(RESULTS_PAGE_SIZE_MAX, Math.max(1, query.pageSize)),
    },
    signal,
    ...NO_STORE,
  })
  return normalizePage(unwrapApiData(response), normalizeFaceHitResult)
}

/** 命中流各状态条数（门店与时间条件同列表）；unread 是当前登录人自己的未读命中通知数。 */
export async function getFaceHitSummary(
  query: Pick<FaceHitResultQuery, 'storeCode' | 'fromUtc' | 'toUtc'>,
  signal?: AbortSignal,
): Promise<FaceHitSummary> {
  const response = await request.get<Envelope>(`${API_BASE}/results/hits/summary`, {
    params: { storeCode: query.storeCode || undefined, fromUtc: query.fromUtc || undefined, toUtc: query.toUtc || undefined },
    signal,
    ...NO_STORE,
  })
  return normalizeFaceHitSummary(unwrapApiData(response))
}

/** 把当前登录人那条命中通知标为已读（幂等）；返回命中通知类型的剩余未读数。编号非法不发请求。 */
export async function markFaceHitRead(taskId: string): Promise<number> {
  if (!IMAGE_PATH_TASK_ID.test(taskId)) {
    throw new RequestError('FACE_MATCH_NOT_FOUND', 404, { success: false, errorCode: 'FACE_MATCH_NOT_FOUND' })
  }
  const response = await request.post<Envelope>(`${API_BASE}/results/hits/${taskId}/read`, undefined, NO_STORE)
  return Math.max(0, Math.trunc(asNumber(asRecord(unwrapApiData(response)).unreadCount)))
}

/**
 * 「全部标为已读」：POST /notifications/read-all?type=face.unwelcome-hit，只标命中通知（必须带 type，否则会把全部通知标为已读）。
 * 标的是当前登录人的全部命中通知，不受列表上门店 / 时间筛选的限制。
 */
export async function markAllFaceHitsRead(): Promise<void> {
  await request.post<Envelope>(`${NOTIFICATIONS_API_BASE}/read-all`, undefined, { params: { type: FACE_HIT_NOTIFICATION_TYPE }, ...NO_STORE })
}

/** 命中图原图：GET /results/hits/{taskId}/image（能看命中流 hitsView 即可，服务端每次读取写审计）。只由详情抽屉按需调用。 */
export async function fetchFaceHitImage(taskId: string, signal?: AbortSignal): Promise<Blob> {
  if (!IMAGE_PATH_TASK_ID.test(taskId)) throw invalidImageTarget()
  return fetchImageBlob(`${API_BASE}/results/hits/${taskId}/image`, signal)
}

/**
 * 命中的名单参考照片：GET /results/hits/{taskId}/reference/{index}（index 从 0 起，张数见命中详情的 targetPhotoCount）。
 * 需要 referenceView（Hits.View / Review / Notify 任一；只有 Images.View 不行），服务端每次查看写审计。
 * 只由详情抽屉的名单目标图按需调用；编号与下标发请求前先校验，非法值不发请求。
 */
export async function fetchFaceHitReferenceImage(taskId: string, index: number, signal?: AbortSignal): Promise<Blob> {
  if (!IMAGE_PATH_TASK_ID.test(taskId) || !Number.isInteger(index) || index < 0 || index > MAX_REFERENCE_INDEX) {
    throw invalidImageTarget()
  }
  return fetchImageBlob(`${API_BASE}/results/hits/${taskId}/reference/${index}`, signal)
}

/** 后端缩略图接口一批最多 30 项。 */
export const HIT_THUMBNAIL_BATCH_MAX = 30

/**
 * 命中图缩略图批量读取：POST /results/thumbnails，只请求 kind=hit（任务编号只放请求体）；服务端每个请求只写一条审计。
 * 编号不合法的项不发给服务端，结果按 denied 返回；全不合法 / 入参为空不发请求；超过 30 项属于调用方错误，直接抛错。
 * 返回值是最长边 ≤128 的 JPEG base64：只能交给调用方转成 objectURL 放内存，不得写缓存、存储或日志。
 */
export async function fetchFaceHitThumbnails(taskIds: readonly string[], signal?: AbortSignal): Promise<FaceHitThumbnail[]> {
  if (taskIds.length > HIT_THUMBNAIL_BATCH_MAX) throw new Error('FACE_MATCH_THUMBNAIL_BATCH_TOO_LARGE')
  const valid = [...new Set(taskIds.filter((id) => IMAGE_PATH_TASK_ID.test(id)))]
  const returned = new Map<string, FaceHitThumbnail>()
  if (valid.length > 0) {
    const response = await request.post<Envelope>(
      `${API_BASE}/results/thumbnails`,
      { items: valid.map((id) => ({ kind: 'hit', id })) },
      { signal, ...NO_STORE },
    )
    for (const item of asArray(asRecord(unwrapApiData(response)).items, asRecord)) {
      if (item.kind !== 'hit') continue
      const taskId = asString(item.id)
      const status = asString(item.status, 'denied')
      returned.set(taskId, { taskId, status, imageBase64: status === 'ok' ? asNullableString(item.imageBase64) : null })
    }
  }
  return taskIds.map((taskId) => returned.get(taskId) ?? { taskId, status: 'denied', imageBase64: null })
}
