import {
  WPF_RULE_IMPACT_COLLAPSED_COUNT,
  WPF_RULE_NAME_MAX_LENGTH,
  buildWpfRuleRequest,
  canSubmitWpfRuleChange,
  createWpfRuleDraft,
  findWpfRuleDraftConflicts,
  getVisibleWpfImpactItems,
  getWpfImpactSummary,
  getWpfRuleDraftErrors,
  getWpfRuleErrorKey,
  getWpfRuleTakenDevices,
  getWpfRuleTakenStores,
  isWpfRuleDraftValid,
  mergeWpfDeviceOptions,
  mergeWpfStoreOptions,
  wpfImpactNeedsDowngradeConfirm,
  type WpfRuleDraft,
} from "./rule-logic";
import type {
  WpfUpdateRule,
  WpfUpdateRuleImpact,
  WpfUpdateRuleImpactItem,
} from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEqual(actual: unknown, expected: unknown, message: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
}

const rule = (patch: Partial<WpfUpdateRule>): WpfUpdateRule => ({
  id: "r1",
  channel: "production",
  name: "Store A trial",
  targetVersion: "1.0.140",
  minimumSupportedVersion: "1.0.114",
  forceUpdate: false,
  targetScope: "stores",
  targetStoreGuids: [],
  targetDeviceRegistrationIds: [],
  targetStoreSummaries: [],
  targetDeviceSummaries: [],
  updatedAt: null,
  updatedBy: null,
  stats: null,
  ...patch,
});

const draft = (patch: Partial<WpfRuleDraft> = {}): WpfRuleDraft => ({
  name: "Store A trial",
  targetVersion: "1.0.140",
  minimumSupportedVersion: "1.0.114",
  forceUpdate: false,
  targetScope: "stores",
  targetStoreGuids: ["guid-a"],
  targetDeviceRegistrationIds: [],
  ...patch,
});

const active = ["1.0.114", "1.0.139", "1.0.140"];

// ---- 打开表单时的草稿 ----
assertEqual(
  createWpfRuleDraft(null, "v1.0.114"),
  {
    name: "",
    targetVersion: "",
    minimumSupportedVersion: "1.0.114",
    forceUpdate: false,
    targetScope: "stores",
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [],
  },
  "new rule should default the minimum version to the default policy's and target nothing",
);
assertEqual(
  createWpfRuleDraft(null).minimumSupportedVersion,
  "",
  "new rule without a default policy leaves the minimum version empty",
);
assertEqual(
  createWpfRuleDraft(
    rule({
      targetScope: "devices",
      minimumSupportedVersion: null,
      forceUpdate: true,
      targetStoreGuids: ["stale"],
      targetDeviceRegistrationIds: [7, 9],
    }),
    "1.0.1",
  ),
  {
    name: "Store A trial",
    targetVersion: "1.0.140",
    minimumSupportedVersion: "1.0.140",
    forceUpdate: true,
    targetScope: "devices",
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [7, 9],
  },
  "editing should carry the rule over, fall back to its target for a missing minimum and keep only the targets of its scope",
);

// ---- 字段校验 ----
assertEqual(getWpfRuleDraftErrors(draft(), active), {}, "valid draft has no errors");
assert(isWpfRuleDraftValid(draft(), active), "valid draft should pass");
assertEqual(
  getWpfRuleDraftErrors(draft({ name: "   " }), active),
  { name: "nameRequired" },
  "blank name is required",
);
assertEqual(
  getWpfRuleDraftErrors(
    draft({ name: "x".repeat(WPF_RULE_NAME_MAX_LENGTH + 1) }),
    active,
  ),
  { name: "nameTooLong" },
  "name over the limit is rejected",
);
assertEqual(
  getWpfRuleDraftErrors(
    draft({ name: ` ${"x".repeat(WPF_RULE_NAME_MAX_LENGTH)} ` }),
    active,
  ),
  {},
  "name length is measured after trimming",
);
assertEqual(
  getWpfRuleDraftErrors(
    draft({ targetVersion: "", minimumSupportedVersion: "" }),
    active,
  ),
  {
    targetVersion: "targetVersionRequired",
    minimumVersion: "minimumVersionRequired",
  },
  "both versions are required",
);
assertEqual(
  getWpfRuleDraftErrors(
    draft({ targetVersion: "1.0.141", minimumSupportedVersion: "1.0.1" }),
    active,
  ),
  {
    targetVersion: "targetVersionInactive",
    minimumVersion: "minimumVersionInactive",
  },
  "versions must be active releases of the channel",
);
assertEqual(
  getWpfRuleDraftErrors(draft({ targetVersion: "v1.0.140" }), active),
  {},
  "a v prefix on the version is ignored",
);
assertEqual(
  getWpfRuleDraftErrors(
    draft({ targetVersion: "1.0.139", minimumSupportedVersion: "1.0.140" }),
    active,
  ),
  { minimumVersion: "minimumAboveTarget" },
  "minimum above target is rejected",
);
assertEqual(
  getWpfRuleDraftErrors(draft({ targetStoreGuids: [] }), active),
  { targets: "storesRequired" },
  "store rule needs at least one store",
);
assertEqual(
  getWpfRuleDraftErrors(
    draft({ targetScope: "devices", targetStoreGuids: ["guid-a"] }),
    active,
  ),
  { targets: "devicesRequired" },
  "machine rule needs at least one machine; leftover stores do not count",
);
assert(
  !isWpfRuleDraftValid(draft({ name: "" }), active),
  "draft with any error is not valid",
);

