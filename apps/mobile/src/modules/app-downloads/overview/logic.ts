import type {
  ReleaseCenterTarget,
  ReleaseLaneStatus,
  WpfChannel,
} from "../release-center-nav";
import { worstLaneStatus } from "../release-center-nav";
import type {
  HandheldPolicy,
  IpadOtaRollout,
  NativePolicy,
  NativeRelease,
  OtaPolicy,
  PolicyLane,
} from "../types";
import {
  getPolicySummary,
  getWpfNewerActiveVersions,
  getWpfPolicyMode,
  getWpfRuleDeviceTotal,
  splitWpfNewerVersionsByRuleUse,
} from "../../wpf-versions/logic";
import type {
  WpfRelease,
  WpfUpdateRuleList,
} from "../../wpf-versions/types";
import type zhCopy from "@/locales/zh/releaseOverview.json";

// ---------------------------------------------------------------------------
// 投放总览（纯函数）：线路目录、各接口数据归一、待处理与最近变更。
// 口径对齐 Web apps/web/src/pages/System/AppDownloads/releaseCenterLogic.ts。
// ---------------------------------------------------------------------------

export type ReleaseOverviewCopy = typeof zhCopy;

export type OverviewTerminal =
  | "mobile"
  | "ipad"
  | "android-pad"
  | "handheld"
  | "wpf";

export const OVERVIEW_TERMINALS: readonly OverviewTerminal[] = [
  "mobile",
  "ipad",
  "android-pad",
  "handheld",
  "wpf",
];

export type ReleaseLaneKey =
  | "mobile-ios-native"
  | "mobile-android-native"
  | "mobile-ios-ota"
  | "mobile-android-ota"
  | "ipad-ios-native"
  | "ipad-ios-ota"
  | "android-pad-android-native"
  | "android-pad-android-ota"
  | "handheld-android-native"
  | "handheld-ios-native"
  | "handheld-android-ota"
  | "handheld-ios-ota"
  | "wpf-production"
  | "wpf-preview";

export interface ReleaseLaneDefinition {
  key: ReleaseLaneKey;
  terminal: OverviewTerminal;
  /** 从总览点进该线路时的落点。 */
  target: ReleaseCenterTarget;
}

/** 发布线路目录，顺序即总览中的展示顺序（终端内顺序同 Web 工作区页签）。 */
export const RELEASE_LANES: readonly ReleaseLaneDefinition[] = [
  {
    key: "mobile-ios-native",
    terminal: "mobile",
    target: { terminal: "mobile", channel: "native", platform: "ios" },
  },
  {
    key: "mobile-android-native",
    terminal: "mobile",
    target: { terminal: "mobile", channel: "native", platform: "android" },
  },
  {
    key: "mobile-ios-ota",
    terminal: "mobile",
    target: { terminal: "mobile", channel: "ota", platform: "ios" },
  },
  {
    key: "mobile-android-ota",
    terminal: "mobile",
    target: { terminal: "mobile", channel: "ota", platform: "android" },
  },
  {
    key: "ipad-ios-native",
    terminal: "ipad",
    target: { terminal: "ipad", channel: "native", platform: "ios" },
  },
  {
    key: "ipad-ios-ota",
    terminal: "ipad",
    target: { terminal: "ipad", channel: "ota", platform: "ios" },
  },
  // 安卓平板原生最低构建号策略：落到 APK（原生）页签，策略与安装包同屏。
  {
    key: "android-pad-android-native",
    terminal: "android-pad",
    target: { terminal: "android-pad", channel: "native", platform: "android" },
  },
  // 安卓平板 OTA 基线：与 iPad 同一套接口，platform=android。
  {
    key: "android-pad-android-ota",
    terminal: "android-pad",
    target: { terminal: "android-pad", channel: "ota", platform: "android" },
  },
  {
    key: "handheld-android-native",
    terminal: "handheld",
    target: { terminal: "handheld", channel: "native", platform: "android" },
  },
  {
    key: "handheld-ios-native",
    terminal: "handheld",
    target: { terminal: "handheld", channel: "native", platform: "ios" },
  },
  {
    key: "handheld-android-ota",
    terminal: "handheld",
    target: { terminal: "handheld", channel: "ota", platform: "android" },
  },
  {
    key: "handheld-ios-ota",
    terminal: "handheld",
    target: { terminal: "handheld", channel: "ota", platform: "ios" },
  },
  {
    key: "wpf-production",
    terminal: "wpf",
    target: { terminal: "wpf", wpfChannel: "production" },
  },
  {
    key: "wpf-preview",
    terminal: "wpf",
    target: { terminal: "wpf", wpfChannel: "preview" },
  },
];

