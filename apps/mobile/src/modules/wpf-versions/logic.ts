import type {
  WpfPolicySummary,
  WpfRelease,
  WpfReleasePolicyRequest,
  WpfStoreSummary,
  WpfTargetScope,
} from "./types";

export const WPF_RELEASE_CHANNELS = ["production", "preview"] as const;

export function normalizeTargetScope(
  value: string | null | undefined,
): WpfTargetScope {
  const normalized = value?.trim().toLowerCase();
  return normalized === "stores" || normalized === "devices"
    ? normalized
    : "all";
}

export function normalizeVersion(value: string) {
  return value.trim().replace(/^v/i, "");
}

function parseVersion(value: string) {
  const match = normalizeVersion(value).match(
    /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$/,
  );
  return match ? match.slice(1).map((part) => Number(part ?? 0)) : null;
}

export function compareVersions(left: string, right: string) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function getPolicyValidationError(
  input: Pick<
    WpfReleasePolicyRequest,
    | "targetVersion"
    | "minimumSupportedVersion"
    | "targetScope"
    | "targetStoreGuids"
    | "targetDeviceRegistrationIds"
  > & { activeVersions?: string[] },
) {
  const targetVersion = normalizeVersion(input.targetVersion);
  const minimumVersion = normalizeVersion(input.minimumSupportedVersion);
  if (!targetVersion || !minimumVersion) return "requiredVersions" as const;
  if (!parseVersion(targetVersion) || !parseVersion(minimumVersion))
    return "invalidVersion" as const;
  if (input.activeVersions && !input.activeVersions.includes(targetVersion))
    return "targetVersionUnavailable" as const;
  if (input.activeVersions && !input.activeVersions.includes(minimumVersion))
    return "minimumVersionUnavailable" as const;
  const range = compareVersions(minimumVersion, targetVersion);
  if (range !== null && range > 0) return "minimumAboveTarget" as const;
  const targetScope = normalizeTargetScope(input.targetScope);
  if (
    targetScope === "stores" &&
    input.targetStoreGuids.filter((value) => value.trim()).length === 0
  )
    return "storesRequired" as const;
  if (
    targetScope === "devices" &&
    input.targetDeviceRegistrationIds.filter(
      (value) => Number.isInteger(value) && value > 0,
    ).length === 0
  )
    return "devicesRequired" as const;
  return null;
}

export function canSavePolicy(
  input: Pick<
    WpfReleasePolicyRequest,
    | "targetVersion"
    | "minimumSupportedVersion"
    | "targetScope"
    | "targetStoreGuids"
    | "targetDeviceRegistrationIds"
  > & { activeVersions?: string[] },
) {
  return getPolicyValidationError(input) === null;
}

export function policySummaryMatchesRequest(
  request: WpfReleasePolicyRequest,
  summary: WpfPolicySummary | null,
) {
  if (!summary) return false;
  const requestStores =
    request.targetScope === "stores"
      ? [...new Set(request.targetStoreGuids)].sort()
      : [];
  const summaryStores =
    summary.targetScope === "stores"
      ? [...new Set(summary.targetStoreGuids)].sort()
      : [];
  const requestDevices =
    request.targetScope === "devices"
      ? [...new Set(request.targetDeviceRegistrationIds)].sort((a, b) => a - b)
      : [];
  const summaryDevices =
    summary.targetScope === "devices"
      ? [...new Set(summary.targetDeviceRegistrationIds)].sort((a, b) => a - b)
      : [];
  return (
    request.channel.trim().toLowerCase() ===
      summary.channel.trim().toLowerCase() &&
    normalizeVersion(request.targetVersion) ===
      normalizeVersion(summary.targetVersion) &&
    normalizeVersion(request.minimumSupportedVersion) ===
      normalizeVersion(summary.minimumSupportedVersion) &&
    Boolean(request.forceUpdate) === Boolean(summary.forceUpdate) &&
    normalizeTargetScope(request.targetScope) ===
      normalizeTargetScope(summary.targetScope) &&
    JSON.stringify(requestStores) === JSON.stringify(summaryStores) &&
    JSON.stringify(requestDevices) === JSON.stringify(summaryDevices)
  );
}

export function inferRollback(
  targetVersion: string,
  currentTargetVersion: string | null | undefined,
) {
  if (!currentTargetVersion) return false;
  const comparison = compareVersions(
    normalizeVersion(targetVersion),
    normalizeVersion(currentTargetVersion),
  );
  return comparison !== null && comparison < 0;
}

/**
 * 被当前策略引用（等于目标版本或最低支持版本）的版本不能禁用，否则检查更新会失去有效目标。
 * 与 Web isPolicyReferencedRelease 同口径；版本号按后端 VersionsEqual 的做法先归一化再比。
 */
