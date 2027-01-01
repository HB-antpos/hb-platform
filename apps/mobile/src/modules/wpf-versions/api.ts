import { unwrapApiEnvelope } from "@/shared/api/api-envelope";
import type {
  WpfDeviceOption,
  WpfDevicePage,
  WpfRelease,
  WpfReleasePage,
  WpfReleasePolicyRequest,
  WpfReleaseQuery,
  WpfReleaseUpdateRequest,
  WpfStoreOption,
  WpfTargetScope,
  WpfUpdateRule,
  WpfUpdateRuleImpact,
  WpfUpdateRuleImpactChange,
  WpfUpdateRuleImpactItem,
  WpfUpdateRuleImpactSource,
  WpfUpdateRuleList,
  WpfUpdateRuleRequest,
  WpfUpdateRuleScope,
  WpfUpdateRuleStats,
  WpfUpdateRuleTargetConflict,
} from "./types";

const BASE_PATH = "/wpf-app-releases";

async function getApiClient() {
  // 延迟加载客户端可让纯 API 契约测试在 Node 中运行，而实际请求仍统一走共享认证客户端。
  const { apiClient } = await import("@/shared/api/client");
  return apiClient;
}

type AnyRecord = Record<string, unknown>;

function asRecord(value: unknown): AnyRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as AnyRecord)
    : {};
}

function read(source: AnyRecord, ...keys: string[]) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(source, key)) return source[key];
  }
  return undefined;
}

function stringValue(source: AnyRecord, ...keys: string[]) {
  const value = read(source, ...keys);
  return typeof value === "string" ? value.trim() : null;
}

