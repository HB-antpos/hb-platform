// 人脸比对接口响应的防御式规范化：字段缺失 / 类型漂移时界面不崩，且不放大授权（缺少权限标志一律当 false）。
// apiClient 的响应拦截器已把 ApiResponse<T> 解包成 T；这里只关心 T 的形状。
import { AUTO_CONFIRM_SCORE_DEFAULT } from "./constants";
import type {
  FaceCamera,
  FaceCameraCapture,
  FaceCameraCaptureImage,
  FaceCameraCapturePage,
  FaceCameraList,
  FaceCaptureHit,
  FaceCaptureResult,
  FaceConsent,
  FaceEnrollment,
  FaceGateFacet,
  FaceGateReport,
  FaceHitDetail,
  FaceHitReadAllResult,
  FaceHitResult,
  FaceHitSummary,
  FaceMatchConfig,
  FaceMatchPage,
  FaceStaffCandidate,
  FaceStoreProfile,
  FaceThumbnailKind,
  FaceThumbnailResult,
  FaceThumbnailStatus,
  FaceUnwelcomeBand,
  FaceUnwelcomeEntry,
  FaceUnwelcomeTask,
} from "./types";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asArray<T>(value: unknown, map: (item: unknown) => T): T[] {
  return Array.isArray(value) ? value.map(map) : [];
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : [];
}

export function normalizeFaceMatchConfig(value: unknown): FaceMatchConfig {
  const raw = asRecord(value);
  const permissions = asRecord(raw.permissions);
  return {
    enabled: raw.enabled === true,
    disabledReason: asNullableString(raw.disabledReason),
    region: asNullableString(raw.region),
    allowedRegions: asStringArray(raw.allowedRegions),
    objectStoreConfigured: raw.objectStoreConfigured === true,
    highBandScore: asNumber(raw.highBandScore),
    captureRetentionDays: asNumber(raw.captureRetentionDays),
    permissions: {
      manage: permissions.manage === true,
      settingsManage: permissions.settingsManage === true,
      trafficView: permissions.trafficView === true,
      unwelcomeManage: permissions.unwelcomeManage === true,
      unwelcomeApprove: permissions.unwelcomeApprove === true,
      unwelcomeReview: permissions.unwelcomeReview === true,
      // 拆分后新增的三个标志：旧后端没有这些字段时一律 false（不放大授权）。
      hitsView: permissions.hitsView === true,
      hitsNotify: permissions.hitsNotify === true,
      referenceView: permissions.referenceView === true,
    },
  };
}

function normalizeGateFacet(value: unknown): FaceGateFacet {
  const raw = asRecord(value);
  return {
    facet: asString(raw.facet),
    requested: raw.requested === true,
    missing: asStringArray(raw.missing),
    warnings: asStringArray(raw.warnings),
  };
}

export function normalizeFaceGateReport(value: unknown): FaceGateReport {
  const raw = asRecord(value);
  const facets = asArray(raw.facets, normalizeGateFacet);
  // 始终以实际警告条目为准，避免标志位与列表不一致。
  const hasWarnings = raw.hasWarnings === true || facets.some((facet) => facet.warnings.length > 0);
  return { facets, canSave: raw.canSave === true, hasWarnings };
}

export function normalizeFaceStoreProfile(value: unknown): FaceStoreProfile {
  const raw = asRecord(value);
  return {
    storeCode: asString(raw.storeCode),
    storeName: asNullableString(raw.storeName),
    exists: raw.exists === true,
    mode: asNumber(raw.mode),
    evaluateMatch: raw.evaluateMatch === true,
    staffExclusionEnabled: raw.staffExclusionEnabled === true,
    trafficDedupEnabled: raw.trafficDedupEnabled === true,
    unwelcomeListEnabled: raw.unwelcomeListEnabled === true,
    hitPhotoPhoneEnabled: raw.hitPhotoPhoneEnabled === true,
    hitPhotoPosEnabled: raw.hitPhotoPosEnabled === true,
    // 缺失 / 非数字取默认 90（0 是合法值，表示关闭，必须原样保留）。
    unwelcomeAutoConfirmScore: asNullableNumber(raw.unwelcomeAutoConfirmScore) ?? AUTO_CONFIRM_SCORE_DEFAULT,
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
    updatedAtUtc: asNullableString(raw.updatedAtUtc),
    updatedBy: asNullableString(raw.updatedBy),
    effectiveTimeZoneId: asString(raw.effectiveTimeZoneId),
    jurisdiction: asNullableString(raw.jurisdiction),
    crossBorderReviewValid: raw.crossBorderReviewValid === true,
    gates: normalizeFaceGateReport(raw.gates),
  };
}