export function getReleaseLaneDefinition(key: ReleaseLaneKey) {
  return RELEASE_LANES.find((lane) => lane.key === key)!;
}

/** 更新方式：optional 只提醒；minimum 低于最低版本强制；force 低于目标全部强制。 */
export type ReleaseLaneMode = "optional" | "minimum" | "force";

export type ReleaseLaneAttention =
  | {
      kind: "pending-release";
      count: number;
      latest: string;
      /** WPF：最新的那个版本已经有推送规则在推，只是还没进默认策略。 */
      byRules?: boolean;
    }
  | { kind: "binding-invalid"; reason: string | null }
  | {
      kind: "partial-rollout";
      scope: string;
      /** WPF：同通道还有几条推送规则；有规则时「范围外保持现状」不成立，文案要换。 */
      ruleCount?: number;
      /** WPF：走规则的机器总数；后台没给统计时为 null。 */
      ruleDevices?: number | null;
    };

export interface ReleaseLaneSummary {
  key: ReleaseLaneKey;
  terminal: OverviewTerminal;
  label: string;
  /** 「终端 · 线路」全名，用于待处理和最近变更。 */
  fullLabel: string;
  /** loading 期间 status 暂记 inactive，不参与终端汇总、待处理与最近变更。 */
  loading: boolean;
  status: ReleaseLaneStatus;
  target: string | null;
  /** 第二行补充：OTA ID / 手持原生 runtime / 「最低 X」，多项用 · 连接。 */
  detail: string | null;
  minimum: string | null;
  mode: ReleaseLaneMode | null;
  scope: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  attentions: ReleaseLaneAttention[];
  navTarget: ReleaseCenterTarget;
}

// ---------------------------------------------------------------------------
// 原始数据：员工端 OTA / iPad OTA / 手持策略的现有归一函数不带 updatedAt / updatedBy，
// 总览需要它们排「最近策略变更」，所以由取数层从原始响应里补读后合并进来。
// ---------------------------------------------------------------------------

export interface LaneAudit {
  updatedAt: string | null;
  updatedBy: string | null;
}

type RawRecord = Record<string, unknown>;
const asRecord = (value: unknown): RawRecord =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as RawRecord)
    : {};
const nullableText = (value: unknown) =>
  typeof value === "string" || typeof value === "number"
    ? String(value).trim() || null
    : null;

export function readLaneAudit(raw: unknown): LaneAudit {
  const record = asRecord(raw);
  return {
    updatedAt: nullableText(record.updatedAt),
    updatedBy: nullableText(record.updatedBy),
  };
}

/** 手持策略是否已由后台接管：与 Web 一致，显式 managed 或已有策略行（id 非空）。 */
export function readHandheldManaged(raw: unknown) {
  const record = asRecord(raw);
  return (
    record.managed === true ||
    record.managed === "true" ||
    (record.id !== null && record.id !== undefined)
  );
}

export interface MobileAndroidNativePolicy extends LaneAudit {
  enabled: boolean;
  minimumSupportedBuildNumber: number | null;
  latestBuild: { appVersion: string; appBuildVersion: number } | null;
  /** 投放范围：只有安卓平板可按分店 / 设备灰度；缺省按全部。 */
  targetScope?: "all" | "stores" | "devices";
  targetStoreGuids?: string[];
  targetDeviceRegistrationIds?: number[];
}

/**
 * 安卓原生最低构建号策略：员工端（/app-update-policies/mobile-android）与
 * 安卓平板（/app-update-policies/pos-ipad-android）同一形状。
 */