function numberValue(source: AnyRecord, ...keys: string[]) {
  const value = read(source, ...keys);
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function booleanValue(source: AnyRecord, ...keys: string[]) {
  const value = read(source, ...keys);
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.trim().toLowerCase() === "true";
  return false;
}

function stringArray(value: unknown) {
  return Array.isArray(value)
    ? [
        ...new Set(
          value
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter(Boolean),
        ),
      ].sort()
    : [];
}

function positiveIntegerArray(value: unknown) {
  return Array.isArray(value)
    ? [
        ...new Set(
          value
            .map((item) => Number(item))
            .filter((item) => Number.isInteger(item) && item > 0),
        ),
      ].sort((a, b) => a - b)
    : [];
}

function normalizeScope(value: unknown): WpfTargetScope {
  const normalized =
    typeof value === "string" ? value.trim().toLowerCase() : "";
  return normalized === "stores" || normalized === "devices"
    ? normalized
    : "all";
}

function normalizeStore(value: unknown): WpfStoreOption | null {
  const raw = asRecord(value);
  const storeGuid = stringValue(raw, "storeGuid", "StoreGuid") ?? "";
  if (!storeGuid) return null;
  return {
    storeGuid,
    storeCode: stringValue(raw, "storeCode", "StoreCode") ?? "",
    storeName: stringValue(raw, "storeName", "StoreName") ?? "",
  };
}

function normalizeDevice(value: unknown): WpfDeviceOption | null {
  const raw = asRecord(value);
  const deviceRegistrationId = numberValue(
    raw,
    "deviceRegistrationId",
    "DeviceRegistrationId",
  );
  if (
    !deviceRegistrationId ||
    !Number.isInteger(deviceRegistrationId) ||
    deviceRegistrationId < 1
  )
    return null;
  return {
    deviceRegistrationId,
    systemDeviceNumber:
      stringValue(raw, "systemDeviceNumber", "SystemDeviceNumber") ?? "",
    storeCode: stringValue(raw, "storeCode", "StoreCode") ?? "",
    storeName: stringValue(raw, "storeName", "StoreName") ?? "",
    remarks: stringValue(raw, "remarks", "Remarks"),
  };
}

function normalizeStoreSummaries(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .map(normalizeStore)
    .filter((item): item is WpfStoreOption => item !== null);
}

function normalizeDeviceSummaries(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .map(normalizeDevice)
    .filter((item): item is WpfDeviceOption => item !== null);
}

export function normalizeWpfRelease(value: unknown): WpfRelease {
  const raw = asRecord(value);
  const targetScope = normalizeScope(read(raw, "targetScope", "TargetScope"));
  return {
    id: stringValue(raw, "id", "releaseId", "Id", "ReleaseId") ?? "",
    version: stringValue(raw, "version", "Version") ?? "",
    channel: stringValue(raw, "channel", "Channel") ?? "production",
    fileName: stringValue(raw, "fileName", "FileName") ?? "",
    fileSize: numberValue(raw, "fileSize", "FileSize"),
    sha256: stringValue(raw, "sha256", "Sha256"),
    installerType: (() => {
      const value = (
        stringValue(raw, "installerType", "InstallerType") ?? ""
      ).toLowerCase();
      return value === "exe" || value === "msi" ? value : null;
    })(),
    installerArguments: stringValue(
      raw,
      "installerArguments",
      "InstallerArguments",
    ),
    downloadUrl: stringValue(raw, "downloadUrl", "DownloadUrl"),
    objectKey: stringValue(
      raw,
      "objectKey",
      "cosObjectKey",
      "ObjectKey",
      "CosObjectKey",
    ),
    releaseNotes: stringValue(raw, "releaseNotes", "ReleaseNotes"),
    isActive: booleanValue(raw, "isActive", "active", "IsActive", "Active"),
    isCurrent: booleanValue(
      raw,
      "isCurrent",
      "current",
      "IsCurrent",
      "Current",
    ),
    isRollback: booleanValue(raw, "isRollback", "IsRollback"),
    forceUpdate: booleanValue(raw, "forceUpdate", "ForceUpdate"),
    minimumSupportedVersion: stringValue(
      raw,
      "minimumSupportedVersion",
      "MinimumSupportedVersion",
    ),
    targetVersion: stringValue(raw, "targetVersion", "TargetVersion"),
    targetScope,
    targetStoreGuids: stringArray(
      read(raw, "targetStoreGuids", "TargetStoreGuids"),
    ),
    targetDeviceRegistrationIds: positiveIntegerArray(
      read(raw, "targetDeviceRegistrationIds", "TargetDeviceRegistrationIds"),
    ),
    targetStoreSummaries: normalizeStoreSummaries(
      read(raw, "targetStoreSummaries", "TargetStoreSummaries"),
    ),
    targetDeviceSummaries: normalizeDeviceSummaries(
      read(raw, "targetDeviceSummaries", "TargetDeviceSummaries"),
    ),
    policyUpdatedAt: stringValue(raw, "policyUpdatedAt", "PolicyUpdatedAt"),
    policyUpdatedBy: stringValue(raw, "policyUpdatedBy", "PolicyUpdatedBy"),
    createdAt: stringValue(raw, "createdAt", "CreatedAt"),
    updatedAt: stringValue(
      raw,
      "updatedAt",
      "lastModifiedAt",
      "UpdatedAt",
      "LastModifiedAt",
    ),
  };
}

function pagePayload(
  value: unknown,
  fallback: { page: number; pageSize: number },
) {
  const raw = asRecord(value);
  const rawItems = read(raw, "items", "Items", "list", "List", "data", "Data");
  const items = Array.isArray(rawItems) ? rawItems : [];
  return {
    items,
    total:
      Number(
        read(raw, "total", "totalCount", "Total", "TotalCount") ?? items.length,
      ) || 0,
    page: Number(read(raw, "page", "Page") ?? fallback.page) || fallback.page,
    pageSize:
      Number(
        read(raw, "pageSize", "limit", "PageSize", "Limit") ??
          fallback.pageSize,
      ) || fallback.pageSize,
  };
}

export function buildReleaseQuery(input: Partial<WpfReleaseQuery> = {}) {
  const page =
    Number.isInteger(input.page) && (input.page ?? 0) > 0 ? input.page! : 1;
  const pageSize =
    Number.isInteger(input.pageSize) && (input.pageSize ?? 0) > 0
      ? input.pageSize!
      : 10;
  return {
    page,
    pageSize,
    channel: input.channel?.trim() || "production",
    includeDisabled: Boolean(input.includeDisabled),
  } satisfies WpfReleaseQuery;
}

export async function getWpfReleases(
  input: Partial<WpfReleaseQuery> = {},
): Promise<WpfReleasePage> {
  const query = buildReleaseQuery(input);
  const response = await (
    await getApiClient()
  ).get(BASE_PATH, { params: query });
  const data = unwrapApiEnvelope<unknown>(response.data);
  const page = pagePayload(data, query);
  return { ...page, items: page.items.map(normalizeWpfRelease) };
}

export async function getWpfTargetStores(): Promise<WpfStoreOption[]> {
  const response = await (
    await getApiClient()
  ).get(`${BASE_PATH}/target-options/stores`);
  const data = unwrapApiEnvelope<unknown>(response.data);
  const raw = asRecord(data);
  const values = Array.isArray(data)
    ? data
    : read(raw, "items", "Items", "data", "Data");
  return (Array.isArray(values) ? values : [])
    .map(normalizeStore)
    .filter((item): item is WpfStoreOption => item !== null);
}

export async function getWpfTargetDevices(
  input: { page?: number; pageSize?: number; keyword?: string } = {},
): Promise<WpfDevicePage> {
  const page =
    Number.isInteger(input.page) && (input.page ?? 0) > 0 ? input.page! : 1;
  const pageSize =
    Number.isInteger(input.pageSize) && (input.pageSize ?? 0) > 0
      ? input.pageSize!
      : 50;
  const params = {
    page,
    pageSize,
    keyword: input.keyword?.trim() || undefined,
  };
  const response = await (
    await getApiClient()
  ).get(`${BASE_PATH}/target-options/devices`, { params });
  const data = unwrapApiEnvelope<unknown>(response.data);
  const result = pagePayload(data, { page, pageSize });
  return {
    ...result,
    items: result.items
      .map(normalizeDevice)
      .filter((item): item is WpfDeviceOption => item !== null),
  };
}

function cleanOptional(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed || null;
}

export function buildReleaseUpdatePayload(
  input: WpfReleaseUpdateRequest,
): WpfReleaseUpdateRequest {
  return {
    ...(input.downloadUrl !== undefined
      ? { downloadUrl: cleanOptional(input.downloadUrl) }
      : {}),
    ...(input.sha256 !== undefined
      ? { sha256: cleanOptional(input.sha256) }
      : {}),
    ...(input.installerType !== undefined
      ? { installerType: input.installerType }
      : {}),
    ...(input.installerArguments !== undefined
      ? { installerArguments: cleanOptional(input.installerArguments) }
      : {}),
    ...(input.releaseNotes !== undefined
      ? { releaseNotes: cleanOptional(input.releaseNotes) }
      : {}),
    ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
  };
}

export async function updateWpfRelease(
  id: string,
  input: WpfReleaseUpdateRequest,
) {
  const releaseId = id.trim();
  if (!releaseId) throw new Error("WPF_RELEASE_ID_REQUIRED");
  const response = await (
    await getApiClient()
  ).put(
    `${BASE_PATH}/${encodeURIComponent(releaseId)}`,
    buildReleaseUpdatePayload(input),
  );
  return normalizeWpfRelease(unwrapApiEnvelope<unknown>(response.data));
}

export function buildPolicyPayload(
  input: WpfReleasePolicyRequest,
): WpfReleasePolicyRequest {
  const targetScope = normalizeScope(input.targetScope);
  return {
    channel: input.channel.trim().toLowerCase() || "production",
    targetVersion: input.targetVersion.trim(),
    minimumSupportedVersion: input.minimumSupportedVersion.trim(),
    forceUpdate: Boolean(input.forceUpdate),
    isRollback: Boolean(input.isRollback),
    ...(input.rollbackConfirmed === undefined
      ? {}
      : { rollbackConfirmed: Boolean(input.rollbackConfirmed) }),
    targetScope,
    targetStoreGuids:
      targetScope === "stores"
        ? [
            ...new Set(
              input.targetStoreGuids.map((item) => item.trim()).filter(Boolean),
            ),
          ].sort()
        : [],
    targetDeviceRegistrationIds:
      targetScope === "devices"
        ? [
            ...new Set(
              input.targetDeviceRegistrationIds.filter(
                (item) => Number.isInteger(item) && item > 0,
              ),
            ),
          ].sort((a, b) => a - b)
        : [],
  };
}

export async function saveWpfPolicy(input: WpfReleasePolicyRequest) {
  const payload = buildPolicyPayload(input);
  const response = await (
    await getApiClient()
  ).post(`${BASE_PATH}/policy/${encodeURIComponent(payload.channel)}`, payload);
  return unwrapApiEnvelope<unknown>(response.data);
}

function nonNegativeInteger(source: AnyRecord, ...keys: string[]) {
  const value = numberValue(source, ...keys);
  return value !== null && Number.isInteger(value) && value > 0 ? value : 0;
}

/** 命中统计：后台读不到机器名单时整个字段是 null，这里原样保留成 null（界面据此不显示台数）。 */
export function normalizeWpfUpdateRuleStats(
  value: unknown,
): WpfUpdateRuleStats | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = asRecord(value);
  return {
    total: nonNegativeInteger(raw, "total", "Total"),
    latest: nonNegativeInteger(raw, "latest", "Latest"),
    behind: nonNegativeInteger(raw, "behind", "Behind"),
    ahead: nonNegativeInteger(raw, "ahead", "Ahead"),
    unreported: nonNegativeInteger(raw, "unreported", "Unreported"),
  };
}

