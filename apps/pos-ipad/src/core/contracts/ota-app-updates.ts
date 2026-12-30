export type PosIpadOtaUpdateState = "none" | "optional" | "required";

/**
 * 同一个 HB POS 大屏收银 App 跑在 iPad（ios）和安卓平板（android）上；
 * EAS Update 按平台分别产出更新，后台按平台下发策略。
 */
export type OtaUpdatePlatform = "ios" | "android";

type ActiveOtaPolicyFields = {
  state: "optional" | "required";
  policyVersion: string;
  channel: string;
  runtimeVersion: string;
  updateGroupId: string;
  releaseMessage: string | null;
};

/**
 * 「有更新」策略按平台分两种形状：iPad 带 iosUpdateId（原七字段合同，一个字段都不变），
 * 安卓平板带 androidUpdateId。两种形状互斥，永远只出现其中一个字段。
 */
export type PosIpadOtaActiveUpdatePolicy =
  | Readonly<ActiveOtaPolicyFields & { iosUpdateId: string }>
  | Readonly<ActiveOtaPolicyFields & { androidUpdateId: string }>;

export type PosIpadOtaUpdatePolicy =
  | Readonly<{
      state: "none";
      policyVersion: "none";
      channel: null;
      runtimeVersion: null;
      iosUpdateId: null;
      updateGroupId: null;
      releaseMessage: null;
    }>
  | PosIpadOtaActiveUpdatePolicy;

export type AppUpdateCacheScope = Readonly<{
  apiOrigin: string;
  storeCode: string;
  runtimeVersion: string;
  installedVersion: string;
}>;

export interface PosIpadOtaUpdatePolicyStorePort {
  get(): Promise<PosIpadOtaUpdatePolicy | null>;
  save(
    policy: PosIpadOtaUpdatePolicy,
  ): Promise<PosIpadOtaUpdatePolicy>;
}

export const POS_IPAD_OTA_NONE_POLICY: PosIpadOtaUpdatePolicy =
  Object.freeze({
    state: "none",
    policyVersion: "none",
    channel: null,
    runtimeVersion: null,
    iosUpdateId: null,
    updateGroupId: null,
    releaseMessage: null,
  });

const OTA_POLICY_SHARED_FIELDS = [
  "state",
  "policyVersion",
  "channel",
  "runtimeVersion",
  "updateGroupId",
  "releaseMessage",
] as const;
const OTA_UPDATE_ID_FIELDS: Readonly<Record<OtaUpdatePlatform, string>> =
  Object.freeze({ ios: "iosUpdateId", android: "androidUpdateId" });
const RUNTIME_VERSION_MAX_LENGTH = 120;

/** 设备系统 → OTA 平台：安卓平板走 android，其余（iPadOS）走 ios。 */
export function otaUpdatePlatformForDeviceSystem(
  deviceSystem: string,
): OtaUpdatePlatform {
  return deviceSystem === "AndroidTablet" ? "android" : "ios";
}

/** 「有更新」策略属于哪个平台。 */
export function otaPolicyPlatform(
  policy: PosIpadOtaActiveUpdatePolicy,
): OtaUpdatePlatform {
  return "androidUpdateId" in policy ? "android" : "ios";
}

/** 策略指向的本平台 EAS update ID；none 策略为 null。 */
export function otaPolicyUpdateId(
  policy: PosIpadOtaActiveUpdatePolicy,
): string;
export function otaPolicyUpdateId(
  policy: PosIpadOtaUpdatePolicy,
): string | null;
export function otaPolicyUpdateId(
  policy: PosIpadOtaUpdatePolicy,
): string | null {
  if (policy.state === "none") return null;
  return "androidUpdateId" in policy
    ? policy.androidUpdateId
    : policy.iosUpdateId;
}

/**
 * OTA 协议与原生 App Store 六字段协议完全分离；所有字段都必须显式出现，
 * 防止服务端扩展或 envelope 错位在客户端被静默接受。
 *
 * 平台由 update ID 字段名决定（iosUpdateId 或 androidUpdateId，二选一、不能同时出现）。
 * 传入 expectedPlatform 时（远端拉取），字段名必须与本机平台一致，iPad 不会接受安卓更新，反之亦然。
 * none 策略统一归一成 POS_IPAD_OTA_NONE_POLICY，与平台无关。
 */
