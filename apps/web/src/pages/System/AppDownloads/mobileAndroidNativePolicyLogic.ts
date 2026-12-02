import type {
  AndroidNativeTargetDevice,
  AndroidNativeTargetScope,
  MobileAndroidLatestBuild,
  MobileAndroidNativeUpdatePolicy,
  MobileAndroidNativeUpdatePolicyRequest,
} from '../../../types/appUpdatePolicy'

export interface MobileAndroidNativePolicyFormValue {
  enabled: boolean
  minimumSupportedBuildNumber?: number | null
  releaseMessage?: string | null
  /** 投放作用域，仅安卓 Pad POS 使用；缺省按 all。 */
  targetScope?: AndroidNativeTargetScope
  targetStoreGuids?: string[]
  targetDeviceRegistrationIds?: number[]
}

// 与后端错误码一一对应，便于表单校验与服务端拒绝共用同一组提示文案。
export type MobileAndroidNativePolicyValidationError =
  | 'NO_LATEST_BUILD'
  | 'MINIMUM_BUILD_REQUIRED'
  | 'MINIMUM_BUILD_INVALID'
  | 'MINIMUM_BUILD_ABOVE_LATEST'
  | 'RELEASE_MESSAGE_TOO_LONG'
  // 投放作用域（仅安卓 Pad POS）：前两个表单也会自检，其余只由后端返回。
  | 'TARGET_STORES_REQUIRED'
  | 'TARGET_DEVICES_REQUIRED'
  | 'TARGET_SCOPE_INVALID'
  | 'TARGET_SCOPE_NOT_SUPPORTED'
  | 'TARGET_STORES_INVALID'
  | 'TARGET_DEVICES_INVALID'
  | 'TARGET_DEVICE_DB_UNAVAILABLE'

/** 二次确认里展示的投放范围（只在支持投放的终端出现）。 */
export interface MobileAndroidNativePolicyConfirmationTarget {
  targetScope: AndroidNativeTargetScope
  storeCount: number
  deviceCount: number
}

export interface MobileAndroidNativePolicyConfirmation {
  enabled: boolean
  minimumSupportedBuildNumber: number | null
  latestBuildLabel: string
  releaseMessage: string | null
  target?: MobileAndroidNativePolicyConfirmationTarget
}

export const MOBILE_ANDROID_RELEASE_MESSAGE_MAX_LENGTH = 1000

/**
 * 同一套「最低支持构建号」策略服务的两个终端：Mobile 安卓与安卓 Pad POS（hb-pos-ipad 的安卓 APK）。
 * 两者接口形状、校验规则完全相同，只是路由与文案不同。
 */
export type AndroidNativePolicyApp = 'mobile-android' | 'pos-ipad-android'

/** 各终端文案的命名空间；平板文案与 Mobile 同一组键，便于共用表单与错误码映射。 */
export function androidNativePolicyMessagePrefix(app: AndroidNativePolicyApp = 'mobile-android') {
  return app === 'pos-ipad-android'
    ? 'system.appDownloads.updatePolicy.posIpadAndroid'
    : 'system.appDownloads.updatePolicy.mobileAndroid'
}

const INT32_MAX_VALUE = 2_147_483_647

// 后端保存失败时可能返回的业务错误码（版本冲突另由 isAppUpdatePolicyVersionConflict 处理）。
const SERVER_VALIDATION_ERROR_CODES = new Set<MobileAndroidNativePolicyValidationError>([
  'MINIMUM_BUILD_REQUIRED',
  'MINIMUM_BUILD_INVALID',
  'MINIMUM_BUILD_ABOVE_LATEST',
  'RELEASE_MESSAGE_TOO_LONG',
  'TARGET_STORES_REQUIRED',
  'TARGET_DEVICES_REQUIRED',
  'TARGET_SCOPE_INVALID',
  'TARGET_SCOPE_NOT_SUPPORTED',
  'TARGET_STORES_INVALID',
  'TARGET_DEVICES_INVALID',
  'TARGET_DEVICE_DB_UNAVAILABLE',
])

function normalizeText(value?: string | null) {
  const normalized = value?.trim()
  return normalized || null
}

function normalizeBuildNumber(value?: number | null) {
  return Number.isInteger(value) && Number(value) <= INT32_MAX_VALUE
    ? Number(value)
    : null
}