function normalizeRuleScope(value: unknown): WpfUpdateRuleScope {
  // 额外规则只有「指定分店」和「指定机器」两种；认不出的值按分店规则处理，和后台默认值一致。
  return normalizeScope(value) === "devices" ? "devices" : "stores";
}

export function normalizeWpfUpdateRule(value: unknown): WpfUpdateRule {
  const raw = asRecord(value);
  const targetStoreSummaries = normalizeStoreSummaries(
    read(raw, "targetStoreSummaries", "TargetStoreSummaries"),
  );
  const targetDeviceSummaries = normalizeDeviceSummaries(
    read(raw, "targetDeviceSummaries", "TargetDeviceSummaries"),
  );
  // 修改规则时要把原来选中的目标带回表单；后台没单独给编号时从摘要里取，两者本来就是同一批。
  const targetStoreGuids = stringArray(
    read(raw, "targetStoreGuids", "TargetStoreGuids"),
  );
  const targetDeviceRegistrationIds = positiveIntegerArray(
    read(raw, "targetDeviceRegistrationIds", "TargetDeviceRegistrationIds"),
  );
  return {
    id: stringValue(raw, "id", "Id") ?? "",
    channel: stringValue(raw, "channel", "Channel") ?? "production",
    name: stringValue(raw, "name", "Name") ?? "",
    targetVersion: stringValue(raw, "targetVersion", "TargetVersion") ?? "",
    minimumSupportedVersion:
      stringValue(raw, "minimumSupportedVersion", "MinimumSupportedVersion") ||
      null,
    forceUpdate: booleanValue(raw, "forceUpdate", "ForceUpdate"),
    targetScope: normalizeRuleScope(read(raw, "targetScope", "TargetScope")),
    targetStoreGuids: targetStoreGuids.length
      ? targetStoreGuids
      : stringArray(targetStoreSummaries.map((store) => store.storeGuid)),
    targetDeviceRegistrationIds: targetDeviceRegistrationIds.length
      ? targetDeviceRegistrationIds
      : positiveIntegerArray(
          targetDeviceSummaries.map((device) => device.deviceRegistrationId),
        ),
    targetStoreSummaries,
    targetDeviceSummaries,
    updatedAt: stringValue(raw, "updatedAt", "UpdatedAt"),
    updatedBy: stringValue(raw, "updatedBy", "UpdatedBy"),
    stats: normalizeWpfUpdateRuleStats(read(raw, "stats", "Stats")),
  };
}