export function isPolicyReferencedRelease(
  release: Pick<
    WpfRelease,
    "version" | "targetVersion" | "minimumSupportedVersion"
  >,
) {
  const version = normalizeVersion(release.version);
  if (!version) return false;
  return [release.targetVersion, release.minimumSupportedVersion].some(
    (referenced) => normalizeVersion(referenced ?? "") === version,
  );
}

/** 行内「设为发布目标 / 回退到该版本」是否可用（与 Web cannotPromote 同口径）：策略已读到、版本已启用且不是当前目标。 */
export function canPromoteRelease(
  release: Pick<WpfRelease, "isActive" | "isCurrent">,
  policyReady: boolean,
) {
  return policyReady && release.isActive && !release.isCurrent;
}

/**
 * 换目标版本时沿用的最低支持版本（与 Web getEffectiveWpfMinimumSupportedVersion 同口径）：
 * 没填就取目标版本；高于目标（回退到比旧最低版本还低的版本）时压到目标版本，避免生成非法区间。
 */
export function getEffectiveMinimumSupportedVersion(
  targetVersion: string,
  minimumSupportedVersion: string | null | undefined,
) {
  const target = normalizeVersion(targetVersion);
  const minimum = normalizeVersion(minimumSupportedVersion ?? "");
  if (!target) return minimum;
  if (!minimum) return target;
  const comparison = compareVersions(minimum, target);
  return comparison !== null && comparison > 0 ? target : minimum;
}

/**
 * 行内「设为发布目标 / 回退到该版本」要提交的策略（与 Web handleSetCurrent 同口径）：
 * 只换目标版本，强制更新开关与投放范围沿用服务器当前策略；尚无策略时按「全部机器、不强制」创建首条。
 * 低于当前策略目标即回退，带上 rollbackConfirmed（后端只认这个字段，没带会拒绝）。
 */
export function buildPromotePolicyRequest(
  release: Pick<WpfRelease, "channel" | "version" | "minimumSupportedVersion">,
  summary: WpfPolicySummary | null,
): WpfReleasePolicyRequest {
  const targetVersion = normalizeVersion(release.version);
  const targetScope = normalizeTargetScope(summary?.targetScope);
  const isRollback = inferRollback(targetVersion, summary?.targetVersion);
  return {
    channel: release.channel,
    targetVersion,
    minimumSupportedVersion: getEffectiveMinimumSupportedVersion(
      targetVersion,
      summary?.minimumSupportedVersion ||
        release.minimumSupportedVersion ||
        release.version,
    ),
    forceUpdate: Boolean(summary?.forceUpdate),
    isRollback,
    rollbackConfirmed: isRollback || undefined,
    targetScope,
    targetStoreGuids:
      targetScope === "stores" ? [...(summary?.targetStoreGuids ?? [])] : [],
    targetDeviceRegistrationIds:
      targetScope === "devices"
        ? [...(summary?.targetDeviceRegistrationIds ?? [])]
        : [],
  };
}

/** 分店显示名：「代码 · 名称」，都没有时退回分店标识。 */
export function getStoreLabel(
  store: Pick<WpfStoreSummary, "storeGuid" | "storeCode" | "storeName">,
) {
  return (
    [store.storeCode, store.storeName].filter(Boolean).join(" · ") ||
    store.storeGuid
  );
}

/** 目标分店搜索：按显示名（分店代码 / 名称）不区分大小写过滤，关键字为空时原样返回。 */
export function filterStoresByKeyword<
  T extends Pick<WpfStoreSummary, "storeGuid" | "storeCode" | "storeName">,
>(stores: readonly T[], keyword: string): T[] {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return [...stores];
  return stores.filter((store) =>
    getStoreLabel(store).toLowerCase().includes(needle),
  );
}

export function getPolicySummary(
  releases: WpfRelease[],
): WpfPolicySummary | null {
  const carrier =
    releases.find((item) => item.targetVersion?.trim()) ??
    releases.find((item) => item.isCurrent);
  if (!carrier) return null;
  const targetVersion = carrier.targetVersion?.trim() || carrier.version.trim();
  if (!targetVersion) return null;
  const scope = normalizeTargetScope(carrier.targetScope);
  const targetStoreGuids = scope === "stores" ? carrier.targetStoreGuids : [];
  const targetDeviceRegistrationIds =
    scope === "devices" ? carrier.targetDeviceRegistrationIds : [];
  const currentRelease = releases.find(
    (item) => item.isCurrent || item.version.trim() === targetVersion,
  );
  return {
    channel: currentRelease?.channel ?? carrier.channel,
    targetVersion,
    minimumSupportedVersion:
      carrier.minimumSupportedVersion?.trim() || targetVersion,
    forceUpdate: Boolean(carrier.forceUpdate || currentRelease?.forceUpdate),
    targetScope: scope,
    targetStoreGuids,
    targetDeviceRegistrationIds,
    targetStoreSummaries:
      scope === "stores" ? carrier.targetStoreSummaries : [],
    targetDeviceSummaries:
      scope === "devices" ? carrier.targetDeviceSummaries : [],
    policyUpdatedAt: carrier.policyUpdatedAt,
    policyUpdatedBy: carrier.policyUpdatedBy,
  };
}

