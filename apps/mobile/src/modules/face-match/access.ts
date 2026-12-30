import { FACE_MATCH_PERMISSIONS } from "./constants";
import type { FaceMatchConfig, FaceMatchPermissionFlags } from "./types";

type HasPermission = (permission: string) => boolean;

/**
 * 名单页入口可见性：已登录、非 iOS 审核离线会话，且持有名单 Manage / Approve / Review 任一权限。
 * 参考照片与命中抓拍是真实的生物识别信息，审核模式没有离线演示数据，不进审核壳。
 */
export function canViewFaceUnwelcome(
  isAuthenticated: boolean,
  hasPermission: HasPermission,
  isReview: boolean,
): boolean {
  return (
    isAuthenticated &&
    !isReview &&
    (hasPermission(FACE_MATCH_PERMISSIONS.unwelcomeManage) ||
      hasPermission(FACE_MATCH_PERMISSIONS.unwelcomeApprove) ||
      hasPermission(FACE_MATCH_PERMISSIONS.unwelcomeReview))
  );
}

/**
 * 设置页入口可见性：持有 FaceMatch.Settings.Manage 或 FaceCapture.Cameras.Manage 任一权限。
 * FaceMatch.Manage 拆分后只管员工同意 / 登记照 / 审计（手机上没有这些界面），不再能打开设置页。
 */
export function canViewFaceMatchSettings(
  isAuthenticated: boolean,
  hasPermission: HasPermission,
  isReview: boolean,
): boolean {
  return (
    isAuthenticated &&
    !isReview &&
    (hasPermission(FACE_MATCH_PERMISSIONS.settingsManage) || hasPermission(FACE_MATCH_PERMISSIONS.camerasManage))
  );
}

/**
 * 命中流可见性：FaceCapture.Images.View / FaceMatch.Unwelcome.Hits.View / Review / Notify 任一
 * （与后端 hitsView 同一口径：Review、Notify 隐含查看命中，收到提醒必须点得开）。
 */
export function canViewFaceHits(isAuthenticated: boolean, hasPermission: HasPermission, isReview: boolean): boolean {
  return isAuthenticated && !isReview && hasFaceHitsPermission(hasPermission);
}

/** 只看权限码（不看登录态 / 审核会话），供页签判定等纯逻辑复用。 */
export function hasFaceHitsPermission(hasPermission: HasPermission): boolean {
  return (
    hasPermission(FACE_MATCH_PERMISSIONS.imagesView) ||
    hasPermission(FACE_MATCH_PERMISSIONS.hitsView) ||
    hasPermission(FACE_MATCH_PERMISSIONS.unwelcomeReview) ||
    hasPermission(FACE_MATCH_PERMISSIONS.hitsNotify)
  );
}

/**
 * 「抓拍与比对」入口可见性：已登录、非 iOS 审核离线会话，且持有 FaceCapture.Images.View
 * （结果里的照片是生物识别信息，与后端 FullAppMenu、接口策略同一权限）。
 */
export function canViewFaceCaptureResults(
  isAuthenticated: boolean,
  hasPermission: HasPermission,
  isReview: boolean,
): boolean {
  return isAuthenticated && !isReview && hasPermission(FACE_MATCH_PERMISSIONS.imagesView);
}

/**
 * 命中详情里能不能看名单参考照片：Hits.View / Review / Notify 任一（与后端 referenceView 同口径；
 * 只有 Images.View 不行，保持拆分前的现状）。Admin 由 hasPermission 自身放行。
 */
export function canViewHitReference(hasPermission: HasPermission): boolean {
  return (
    hasPermission(FACE_MATCH_PERMISSIONS.hitsView) ||
    hasPermission(FACE_MATCH_PERMISSIONS.unwelcomeReview) ||
    hasPermission(FACE_MATCH_PERMISSIONS.hitsNotify)
  );
}

export interface FaceSettingsSections {
  /** 门店档案区需要 FaceMatch.Settings.Manage（与后端 GET/PUT profiles 同一权限）。 */
  profile: boolean;
  /** 摄像头区需要 FaceCapture.Cameras.Manage。 */
  cameras: boolean;
}

/** 设置页两个区域各自的所需权限：入口只要任一权限，进来后每个区域仍按自己的权限显示。 */
export function resolveSettingsSections(hasPermission: HasPermission): FaceSettingsSections {
  return {
    profile: hasPermission(FACE_MATCH_PERMISSIONS.settingsManage),
    cameras: hasPermission(FACE_MATCH_PERMISSIONS.camerasManage),
  };
}

export type FaceUnwelcomeTabKey = "entries" | "review";

/**
 * 按 GET /face-match/config 返回的权限标志决定名单页的分区（顺序即页面顺序）：
 * 条目：Manage 或 Approve；命中复核：Review。与 Web 的 getVisibleTabs 同口径。
 */
export function getVisibleUnwelcomeTabs(permissions: FaceMatchPermissionFlags): FaceUnwelcomeTabKey[] {
  const tabs: FaceUnwelcomeTabKey[] = [];
  if (permissions.unwelcomeManage || permissions.unwelcomeApprove) tabs.push("entries");
  if (permissions.unwelcomeReview) tabs.push("review");
  return tabs;
}

/** 功能未开启（缺腾讯云地域 / 凭据）时只能查看，写入类操作禁用。 */
export function isWriteBlocked(config: Pick<FaceMatchConfig, "enabled"> | null | undefined): boolean {
  return !config?.enabled;
}

/** 提交带照片的条目还需要私有存储桶已配置。 */
export function canSubmitEntries(
  config: Pick<FaceMatchConfig, "enabled" | "objectStoreConfigured" | "permissions"> | null | undefined,
): boolean {
  return Boolean(config && config.enabled && config.objectStoreConfigured && config.permissions.unwelcomeManage);
}