function readErrorCode(value: unknown): string | null {
  if (!value || typeof value !== 'object') {
    return null
  }

  const raw = value as Record<string, unknown>
  const code = raw.errorCode ?? raw.code
  if (typeof code === 'string') {
    return code
  }
  return readErrorCode(raw.data)
}

export function formatMobileAndroidBuildLabel(build?: MobileAndroidLatestBuild | null) {
  if (!build) {
    return '--'
  }
  return `${build.appVersion || '--'} (${build.appBuildVersion})`
}

export function buildMobileAndroidNativePolicyFormValue(
  policy: MobileAndroidNativeUpdatePolicy,
): MobileAndroidNativePolicyFormValue {
  return {
    enabled: policy.enabled,
    minimumSupportedBuildNumber: policy.minimumSupportedBuildNumber,
    releaseMessage: policy.releaseMessage,
    targetScope: policy.targetScope,
    targetStoreGuids: [...policy.targetStoreGuids],
    targetDeviceRegistrationIds: [...policy.targetDeviceRegistrationIds],
  }
}

interface NormalizedTargets {
  targetScope: AndroidNativeTargetScope
  targetStoreGuids: string[]
  targetDeviceRegistrationIds: number[]
}

/**
 * 规范化投放范围：只保留当前作用域对应的那一组目标，另一组一律清空，
 * 去空白、去重，设备只认正整数。提交与确认弹窗共用，保证「看到的就是提交的」。
 */
export function normalizeAndroidNativeTargets(
  value: Pick<
    MobileAndroidNativePolicyFormValue,
    'targetScope' | 'targetStoreGuids' | 'targetDeviceRegistrationIds'
  >,
): NormalizedTargets {
  const scope = value.targetScope ?? 'all'
  return {
    targetScope: scope,
    targetStoreGuids: scope === 'stores'
      ? [...new Set((value.targetStoreGuids ?? []).map((guid) => guid.trim()).filter(Boolean))]
      : [],
    targetDeviceRegistrationIds: scope === 'devices'
      ? [...new Set((value.targetDeviceRegistrationIds ?? []).filter(
          (id) => Number.isInteger(id) && id > 0,
        ))]
      : [],
  }
}

/** 下拉里与已选标签里展示的设备：设备编号 · 门店 · 备注。 */
export function formatAndroidNativeTargetDeviceLabel(
  device: Pick<AndroidNativeTargetDevice, 'systemDeviceNumber' | 'storeCode' | 'remarks'>,
) {
  return [device.systemDeviceNumber, device.storeCode, device.remarks]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
}

/**
 * 校验与后端 PUT 规则保持一致：
 * - 停用时不校验（保存时会清空最低构建号与说明）；
 * - 启用时必须存在公开 production 安卓包，且 1 ≤ 最低构建号 ≤ 公开包 versionCode，
 *   防止把所有设备锁死在一个装不上的版本。
 */
export function validateMobileAndroidNativePolicy(
  value: MobileAndroidNativePolicyFormValue,
  latestBuild: MobileAndroidLatestBuild | null,
  supportsTargeting = false,
): MobileAndroidNativePolicyValidationError | null {
  if (!value.enabled) {
    return null
  }

  const releaseMessage = normalizeText(value.releaseMessage)
  if (releaseMessage && releaseMessage.length > MOBILE_ANDROID_RELEASE_MESSAGE_MAX_LENGTH) {
    return 'RELEASE_MESSAGE_TOO_LONG'
  }
  if (!latestBuild) {
    return 'NO_LATEST_BUILD'
  }

  const minimum = value.minimumSupportedBuildNumber
  if (minimum === null || minimum === undefined) {
    return 'MINIMUM_BUILD_REQUIRED'
  }

  const normalizedMinimum = normalizeBuildNumber(minimum)
  if (normalizedMinimum === null || normalizedMinimum < 1) {
    return 'MINIMUM_BUILD_INVALID'
  }
  if (normalizedMinimum > latestBuild.appBuildVersion) {
    return 'MINIMUM_BUILD_ABOVE_LATEST'
  }

  // 灰度范围：选了「指定分店 / 指定设备」就必须至少选一个目标，否则等于没有人会被强制。
  if (supportsTargeting) {
    const targets = normalizeAndroidNativeTargets(value)
    if (targets.targetScope === 'stores' && targets.targetStoreGuids.length === 0) {
      return 'TARGET_STORES_REQUIRED'
    }
    if (targets.targetScope === 'devices' && targets.targetDeviceRegistrationIds.length === 0) {
      return 'TARGET_DEVICES_REQUIRED'
    }
  }
  return null
}

