import { PERMISSIONS } from "@/shared/utils/access";

/** apiClient 的 baseURL 已带 /api，业务路径与其他 mobile API 一致，不再加 /api 前缀。 */
export const FACE_MATCH_API_BASE = "/react/v1/face-match";
export const FACE_CAMERAS_API_BASE = "/react/v1/face-cameras";
/** 通知收件箱（只用于「黑名单命中」通知的全部已读）；与 notifications 模块同一后端路径。 */
export const FACE_NOTIFICATIONS_API_BASE = "/react/v1/notifications";

/**
 * 后端 Permissions.FaceMatch.* / FaceCapture.Cameras.Manage。
 * 入口可见性只用这些码；页内按钮以 GET /face-match/config 返回的权限标志为准。
 * 2026-11-30 拆分：门店档案改认 settingsManage；命中流新增只读 hitsView 与收通知 hitsNotify（两者都隐含查看命中）。
 */
export const FACE_MATCH_PERMISSIONS = {
  /** 员工同意 / 登记照 / 审计。手机上只有抓拍详情里的「设为员工」用它，不点亮合并入口。 */
  manage: PERMISSIONS.FaceMatch.Manage,
  /** 门店档案（运行模式、开关、阈值、时区、合规记录）。 */
  settingsManage: PERMISSIONS.FaceMatch.Settings.Manage,
  unwelcomeManage: PERMISSIONS.FaceMatch.Unwelcome.Manage,
  unwelcomeApprove: PERMISSIONS.FaceMatch.Unwelcome.Approve,
  unwelcomeReview: PERMISSIONS.FaceMatch.Unwelcome.Review,
  /** 只读查看命中列表与详情。 */
  hitsView: PERMISSIONS.FaceMatch.Unwelcome.Hits.View,
  /** 接收命中通知与红色数字。 */
  hitsNotify: PERMISSIONS.FaceMatch.Unwelcome.Notify,
  camerasManage: PERMISSIONS.FaceCapture.CamerasManage,
  imagesView: PERMISSIONS.FaceCapture.ImagesView,
} as const;

// ───────────── 字段与上传规则（与后端、Web 一致） ─────────────

export const MB = 1024 * 1024;
/** 员工登记照最多张数；抓拍「设为员工」已有登记时追加到这个上限为止。 */
export const ENROLLMENT_PHOTO_MAX = 5;
/** 同意书版本号长度上限（与后端 MaxConsentVersionLength 一致）。 */
export const CONSENT_VERSION_MAX_LENGTH = 32;
/** NSW 员工须在登记前至少这么多天收到书面通知。 */
export const NSW_NOTICE_MIN_DAYS = 14;
/** 员工搜索关键字长度上限。 */
export const STAFF_KEYWORD_MAX_LENGTH = 50;
/** 参考照片：JPG / PNG，单张 ≤ 5MB，1–5 张。 */
export const PHOTO_MAX_BYTES = 5 * MB;
export const UNWELCOME_PHOTO_MIN = 1;
export const UNWELCOME_PHOTO_MAX = 5;
/** 名单条目到期日上限：今天起 12 个月。 */
export const UNWELCOME_MAX_EXPIRY_MONTHS = 12;
export const CATEGORY_NOTE_MAX_LENGTH = 200;
export const EVIDENCE_REF_MAX_LENGTH = 100;
export const DISPUTE_NOTE_MAX_LENGTH = 500;
export const REASON_MAX_LENGTH = 200;
export const ALLOWED_SUBJECTS_MAX_LENGTH = 200;
/**
 * 名单命中自动确认阈值（与后端 FaceStoreProfile.UnwelcomeAutoConfirmScore、Web 一致）：
 * 相似度达到或超过它，系统自动把命中任务标为「已确认」；0 = 不自动确认；非零值只允许 50–100、最多两位小数；默认 90。
 */
export const AUTO_CONFIRM_SCORE_OFF = 0;
export const AUTO_CONFIRM_SCORE_MIN = 50;
export const AUTO_CONFIRM_SCORE_MAX = 100;
export const AUTO_CONFIRM_SCORE_DEFAULT = 90;
export const PAGE_SIZE = 20;
/** 缩略图批量接口一次最多 30 项（超出服务端返回 400）。 */
export const THUMBNAIL_BATCH_MAX = 30;
/** 缩略图在列表里的显示尺寸（设计图 06：56×56，服务端缩到最长边 128px）。 */
export const THUMBNAIL_SIZE = 56;

export const CATEGORY_VIOLENCE = 1;
export const CATEGORY_ORGANISED_THEFT = 2;
export const CATEGORY_OTHER = 3;

export const ENTRY_STATUS_PENDING = 0;
export const ENTRY_STATUS_ACTIVE = 1;
export const ENTRY_STATUS_EXPIRED = 2;
export const ENTRY_STATUS_WITHDRAWN = 3;

export const REVIEW_STATUS_PENDING = 0;
export const REVIEW_STATUS_DISMISSED = 1;
export const REVIEW_STATUS_CONFIRMED = 2;

export const PROFILE_MODE_OFF = 0;
export const PROFILE_MODE_CAPTURE = 1;
export const PROFILE_MODE_MATCH = 2;

/** 后端允许的门店时区（StoreTimeZonePolicy）；空 = 自动判断。 */
export const PROFILE_TIME_ZONES = ["Australia/Sydney", "Australia/Brisbane", "Australia/Melbourne"] as const;
