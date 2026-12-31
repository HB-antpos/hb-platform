/**
 * 上班期间的临时权限：店长授予，店员在本店打卡上班后可用，下班或闭店收回。
 * 能不能用由服务端逐次判断，这里只负责显示和及时刷新。
 */

/** 开放临时授予的功能，与服务端清单一致；标识同时也是菜单路由名。 */
export const TEMPORARY_ACCESS_FEATURE_KEYS = [
  "product-query",
  "product-insights",
  "seasonal-product-insights",
  "price-updates",
  "packing",
] as const;
export type TemporaryAccessFeatureKey = (typeof TEMPORARY_ACCESS_FEATURE_KEYS)[number];

/** active 使用中；waitingClockIn 今天还没打卡上班；clockedOut 已打卡下班；storeClosed 门店已闭店。 */
export const TEMPORARY_ACCESS_STATUSES = ["active", "waitingClockIn", "clockedOut", "storeClosed"] as const;
export type TemporaryAccessStatus = (typeof TEMPORARY_ACCESS_STATUSES)[number];

/** 当前登录人拿到的一条临时权限（/auth/current 的 temporaryAccess）。 */
export interface TemporaryAccessItem {
  featureKey: TemporaryAccessFeatureKey;
  routeName: string;
  storeCode: string;
  storeName: string;
  status: TemporaryAccessStatus;
  /** 到期日期 yyyy-MM-dd（门店本地日期，当天仍可用）。 */
  expiresOn: string;
  expiresToday: boolean;
}

/** 店长在人员详情里看到的某个店员在某家店的一项授权。 */
export interface StoreUserTemporaryAccessGrant {
  status: TemporaryAccessStatus;
  expiresOn: string;
  expiresToday: boolean;
  grantedByName: string;
  grantedAtUtc: string | null;
}

export interface StoreUserTemporaryAccessFeature {
  featureKey: TemporaryAccessFeatureKey;
  /** 员工本来就有正式权限，不需要临时授予。 */
  hasPermanentAccess: boolean;
  /** 操作人自己有这个功能，才能授予别人。 */
  canGrant: boolean;
  grant: StoreUserTemporaryAccessGrant | null;
}

export interface StoreUserTemporaryAccess {
  /** 服务端总开关；关闭时不能新授予，已有授权仍可收回。 */
  enabled: boolean;
  storeCode: string;
  /** 门店今天的日期 yyyy-MM-dd，到期日期的最早可选值。 */
  storeToday: string;
  /** 到期日期的最晚可选值 yyyy-MM-dd。 */
  maxExpiresOn: string;
  features: StoreUserTemporaryAccessFeature[];
}
