import {
  buildPromotePolicyRequest,
  buildWpfDecisionLadder,
  canPromoteRelease,
  canSavePolicy,
  compareVersions,
  createLatestRequestGuard,
  filterStoresByKeyword,
  getEffectiveMinimumSupportedVersion,
  getPolicySummary,
  getPolicyValidationError,
  getStoreLabel,
  getWpfErrorCode,
  getWpfNewerActiveVersions,
  getWpfPolicyMode,
  getWpfRuleDeviceTotal,
  getWpfRulePreemptedDevices,
  getWpfRulesUsingVersion,
  inferRollback,
  isPolicyReferencedRelease,
  policySummaryMatchesRequest,
  sortWpfRulesByPriority,
  splitWpfNewerVersionsByRuleUse,
} from "./logic";
import type { WpfPolicySummary, WpfRelease, WpfUpdateRule } from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

assert(
  compareVersions("1.2.10", "1.2.9")! > 0,
  "semantic version comparison should compare numeric parts",
);
assert(
  inferRollback("1.2.0", "1.3.0"),
  "lower target must be treated as rollback",
);
assert(!inferRollback("1.3.0", "1.3.0"), "same target is not rollback");

const basePolicy = {
  targetVersion: "1.3.0",
  minimumSupportedVersion: "1.2.0",
  targetScope: "all" as const,
  targetStoreGuids: [],
  targetDeviceRegistrationIds: [],
};
assert(
  getPolicyValidationError(basePolicy) === null,
  "valid all-target policy should pass",
);
assert(
  getPolicyValidationError({ ...basePolicy, activeVersions: ["1.2.0"] }) ===
    "targetVersionUnavailable",
  "target must be an active release in the current channel",
);
assert(
  getPolicyValidationError({ ...basePolicy, activeVersions: ["1.3.0"] }) ===
    "minimumVersionUnavailable",
  "minimum must be an active release in the current channel",
);
assert(
  getPolicyValidationError({
    ...basePolicy,
    minimumSupportedVersion: "1.4.0",
  }) === "minimumAboveTarget",
  "minimum above target must fail",
);
assert(
  getPolicyValidationError({
    ...basePolicy,
    targetScope: "devices",
    targetDeviceRegistrationIds: [],
  }) === "devicesRequired",
  "device policy must require devices",
);
assert(
  canSavePolicy({
    ...basePolicy,
    targetScope: "stores",
    targetStoreGuids: ["store-1"],
  }),
  "selected store policy should pass",
);

const policySummary = {
  channel: "production",
  targetVersion: "1.3.0",
  minimumSupportedVersion: "1.2.0",
  forceUpdate: true,
  isRollback: false,
  targetScope: "devices" as const,
  targetStoreGuids: [],
  targetDeviceRegistrationIds: [7],
  targetStoreSummaries: [],
  targetDeviceSummaries: [],
  policyUpdatedAt: null,
  policyUpdatedBy: null,
};
assert(
  policySummaryMatchesRequest(
    {
      ...basePolicy,
      channel: "production",
      forceUpdate: true,
      isRollback: false,
      targetScope: "devices",
      targetDeviceRegistrationIds: [7],
    },
    policySummary,
  ),
  "policy readback should match submitted fields",
);
assert(
  !policySummaryMatchesRequest(
    {
      ...basePolicy,
      channel: "production",
      forceUpdate: false,
      isRollback: false,
      targetScope: "devices",
      targetDeviceRegistrationIds: [7],
    },
    policySummary,
  ),
  "policy readback mismatch must fail verification",
);
assert(
  !policySummaryMatchesRequest(
    {
      ...basePolicy,
      channel: "production",
      forceUpdate: true,
      isRollback: false,
      targetScope: "devices",
      targetDeviceRegistrationIds: [8],
    },
    null,
  ),
  "empty policy readback must fail verification",
);