export function normalizeWpfUpdateRuleList(value: unknown): WpfUpdateRuleList {
  const raw = asRecord(value);
  const rules = read(raw, "rules", "Rules");
  return {
    rules: (Array.isArray(rules) ? rules : [])
      .map(normalizeWpfUpdateRule)
      .filter((rule) => rule.id),
    defaultPolicyStats: normalizeWpfUpdateRuleStats(
      read(raw, "defaultPolicyStats", "DefaultPolicyStats"),
    ),
    notTargetedCount: nonNegativeInteger(
      raw,
      "notTargetedCount",
      "NotTargetedCount",
    ),
  };
}

function normalizeRuleChannel(channel: string) {
  return channel.trim().toLowerCase() || "production";
}

/** 某个通道的推送规则、每条规则和默认策略的命中统计。 */
export async function getWpfUpdateRules(
  channel: string,
): Promise<WpfUpdateRuleList> {
  const response = await (
    await getApiClient()
  ).get(`${BASE_PATH}/rules`, {
    params: { channel: normalizeRuleChannel(channel) },
  });
  return normalizeWpfUpdateRuleList(unwrapApiEnvelope<unknown>(response.data));
}

// ---------------------------------------------------------------------------
// 推送规则的新增、修改、删除和影响预览（与 Web wpfVersionService 同口径）。
// ---------------------------------------------------------------------------