export function normalizePosIpadOtaUpdatePolicy(
  input: unknown,
  expectedPlatform?: OtaUpdatePlatform,
): PosIpadOtaUpdatePolicy {
  if (!isRecord(input)) {
    throw new TypeError("iPad OTA update policy must be an object.");
  }
  const hasIos = hasOwn(input, OTA_UPDATE_ID_FIELDS.ios);
  const hasAndroid = hasOwn(input, OTA_UPDATE_ID_FIELDS.android);
  if (hasIos === hasAndroid) {
    throw new TypeError(
      "iPad OTA update policy must contain exactly one platform update id.",
    );
  }
  const platform: OtaUpdatePlatform = hasAndroid ? "android" : "ios";
  if (expectedPlatform !== undefined && platform !== expectedPlatform) {
    throw new TypeError(
      "iPad OTA update policy platform does not match this device.",
    );
  }
  const updateIdField = OTA_UPDATE_ID_FIELDS[platform];
  const allowed = new Set<string>([
    ...OTA_POLICY_SHARED_FIELDS,
    updateIdField,
  ]);
  if (Object.keys(input).some((key) => !allowed.has(key))) {
    throw new TypeError(
      "iPad OTA update policy contains an unsupported field.",
    );
  }
  if (OTA_POLICY_SHARED_FIELDS.some((field) => !hasOwn(input, field))) {
    throw new TypeError(
      "iPad OTA update policy must explicitly contain all fields.",
    );
  }
  if (
    input.state !== "none" &&
    input.state !== "optional" &&
    input.state !== "required"
  ) {
    throw new TypeError("iPad OTA update policy state is invalid.");
  }

  if (input.state === "none") {
    if (
      input.policyVersion !== "none" ||
      input.channel !== null ||
      input.runtimeVersion !== null ||
      input[updateIdField] !== null ||
      input.updateGroupId !== null ||
      input.releaseMessage !== null
    ) {
      throw new TypeError("iPad OTA none policy shape is invalid.");
    }
    return POS_IPAD_OTA_NONE_POLICY;
  }

  const shared = {
    state: input.state,
    policyVersion: requiredToken(
      input.policyVersion,
      "policyVersion",
      128,
    ),
    channel: requiredToken(input.channel, "channel", 128),
    runtimeVersion: requiredToken(
      input.runtimeVersion,
      "runtimeVersion",
      RUNTIME_VERSION_MAX_LENGTH,
    ),
  } as const;
  const updateGroupId = requiredUuid(input.updateGroupId, "updateGroupId");
  const releaseMessage = optionalText(
    input.releaseMessage,
    "releaseMessage",
    1_000,
  );
  // 字段顺序与线上 JSON 一致（缓存序列化后逐字段比对也更直观）。
  return platform === "android"
    ? Object.freeze({
        ...shared,
        androidUpdateId: requiredUuid(
          input.androidUpdateId,
          "androidUpdateId",
        ),
        updateGroupId,
        releaseMessage,
      })
    : Object.freeze({
        ...shared,
        iosUpdateId: requiredUuid(input.iosUpdateId, "iosUpdateId"),
        updateGroupId,
        releaseMessage,
      });
}

export function normalizeAppUpdateCacheScope(
  input: AppUpdateCacheScope,
): AppUpdateCacheScope {
  if (!isRecord(input)) {
    throw new TypeError("iPad update cache scope is invalid.");
  }
  const requiredFields = [
    "apiOrigin",
    "storeCode",
    "runtimeVersion",
    "installedVersion",
  ] as const;
  const allowed = new Set<string>(requiredFields);
  if (
    Object.keys(input).some((key) => !allowed.has(key)) ||
    requiredFields.some((field) => !hasOwn(input, field))
  ) {
    throw new TypeError("iPad update cache scope is invalid.");
  }
  let origin: URL;
  try {
    origin = new URL(requiredText(input.apiOrigin, "apiOrigin", 2_048));
  } catch {
    throw new TypeError("iPad update cache apiOrigin is invalid.");
  }
  if (
    !["https:", "http:"].includes(origin.protocol) ||
    origin.username ||
    origin.password
  ) {
    throw new TypeError("iPad update cache apiOrigin is invalid.");
  }
  return Object.freeze({
    apiOrigin: origin.origin,
    storeCode: requiredToken(input.storeCode, "storeCode", 64),
    runtimeVersion: requiredToken(
      input.runtimeVersion,
      "runtimeVersion",
      RUNTIME_VERSION_MAX_LENGTH,
    ),
    installedVersion: requiredToken(
      input.installedVersion,
      "installedVersion",
      64,
    ),
  });
}

export function appUpdateCacheScopesEqual(
  left: AppUpdateCacheScope,
  right: AppUpdateCacheScope,
): boolean {
  return (
    left.apiOrigin === right.apiOrigin &&
    left.storeCode === right.storeCode &&
    left.runtimeVersion === right.runtimeVersion &&
    left.installedVersion === right.installedVersion
  );
}

function requiredUuid(value: unknown, field: string): string {
  const normalized = requiredText(value, field, 36).toLowerCase();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      normalized,
    )
  ) {
    throw new TypeError(`iPad OTA update ${field} is invalid.`);
  }
  return normalized;
}

function requiredToken(
  value: unknown,
  field: string,
  maximum: number,
): string {
  const normalized = requiredText(value, field, maximum);
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(normalized)) {
    throw new TypeError(`iPad OTA update ${field} is invalid.`);
  }
  return normalized;
}

function optionalText(
  value: unknown,
  field: string,
  maximum: number,
): string | null {
  if (value === null) return null;
  return requiredText(value, field, maximum);
}

function requiredText(
  value: unknown,
  field: string,
  maximum: number,
): string {
  if (typeof value !== "string") {
    throw new TypeError(`iPad OTA update ${field} is invalid.`);
  }
  const normalized = value.trim();
  if (
    normalized.length === 0 ||
    normalized.length > maximum ||
    /[\u0000-\u001f\u007f]/u.test(normalized)
  ) {
    throw new TypeError(`iPad OTA update ${field} is invalid.`);
  }
  return normalized;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(value: object, field: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, field);
}