export function buildMobileAndroidNativePolicyRequest(
  value: MobileAndroidNativePolicyFormValue,
  expectedPolicyVersion: number,
  supportsTargeting = false,
): MobileAndroidNativeUpdatePolicyRequest {
  // 停用时与后端口径一致：最低构建号、更新说明和灰度范围一并清空，避免旧值残留在下次启用时被误用。
  if (!value.enabled) {
    return {
      expectedPolicyVersion,
      enabled: false,
      minimumSupportedBuildNumber: null,
      releaseMessage: null,
      // 支持投放的终端一律显式传作用域（包括 all），不依赖后端「缺省保持现有范围」；Mobile 不传。
      ...(supportsTargeting ? normalizeAndroidNativeTargets({}) : {}),
    }
  }

  return {
    expectedPolicyVersion,
    enabled: true,
    minimumSupportedBuildNumber: normalizeBuildNumber(value.minimumSupportedBuildNumber),
    releaseMessage: normalizeText(value.releaseMessage),
    ...(supportsTargeting ? normalizeAndroidNativeTargets(value) : {}),
  }
}

export function buildMobileAndroidNativePolicyConfirmation(
  value: MobileAndroidNativePolicyFormValue,
  latestBuild: MobileAndroidLatestBuild | null,
  supportsTargeting = false,
): MobileAndroidNativePolicyConfirmation {
  // 确认弹窗展示的是即将 PUT 的规范化值，保证「看到的就是提交的」。
  const request = buildMobileAndroidNativePolicyRequest(value, 0, supportsTargeting)
  return {
    enabled: request.enabled,
    minimumSupportedBuildNumber: request.minimumSupportedBuildNumber,
    latestBuildLabel: formatMobileAndroidBuildLabel(latestBuild),
    releaseMessage: request.releaseMessage,
    ...(supportsTargeting
      ? {
          target: {
            targetScope: request.targetScope ?? 'all',
            storeCount: request.targetStoreGuids?.length ?? 0,
            deviceCount: request.targetDeviceRegistrationIds?.length ?? 0,
          },
        }
      : {}),
  }
}

/** 识别后端返回的业务校验错误码，未知错误返回 null 交由通用失败提示处理。 */
export function resolveMobileAndroidNativePolicySaveError(
  error: unknown,
): MobileAndroidNativePolicyValidationError | null {
  if (!error || typeof error !== 'object') {
    return null
  }

  const code = readErrorCode((error as { payload?: unknown }).payload)
  return code && SERVER_VALIDATION_ERROR_CODES.has(code as MobileAndroidNativePolicyValidationError)
    ? code as MobileAndroidNativePolicyValidationError
    : null
}

/** 校验错误码到文案 key 的映射，表单校验和服务端拒绝共用。 */
export function mobileAndroidNativePolicyErrorMessageKey(
  error: MobileAndroidNativePolicyValidationError,
  app: AndroidNativePolicyApp = 'mobile-android',
) {
  const keys: Record<MobileAndroidNativePolicyValidationError, string> = {
    NO_LATEST_BUILD: 'noLatestBuild',
    MINIMUM_BUILD_REQUIRED: 'minimumBuildRequired',
    MINIMUM_BUILD_INVALID: 'minimumBuildInvalid',
    MINIMUM_BUILD_ABOVE_LATEST: 'minimumBuildAboveLatest',
    RELEASE_MESSAGE_TOO_LONG: 'releaseMessageTooLong',
    TARGET_STORES_REQUIRED: 'targetStoresRequired',
    TARGET_DEVICES_REQUIRED: 'targetDevicesRequired',
    TARGET_SCOPE_INVALID: 'targetScopeInvalid',
    TARGET_SCOPE_NOT_SUPPORTED: 'targetScopeNotSupported',
    TARGET_STORES_INVALID: 'targetStoresInvalid',
    TARGET_DEVICES_INVALID: 'targetDevicesInvalid',
    TARGET_DEVICE_DB_UNAVAILABLE: 'targetDeviceDbUnavailable',
  }
  // 灰度作用域是安卓 Pad POS 独有的概念，相关文案只放在平板命名空间，Mobile 不背这些键。
  const targeting = error.startsWith('TARGET_')
  return `${androidNativePolicyMessagePrefix(targeting ? 'pos-ipad-android' : app)}.${keys[error]}`
}