function normalizePage<T>(value: unknown, map: (item: unknown) => T): FaceMatchPage<T> {
  const raw = asRecord(value);
  return {
    items: asArray(raw.items, map),
    page: asNumber(raw.page) || 1,
    pageSize: asNumber(raw.pageSize) || 20,
    hasMore: raw.hasMore === true,
  };
}

export function normalizeFaceUnwelcomeEntry(value: unknown): FaceUnwelcomeEntry {
  const raw = asRecord(value);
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
    // 能否批准只认服务端的 canApprove（含提交人 ≠ 批准人、管理员可自批等规则），App 不自己推断。
    canApprove: raw.canApprove === true,
    cleanupPending: raw.cleanupPending === true,
    activationNotices: asStringArray(raw.activationNotices),
    localPhotosUnusable: raw.localPhotosUnusable === true,
    // 能否续期同样只认服务端（权限、状态、保留期、腾讯云侧是否已停用完毕都在服务端判定）。
    canRenew: raw.canRenew === true,
    renewableUntilUtc: asNullableString(raw.renewableUntilUtc),
  };
}

/** 档位只认 high；未知值一律当「一般」（页面不自己算阈值，也不把未知档位抬高）。 */
function asBand(value: unknown): FaceUnwelcomeBand {
  return value === "high" ? "high" : "normal";
}

export function normalizeFaceUnwelcomeTask(value: unknown): FaceUnwelcomeTask {
  const raw = asRecord(value);
  const score = asNumber(raw.score);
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
    nextStep: asString(raw.nextStep, "none"),
    // 能否复核只认服务端的 canReview，App 不自己推断。
    // nextStep 原样保留（first / none，旧后端可能还有 second），由 review-logic 统一折算成「待复核 / 已结束」。
    canReview: raw.canReview === true,
    // 只认明确的 true；缺失（旧后端）按「人工任务」处理。
    autoConfirmed: raw.autoConfirmed === true,
  };
}

export function normalizeFaceUnwelcomeEntryPage(value: unknown): FaceMatchPage<FaceUnwelcomeEntry> {
  return normalizePage(value, normalizeFaceUnwelcomeEntry);
}

export function normalizeFaceUnwelcomeTaskPage(value: unknown): FaceMatchPage<FaceUnwelcomeTask> {
  return normalizePage(value, normalizeFaceUnwelcomeTask);
}

function normalizeFaceCaptureHit(value: unknown): FaceCaptureHit | null {
  const raw = asRecord(value);
  const taskId = asString(raw.taskId);
  // 没有任务编号的命中无法关联到复核页，当作没有命中。
  if (!taskId) return null;
  return {
    taskId,
    scorePercent: asNumber(raw.scorePercent),
    band: asBand(raw.band),
    reviewStatus: asNumber(raw.reviewStatus),
    reviewStatusName: asString(raw.reviewStatusName),
    imageAvailable: raw.imageAvailable === true,
    notifyState: asString(raw.notifyState),
    notifiedAtUtc: asNullableString(raw.notifiedAtUtc),
    notifyRecipientCount: asNumber(raw.notifyRecipientCount),
    notifyReadCount: asNumber(raw.notifyReadCount),
    // 只认明确的 true：旧后端没有这三个字段，缺失时「不是自动确认、不是未读、没有通知编号」。
    autoConfirmed: raw.autoConfirmed === true,
    unread: raw.unread === true,
    notificationId: asNullableString(raw.notificationId),
  };
}

export function normalizeFaceCaptureResult(value: unknown): FaceCaptureResult {
  const raw = asRecord(value);
  return {
    captureId: asString(raw.captureId),
    storeCode: asString(raw.storeCode),
    storeName: asNullableString(raw.storeName),
    cameraId: asString(raw.cameraId),
    capturedAtUtc: asString(raw.capturedAtUtc),
    faceCount: asNumber(raw.faceCount),
    isDuplicate: raw.isDuplicate === true,
    evaluated: raw.evaluated === true,
    decision: asNullableString(raw.decision),
    staffScorePercent: asNullableNumber(raw.staffScorePercent),
    visitScorePercent: asNullableNumber(raw.visitScorePercent),
    faceImageId: asNullableString(raw.faceImageId),
    sceneImageId: asNullableString(raw.sceneImageId),
    hit: normalizeFaceCaptureHit(raw.hit),
  };
}