/**
 * 规则接口的业务错误。除了错误码，还带上后台给的明细：
 * 需要确认降级时是影响名单，范围冲突时是冲突的分店 / 机器和所在规则。
 */
export class WpfUpdateRuleError extends Error {
  code: string | null;
  impact: WpfUpdateRuleImpact | null;
  conflicts: WpfUpdateRuleTargetConflict[];

  constructor(input: {
    code: string | null;
    message: string;
    impact?: WpfUpdateRuleImpact | null;
    conflicts?: WpfUpdateRuleTargetConflict[];
  }) {
    super(input.message);
    this.name = "WpfUpdateRuleError";
    this.code = input.code;
    this.impact = input.impact ?? null;
    this.conflicts = input.conflicts ?? [];
  }
}

function normalizeImpactSource(value: unknown): WpfUpdateRuleImpactSource {
  return value === "rule" || value === "default" ? value : "none";
}

function normalizeImpactChange(value: unknown): WpfUpdateRuleImpactChange {
  return value === "upgrade" || value === "downgrade" || value === "notTargeted"
    ? value
    : "unchanged";
}

function normalizeImpactItem(value: unknown): WpfUpdateRuleImpactItem | null {
  const raw = asRecord(value);
  const deviceRegistrationId = numberValue(
    raw,
    "deviceRegistrationId",
    "DeviceRegistrationId",
  );
  if (
    !deviceRegistrationId ||
    !Number.isInteger(deviceRegistrationId) ||
    deviceRegistrationId < 1
  )
    return null;
  return {
    deviceRegistrationId,
    systemDeviceNumber:
      stringValue(raw, "systemDeviceNumber", "SystemDeviceNumber") ?? "",
    storeCode: stringValue(raw, "storeCode", "StoreCode") ?? "",
    storeName: stringValue(raw, "storeName", "StoreName") ?? "",
    currentVersion:
      stringValue(raw, "currentVersion", "CurrentVersion") || null,
    beforeSource: normalizeImpactSource(
      read(raw, "beforeSource", "BeforeSource"),
    ),
    beforeRuleName:
      stringValue(raw, "beforeRuleName", "BeforeRuleName") || null,
    beforeTargetVersion:
      stringValue(raw, "beforeTargetVersion", "BeforeTargetVersion") || null,
    afterSource: normalizeImpactSource(read(raw, "afterSource", "AfterSource")),
    afterRuleName: stringValue(raw, "afterRuleName", "AfterRuleName") || null,
    afterTargetVersion:
      stringValue(raw, "afterTargetVersion", "AfterTargetVersion") || null,
    change: normalizeImpactChange(read(raw, "change", "Change")),
  };
}

