import {
  TEMPORARY_ACCESS_FEATURE_KEYS,
  TEMPORARY_ACCESS_STATUSES,
  type StoreUserTemporaryAccess,
  type StoreUserTemporaryAccessFeature,
  type StoreUserTemporaryAccessGrant,
  type TemporaryAccessFeatureKey,
  type TemporaryAccessItem,
  type TemporaryAccessStatus,
} from "./types";

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as RawRecord) : null;
}

/** 兼容驼峰与帕斯卡命名，与其余接口解析口径一致。 */
function pick(record: RawRecord, camelName: string) {
  return record[camelName] ?? record[camelName.charAt(0).toUpperCase() + camelName.slice(1)];
}

function text(record: RawRecord, camelName: string) {
  const value = pick(record, camelName);
  return typeof value === "string" ? value.trim() : "";
}

function featureKeyOf(record: RawRecord): TemporaryAccessFeatureKey | null {
  const value = text(record, "featureKey");
  return TEMPORARY_ACCESS_FEATURE_KEYS.find((key) => key === value) ?? null;
}

function statusOf(record: RawRecord): TemporaryAccessStatus | null {
  const value = text(record, "status").toLowerCase();
  return TEMPORARY_ACCESS_STATUSES.find((status) => status.toLowerCase() === value) ?? null;
}

/** 日期只取前 10 位：后端给 yyyy-MM-dd，万一带了时间也不按设备时区换算。 */
function dateOnly(record: RawRecord, camelName: string) {
  return text(record, camelName).slice(0, 10);
}

/** 旧后端没有这个字段时返回空数组；本版 App 不认识的功能和状态直接忽略，不猜。 */
export function normalizeTemporaryAccessItems(payload: unknown): TemporaryAccessItem[] {
  if (!Array.isArray(payload)) return [];
  const items: TemporaryAccessItem[] = [];
  for (const raw of payload) {
    const record = asRecord(raw);
    if (!record) continue;
    const featureKey = featureKeyOf(record);
    const status = statusOf(record);
    const storeCode = text(record, "storeCode");
    if (!featureKey || !status || !storeCode) continue;
    items.push({
      featureKey,
      routeName: text(record, "routeName") || featureKey,
      storeCode,
      storeName: text(record, "storeName") || storeCode,
      status,
      expiresOn: dateOnly(record, "expiresOn"),
      expiresToday: pick(record, "expiresToday") === true,
    });
  }
  return items;
}

function normalizeGrant(value: unknown): StoreUserTemporaryAccessGrant | null {
  const record = asRecord(value);
  if (!record) return null;
  const status = statusOf(record);
  if (!status) return null;
  return {
    status,
    expiresOn: dateOnly(record, "expiresOn"),
    expiresToday: pick(record, "expiresToday") === true,
    grantedByName: text(record, "grantedByName"),
    grantedAtUtc: text(record, "grantedAtUtc") || null,
  };
}

/** 店长查看 / 授予 / 收回三个接口的返回。结构不对时抛错，避免把「没读到」显示成「没授权」。 */
export function normalizeStoreUserTemporaryAccess(payload: unknown): StoreUserTemporaryAccess {
  const record = asRecord(payload);
  const rawFeatures = record ? pick(record, "features") : null;
  if (!record || !Array.isArray(rawFeatures)) {
    throw new Error("Invalid temporary access response");
  }
  const features: StoreUserTemporaryAccessFeature[] = [];
  for (const raw of rawFeatures) {
    const item = asRecord(raw);
    const featureKey = item ? featureKeyOf(item) : null;
    if (!item || !featureKey) continue;
    features.push({
      featureKey,
      hasPermanentAccess: pick(item, "hasPermanentAccess") === true,
      canGrant: pick(item, "canGrant") === true,
      grant: normalizeGrant(pick(item, "grant")),
    });
  }
  return {
    enabled: pick(record, "enabled") === true,
    storeCode: text(record, "storeCode"),
    storeToday: dateOnly(record, "storeToday"),
    maxExpiresOn: dateOnly(record, "maxExpiresOn"),
    features,
  };
}