const guard = createLatestRequestGuard();
const first = guard.next();
const second = guard.next();
assert(
  !guard.isCurrent(first) && guard.isCurrent(second),
  "newer request must invalidate older response",
);
guard.invalidate();
assert(!guard.isCurrent(second), "invalidate must isolate in-flight response");

// 更新方式 / 新版本未投放 / 设备决策预览：与 Web 版本发布中心同口径。
function wpfRelease(patch: Partial<WpfRelease>): WpfRelease {
  return {
    id: patch.version ?? "id",
    version: "1.0.0",
    channel: "production",
    fileName: "",
    fileSize: null,
    sha256: null,
    installerType: "exe",
    installerArguments: null,
    downloadUrl: null,
    objectKey: null,
    releaseNotes: null,
    isActive: true,
    isCurrent: false,
    isRollback: false,
    forceUpdate: false,
    minimumSupportedVersion: null,
    targetVersion: null,
    targetScope: "all",
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [],
    targetStoreSummaries: [],
    targetDeviceSummaries: [],
    policyUpdatedAt: null,
    policyUpdatedBy: null,
    createdAt: null,
    updatedAt: null,
    ...patch,
  };
}
const carrierWith = (minimum: string | null) => [
  wpfRelease({
    version: "1.0.59",
    isCurrent: true,
    targetVersion: "1.0.59",
    minimumSupportedVersion: minimum,
  }),
];
assert(
  getWpfPolicyMode(carrierWith(null), { targetVersion: "1.0.59", forceUpdate: false }).mode === "optional",
  "no stored minimum and no force means optional",
);
const minimumMode = getWpfPolicyMode(carrierWith("1.0.54"), {
  targetVersion: "1.0.59",
  forceUpdate: false,
});
assert(
  minimumMode.mode === "minimum" && minimumMode.minimum === "1.0.54",
  "minimum below target means minimum-forced",
);
assert(
  getWpfPolicyMode(carrierWith("1.0.59"), { targetVersion: "1.0.59", forceUpdate: false }).mode === "required",
  "minimum equal to target forces every older machine",
);
assert(
  getWpfPolicyMode(carrierWith("1.0.54"), { targetVersion: "1.0.59", forceUpdate: true }).mode === "required",
  "force flag wins over minimum",
);

const newer = getWpfNewerActiveVersions(
  [
    wpfRelease({ version: "1.0.59" }),
    wpfRelease({ version: "1.0.61" }),
    wpfRelease({ version: "1.0.60" }),
    wpfRelease({ version: "1.0.62", isActive: false }),
    wpfRelease({ version: "1.0.58" }),
  ],
  "1.0.59",
);
assert(
  newer.join(",") === "1.0.61,1.0.60",
  "only active versions above target count as pending, newest first",
);

const ladder = buildWpfDecisionLadder("minimum", "1.0.59", "1.0.54");
assert(
  ladder.map((segment) => `${segment.kind}:${segment.bound}`).join("|") ===
    "force:1.0.54|optional:1.0.59|latest:1.0.59|rollback:1.0.59",
  "minimum mode ladder: force below minimum, optional between, latest, rollback",
);
assert(
  buildWpfDecisionLadder("required", "1.0.59", null)[0]?.kind === "force" &&
    buildWpfDecisionLadder("optional", "1.0.59", null)[0]?.kind === "optional",
  "required ladder starts with force, optional ladder with optional",
);