export function normalizeWpfUpdateRuleImpact(
  value: unknown,
): WpfUpdateRuleImpact {
  const raw = asRecord(value);
  const items = read(raw, "items", "Items");
  return {
    upgradeCount: nonNegativeInteger(raw, "upgradeCount", "UpgradeCount"),
    downgradeCount: nonNegativeInteger(raw, "downgradeCount", "DowngradeCount"),
    unchangedCount: nonNegativeInteger(raw, "unchangedCount", "UnchangedCount"),
    notTargetedCount: nonNegativeInteger(
      raw,
      "notTargetedCount",
      "NotTargetedCount",
    ),
    unreportedCount: nonNegativeInteger(
      raw,
      "unreportedCount",
      "UnreportedCount",
    ),
    items: (Array.isArray(items) ? items : [])
      .map(normalizeImpactItem)
      .filter((item): item is WpfUpdateRuleImpactItem => item !== null),
  };
}

function normalizeRuleConflicts(value: unknown): WpfUpdateRuleTargetConflict[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const raw = asRecord(item);
    return {
      storeGuid: stringValue(raw, "storeGuid", "StoreGuid") || null,
      deviceRegistrationId: numberValue(
        raw,
        "deviceRegistrationId",
        "DeviceRegistrationId",
      ),
      ruleId: stringValue(raw, "ruleId", "RuleId") ?? "",
      ruleName: stringValue(raw, "ruleName", "RuleName") || null,
    };
  });
}

/**
 * 规则的写接口出错时是 HTTP 200 加 success=false，明细放在 details 里。
 * 公共的 unwrapApiEnvelope 只留错误码和文案，这里要把明细一起带出来：
 * 「要先确认降级」带的是后台这次算出的影响名单，「范围冲突」带的是冲突的目标和所在规则。
 */
export function unwrapWpfRuleEnvelope(payload: unknown): unknown {
  const raw = asRecord(payload);
  if (raw.success === false || raw.isSuccess === false) {
    const code =
      stringValue(raw, "errorCode", "ErrorCode", "code", "Code") || null;
    const details = read(raw, "details", "Details");
    throw new WpfUpdateRuleError({
      code,
      // 这里的 details 是名单或冲突项，不是报错文案，所以不走公共的「从 details 里拼报错」，只取 message。
      message: stringValue(raw, "message", "Message") || "Request failed",
      impact:
        code === "WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED" && details
          ? normalizeWpfUpdateRuleImpact(details)
          : null,
      conflicts:
        code === "WPF_RULE_TARGET_CONFLICT"
          ? normalizeRuleConflicts(details)
          : [],
    });
  }
  return unwrapApiEnvelope<unknown>(payload);
}

