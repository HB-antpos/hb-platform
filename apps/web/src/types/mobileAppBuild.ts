// pos-ipad = 大屏收银 EAS 项目 hb-pos-ipad；后端只为它登记安卓平板 APK（不含 OTA / 更新策略）。
export const MOBILE_APP_KEYS = ['mobile', 'pos-handheld', 'pos-ipad'] as const

export type MobileAppKey = (typeof MOBILE_APP_KEYS)[number]

export const DEFAULT_MOBILE_APP_KEY: MobileAppKey = 'mobile'

export function normalizeMobileAppKey(value?: string | number | null): MobileAppKey {
  const normalized = String(value ?? DEFAULT_MOBILE_APP_KEY).trim().toLowerCase()
  return MOBILE_APP_KEYS.includes(normalized as MobileAppKey)
    ? (normalized as MobileAppKey)
    : DEFAULT_MOBILE_APP_KEY
}

export interface MobileAppBuild {
  id: string
  appKey: MobileAppKey
  easBuildId?: string | null
  appName?: string | null
  platform?: string | null
  status?: string | null
  buildProfile?: string | null
  distribution?: string | null
  channel?: string | null
  runtimeVersion?: string | null
  appVersion?: string | null
  appBuildVersion?: string | null
  artifactUrl?: string | null
  originalArtifactUrl?: string | null
  cosArtifactUrl?: string | null
  cosObjectKey?: string | null
  cosMirroredAt?: string | null
  cosMirrorError?: string | null
  cosMirrorStatus?: string | null
  cosMirrorAttempts?: number | null
  cosMirrorLastAttemptAtUtc?: string | null
  buildDetailsPageUrl?: string | null
  gitCommitHash?: string | null
  gitCommitMessage?: string | null
  createdAt?: string | null
  completedAt?: string | null
  expirationDate?: string | null
  receivedAt?: string | null
}

export interface MobileAppBuildPagedResult {
  items: MobileAppBuild[]
  total: number
  page: number
  pageSize: number
}

export interface MobileAppOtaUpdate {
  id: string
  updateGroupId?: string | null
  updateId?: string | null
  androidUpdateId?: string | null
  channel?: string | null
  branch?: string | null
  platform?: string | null
  runtimeVersion?: string | null
  message?: string | null
  gitCommitHash?: string | null
  dashboardUrl?: string | null
  publishedAt?: string | null
  isRollback: boolean
  rollbackOfGroupId?: string | null
  createdAt?: string | null
  updatedAt?: string | null
}

export interface MobileAppOtaUpdatePagedResult {
  items: MobileAppOtaUpdate[]
  total: number
  page: number
  pageSize: number
}

export interface MobileAppOtaRollbackCommand {
  updateGroupId: string
  command: string
  warning?: string | null
}