// —— 回退判定边界（与 Web isWpfRollbackTarget 逐条对齐）——
assert(
  !inferRollback("1.2.0", null) && !inferRollback("1.2.0", undefined) && !inferRollback("1.2.0", ""),
  "no current policy target means nothing is a rollback",
);
assert(
  !inferRollback("not-a-version", "1.3.0") && !inferRollback("1.2", "1.3.0"),
  "unparseable target version is never a rollback",
);
assert(
  !inferRollback("1.2.0", "latest"),
  "unparseable current target is never a rollback baseline",
);
assert(!inferRollback("1.4.0", "1.3.0"), "higher target is not a rollback");
assert(
  inferRollback("v1.2.9", " 1.2.10 ") && inferRollback("1.2.3", "1.2.3.1") && !inferRollback("1.2.3.0", "1.2.3"),
  "rollback compares numerically, ignores v prefix / spaces, pads the 4th part with 0",
);
// 基准取策略目标版本：没有任何行带 targetVersion 时退回 isCurrent 那一行（与 Web 相同）。
const baselineFromCurrentRow = getPolicySummary([
  wpfRelease({ version: "1.0.61" }),
  wpfRelease({ version: "1.0.60", isCurrent: true }),
]);
assert(
  baselineFromCurrentRow?.targetVersion === "1.0.60" &&
    inferRollback("1.0.59", baselineFromCurrentRow.targetVersion) &&
    !inferRollback("1.0.61", baselineFromCurrentRow.targetVersion),
  "rollback baseline falls back to the current row when no row carries targetVersion",
);
assert(
  getPolicySummary([wpfRelease({ version: "1.0.61" })]) === null,
  "no policy carrier means no baseline",
);

// —— 被策略引用的版本不能禁用 ——
assert(
  isPolicyReferencedRelease(
    wpfRelease({ version: "1.0.59", targetVersion: "1.0.59", minimumSupportedVersion: "1.0.54" }),
  ) &&
    isPolicyReferencedRelease(
      wpfRelease({ version: "1.0.54", targetVersion: "1.0.59", minimumSupportedVersion: "1.0.54" }),
    ),
  "target version and minimum supported version are both policy referenced",
);
assert(
  !isPolicyReferencedRelease(
    wpfRelease({ version: "1.0.58", targetVersion: "1.0.59", minimumSupportedVersion: "1.0.54" }),
  ) &&
    !isPolicyReferencedRelease(wpfRelease({ version: "1.0.58" })) &&
    !isPolicyReferencedRelease(wpfRelease({ version: "", targetVersion: "" })),
  "other versions, rows without policy and blank versions are not policy referenced",
);
assert(
  isPolicyReferencedRelease(wpfRelease({ version: "v1.0.59", targetVersion: "1.0.59" })),
  "policy reference ignores the v prefix like the backend does",
);

