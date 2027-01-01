import {
  buildPolicyPayload,
  buildReleaseQuery,
  buildReleaseUpdatePayload,
  normalizeWpfRelease,
  normalizeWpfUpdateRuleList,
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

// ---- 推送规则（只读） ----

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

console.log("wpf versions api tests passed");