export function createLatestRequestGuard() {
  let latest = 0;
  return {
    next() {
      latest += 1;
      return latest;
    },
    invalidate() {
      latest += 1;
    },
    isCurrent(requestId: number) {
      return requestId === latest;
    },
  };
}

export function maskSha256(value: string | null) {
  if (!value) return "-";
  const trimmed = value.trim();
  return trimmed.length > 18
    ? `${trimmed.slice(0, 12)}…${trimmed.slice(-6)}`
    : trimmed;
}

export function formatFileSize(value: number | null) {
  if (!value || value <= 0) return "-";
  if (value >= 1024 * 1024 * 1024)
    return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(2)} MB`;
  return `${(value / 1024).toFixed(1)} KB`;
}

export function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message.trim()
    ? error.message
    : fallback;
}

/**
 * 更新方式（与 Web 版本发布中心 summarizeWpfLane、后端 WpfAppReleaseService 同口径）：
 * - required：开了强制更新，或最低支持版本不低于目标（低于目标的机器全部落在强制区间）；
 * - minimum：最低支持版本低于目标，低于最低版本的机器强制、其余可选；
 * - optional：只做可选提醒。
 * 摘要里的 minimumSupportedVersion 在未存时会回退成目标版本（仅供展示），所以这里读策略载体上的原始值。
 */
export type WpfPolicyMode = "optional" | "minimum" | "required";

export function getWpfPolicyMode(
  releases: readonly WpfRelease[],
  summary: Pick<WpfPolicySummary, "targetVersion" | "forceUpdate">,
): { mode: WpfPolicyMode; minimum: string | null } {
  const carrier =
    releases.find((item) => item.targetVersion?.trim()) ??
    releases.find((item) => item.isCurrent);
  const storedMinimum = carrier?.minimumSupportedVersion?.trim() || null;
  const minimumVsTarget = storedMinimum
    ? compareVersions(storedMinimum, summary.targetVersion)
    : null;
  const minimumBelowTarget = minimumVsTarget !== null && minimumVsTarget < 0;
  const minimumCoversTarget = minimumVsTarget !== null && minimumVsTarget >= 0;
  if (summary.forceUpdate || minimumCoversTarget)
    return { mode: "required", minimum: null };
  return minimumBelowTarget
    ? { mode: "minimum", minimum: storedMinimum }
    : { mode: "optional", minimum: null };
}

/** 比目标版本更新、且已启用的版本（新到旧）：有则说明「有新版本未投放」。 */
export function getWpfNewerActiveVersions(
  releases: readonly WpfRelease[],
  targetVersion: string,
): string[] {
  const versions = releases
    .filter((item) => item.isActive)
    .map((item) => normalizeVersion(item.version))
    .filter((version) => (compareVersions(version, targetVersion) ?? 0) > 0);
  return [...new Set(versions)].sort(
    (left, right) => compareVersions(right, left) ?? 0,
  );
}

export type WpfDecisionKind = "force" | "optional" | "latest" | "rollback";

export interface WpfDecisionSegment {
  kind: WpfDecisionKind;
  /** 区间边界版本，由界面拼成「低于 X」「= X」「高于 X」。 */
  bound: string;
  /** between：不低于最低版本、未到目标。 */
  variant?: "below" | "between";
}

/**
 * 设备决策预览（与 Web buildDecisionLadder 的 WPF 分支一致）：
 * 机器按自身版本落在哪一段就收到哪种提示；高于目标的机器会被提示回退，
 * 回退是否强制只取决于强制更新开关。范围外的机器保持现状，由界面另行说明。
 */
export function buildWpfDecisionLadder(
  mode: WpfPolicyMode,
  targetVersion: string,
  minimum: string | null,
): WpfDecisionSegment[] {
  const segments: WpfDecisionSegment[] = [];
  if (mode === "required") {
    segments.push({ kind: "force", bound: targetVersion, variant: "below" });
  } else if (mode === "minimum" && minimum) {
    segments.push({ kind: "force", bound: minimum, variant: "below" });
    segments.push({
      kind: "optional",
      bound: targetVersion,
      variant: "between",
    });
  } else {
    segments.push({ kind: "optional", bound: targetVersion, variant: "below" });
  }
  segments.push({ kind: "latest", bound: targetVersion });
  segments.push({ kind: "rollback", bound: targetVersion });
  return segments;
}