// —— 行内「设为默认版本 / 回退到该版本」 ——
assert(
  canPromoteRelease(wpfRelease({}), true) &&
    !canPromoteRelease(wpfRelease({}), false) &&
    !canPromoteRelease(wpfRelease({ isActive: false }), true) &&
    !canPromoteRelease(wpfRelease({ isCurrent: true }), true),
  "promote needs a loaded policy, an active release and a non-current release",
);
assert(
  getEffectiveMinimumSupportedVersion("1.0.59", "1.0.54") === "1.0.54" &&
    getEffectiveMinimumSupportedVersion("1.0.50", "1.0.54") === "1.0.50" &&
    getEffectiveMinimumSupportedVersion("1.0.59", "") === "1.0.59" &&
    getEffectiveMinimumSupportedVersion("1.0.59", null) === "1.0.59" &&
    getEffectiveMinimumSupportedVersion("1.0.59", "abc") === "abc",
  "effective minimum keeps the stored minimum unless it is missing or above the new target",
);
const storePolicy: WpfPolicySummary = {
  channel: "production",
  targetVersion: "1.0.59",
  minimumSupportedVersion: "1.0.54",
  forceUpdate: true,
  targetScope: "stores",
  targetStoreGuids: ["store-b", "store-a"],
  targetDeviceRegistrationIds: [7],
  targetStoreSummaries: [],
  targetDeviceSummaries: [],
  policyUpdatedAt: null,
  policyUpdatedBy: null,
};
const promoteNewer = buildPromotePolicyRequest(
  wpfRelease({ version: "v1.0.61", channel: "production" }),
  storePolicy,
);
assert(
  promoteNewer.targetVersion === "1.0.61" &&
    promoteNewer.minimumSupportedVersion === "1.0.54" &&
    promoteNewer.forceUpdate === true &&
    promoteNewer.isRollback === false &&
    promoteNewer.rollbackConfirmed === undefined &&
    promoteNewer.targetScope === "stores" &&
    promoteNewer.targetStoreGuids.join(",") === "store-b,store-a" &&
    promoteNewer.targetDeviceRegistrationIds.length === 0,
  "promote only swaps the target version and keeps force / minimum / scope from the server policy",
);
assert(
  policySummaryMatchesRequest(promoteNewer, { ...storePolicy, targetVersion: "1.0.61" }),
  "promote payload can be verified against the read-back summary",
);
const promoteOlder = buildPromotePolicyRequest(
  wpfRelease({ version: "1.0.50", channel: "production" }),
  storePolicy,
);
assert(
  promoteOlder.isRollback === true &&
    promoteOlder.rollbackConfirmed === true &&
    promoteOlder.minimumSupportedVersion === "1.0.50",
  "promoting below the current target is a confirmed rollback and clamps the minimum to the new target",
);
const promoteFirst = buildPromotePolicyRequest(
  wpfRelease({ version: "1.0.61", channel: "preview" }),
  null,
);
assert(
  promoteFirst.channel === "preview" &&
    promoteFirst.minimumSupportedVersion === "1.0.61" &&
    promoteFirst.forceUpdate === false &&
    promoteFirst.isRollback === false &&
    promoteFirst.rollbackConfirmed === undefined &&
    promoteFirst.targetScope === "all" &&
    promoteFirst.targetStoreGuids.length === 0,
  "first policy from a row: all machines, not forced, minimum equals target, never a rollback",
);
assert(
  getPolicyValidationError({ ...promoteOlder, activeVersions: ["1.0.50", "1.0.54", "1.0.59"] }) === null &&
    getPolicyValidationError({ ...promoteNewer, activeVersions: ["1.0.61"] }) === "minimumVersionUnavailable",
  "promote payload goes through the same validation as the policy sheet",
);

// —— 目标分店搜索 ——
const storeOptions = [
  { storeGuid: "g1", storeCode: "1012", storeName: "Glendale" },
  { storeGuid: "g2", storeCode: "1028", storeName: "Kotara" },
  { storeGuid: "g3", storeCode: "", storeName: "" },
];
assert(
  getStoreLabel(storeOptions[0]!) === "1012 · Glendale" && getStoreLabel(storeOptions[2]!) === "g3",
  "store label joins code and name, falling back to the store id",
);
assert(
  filterStoresByKeyword(storeOptions, "  ").length === 3 &&
    filterStoresByKeyword(storeOptions, "kot").map((store) => store.storeGuid).join(",") === "g2" &&
    filterStoresByKeyword(storeOptions, "101").map((store) => store.storeGuid).join(",") === "g1" &&
    filterStoresByKeyword(storeOptions, "zzz").length === 0,
  "store search matches code or name case-insensitively and blank keyword keeps everything",
);


// ---- 推送规则（只读） ----

function wpfRule(patch: Partial<WpfUpdateRule>): WpfUpdateRule {
  return {
    id: "rule",
    channel: "production",
    name: "rule",
    targetVersion: "1.0.141",
    minimumSupportedVersion: "1.0.114",
    forceUpdate: false,
    targetScope: "stores",
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [],
    targetStoreSummaries: [],
    targetDeviceSummaries: [],
    updatedAt: null,
    updatedBy: null,
    stats: { total: 1, latest: 0, behind: 1, ahead: 0, unreported: 0 },
    ...patch,
  };
}

const storeRule = wpfRule({
  id: "store-rule",
  name: "1013 trial",
  targetStoreSummaries: [
    { storeGuid: "g-1013", storeCode: "1013", storeName: "Store A" },
  ],
});
const deviceRule = wpfRule({
  id: "device-rule",
  name: "0239 hold",
  targetScope: "devices",
  targetVersion: "v1.0.137",
  minimumSupportedVersion: null,
  targetDeviceSummaries: [
    {
      deviceRegistrationId: 239,
      systemDeviceNumber: "0239",
      storeCode: " 1013 ",
      storeName: "Store A",
      remarks: null,
    },
    {
      deviceRegistrationId: 88,
      systemDeviceNumber: "0088",
      storeCode: "1042",
      storeName: "Other",
      remarks: null,
    },
  ],
  stats: { total: 2, latest: 2, behind: 0, ahead: 0, unreported: 0 },
});

