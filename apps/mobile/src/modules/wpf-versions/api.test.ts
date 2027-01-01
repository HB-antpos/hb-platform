import {
  WpfUpdateRuleError,
  buildPolicyPayload,
  buildReleaseQuery,
  buildReleaseUpdatePayload,
  buildWpfRuleImpactPreviewPayload,
  buildWpfUpdateRulePayload,
  normalizeWpfRelease,
  normalizeWpfUpdateRule,
  normalizeWpfUpdateRuleImpact,
  normalizeWpfUpdateRuleList,
  parseWpfRuleResponseBody,
  requestWpfRule,
  unwrapWpfRuleEnvelope,
} from "./api";

function assertEqual(actual: unknown, expected: unknown, message: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

assertEqual(
  buildReleaseQuery({
    page: 0,
    pageSize: -1,
    channel: " preview ",
    includeDisabled: true,
  }),
  { page: 1, pageSize: 10, channel: "preview", includeDisabled: true },
  "release query should normalize paging and filters",
);
assertEqual(
  buildReleaseUpdatePayload({
    downloadUrl: "  https://example.test/a  ",
    sha256: " ",
    installerArguments: " /S ",
    releaseNotes: "  notes  ",
    isActive: false,
  }),
  {
    downloadUrl: "https://example.test/a",
    sha256: null,
    installerArguments: "/S",
    releaseNotes: "notes",
    isActive: false,
  },
  "metadata payload should trim optional values",
);
assertEqual(
  buildPolicyPayload({
    channel: " Preview ",
    targetVersion: " 1.3.0 ",
    minimumSupportedVersion: "1.2.0",
    forceUpdate: true,
    isRollback: false,
    targetScope: "devices",
    targetStoreGuids: ["ignored"],
    targetDeviceRegistrationIds: [3, 3, 0],
  }),
  {
    channel: "preview",
    targetVersion: "1.3.0",
    minimumSupportedVersion: "1.2.0",
    forceUpdate: true,
    isRollback: false,
    targetScope: "devices",
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [3],
  },
  "policy payload should scope target ids",
);

const release = normalizeWpfRelease({
  id: "r1",
  Version: "1.2.3",
  Active: "true",
  InstallerType: "MSI",
  TargetScope: "devices",
  TargetDeviceRegistrationIds: ["7", 7, 0],
  targetDeviceSummaries: [
    {
      deviceRegistrationId: "7",
      systemDeviceNumber: "POS-7",
      storeCode: "BNE",
      storeName: "Brisbane",
    },
  ],
});
assertEqual(
  release,
  {
    id: "r1",
    version: "1.2.3",
    channel: "production",
    fileName: "",
    fileSize: null,
    sha256: null,
    installerType: "msi",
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
    targetScope: "devices",
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [7],
    targetStoreSummaries: [],
    targetDeviceSummaries: [
      {
        deviceRegistrationId: 7,
        systemDeviceNumber: "POS-7",
        storeCode: "BNE",
        storeName: "Brisbane",
        remarks: null,
      },
    ],
    policyUpdatedAt: null,
    policyUpdatedBy: null,
    createdAt: null,
    updatedAt: null,
  },
  "release normalization should protect the screen model",
);

// 网络函数依赖原生 Expo Router；这里覆盖其使用的请求参数、载荷和响应归一化契约。
assertEqual(
  buildReleaseQuery({
    page: 2,
    pageSize: 10,
    channel: " production ",
    includeDisabled: false,
  }),
  { page: 2, pageSize: 10, channel: "production", includeDisabled: false },
  "release API query should use apiClient-relative endpoint parameters",
);

// ---- 推送规则：列表 ----

const ruleList = normalizeWpfUpdateRuleList({
  rules: [
    {
      id: "r1",
      channel: "production",
      name: " 1013 trial ",
      targetVersion: "1.0.141",
      minimumSupportedVersion: "",
      forceUpdate: true,
      targetScope: "Devices",
      targetDeviceSummaries: [
        { deviceRegistrationId: 239, systemDeviceNumber: "0239", storeCode: "1013" },
        { deviceRegistrationId: 0 },
      ],
      updatedAt: "2027-01-01T09:00:00Z",
      updatedBy: "admin",
      stats: { total: 2, latest: 1, behind: 1, ahead: -3, unreported: "x" },
    },
    { id: "", name: "no id" },
    { Id: "r2", Name: "pascal", TargetScope: "all", Stats: null },
  ],
  defaultPolicyStats: null,
  notTargetedCount: "52",
});
assertEqual(
  ruleList.rules.map((rule) => [rule.id, rule.name, rule.targetScope]),
  [
    ["r1", "1013 trial", "devices"],
    ["r2", "pascal", "stores"],
  ],
  "rules should be trimmed, rows without an id dropped, and unknown scopes treated as store rules",
);
assertEqual(
  [
    ruleList.rules[0].minimumSupportedVersion,
    ruleList.rules[0].forceUpdate,
    ruleList.rules[0].targetDeviceSummaries.length,
    ruleList.rules[0].stats,
  ],
  [null, true, 1, { total: 2, latest: 1, behind: 1, ahead: 0, unreported: 0 }],
  "a blank minimum becomes null, invalid machines are dropped, and bad counts fall back to 0",
);
assertEqual(
  [ruleList.rules[1].stats, ruleList.defaultPolicyStats, ruleList.notTargetedCount],
  [null, null, 52],
  "missing stats stay null so the screen can tell unknown from zero",
);
assertEqual(
  normalizeWpfUpdateRuleList(null),
  { rules: [], defaultPolicyStats: null, notTargetedCount: 0 },
  "an empty response should normalise to no rules",
);

// ---- 推送规则：修改时要带回原来选中的目标 ----

assertEqual(
  (({ targetStoreGuids, targetDeviceRegistrationIds }) => [
    targetStoreGuids,
    targetDeviceRegistrationIds,
  ])(
    normalizeWpfUpdateRule({
      id: "r3",
      targetScope: "stores",
      targetStoreGuids: [" guid-b ", "guid-a", "guid-a"],
      targetDeviceRegistrationIds: [5, 0, 5],
      targetStoreSummaries: [{ storeGuid: "ignored-when-ids-present" }],
    }),
  ),
  [["guid-a", "guid-b"], [5]],
  "rule target ids should be trimmed, de-duplicated and sorted",
);
assertEqual(
  (({ targetStoreGuids, targetDeviceRegistrationIds }) => [
    targetStoreGuids,
    targetDeviceRegistrationIds,
  ])(
    normalizeWpfUpdateRule({
      id: "r4",
      targetStoreSummaries: [{ storeGuid: "guid-s" }],
      targetDeviceSummaries: [{ deviceRegistrationId: 12 }],
    }),
  ),
  [["guid-s"], [12]],
  "when the server gives no id lists, they come from the summaries",
);

// ---- 推送规则：提交内容 ----

assertEqual(
  buildWpfUpdateRulePayload({
    name: "  Store A trial ",
    targetVersion: " v1.0.140 ",
    minimumSupportedVersion: "1.0.114",
    forceUpdate: true,
    targetScope: "stores",
    targetStoreGuids: ["guid-b", " guid-a ", "guid-b", ""],
    targetDeviceRegistrationIds: [9],
  }),
  {
    name: "Store A trial",
    targetVersion: "1.0.140",
    minimumSupportedVersion: "1.0.114",
    forceUpdate: true,
    targetScope: "stores",
    targetStoreGuids: ["guid-a", "guid-b"],
    targetDeviceRegistrationIds: [],
    downgradeConfirmed: false,
  },
  "a store rule should carry only stores, and never confirm a downgrade unless asked",
);
assertEqual(
  (({ targetStoreGuids, targetDeviceRegistrationIds, downgradeConfirmed }) => [
    targetStoreGuids,
    targetDeviceRegistrationIds,
    downgradeConfirmed,
  ])(
    buildWpfUpdateRulePayload({
      name: "n",
      targetVersion: "1.0.140",
      minimumSupportedVersion: "1.0.114",
      forceUpdate: false,
      targetScope: "devices",
      targetStoreGuids: ["guid-a"],
      targetDeviceRegistrationIds: [9, 3, 9, -1],
      downgradeConfirmed: true,
    }),
  ),
  [[], [3, 9], true],
  "a machine rule should carry only machines and keep the downgrade confirmation",
);
assertEqual(
  buildWpfRuleImpactPreviewPayload({ action: "delete", ruleId: " r1 " }),
  { action: "delete", ruleId: "r1" },
  "a delete preview carries only the rule id",
);
assertEqual(
  (({ action, ruleId, rule }) => [action, ruleId, rule.name, rule.downgradeConfirmed])(
    buildWpfRuleImpactPreviewPayload({
      action: "save",
      ruleId: "",
      rule: {
        name: " n ",
        targetVersion: "1.0.140",
        minimumSupportedVersion: "1.0.114",
        forceUpdate: false,
        targetScope: "stores",
        targetStoreGuids: ["guid-a"],
        targetDeviceRegistrationIds: [],
      },
    }) as { action: string; ruleId: string | null; rule: { name: string; downgradeConfirmed?: boolean } },
  ),
  ["save", null, "n", false],
  "a save preview for a new rule has a null rule id and a cleaned-up rule",
);

// ---- 推送规则：影响名单 ----

const impact = normalizeWpfUpdateRuleImpact({
  upgradeCount: 2,
  downgradeCount: "1",
  unchangedCount: -4,
  notTargetedCount: null,
  items: [
    {
      deviceRegistrationId: 7,
      systemDeviceNumber: " D7 ",
      storeCode: "1001",
      currentVersion: "1.0.141",
      beforeSource: "default",
      beforeTargetVersion: "1.0.141",
      afterSource: "rule",
      afterRuleName: "Store A trial",
      afterTargetVersion: "1.0.140",
      change: "downgrade",
    },
    { deviceRegistrationId: 0, change: "upgrade" },
    { DeviceRegistrationId: 8, Change: "weird", BeforeSource: "weird", CurrentVersion: "" },
  ],
});
assertEqual(
  [
    impact.upgradeCount,
    impact.downgradeCount,
    impact.unchangedCount,
    impact.notTargetedCount,
    impact.unreportedCount,
  ],
  [2, 1, 0, 0, 0],
  "impact counts should be non-negative integers, missing ones 0",
);
assertEqual(
  impact.items.map((item) => [
    item.deviceRegistrationId,
    item.systemDeviceNumber,
    item.currentVersion,
    item.beforeSource,
    item.afterSource,
    item.afterRuleName,
    item.change,
  ]),
  [
    [7, "D7", "1.0.141", "default", "rule", "Store A trial", "downgrade"],
    [8, "", null, "none", "none", null, "unchanged"],
  ],
  "impact rows without a machine id are dropped; unknown sources and changes fall back to none / unchanged",
);
assertEqual(
  normalizeWpfUpdateRuleImpact(null),
  {
    upgradeCount: 0,
    downgradeCount: 0,
    unchangedCount: 0,
    notTargetedCount: 0,
    unreportedCount: 0,
    items: [],
  },
  "an empty impact response should normalise to nothing changing",
);

// ---- 推送规则：写接口的业务错误要带出明细 ----

function captureRuleError(payload: unknown): WpfUpdateRuleError {
  try {
    unwrapWpfRuleEnvelope(payload);
  } catch (error) {
    if (error instanceof WpfUpdateRuleError) return error;
    throw error;
  }
  throw new Error("expected the rule envelope to throw");
}

const downgradeError = captureRuleError({
  success: false,
  code: "WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED",
  message: "Downgrade must be confirmed.",
  details: { downgradeCount: 1, items: [{ deviceRegistrationId: 7, change: "downgrade" }] },
});
assertEqual(
  [
    downgradeError.code,
    downgradeError.message,
    downgradeError.impact?.downgradeCount,
    downgradeError.impact?.items.length,
    downgradeError.conflicts,
  ],
  ["WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED", "Downgrade must be confirmed.", 1, 1, []],
  "a downgrade rejection should carry the impact the server just worked out",
);
const conflictError = captureRuleError({
  isSuccess: false,
  errorCode: "WPF_RULE_TARGET_CONFLICT",
  message: "",
  details: [
    { storeGuid: "guid-a", ruleId: "s1", ruleName: "Rule S1" },
    { deviceRegistrationId: 7, ruleId: "d1" },
  ],
});
assertEqual(
  [conflictError.code, conflictError.message, conflictError.impact, conflictError.conflicts],
  [
    "WPF_RULE_TARGET_CONFLICT",
    "Request failed",
    null,
    [
      { storeGuid: "guid-a", deviceRegistrationId: null, ruleId: "s1", ruleName: "Rule S1" },
      { storeGuid: null, deviceRegistrationId: 7, ruleId: "d1", ruleName: null },
    ],
  ],
  "a target conflict should carry which store or machine is in which rule",
);
assertEqual(
  (({ code, impact: errorImpact, conflicts }) => [code, errorImpact, conflicts])(
    captureRuleError({ success: false, code: "WPF_RULE_NOT_FOUND", details: { downgradeCount: 3 } }),
  ),
  ["WPF_RULE_NOT_FOUND", null, []],
  "other errors should not read details as an impact or a conflict list",
);
assertEqual(
  unwrapWpfRuleEnvelope({ success: true, message: "ok", data: { id: "r1" } }),
  { id: "r1" },
  "a successful rule envelope should unwrap to its data",
);

assertEqual(
  [
    parseWpfRuleResponseBody('{"success":true}'),
    parseWpfRuleResponseBody({ success: true }),
    parseWpfRuleResponseBody("not json"),
    parseWpfRuleResponseBody(""),
  ],
  [{ success: true }, { success: true }, "not json", ""],
  "a rule response body should be parsed when it is JSON text and left alone otherwise",
);

/**
 * 模拟公共客户端：先执行 transformResponse，再由响应拦截器处理。
 * 拦截器遇到 success=false 会抛一个只带错误码的普通 Error，文案是 details 里的字符串拼出来的。
 */
function fakeClientSend(body: unknown, mode: "ok" | "business" | "network") {
  return async (config: { transformResponse: ((data: unknown) => unknown)[] }) => {
    if (mode === "network") throw new Error("Network Error");
    const parsed = config.transformResponse[0](JSON.stringify(body)) as {
      code?: string;
      data?: unknown;
    };
    if (mode === "business")
      throw Object.assign(new Error("guid-a\ns1\nRule S1"), {
        apiBusinessError: true,
        code: parsed.code,
      });
    return { data: parsed.data };
  };
}

async function captureRequestError(
  send: Parameters<typeof requestWpfRule>[0],
): Promise<unknown> {
  try {
    await requestWpfRule(send);
  } catch (error) {
    return error;
  }
  throw new Error("expected the rule request to throw");
}

async function runRequestTests() {
  const conflict = await captureRequestError(
    fakeClientSend(
      {
        success: false,
        code: "WPF_RULE_TARGET_CONFLICT",
        message: "A target store or device already belongs to another rule.",
        details: [{ storeGuid: "guid-a", ruleId: "s1", ruleName: "Rule S1" }],
      },
      "business",
    ),
  );
  assertEqual(
    conflict instanceof WpfUpdateRuleError
      ? [conflict.code, conflict.message, conflict.conflicts]
      : "not a rule error",
    [
      "WPF_RULE_TARGET_CONFLICT",
      "A target store or device already belongs to another rule.",
      [{ storeGuid: "guid-a", deviceRegistrationId: null, ruleId: "s1", ruleName: "Rule S1" }],
    ],
    "a business failure should be rebuilt from the raw body, not from the interceptor's error",
  );

  const downgrade = await captureRequestError(
    fakeClientSend(
      {
        success: false,
        code: "WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED",
        message: "Downgrade confirmation is required.",
        details: { downgradeCount: 2, items: [{ deviceRegistrationId: 7, change: "downgrade" }] },
      },
      "business",
    ),
  );
  assertEqual(
    downgrade instanceof WpfUpdateRuleError
      ? [downgrade.message, downgrade.impact?.downgradeCount, downgrade.impact?.items.length]
      : "not a rule error",
    ["Downgrade confirmation is required.", 2, 1],
    "a downgrade rejection should keep the impact list through the shared client",
  );

  const network = await captureRequestError(fakeClientSend(null, "network"));
  assertEqual(
    [network instanceof WpfUpdateRuleError, (network as Error).message],
    [false, "Network Error"],
    "errors that are not business failures should pass through untouched",
  );

  assertEqual(
    await requestWpfRule(
      fakeClientSend({ success: true, message: "ok", data: { id: "r1" } }, "ok"),
    ),
    { id: "r1" },
    "a successful rule request should return the unwrapped data",
  );
}

runRequestTests().then(
  () => console.log("wpf versions api tests passed"),
  (error) => {
    console.error(error);
    process.exitCode = 1;
  },
);