// ---- 提交内容 ----
assertEqual(
  buildWpfRuleRequest(
    draft({
      name: "  Store A trial ",
      targetVersion: " v1.0.140 ",
      targetDeviceRegistrationIds: [5],
    }),
    true,
  ),
  {
    name: "Store A trial",
    targetVersion: "1.0.140",
    minimumSupportedVersion: "1.0.114",
    forceUpdate: false,
    targetScope: "stores",
    targetStoreGuids: ["guid-a"],
    targetDeviceRegistrationIds: [],
    downgradeConfirmed: true,
  },
  "request trims text, normalizes versions and only carries the targets of the chosen scope",
);

// ---- 占用和冲突 ----
const rules = [
  rule({ id: "s1", name: "Rule S1", targetStoreGuids: ["GUID-A", "guid-b"] }),
  rule({
    id: "d1",
    name: "Rule D1",
    targetScope: "devices",
    targetDeviceRegistrationIds: [7],
  }),
  rule({ id: "s2", name: "Rule S2", targetStoreGuids: ["guid-c"] }),
];
assertEqual(
  [...getWpfRuleTakenStores(rules, null)],
  [
    ["guid-a", "Rule S1"],
    ["guid-b", "Rule S1"],
    ["guid-c", "Rule S2"],
  ],
  "stores of every store rule are taken, keyed case-insensitively",
);
assertEqual(
  [...getWpfRuleTakenStores(rules, "s1")],
  [["guid-c", "Rule S2"]],
  "the rule being edited does not take its own stores",
);
assertEqual(
  [...getWpfRuleTakenDevices(rules, null)],
  [[7, "Rule D1"]],
  "machines of machine rules are taken",
);
assertEqual(
  [...getWpfRuleTakenDevices(rules, "d1")],
  [],
  "the machine rule being edited does not take its own machines",
);
assertEqual(
  findWpfRuleDraftConflicts(
    draft({ targetStoreGuids: ["Guid-A", "guid-x"] }),
    rules,
    null,
  ),
  [{ storeGuid: "Guid-A", deviceRegistrationId: null, ruleName: "Rule S1" }],
  "a store already in another store rule conflicts",
);
assertEqual(
  findWpfRuleDraftConflicts(
    draft({ targetStoreGuids: ["guid-a"] }),
    rules,
    "s1",
  ),
  [],
  "keeping a store in the rule being edited is not a conflict",
);
assertEqual(
  findWpfRuleDraftConflicts(
    draft({ targetScope: "devices", targetDeviceRegistrationIds: [7, 8] }),
    rules,
    null,
  ),
  [{ storeGuid: null, deviceRegistrationId: 7, ruleName: "Rule D1" }],
  "a machine already in another machine rule conflicts",
);
assertEqual(
  findWpfRuleDraftConflicts(
    // 分店 A 已有分店规则，但机器规则可以另外指定这家店里的机器：两类规则互不占用。
    draft({
      targetScope: "devices",
      targetStoreGuids: ["guid-a"],
      targetDeviceRegistrationIds: [8],
    }),
    rules,
    null,
  ),
  [],
  "store rules do not block machine rules",
);

// ---- 选项合并 ----
const store = (storeGuid: string, storeCode: string) => ({
  storeGuid,
  storeCode,
  storeName: `Store ${storeCode}`,
});
assertEqual(
  mergeWpfStoreOptions(
    [store("GUID-Z", "1099")],
    [store("guid-a", "1001"), store("guid-z", "1099")],
  ).map((item) => item.storeCode),
  ["1099", "1001"],
  "stores already on the rule come first and are not duplicated",
);
const device = (deviceRegistrationId: number) => ({
  deviceRegistrationId,
  systemDeviceNumber: `D${deviceRegistrationId}`,
  storeCode: "1001",
  storeName: "Store 1001",
  remarks: null,
});
assertEqual(
  mergeWpfDeviceOptions([device(9)], [device(1), device(9), device(2)]).map(
    (item) => item.deviceRegistrationId,
  ),
  [9, 1, 2],
  "selected machines stay visible on top even when the current page does not include them",
);

