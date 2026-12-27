export const AVATAR_STATUSES = ["None", "Pending", "Approved", "Rejected"] as const;
export type AvatarStatus = (typeof AVATAR_STATUSES)[number];

/** 自动检查没过的原因，顺序就是提示的先后：先说最该改的。 */
export const AVATAR_ISSUES = [
  "NoFace", "MultipleFaces", "TooFar", "TooClose", "OffCentre", "NotFrontal", "TooDark", "TooBright", "Blurry",
] as const;
export type AvatarIssue = (typeof AVATAR_ISSUES)[number];

export const AVATAR_REJECT_REASONS = ["NotSelf", "FaceCovered", "NotHalfBody", "DarkOrBlurry", "PhotoOfPhoto", "Other"] as const;
export type AvatarRejectReason = (typeof AVATAR_REJECT_REASONS)[number];

export interface MyAvatar {
  /** 对我开放了没有；false 时各处完全按旧样子显示。 */
  enabled: boolean;
  status: AvatarStatus;
  /** 为空 = 没有期限。 */
  dueAt: string | null;
  hasCurrent: boolean;
  currentThumbUrl: string | null;
  currentPhotoUrl: string | null;
  pendingPhotoUrl: string | null;
  submittedAt: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  rejectReason: AvatarRejectReason | null;
  rejectNote: string | null;
}

export interface AvatarCheck {
  passed: boolean;
  /** false = 检查这时不可用，没检查就放行。 */
  autoChecked: boolean;
  issues: AvatarIssue[];
  /** 同事平时看到的小头像，data URI。 */
  thumbUri: string | null;
}

export interface AvatarThumbnails {
  enabled: boolean;
  items: { userGuid: string; url: string }[];
}

export interface AvatarPerson {
  userGuid: string;
  name: string;
  storeNames: string[];
}

export interface AvatarReviewItem extends AvatarPerson {
  id: string;
  /** Pending / Approved / Rejected / Superseded / Withdrawn / Removed */
  status: string;
  submittedAt: string | null;
  autoChecked: boolean;
  checkIssues: AvatarIssue[];
  thumbUrl: string | null;
  photoUrl: string | null;
  currentPhotoUrl: string | null;
}

export interface AvatarMissingPerson extends AvatarPerson {
  dueAt: string | null;
  lastRejected: boolean;
}

export interface AvatarReviewSummary {
  enabled: boolean;
  pendingCount: number;
  missingCount: number;
}
