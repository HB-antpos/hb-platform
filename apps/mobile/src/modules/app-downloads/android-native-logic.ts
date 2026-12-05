import { readApiErrorCode, type PolicyField } from "./logic";
import type {
  AndroidNativeLatestBuild,
  AndroidNativePolicy,
  AndroidNativePolicyApp,
  AndroidNativePolicyForm,
  AndroidNativeTargetDevice,
  AndroidNativeTargetScope,
} from "./types";

// ---------------------------------------------------------------------------
// 安卓原生「最低支持构建号」策略（员工 App 安卓 / 安卓平板大屏收银）的纯逻辑。
// 口径对齐 Web apps/web/src/pages/System/AppDownloads/mobileAndroidNativePolicyLogic.ts。
// ---------------------------------------------------------------------------

export const ANDROID_RELEASE_MESSAGE_MAX_LENGTH = 1000;
const INT32_MAX = 2_147_483_647;

// 与后端错误码一一对应，表单校验与服务端拒绝共用同一组提示文案。
export type AndroidNativeValidationError =
  | "NO_LATEST_BUILD"
  | "MINIMUM_BUILD_REQUIRED"
  | "MINIMUM_BUILD_INVALID"
  | "MINIMUM_BUILD_ABOVE_LATEST"
  | "RELEASE_MESSAGE_TOO_LONG"
  // 投放范围（仅安卓平板）：前两个表单也会自检，其余只由后端返回。
  | "TARGET_STORES_REQUIRED"
  | "TARGET_DEVICES_REQUIRED"
  | "TARGET_SCOPE_INVALID"
  | "TARGET_SCOPE_NOT_SUPPORTED"
  | "TARGET_STORES_INVALID"
  | "TARGET_DEVICES_INVALID"
  | "TARGET_DEVICE_DB_UNAVAILABLE";

const SERVER_VALIDATION_ERRORS = new Set<string>([
  "MINIMUM_BUILD_REQUIRED",
  "MINIMUM_BUILD_INVALID",
  "MINIMUM_BUILD_ABOVE_LATEST",
  "RELEASE_MESSAGE_TOO_LONG",
  "TARGET_STORES_REQUIRED",
  "TARGET_DEVICES_REQUIRED",
  "TARGET_SCOPE_INVALID",
  "TARGET_SCOPE_NOT_SUPPORTED",
  "TARGET_STORES_INVALID",
  "TARGET_DEVICES_INVALID",
  "TARGET_DEVICE_DB_UNAVAILABLE",
]);

/** 只有安卓平板支持按分店 / 设备灰度强制安装；员工 App 安卓恒为全量，不展示也不提交范围字段。 */
export function supportsAndroidTargeting(app: AndroidNativePolicyApp) {
  return app === "pos-ipad-android";
}

export function formatAndroidBuildLabel(
  build: Pick<AndroidNativeLatestBuild, "appVersion" | "appBuildVersion"> | null,
) {
  if (!build) return "—";
  return `${build.appVersion || "—"} (${build.appBuildVersion})`;
}