export function normalizeFaceCaptureResultPage(value: unknown): FaceMatchPage<FaceCaptureResult> {
  return normalizePage(value, normalizeFaceCaptureResult);
}

// ───────────── 命中流 ─────────────

/** 命中流的一行；没有任务编号的行无法打开 / 标记已读 / 取缩略图，由分页归一化丢弃。 */
export function normalizeFaceHitResult(value: unknown): FaceHitResult {
  const raw = asRecord(value);
  return {
    taskId: asString(raw.taskId),
    captureId: asNullableString(raw.captureId),
    storeCode: asString(raw.storeCode),
    storeName: asNullableString(raw.storeName),
    cameraId: asString(raw.cameraId),
    capturedAtUtc: asString(raw.capturedAtUtc),
    scorePercent: asNumber(raw.scorePercent),
    band: asBand(raw.band),
    reviewStatus: asNumber(raw.reviewStatus),
    reviewStatusName: asString(raw.reviewStatusName),
    autoConfirmed: raw.autoConfirmed === true,
    imageAvailable: raw.imageAvailable === true,
    unread: raw.unread === true,
    notificationId: asNullableString(raw.notificationId),
    notifyState: asString(raw.notifyState),
    notifiedAtUtc: asNullableString(raw.notifiedAtUtc),
    notifyRecipientCount: asNumber(raw.notifyRecipientCount),
    notifyReadCount: asNumber(raw.notifyReadCount),
    // 能否复核只认服务端的 canReview，App 不自己推断。
    canReview: raw.canReview === true,
    decision: asNullableString(raw.decision),
    staffScorePercent: asNullableNumber(raw.staffScorePercent),
    visitScorePercent: asNullableNumber(raw.visitScorePercent),
    faceCount: asNullableNumber(raw.faceCount),
  };
}

export function normalizeFaceHitResultPage(value: unknown): FaceMatchPage<FaceHitResult> {
  const page = normalizePage(value, normalizeFaceHitResult);
  return { ...page, items: page.items.filter((item) => item.taskId !== "") };
}

function asCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/** 命中流汇总：缺失 / 类型漂移的数字一律按 0；total 缺失时用四个状态之和。 */
export function normalizeFaceHitSummary(value: unknown): FaceHitSummary {
  const raw = asRecord(value);
  const pending = asCount(raw.pending);
  const autoConfirmed = asCount(raw.autoConfirmed);
  const confirmed = asCount(raw.confirmed);
  const dismissed = asCount(raw.dismissed);
  return {
    total: typeof raw.total === "number" && Number.isFinite(raw.total) ? asCount(raw.total) : pending + autoConfirmed + confirmed + dismissed,
    unread: asCount(raw.unread),
    pending,
    autoConfirmed,
    confirmed,
    dismissed,
  };
}

/** 标记已读的返回值：{ unreadCount } 或 { updated, unreadCount }；缺失按 0。 */
export function normalizeFaceHitReadAllResult(value: unknown): FaceHitReadAllResult {
  const raw = asRecord(value);
  return { updated: asCount(raw.updated), unreadCount: asCount(raw.unreadCount) };
}

/** 命中详情补充信息：只取参考照片张数（收件人展示名等其余字段一律丢弃，App 不显示姓名）。 */
export function normalizeFaceHitDetail(value: unknown): FaceHitDetail {
  const raw = asRecord(value);
  return {
    taskId: asString(raw.taskId),
    targetPhotoCount: asCount(raw.targetPhotoCount),
    photoAlertEnabled: raw.photoAlertEnabled === true,
    mergedCount: asCount(raw.mergedCount),
    lastCapturedAtUtc: asNullableString(raw.lastCapturedAtUtc),
    reviewedByName: asNullableString(raw.reviewedByName),
    reviewedAtUtc: asNullableString(raw.reviewedAtUtc),
    posShown: raw.posShown === true,
    posAcks: (Array.isArray(raw.posAcks) ? raw.posAcks : []).map((entry) => {
      const ack = asRecord(entry);
      return { deviceCode: asString(ack.deviceCode), cashierName: asNullableString(ack.cashierName), ackedAtUtc: asString(ack.ackedAtUtc) };
    }),
  };
}