/** 响应体还是字符串时按 JSON 解析（公共客户端默认也是这么做的）；解析不了就原样返回。 */
export function parseWpfRuleResponseBody(data: unknown): unknown {
  if (typeof data !== "string" || !data.trim()) return data;
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

type WpfRuleRequestConfig = {
  transformResponse: ((data: unknown) => unknown)[];
};

/**
 * 发一次规则请求，并保证业务出错时拿得到明细。
 *
 * 公共客户端的响应拦截器会先把「HTTP 200 加 success=false」变成普通 Error：只留错误码，
 * 文案还会被 details 里的字符串盖掉。而这里的 details 是影响名单或冲突项，页面要用。
 * transformResponse 先于拦截器执行，所以在这里留一份原始响应体，出错时从它还原成 WpfUpdateRuleError。
 */
export async function requestWpfRule(
  send: (config: WpfRuleRequestConfig) => Promise<{ data: unknown }>,
): Promise<unknown> {
  let rawBody: unknown;
  try {
    const response = await send({
      transformResponse: [
        (data) => {
          rawBody = parseWpfRuleResponseBody(data);
          return rawBody;
        },
      ],
    });
    return unwrapWpfRuleEnvelope(response.data);
  } catch (error) {
    // 只还原业务失败这一种（拦截器给它打了 apiBusinessError 标记）；登录失效、网络错误原样抛出。
    if (asRecord(error).apiBusinessError === true)
      unwrapWpfRuleEnvelope(rawBody);
    throw error;
  }
}

export function buildWpfUpdateRulePayload(
  input: WpfUpdateRuleRequest,
): WpfUpdateRuleRequest {
  const targetScope = normalizeRuleScope(input.targetScope);
  return {
    name: input.name.trim(),
    targetVersion: input.targetVersion.trim().replace(/^v/i, ""),
    minimumSupportedVersion: input.minimumSupportedVersion
      .trim()
      .replace(/^v/i, ""),
    forceUpdate: Boolean(input.forceUpdate),
    targetScope,
    // 只提交当前范围对应的那一类目标，切换范围后残留的另一类选择不会带上去。
    targetStoreGuids:
      targetScope === "stores" ? stringArray(input.targetStoreGuids) : [],
    targetDeviceRegistrationIds:
      targetScope === "devices"
        ? positiveIntegerArray(input.targetDeviceRegistrationIds)
        : [],
    downgradeConfirmed: Boolean(input.downgradeConfirmed),
  };
}

/** ruleId 为空是新增，否则是修改。 */
export async function saveWpfUpdateRule(
  channel: string,
  ruleId: string | null,
  input: WpfUpdateRuleRequest,
): Promise<WpfUpdateRule> {
  const base = `${BASE_PATH}/rules/${encodeURIComponent(normalizeRuleChannel(channel))}`;
  const payload = buildWpfUpdateRulePayload(input);
  const client = await getApiClient();
  const id = ruleId?.trim();
  return normalizeWpfUpdateRule(
    await requestWpfRule((config) =>
      id
        ? client.put(`${base}/${encodeURIComponent(id)}`, payload, config)
        : client.post(base, payload, config),
    ),
  );
}

export async function deleteWpfUpdateRule(
  channel: string,
  ruleId: string,
  downgradeConfirmed: boolean,
): Promise<void> {
  const id = ruleId.trim();
  if (!id) throw new Error("WPF_RULE_ID_REQUIRED");
  const client = await getApiClient();
  await requestWpfRule((config) =>
    client.delete(
      `${BASE_PATH}/rules/${encodeURIComponent(normalizeRuleChannel(channel))}/${encodeURIComponent(id)}`,
      { ...config, params: { downgradeConfirmed: Boolean(downgradeConfirmed) } },
    ),
  );
}

export type WpfRuleImpactPreviewInput =
  | { action: "save"; ruleId: string | null; rule: WpfUpdateRuleRequest }
  | { action: "delete"; ruleId: string };

export function buildWpfRuleImpactPreviewPayload(
  input: WpfRuleImpactPreviewInput,
) {
  return input.action === "save"
    ? {
        action: "save" as const,
        ruleId: input.ruleId?.trim() || null,
        rule: buildWpfUpdateRulePayload(input.rule),
      }
    : { action: "delete" as const, ruleId: input.ruleId.trim() };
}

/** 只读预览：这次保存（或删除）之后哪些机器会升级 / 降级；不写任何数据。 */
export async function previewWpfUpdateRuleImpact(
  channel: string,
  input: WpfRuleImpactPreviewInput,
): Promise<WpfUpdateRuleImpact> {
  const client = await getApiClient();
  return normalizeWpfUpdateRuleImpact(
    await requestWpfRule((config) =>
      client.post(
        `${BASE_PATH}/rules/${encodeURIComponent(normalizeRuleChannel(channel))}/preview`,
        buildWpfRuleImpactPreviewPayload(input),
        config,
      ),
    ),
  );
}