/** 已选设备的显示名：设备编号 · 分店 · 备注。 */
export function formatAndroidTargetDeviceLabel(
  device: Pick<
    AndroidNativeTargetDevice,
    "systemDeviceNumber" | "storeCode" | "remarks"
  >,
) {
  return [device.systemDeviceNumber, device.storeCode, device.remarks]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

export function androidNativeFormFrom(
  policy: Pick<
    AndroidNativePolicy,
    | "enabled"
    | "minimumSupportedBuildNumber"
    | "releaseMessage"
    | "targetScope"
    | "targetStoreGuids"
    | "targetDeviceRegistrationIds"
  >,
): AndroidNativePolicyForm {
  return {
    enabled: policy.enabled,
    minimumSupportedBuildNumber:
      policy.minimumSupportedBuildNumber == null
        ? ""
        : String(policy.minimumSupportedBuildNumber),
    releaseMessage: policy.releaseMessage ?? "",
    targetScope: policy.targetScope,
    targetStoreGuids: [...policy.targetStoreGuids],
    targetDeviceRegistrationIds: [...policy.targetDeviceRegistrationIds],
  };
}

export interface NormalizedAndroidTargets {
  targetScope: AndroidNativeTargetScope;
  targetStoreGuids: string[];
  targetDeviceRegistrationIds: number[];
}

/**
 * 规范化投放范围：只保留当前作用域对应的那一组目标，另一组一律清空，去空白、去重，设备只认正整数。
 * 提交与确认共用，保证「看到的就是提交的」。
 */
export function normalizeAndroidNativeTargets(
  value: Partial<
    Pick<
      AndroidNativePolicyForm,
      "targetScope" | "targetStoreGuids" | "targetDeviceRegistrationIds"
    >
  >,
): NormalizedAndroidTargets {
  const scope = value.targetScope ?? "all";
  return {
    targetScope: scope,
    targetStoreGuids:
      scope === "stores"
        ? [
            ...new Set(
              (value.targetStoreGuids ?? [])
                .map((guid) => guid.trim())
                .filter(Boolean),
            ),
          ]
        : [],
    targetDeviceRegistrationIds:
      scope === "devices"
        ? [
            ...new Set(
              (value.targetDeviceRegistrationIds ?? []).filter(
                (id) => Number.isInteger(id) && id > 0,
              ),
            ),
          ]
        : [],
  };
}

/** 文本框里的最低构建号：空串为 null；只接受不超过 int32 的非负整数，其余为 NaN。 */
function parseMinimumBuild(text: string): number | null {
  const normalized = text.trim();
  if (!normalized) return null;
  if (!/^\d+$/.test(normalized)) return Number.NaN;
  const parsed = Number(normalized);
  return Number.isInteger(parsed) && parsed <= INT32_MAX ? parsed : Number.NaN;
}

/**
 * 校验与后端 PUT 规则保持一致：
 * - 停用时不校验（保存时会清空最低构建号、说明与范围）；
 * - 启用时必须存在公开 production 安卓包，且 1 ≤ 最低构建号 ≤ 公开包 versionCode，
 *   防止把所有设备锁死在一个装不上的版本；
 * - 选了「指定分店 / 指定设备」就必须至少选一个目标。
 */
export function validateAndroidNativePolicy(
  form: AndroidNativePolicyForm,
  latestBuild: Pick<AndroidNativeLatestBuild, "appBuildVersion"> | null,
  targeting = false,
): AndroidNativeValidationError | null {
  if (!form.enabled) return null;
  if (form.releaseMessage.trim().length > ANDROID_RELEASE_MESSAGE_MAX_LENGTH)
    return "RELEASE_MESSAGE_TOO_LONG";
  if (!latestBuild) return "NO_LATEST_BUILD";
  const minimum = parseMinimumBuild(form.minimumSupportedBuildNumber);
  if (minimum === null) return "MINIMUM_BUILD_REQUIRED";
  if (Number.isNaN(minimum) || minimum < 1) return "MINIMUM_BUILD_INVALID";
  if (minimum > latestBuild.appBuildVersion) return "MINIMUM_BUILD_ABOVE_LATEST";
  if (targeting) {
    const targets = normalizeAndroidNativeTargets(form);
    if (targets.targetScope === "stores" && !targets.targetStoreGuids.length)
      return "TARGET_STORES_REQUIRED";
    if (
      targets.targetScope === "devices" &&
      !targets.targetDeviceRegistrationIds.length
    )
      return "TARGET_DEVICES_REQUIRED";
  }
  return null;
}

export function buildAndroidNativePolicyPayload(
  form: AndroidNativePolicyForm,
  expectedPolicyVersion: number,
  targeting = false,
) {
  // 停用时与后端口径一致：最低构建号、更新说明和灰度范围一并清空，避免旧值在下次启用时被误用。
  if (!form.enabled) {
    return {
      expectedPolicyVersion,
      enabled: false,
      minimumSupportedBuildNumber: null,
      releaseMessage: null,
      // 支持投放的终端一律显式传作用域（包括 all），不依赖后端「缺省保持现有范围」；员工 App 不传。
      ...(targeting ? normalizeAndroidNativeTargets({}) : {}),
    };
  }
  const minimum = parseMinimumBuild(form.minimumSupportedBuildNumber);
  return {
    expectedPolicyVersion,
    enabled: true,
    minimumSupportedBuildNumber:
      minimum === null || Number.isNaN(minimum) ? null : minimum,
    releaseMessage: form.releaseMessage.trim() || null,
    ...(targeting ? normalizeAndroidNativeTargets(form) : {}),
  };
}

export interface AndroidNativeConfirmation {
  enabled: boolean;
  minimumSupportedBuildNumber: number | null;
  latestBuildLabel: string;
  releaseMessage: string | null;
  /** 只在支持投放的终端出现。 */
  target?: {
    targetScope: AndroidNativeTargetScope;
    storeCount: number;
    deviceCount: number;
  };
}

/** 确认步骤展示的是即将 PUT 的规范化值，保证「看到的就是提交的」。 */
export function buildAndroidNativeConfirmation(
  form: AndroidNativePolicyForm,
  latestBuild: AndroidNativeLatestBuild | null,
  targeting = false,
): AndroidNativeConfirmation {
  const request = buildAndroidNativePolicyPayload(form, 0, targeting);
  const targets = targeting
    ? (request as Partial<NormalizedAndroidTargets>)
    : null;
  return {
    enabled: request.enabled,
    minimumSupportedBuildNumber: request.minimumSupportedBuildNumber,
    latestBuildLabel: formatAndroidBuildLabel(latestBuild),
    releaseMessage: request.releaseMessage,
    ...(targets
      ? {
          target: {
            targetScope: targets.targetScope ?? "all",
            storeCount: targets.targetStoreGuids?.length ?? 0,
            deviceCount: targets.targetDeviceRegistrationIds?.length ?? 0,
          },
        }
      : {}),
  };
}

function sameSet<T>(left: readonly T[], right: readonly T[]) {
  const a = new Set(left);
  const b = new Set(right);
  return a.size === b.size && [...a].every((value) => b.has(value));
}

/** 保存栏的「N 项修改」：按规范化后的范围比较，切到另一种范围再切回来不算修改。 */
export function diffAndroidNativePolicyForm(
  base: AndroidNativePolicyForm,
  next: AndroidNativePolicyForm,
  targeting = false,
): PolicyField[] {
  const changed: PolicyField[] = [];
  if (base.enabled !== next.enabled) changed.push("enabled");
  if (
    base.minimumSupportedBuildNumber.trim() !==
    next.minimumSupportedBuildNumber.trim()
  )
    changed.push("minimumBuild");
  if (base.releaseMessage.trim() !== next.releaseMessage.trim())
    changed.push("message");
  if (targeting) {
    const left = normalizeAndroidNativeTargets(base);
    const right = normalizeAndroidNativeTargets(next);
    if (
      left.targetScope !== right.targetScope ||
      !sameSet(left.targetStoreGuids, right.targetStoreGuids) ||
      !sameSet(
        left.targetDeviceRegistrationIds,
        right.targetDeviceRegistrationIds,
      )
    )
      changed.push("scope");
  }
  return changed;
}

/** 识别后端返回的业务校验错误码；未知错误返回 null，交给通用失败提示。 */
export function resolveAndroidNativeSaveError(
  error: unknown,
): AndroidNativeValidationError | null {
  const code = readApiErrorCode(error);
  return code && SERVER_VALIDATION_ERRORS.has(code)
    ? (code as AndroidNativeValidationError)
    : null;
}