/** POST /results/hits/{taskId}/read 只返回 { unreadCount }。 */
export function normalizeFaceHitUnreadCount(value: unknown): number {
  return asCount(asRecord(value).unreadCount);
}

// ───────────── 缩略图 ─────────────

/** 抓拍 / 命中缩略图接口会返回的种类。 */
const RESULT_THUMBNAIL_KINDS: readonly FaceThumbnailKind[] = ["capture", "hit"];
/** 名单条目缩略图接口只返回 entry。 */
export const ENTRY_THUMBNAIL_KINDS: readonly FaceThumbnailKind[] = ["entry"];
const THUMBNAIL_STATUSES: readonly FaceThumbnailStatus[] = ["ok", "none", "gone", "denied"];

/**
 * 缩略图批量响应：与请求同序，但调用方按 kind + id 对应，不依赖顺序。
 * - kind 不认识、或不属于这个接口（allowedKinds）的项丢弃（不编造对应关系）；status 不认识按 none（占位图标，不声称「已删除」）；
 * - imageBase64 只接受非空字符串，且只在 status=ok 时保留；ok 却没有图的按 none。
 * allowedKinds 默认是抓拍 / 命中接口的两种；条目缩略图接口传 ENTRY_THUMBNAIL_KINDS。
 */
export function normalizeFaceThumbnailResults(
  value: unknown,
  allowedKinds: readonly FaceThumbnailKind[] = RESULT_THUMBNAIL_KINDS,
): FaceThumbnailResult[] {
  const raw = asRecord(value);
  const results: FaceThumbnailResult[] = [];
  if (!Array.isArray(raw.items)) return results;
  for (const entry of raw.items) {
    const item = asRecord(entry);
    const kind = allowedKinds.find((candidate) => candidate === item.kind);
    const id = asString(item.id);
    if (!kind || !id) continue;
    const status = THUMBNAIL_STATUSES.find((candidate) => candidate === item.status) ?? "none";
    const imageBase64 = typeof item.imageBase64 === "string" && item.imageBase64 !== "" ? item.imageBase64 : null;
    if (status === "ok") {
      results.push(imageBase64 ? { kind, id, status, imageBase64 } : { kind, id, status: "none", imageBase64: null });
    } else {
      results.push({ kind, id, status, imageBase64: null });
    }
  }
  return results;
}

export function normalizeFaceCamera(value: unknown): FaceCamera {
  const raw = asRecord(value);
  return {
    cameraId: asString(raw.cameraId),
    storeCode: asString(raw.storeCode),
    storeName: asNullableString(raw.storeName),
    deviceModel: asNullableString(raw.deviceModel),
    macAddress: asNullableString(raw.macAddress),
    note: asNullableString(raw.note),
    enabled: raw.enabled === true,
    createdAtUtc: asString(raw.createdAtUtc),
    updatedAtUtc: asString(raw.updatedAtUtc),
    lastSeenAtUtc: asNullableString(raw.lastSeenAtUtc),
    online: raw.online === true,
    captureCount24h: Math.max(0, asNumber(raw.captureCount24h)),
    faceCount24h: Math.max(0, asNumber(raw.faceCount24h)),
    parseFailureCount24h: Math.max(0, asNumber(raw.parseFailureCount24h)),
    lastEventAtUtc: asNullableString(raw.lastEventAtUtc),
  };
}

/**
 * 摄像头列表。刻意不读取、不保留 token / cameraUrl 等字段：
 * 列表接口本来就不返回它们，这里再保证即使服务端以后误带也不会流进页面 state。
 */
export function normalizeFaceCameraList(value: unknown): FaceCameraList {
  const raw = asRecord(value);
  return {
    items: asArray(raw.items, normalizeFaceCamera).filter((camera) => camera.cameraId),
    generatedAtUtc: asString(raw.generatedAtUtc),
    onlineWindowMinutes: asNumber(raw.onlineWindowMinutes) || 10,
    statsWindowHours: asNumber(raw.statsWindowHours) || 24,
  };
}