export function normalizeMobileAndroidNativePolicy(
  raw: unknown,
): MobileAndroidNativePolicy {
  const record = asRecord(raw);
  const minimum = Number(record.minimumSupportedBuildNumber);
  const latest = asRecord(record.latestBuild);
  const buildVersion = Number(latest.appBuildVersion);
  return {
    enabled: record.enabled === true || record.enabled === "true",
    minimumSupportedBuildNumber:
      record.minimumSupportedBuildNumber == null ||
      !Number.isInteger(minimum)
        ? null
        : minimum,
    // versionCode 必须是正整数，否则视为没有可用公开包（同 Web）。
    latestBuild:
      Number.isInteger(buildVersion) && buildVersion >= 1
        ? {
            appVersion: nullableText(latest.appVersion) ?? "",
            appBuildVersion: buildVersion,
          }
        : null,
    // 旧后端不返回作用域字段、或返回未知值：按 all，不臆造灰度范围（同 Web）。
    targetScope:
      record.targetScope === "stores" || record.targetScope === "devices"
        ? record.targetScope
        : "all",
    targetStoreGuids: Array.isArray(record.targetStoreGuids)
      ? record.targetStoreGuids.filter(
          (value): value is string => typeof value === "string",
        )
      : [],
    targetDeviceRegistrationIds: Array.isArray(
      record.targetDeviceRegistrationIds,
    )
      ? record.targetDeviceRegistrationIds.filter(
          (value): value is number =>
            Number.isInteger(value) && Number(value) > 0,
        )
      : [],
    ...readLaneAudit(raw),
  };
}

export type AuditedOtaPolicy = OtaPolicy & LaneAudit;
export type AuditedIpadOtaRollout = IpadOtaRollout & LaneAudit;
export type AuditedHandheldPolicy = HandheldPolicy &
  LaneAudit & { managed: boolean };

/** 每个数据源的读取状态；undefined 等同 loading。 */
export type LaneSource<T> =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; value: T };

export interface ReleaseOverviewSources {
  mobileIosNative?: LaneSource<{
    policy: NativePolicy;
    releases: NativeRelease[];
  }>;
  mobileAndroidNative?: LaneSource<MobileAndroidNativePolicy>;
  mobileIosOta?: LaneSource<AuditedOtaPolicy>;
  mobileAndroidOta?: LaneSource<AuditedOtaPolicy>;
  ipadNative?: LaneSource<{ policy: NativePolicy; releases: NativeRelease[] }>;
  ipadOta?: LaneSource<AuditedIpadOtaRollout>;
  androidPadNative?: LaneSource<MobileAndroidNativePolicy>;
  /** 安卓平板 OTA 基线：同 iPad 的接口，platform=android。 */
  androidPadOta?: LaneSource<AuditedIpadOtaRollout>;
  /** 手持 4 条线路共用一个接口，失败时 4 条一起标 error。 */
  handheld?: LaneSource<AuditedHandheldPolicy[]>;
  /** WPF 通道的全量版本（含停用），用于策略摘要。 */
  wpfProduction?: LaneSource<WpfRelease[]>;
  wpfPreview?: LaneSource<WpfRelease[]>;
  /** WPF 通道的推送规则：只用来把文案说准。没读到时按「不知道有没有规则」处理，线路照常显示。 */
  wpfProductionRules?: LaneSource<WpfUpdateRuleList>;
  wpfPreviewRules?: LaneSource<WpfUpdateRuleList>;
}

// ---------------------------------------------------------------------------
// 格式化
// ---------------------------------------------------------------------------