// ---- 影响名单 ----
const impact = (patch: Partial<WpfUpdateRuleImpact> = {}): WpfUpdateRuleImpact => ({
  upgradeCount: 0,
  downgradeCount: 0,
  unchangedCount: 0,
  notTargetedCount: 0,
  unreportedCount: 0,
  items: [],
  ...patch,
});
assertEqual(
  getWpfImpactSummary(impact({ upgradeCount: 2 })),
  [
    { kind: "upgrade", count: 2 },
    { kind: "downgrade", count: 0 },
    { kind: "unchanged", count: 0 },
  ],
  "upgrade, downgrade and unchanged are always listed",
);
assertEqual(
  getWpfImpactSummary(
    impact({ downgradeCount: 1, notTargetedCount: 3, unreportedCount: 4 }),
  ).map((part) => `${part.kind}:${part.count}`),
  ["upgrade:0", "downgrade:1", "unchanged:0", "notTargeted:3", "unreported:4"],
  "no-longer-pushed and unreported appear only when there are some",
);
assert(
  !wpfImpactNeedsDowngradeConfirm(null) &&
    !wpfImpactNeedsDowngradeConfirm(impact({ upgradeCount: 5 })) &&
    wpfImpactNeedsDowngradeConfirm(impact({ downgradeCount: 1 })),
  "only a downgrade needs confirmation",
);

const items = Array.from(
  { length: WPF_RULE_IMPACT_COLLAPSED_COUNT + 3 },
  (_, index): WpfUpdateRuleImpactItem => ({
    deviceRegistrationId: index + 1,
    systemDeviceNumber: `D${index + 1}`,
    storeCode: "1001",
    storeName: "",
    currentVersion: "1.0.139",
    beforeSource: "default",
    beforeRuleName: null,
    beforeTargetVersion: "1.0.139",
    afterSource: "rule",
    afterRuleName: "Store A trial",
    afterTargetVersion: "1.0.140",
    change: "upgrade",
  }),
);
assertEqual(
  (({ visible, hiddenCount }) => [visible.length, hiddenCount])(
    getVisibleWpfImpactItems(items, false),
  ),
  [WPF_RULE_IMPACT_COLLAPSED_COUNT, 3],
  "a long list is collapsed to the first few machines",
);
assertEqual(
  (({ visible, hiddenCount }) => [visible.length, hiddenCount])(
    getVisibleWpfImpactItems(items, true),
  ),
  [items.length, 0],
  "expanding shows every machine",
);
assertEqual(
  getVisibleWpfImpactItems(
    items.slice(0, WPF_RULE_IMPACT_COLLAPSED_COUNT),
    false,
  ).hiddenCount,
  0,
  "a list at the limit is not collapsed",
);

// ---- 能不能提交 ----
const ready = {
  impact: impact({ upgradeCount: 1 }),
  impactLoading: false,
  downgradeConfirmed: false,
  submitting: false,
};
assert(canSubmitWpfRuleChange(ready), "ready when the impact is known and nothing downgrades");
assert(
  !canSubmitWpfRuleChange({ ...ready, impact: null }),
  "blocked until the impact has been worked out",
);
assert(
  !canSubmitWpfRuleChange({ ...ready, impactLoading: true }),
  "blocked while the impact is being recalculated",
);
assert(
  !canSubmitWpfRuleChange({ ...ready, submitting: true }),
  "blocked while a save is in flight",
);
assert(
  !canSubmitWpfRuleChange({ ...ready, hasConflict: true }),
  "blocked when the server reported a target conflict",
);
assert(
  !canSubmitWpfRuleChange({ ...ready, impact: impact({ downgradeCount: 2 }) }),
  "a downgrade must be confirmed first",
);
assert(
  canSubmitWpfRuleChange({
    ...ready,
    impact: impact({ downgradeCount: 2 }),
    downgradeConfirmed: true,
  }),
  "a confirmed downgrade may be saved",
);

// ---- 错误码 ----
assertEqual(
  [
    "WPF_RULE_TARGET_CONFLICT",
    "WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED",
    "WPF_RULE_NOT_FOUND",
    "MINIMUM_SUPPORTED_RELEASE_NOT_FOUND",
    "INVALID_VERSION_RANGE",
  ].map(getWpfRuleErrorKey),
  [
    "ruleEditor.errors.targetConflict",
    "ruleEditor.errors.downgradeConfirm",
    "ruleEditor.errors.notFound",
    "ruleEditor.errors.releaseNotFound",
    "ruleEditor.errors.minimumAboveTarget",
  ],
  "known rule error codes map to copy keys",
);
assert(
  getWpfRuleErrorKey("SOMETHING_ELSE") === null &&
    getWpfRuleErrorKey(null) === null &&
    getWpfRuleErrorKey(undefined) === null,
  "unknown codes fall back to the server message",
);