assert(
  sortWpfRulesByPriority([storeRule, deviceRule])
    .map((rule) => rule.id)
    .join(",") === "device-rule,store-rule",
  "device rules are matched before store rules, so they must be listed first",
);
assert(
  sortWpfRulesByPriority([]).length === 0,
  "sorting no rules should return an empty list",
);

assert(
  getWpfRulesUsingVersion([storeRule, deviceRule], "1.0.137")
    .map((rule) => rule.id)
    .join(",") === "device-rule",
  "a rule uses a version when it is the rule target, ignoring the v prefix",
);
assert(
  getWpfRulesUsingVersion([storeRule, deviceRule], "1.0.114.0")
    .map((rule) => rule.id)
    .join(",") === "store-rule",
  "a rule also uses its minimum supported version, and a missing minimum never matches",
);
assert(
  getWpfRulesUsingVersion([storeRule, deviceRule], "1.0.140").length === 0 &&
    getWpfRulesUsingVersion([storeRule, deviceRule], " ").length === 0,
  "versions no rule references, or a blank version, must not be reported as in use",
);

assert(
  getWpfRuleDeviceTotal([storeRule, deviceRule]) === 3,
  "machines on rules are the sum of every rule's hit count",
);
assert(
  getWpfRuleDeviceTotal([storeRule, wpfRule({ stats: null })]) === null,
  "one rule without stats makes the total unknown rather than too small",
);
assert(
  getWpfRuleDeviceTotal([]) === 0,
  "no rules means no machines on rules",
);

const preempted = getWpfRulePreemptedDevices(storeRule, [storeRule, deviceRule]);
assert(
  preempted.length === 1 &&
    preempted[0].device.systemDeviceNumber === "0239" &&
    preempted[0].ruleName === "0239 hold",
  "only device-rule machines in the store rule's stores are pre-empted",
);
assert(
  getWpfRulePreemptedDevices(deviceRule, [storeRule, deviceRule]).length === 0,
  "a device rule is never pre-empted by another rule",
);
assert(
  getWpfRulePreemptedDevices(
    wpfRule({
      targetStoreSummaries: [
        { storeGuid: "g", storeCode: "", storeName: "No code" },
      ],
    }),
    [deviceRule],
  ).length === 0,
  "stores without a code cannot be matched to machines, so nothing is reported",
);

const split = splitWpfNewerVersionsByRuleUse(
  ["1.0.142", "1.0.141"],
  [storeRule, deviceRule],
);
assert(
  split.notRolledOut.join(",") === "1.0.142" &&
    split.pushedByRules.length === 1 &&
    split.pushedByRules[0].version === "1.0.141" &&
    split.pushedByRules[0].ruleNames.join(",") === "1013 trial",
  "a newer version a rule already targets is not reported as not rolled out",
);
assert(
  splitWpfNewerVersionsByRuleUse(["1.0.114"], [storeRule]).notRolledOut
    .length === 1,
  "being only a rule's minimum version does not count as being pushed by it",
);

assert(
  getWpfErrorCode(
    Object.assign(new Error("x"), { code: " WPF_RELEASE_REFERENCED_BY_RULE " }),
  ) === "WPF_RELEASE_REFERENCED_BY_RULE",
  "business error codes should be read from the thrown error",
);
assert(
  getWpfErrorCode(new Error("x")) === null &&
    getWpfErrorCode(null) === null &&
    getWpfErrorCode({ code: 500 }) === null,
  "errors without a string code have no business error code",
);

console.log("wpf versions logic tests passed");