/** {name} 占位符替换（本模块直接读 JSON，不经过 i18next）。 */
export function fill(
  template: string,
  values: Record<string, string | number>,
) {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/** OTA 的 Group/Update ID 超过 12 位只显示前 8 位。 */
export function shortIdentity(value?: string | null) {
  const text = value?.trim();
  if (!text) return null;
  return text.length > 12 ? `${text.slice(0, 8)}…` : text;
}

export function formatVersionBuild(
  version?: string | null,
  build?: string | number | null,
) {
  const versionText = version?.trim();
  const buildText =
    build === null || build === undefined ? "" : String(build).trim();
  if (versionText && buildText) return `${versionText} (${buildText})`;
  if (versionText) return versionText;
  return buildText ? `build ${buildText}` : null;
}

const timezoneSuffixPattern = /(Z|[+-]\d{2}:?\d{2})$/i;

/** 后端时间多为 UTC 且可能不带时区后缀：无后缀按 UTC 解析；失败返回 NaN。 */
export function toReleaseTimestamp(value?: string | null) {
  const text = value?.trim();
  if (!text) return Number.NaN;
  const normalized = timezoneSuffixPattern.test(text)
    ? text
    : `${text.replace(" ", "T")}Z`;
  return Date.parse(normalized);
}

/** 本地时区 MM-DD HH:mm（跨年时带年份）；无法解析时原样返回，空值显示破折号。 */
export function formatReleaseTime(
  value: string | null | undefined,
  now: Date = new Date(),
) {
  if (!value) return "—";
  const timestamp = toReleaseTimestamp(value);
  if (!Number.isFinite(timestamp)) return value;
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return date.getFullYear() === now.getFullYear()
    ? `${day} ${time}`
    : `${date.getFullYear()}-${day} ${time}`;
}

type ScopeKind = "all" | "stores" | "devices";

export function formatScope(
  kind: ScopeKind,
  count: number,
  copy: ReleaseOverviewCopy,
) {
  return kind === "all"
    ? copy.scope.all
    : fill(copy.scope[kind], { count });
}

function joinDetail(
  detail: string | null,
  minimum: string | null,
  copy: ReleaseOverviewCopy,
) {
  const parts = [
    detail,
    minimum ? fill(copy.minimum, { value: minimum }) : null,
  ].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(" · ") : null;
}

// ---------------------------------------------------------------------------
// 各线路归一
// ---------------------------------------------------------------------------

type LaneCore = Omit<
  ReleaseLaneSummary,
  | "key"
  | "terminal"
  | "label"
  | "fullLabel"
  | "loading"
  | "status"
  | "navTarget"
  | "detail"
> & { enabled: boolean; detail: string | null };

/** 状态：未启用 → inactive；启用且有待处理事项 → pending；否则 active。 */
function finalize(
  key: ReleaseLaneKey,
  core: LaneCore,
  copy: ReleaseOverviewCopy,
): ReleaseLaneSummary {
  const { enabled, detail, ...rest } = core;
  return {
    ...laneShell(key, copy),
    ...rest,
    loading: false,
    status: !enabled
      ? "inactive"
      : rest.attentions.length
        ? "pending"
        : "active",
    // 未启用时客户端不会收到提示，补充信息、方式与范围都不展示（同 Web）。
    detail: enabled ? joinDetail(detail, rest.minimum, copy) : null,
    mode: enabled ? rest.mode : null,
    scope: enabled ? rest.scope : null,
  };
}

function laneShell(key: ReleaseLaneKey, copy: ReleaseOverviewCopy) {
  const definition = getReleaseLaneDefinition(key);
  const label = copy.lanes[key];
  return {
    key,
    terminal: definition.terminal,
    label,
    fullLabel: `${copy.terminals[definition.terminal]} · ${label}`,
    navTarget: definition.target,
  };
}

function placeholderLane(
  key: ReleaseLaneKey,
  copy: ReleaseOverviewCopy,
  state: "loading" | "error",
): ReleaseLaneSummary {
  return {
    ...laneShell(key, copy),
    loading: state === "loading",
    status: state === "error" ? "error" : "inactive",
    target: null,
    detail: null,
    minimum: null,
    mode: null,
    scope: null,
    updatedAt: null,
    updatedBy: null,
    attentions: [],
  };
}

/** 员工端 iOS / iPad 原生：策略指向 App Store 登记的 releaseId。 */
export function summarizeNativeLane(
  key: "mobile-ios-native" | "ipad-ios-native",
  policy: NativePolicy,
  releases: readonly NativeRelease[],
  copy: ReleaseOverviewCopy,
): ReleaseLaneSummary {
  const activeRelease =
    releases.find((release) => release.id === policy.releaseId) ?? null;
  const minimum = policy.minimumSupportedVersion
    ? formatVersionBuild(
        policy.minimumSupportedVersion,
        policy.minimumSupportedBuildNumber,
      )
    : null;
  const attentions: ReleaseLaneAttention[] = [];
  if (policy.enabled && activeRelease) {
    // 比当前目标登记得更晚、还没投放的版本。
    const activeTime = toReleaseTimestamp(activeRelease.createdAt);
    const newer = releases
      .filter((release) => release.id !== activeRelease.id)
      .filter((release) => toReleaseTimestamp(release.createdAt) > activeTime)
      .sort(
        (left, right) =>
          toReleaseTimestamp(right.createdAt) -
          toReleaseTimestamp(left.createdAt),
      );
    if (newer.length)
      attentions.push({
        kind: "pending-release",
        count: newer.length,
        latest:
          formatVersionBuild(newer[0].version, newer[0].buildNumber) ??
          newer[0].version,
      });
  }
  // 员工端 iOS 没有分店定向，后端恒为 all；iPad 才可能是部分分店。
  const scope = formatScope(
    policy.targetScope,
    policy.targetStoreGuids.length,
    copy,
  );
  return finalize(
    key,
    {
      enabled: policy.enabled,
      target: activeRelease
        ? formatVersionBuild(activeRelease.version, activeRelease.buildNumber)
        : policy.latestVersion,
      detail: null,
      minimum,
      mode: minimum ? "minimum" : "optional",
      scope,
      updatedAt: policy.updatedAt,
      updatedBy: policy.updatedBy,
      attentions,
    },
    copy,
  );
}

/**
 * 安卓原生（员工端 / 安卓平板同一形状）：目标固定为当前公开的 production 包，只设最低支持构建号。
 */
export function summarizeMobileAndroidNativeLane(
  policy: MobileAndroidNativePolicy,
  copy: ReleaseOverviewCopy,
  key:
    | "mobile-android-native"
    | "android-pad-android-native" = "mobile-android-native",
): ReleaseLaneSummary {
  const latest = policy.latestBuild;
  const minimum =
    policy.minimumSupportedBuildNumber !== null
      ? `build ${policy.minimumSupportedBuildNumber}`
      : null;
  const targetScope = policy.targetScope ?? "all";
  return finalize(
    key,
    {
      enabled: policy.enabled,
      target: latest
        ? formatVersionBuild(latest.appVersion, latest.appBuildVersion)
        : null,
      detail: null,
      minimum,
      mode: minimum ? "minimum" : "optional",
      // 安卓平板可按分店 / 设备灰度：总览不能把灰度显示成「全部」，否则会让人以为所有平板都被强制。
      scope: formatScope(
        targetScope,
        targetScope === "devices"
          ? (policy.targetDeviceRegistrationIds?.length ?? 0)
          : (policy.targetStoreGuids?.length ?? 0),
        copy,
      ),
      updatedAt: policy.updatedAt,
      updatedBy: policy.updatedBy,
      attentions: [],
    },
    copy,
  );
}

/** 员工端 OTA（只看 production 环境，同 Web）。 */
export function summarizeMobileOtaLane(
  key: "mobile-ios-ota" | "mobile-android-ota",
  policy: AuditedOtaPolicy,
  copy: ReleaseOverviewCopy,
): ReleaseLaneSummary {
  const runtime =
    policy.targetRelease?.runtimeVersion || policy.targetRuntimeVersion;
  return finalize(
    key,
    {
      enabled: policy.enabled,
      target: runtime ? `runtime ${runtime}` : null,
      detail: shortIdentity(policy.targetRelease?.updateGroupId),
      minimum: null,
      mode: policy.required ? "force" : "optional",
      scope: copy.scope.all,
      updatedAt: policy.updatedAt,
      updatedBy: policy.updatedBy,
      attentions: [],
    },
    copy,
  );
}

/**
 * 大屏收银 OTA 基线（iPad / 安卓平板共用）：线路键取自基线自身的 platform。
 * 旧版主后台不认 platform 时，安卓请求会拿到 iPad 基线（键为 ipad-ios-ota），
 * 汇总时在安卓平板的数据源里找不到 android-pad-android-ota，该线路自然显示读取失败，
 * 不会把 iPad 策略冒充成安卓平板的。
 */
export function summarizeIpadOtaLane(
  rollout: AuditedIpadOtaRollout,
  copy: ReleaseOverviewCopy,
): ReleaseLaneSummary {
  const release = rollout.release;
  return finalize(
    rollout.platform === "android" ? "android-pad-android-ota" : "ipad-ios-ota",
    {
      enabled: rollout.enabled,
      target: release?.runtimeVersion
        ? `runtime ${release.runtimeVersion}`
        : null,
      detail: shortIdentity(release?.updateGroupId),
      minimum: null,
      mode: rollout.forceUpdate ? "force" : "optional",
      scope: formatScope(
        rollout.targetScope,
        rollout.targetStoreGuids.length,
        copy,
      ),
      updatedAt: rollout.updatedAt,
      updatedBy: rollout.updatedBy,
      attentions: [],
    },
    copy,
  );
}

const HANDHELD_LANE_KEYS = {
  "android-native": "handheld-android-native",
  "ios-native": "handheld-ios-native",
  "android-ota": "handheld-android-ota",
  "ios-ota": "handheld-ios-ota",
} as const satisfies Record<PolicyLane, ReleaseLaneKey>;

export function summarizeHandheldLane(
  policy: AuditedHandheldPolicy,
  copy: ReleaseOverviewCopy,
): ReleaseLaneSummary {
  const isNative = policy.lane.endsWith("-native");
  const candidate = policy.candidate;
  const enabled = policy.managed && policy.enabled;
  const minimum =
    isNative && policy.minimumSupportedVersion
      ? formatVersionBuild(
          policy.minimumSupportedVersion,
          policy.minimumSupportedBuildNumber,
        )
      : null;
  const attentions: ReleaseLaneAttention[] = [];
  if (enabled && !policy.candidateValid) {
    // 源发布事实变化或不再是 channel 头部时，设备会拒绝这条绑定。
    attentions.push({ kind: "binding-invalid", reason: policy.blockedReason });
  }
  return finalize(
    HANDHELD_LANE_KEYS[policy.lane],
    {
      enabled,
      target: candidate
        ? isNative
          ? formatVersionBuild(candidate.version, candidate.buildNumber)
          : candidate.runtimeVersion
            ? `runtime ${candidate.runtimeVersion}`
            : null
        : null,
      detail: candidate
        ? isNative
          ? candidate.runtimeVersion
            ? `runtime ${candidate.runtimeVersion}`
            : null
          : shortIdentity(candidate.updateId)
        : null,
      minimum,
      mode: policy.required ? "force" : minimum ? "minimum" : "optional",
      scope: copy.scope.all,
      updatedAt: policy.updatedAt,
      updatedBy: policy.updatedBy,
      attentions,
    },
    copy,
  );
}

const WPF_MODE: Record<
  ReturnType<typeof getWpfPolicyMode>["mode"],
  ReleaseLaneMode
> = { required: "force", minimum: "minimum", optional: "optional" };

/**
 * WPF 某通道：策略随版本行返回，复用 wpf-versions/logic 的共享口径。
 * 这里的策略是「默认策略」：推送规则先于它匹配，所以传入规则后范围和待处理的说法要跟着变；
 * 不传（或没读到）规则时与原来完全一致。
 */
export function summarizeWpfLane(
  channel: WpfChannel,
  releases: readonly WpfRelease[],
  copy: ReleaseOverviewCopy,
  ruleList?: WpfUpdateRuleList | null,
): ReleaseLaneSummary {
  const key: ReleaseLaneKey =
    channel === "preview" ? "wpf-preview" : "wpf-production";
  const summary = getPolicySummary([...releases]);
  if (!summary) {
    return finalize(
      key,
      {
        enabled: false,
        target: null,
        detail: null,
        minimum: null,
        mode: null,
        scope: null,
        updatedAt: null,
        updatedBy: null,
        attentions: [],
      },
      copy,
    );
  }
  const scope = formatScope(
    summary.targetScope,
    summary.targetScope === "devices"
      ? summary.targetDeviceRegistrationIds.length
      : summary.targetStoreGuids.length,
    copy,
  );
  const { mode, minimum } = getWpfPolicyMode(releases, summary);
  const rules = ruleList?.rules ?? [];
  const attentions: ReleaseLaneAttention[] = [];
  if (summary.targetScope !== "all")
    attentions.push(
      rules.length
        ? {
            kind: "partial-rollout",
            scope,
            ruleCount: rules.length,
            ruleDevices: getWpfRuleDeviceTotal(rules),
          }
        : { kind: "partial-rollout", scope },
    );
  const newer = getWpfNewerActiveVersions(releases, summary.targetVersion);
  if (newer.length) {
    // 最新的那个版本如果已有规则在推，就不能说它「未投放」，换一句说法（仍算待处理：要不要进默认策略得有人定）。
    const byRules = splitWpfNewerVersionsByRuleUse(
      newer,
      rules,
    ).pushedByRules.some((item) => item.version === newer[0]);
    attentions.push({
      kind: "pending-release",
      count: newer.length,
      latest: newer[0],
      ...(byRules ? { byRules } : {}),
    });
  }
  return finalize(
    key,
    {
      enabled: true,
      target: summary.targetVersion,
      detail: null,
      minimum,
      mode: WPF_MODE[mode],
      // 范围标签上带出规则条数：默认策略写着「全部」时，也看得出有机器不跟它走。
      scope: rules.length
        ? fill(copy.scope.withRules, { scope, count: rules.length })
        : scope,
      updatedAt: summary.policyUpdatedAt,
      updatedBy: summary.policyUpdatedBy,
      attentions,
    },
    copy,
  );
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------

/** 辅助数据源（如 WPF 推送规则）：读到了才用，读取中或失败都当没有，不影响线路本身的状态。 */
function readyValue<T>(source: LaneSource<T> | undefined): T | null {
  return source?.state === "ready" ? source.value : null;
}

function fromSource<T>(
  keys: readonly ReleaseLaneKey[],
  source: LaneSource<T> | undefined,
  copy: ReleaseOverviewCopy,
  summarize: (value: T) => ReleaseLaneSummary[],
): ReleaseLaneSummary[] {
  if (!source || source.state === "loading")
    return keys.map((key) => placeholderLane(key, copy, "loading"));
  if (source.state === "error")
    return keys.map((key) => placeholderLane(key, copy, "error"));
  let summaries: ReleaseLaneSummary[];
  try {
    summaries = summarize(source.value);
  } catch {
    // 归一出错只影响这个数据源的线路，不拖垮整页。
    summaries = [];
  }
  // 接口没返回某条线路（如手持缺 lane）时按读取失败处理，同 Web。
  return keys.map(
    (key) =>
      summaries.find((summary) => summary.key === key) ??
      placeholderLane(key, copy, "error"),
  );
}

/** 把各数据源归一成按 RELEASE_LANES 排序的线路列表；单个数据源失败只影响自己的线路。 */
export function buildReleaseLanes(
  sources: ReleaseOverviewSources,
  copy: ReleaseOverviewCopy,
): ReleaseLaneSummary[] {
  const lanes = [
    ...fromSource(
      ["mobile-ios-native"],
      sources.mobileIosNative,
      copy,
      ({ policy, releases }) => [
        summarizeNativeLane("mobile-ios-native", policy, releases, copy),
      ],
    ),
    ...fromSource(
      ["mobile-android-native"],
      sources.mobileAndroidNative,
      copy,
      (policy) => [summarizeMobileAndroidNativeLane(policy, copy)],
    ),
    ...fromSource(["mobile-ios-ota"], sources.mobileIosOta, copy, (policy) => [
      summarizeMobileOtaLane("mobile-ios-ota", policy, copy),
    ]),
    ...fromSource(
      ["mobile-android-ota"],
      sources.mobileAndroidOta,
      copy,
      (policy) => [summarizeMobileOtaLane("mobile-android-ota", policy, copy)],
    ),
    ...fromSource(
      ["ipad-ios-native"],
      sources.ipadNative,
      copy,
      ({ policy, releases }) => [
        summarizeNativeLane("ipad-ios-native", policy, releases, copy),
      ],
    ),
    ...fromSource(["ipad-ios-ota"], sources.ipadOta, copy, (rollout) => [
      summarizeIpadOtaLane(rollout, copy),
    ]),
    ...fromSource(
      ["android-pad-android-native"],
      sources.androidPadNative,
      copy,
      (policy) => [
        summarizeMobileAndroidNativeLane(
          policy,
          copy,
          "android-pad-android-native",
        ),
      ],
    ),
    ...fromSource(
      ["android-pad-android-ota"],
      sources.androidPadOta,
      copy,
      (rollout) => [summarizeIpadOtaLane(rollout, copy)],
    ),
    ...fromSource(
      Object.values(HANDHELD_LANE_KEYS),
      sources.handheld,
      copy,
      (policies) => policies.map((policy) => summarizeHandheldLane(policy, copy)),
    ),
    ...fromSource(["wpf-production"], sources.wpfProduction, copy, (rows) => [
      summarizeWpfLane(
        "production",
        rows,
        copy,
        readyValue(sources.wpfProductionRules),
      ),
    ]),
    ...fromSource(["wpf-preview"], sources.wpfPreview, copy, (rows) => [
      summarizeWpfLane(
        "preview",
        rows,
        copy,
        readyValue(sources.wpfPreviewRules),
      ),
    ]),
  ];
  const order = new Map(RELEASE_LANES.map((lane, index) => [lane.key, index]));
  return lanes.sort(
    (left, right) => (order.get(left.key) ?? 0) - (order.get(right.key) ?? 0),
  );
}

export interface ReleaseAttentionItem {
  id: string;
  laneKey: ReleaseLaneKey;
  laneLabel: string;
  kind: ReleaseLaneAttention["kind"];
  title: string;
  description: string;
  navTarget: ReleaseCenterTarget;
}

/** 「待处理」：已启用线路上需要管理员决策的事项，按线路顺序展开。 */
export function buildAttentionItems(
  lanes: readonly ReleaseLaneSummary[],
  copy: ReleaseOverviewCopy,
): ReleaseAttentionItem[] {
  return lanes
    .filter((lane) => !lane.loading)
    .flatMap((lane) =>
      lane.attentions.map((attention, index) => {
        const text =
          attention.kind === "pending-release"
            ? attention.byRules
              ? {
                  title: fill(copy.attention.pendingReleaseByRules, {
                    latest: attention.latest,
                  }),
                  description: copy.attention.pendingReleaseByRulesDesc,
                }
              : {
                  title: fill(copy.attention.pendingRelease, {
                    count: attention.count,
                    latest: attention.latest,
                  }),
                  description: copy.attention.pendingReleaseDesc,
                }
            : attention.kind === "binding-invalid"
              ? {
                  title: copy.attention.bindingInvalid,
                  description:
                    attention.reason || copy.attention.bindingInvalidDesc,
                }
              : attention.ruleCount
                ? {
                    title: fill(copy.attention.partialRolloutWithRules, {
                      scope: attention.scope,
                      rules: attention.ruleCount,
                    }),
                    description:
                      attention.ruleDevices == null
                        ? copy.attention.partialRolloutWithRulesDescNoCount
                        : fill(copy.attention.partialRolloutWithRulesDesc, {
                            devices: attention.ruleDevices,
                          }),
                  }
                : {
                    title: fill(copy.attention.partialRollout, {
                      scope: attention.scope,
                    }),
                    description: copy.attention.partialRolloutDesc,
                  };
        return {
          id: `${lane.key}-${attention.kind}-${index}`,
          laneKey: lane.key,
          laneLabel: lane.fullLabel,
          kind: attention.kind,
          ...text,
          navTarget: lane.navTarget,
        };
      }),
    );
}

/** 「最近策略变更」：各线路最后一次策略保存，按时间倒序取前 limit 条。 */
export function buildRecentChanges(
  lanes: readonly ReleaseLaneSummary[],
  limit = 8,
): ReleaseLaneSummary[] {
  return lanes
    .filter(
      (lane) =>
        !lane.loading &&
        lane.status !== "error" &&
        Number.isFinite(toReleaseTimestamp(lane.updatedAt)),
    )
    .sort(
      (left, right) =>
        toReleaseTimestamp(right.updatedAt) -
        toReleaseTimestamp(left.updatedAt),
    )
    .slice(0, limit);
}

/** 最近变更一行的「目标 · 方式 · 范围」；未启用直接显示「未启用」。 */
export function describeLaneChange(
  lane: ReleaseLaneSummary,
  copy: ReleaseOverviewCopy,
) {
  if (lane.status === "inactive") return copy.notEnabled;
  return (
    [
      lane.target ?? copy.noTarget,
      lane.mode ? copy.modes[lane.mode] : null,
      lane.scope,
    ]
      .filter(Boolean)
      .join(" · ") || copy.noTarget
  );
}

export type TerminalStatusMap = Record<
  OverviewTerminal,
  ReleaseLaneStatus | null
>;

/** 每个终端取最需要关注的线路状态；仍在读取的线路不参与，全部读取中为 null。 */
export function buildTerminalStatus(
  lanes: readonly ReleaseLaneSummary[],
): TerminalStatusMap {
  const result = {} as TerminalStatusMap;
  for (const terminal of OVERVIEW_TERMINALS) {
    result[terminal] = worstLaneStatus(
      lanes
        .filter((lane) => lane.terminal === terminal && !lane.loading)
        .map((lane) => lane.status),
    );
  }
  return result;
}

export interface ReleaseOverviewModel {
  lanes: ReleaseLaneSummary[];
  attention: ReleaseAttentionItem[];
  recent: ReleaseLaneSummary[];
  terminalStatus: TerminalStatusMap;
}

export function buildReleaseOverview(
  sources: ReleaseOverviewSources,
  copy: ReleaseOverviewCopy,
  recentLimit = 8,
): ReleaseOverviewModel {
  const lanes = buildReleaseLanes(sources, copy);
  return {
    lanes,
    attention: buildAttentionItems(lanes, copy),
    recent: buildRecentChanges(lanes, recentLimit),
    terminalStatus: buildTerminalStatus(lanes),
  };
}