const CAMERA_PARSE_STATUSES = [0, 1, 2, 3] as const;
const CAMERA_IMAGE_KINDS = [0, 1, 2] as const;
const CAMERA_STORE_MODES = ["off", "capture", "match"] as const;

function normalizeFaceCameraCaptureImage(value: unknown): FaceCameraCaptureImage {
  const raw = asRecord(value);
  const kind = CAMERA_IMAGE_KINDS.find((candidate) => candidate === raw.kind);
  return {
    imageId: asString(raw.imageId),
    // 不认识的类别按「其他」，不丢图片。
    kind: kind ?? 2,
    storage: asString(raw.storage),
    width: asNullableNumber(raw.width),
    height: asNullableNumber(raw.height),
    byteSize: Math.max(0, asNumber(raw.byteSize)),
    faceIndex: asNullableNumber(raw.faceIndex),
  };
}

function normalizeFaceCameraCapture(value: unknown): FaceCameraCapture {
  const raw = asRecord(value);
  return {
    captureId: asString(raw.captureId),
    receivedAtUtc: asString(raw.receivedAtUtc),
    cameraEventTime: asNullableString(raw.cameraEventTime),
    eventType: asNullableString(raw.eventType),
    faceCount: Math.max(0, asNumber(raw.faceCount)),
    // 不认识的解析状态保留为 null，由页面显示「未知」，不假装成某一种。
    parseStatus: CAMERA_PARSE_STATUSES.find((candidate) => candidate === raw.parseStatus) ?? null,
    parseNote: asNullableString(raw.parseNote),
    isDuplicate: raw.isDuplicate === true,
    images: asArray(raw.images, normalizeFaceCameraCaptureImage).filter((image) => image.imageId),
  };
}

/**
 * 摄像头最近抓拍（GET /face-cameras/{id}/captures）。只有元数据：没有对象键 / 地址 / 哈希；
 * canViewImages 为 false 时强制丢弃 images（即使服务端误带也不展示图片入口）。
 */
export function normalizeFaceCameraCapturePage(value: unknown): FaceCameraCapturePage {
  const raw = asRecord(value);
  const canViewImages = raw.canViewImages === true;
  return {
    items: asArray(raw.items, normalizeFaceCameraCapture)
      .filter((capture) => capture.captureId)
      .map((capture) => (canViewImages ? capture : { ...capture, images: [] })),
    page: Math.max(1, asNumber(raw.page, 1)),
    pageSize: Math.max(1, asNumber(raw.pageSize, 20)),
    hasMore: raw.hasMore === true,
    canViewImages,
    storeMode: CAMERA_STORE_MODES.find((candidate) => candidate === raw.storeMode) ?? null,
    lastSeenAtUtc: asNullableString(raw.lastSeenAtUtc),
  };
}

export function normalizeFaceStaffList(value: unknown): FaceStaffCandidate[] {
  return asArray(value, (item) => {
    const raw = asRecord(item);
    return {
      userGuid: asString(raw.userGuid),
      displayName: asString(raw.displayName),
      email: asNullableString(raw.email),
      enrollmentState: raw.enrollmentState === "active" ? ("active" as const) : ("none" as const),
      requiresNswNotice: raw.requiresNswNotice === true,
    };
  }).filter((staff) => staff.userGuid !== "");
}

export function normalizeFaceConsent(value: unknown): FaceConsent {
  const raw = asRecord(value);
  return {
    consentId: asString(raw.consentId),
    userGuid: asString(raw.userGuid),
    consentVersion: asString(raw.consentVersion),
    signedAtUtc: asString(raw.signedAtUtc),
    method: asString(raw.method),
    nswNoticeDate: asNullableString(raw.nswNoticeDate),
    // 只认明确的 true：读不到就当作不可用，宁可让店长重新记录一次同意。
    active: raw.active === true,
  };
}

export function normalizeFaceConsentList(value: unknown): FaceConsent[] {
  return asArray(value, normalizeFaceConsent).filter((consent) => consent.consentId !== "");
}

export function normalizeFaceEnrollment(value: unknown): FaceEnrollment {
  const raw = asRecord(value);
  return { enrollmentId: asString(raw.enrollmentId), userGuid: asString(raw.userGuid), photoCount: asNumber(raw.photoCount) };
}
