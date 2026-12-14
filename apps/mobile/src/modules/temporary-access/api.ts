import { apiClient } from "@/shared/api/client";
import { normalizeStoreUserTemporaryAccess } from "./normalize";
import type { StoreUserTemporaryAccess, TemporaryAccessFeatureKey } from "./types";

function accessPath(userGuid: string, featureKey?: TemporaryAccessFeatureKey) {
  const base = `/react/v1/store-users/${encodeURIComponent(userGuid)}/temporary-access`;
  return featureKey ? `${base}/${encodeURIComponent(featureKey)}` : base;
}

export async function fetchStoreUserTemporaryAccess(
  userGuid: string,
  storeCode: string,
  signal?: AbortSignal,
): Promise<StoreUserTemporaryAccess> {
  const response = await apiClient.get(accessPath(userGuid), { params: { storeCode }, signal });
  return normalizeStoreUserTemporaryAccess(response.data);
}

/** 授予或改期限；expiresOn 为 null 表示仅今天（由服务端按门店日期决定，不用手机日期）。 */
export async function grantStoreUserTemporaryAccess(input: {
  userGuid: string;
  storeCode: string;
  featureKey: TemporaryAccessFeatureKey;
  expiresOn: string | null;
}): Promise<StoreUserTemporaryAccess> {
  const response = await apiClient.put(accessPath(input.userGuid, input.featureKey), {
    storeCode: input.storeCode,
    ...(input.expiresOn ? { expiresOn: input.expiresOn } : {}),
  });
  return normalizeStoreUserTemporaryAccess(response.data);
}

export async function revokeStoreUserTemporaryAccess(input: {
  userGuid: string;
  storeCode: string;
  featureKey: TemporaryAccessFeatureKey;
}): Promise<StoreUserTemporaryAccess> {
  const response = await apiClient.delete(accessPath(input.userGuid, input.featureKey), {
    params: { storeCode: input.storeCode },
  });
  return normalizeStoreUserTemporaryAccess(response.data);
}
