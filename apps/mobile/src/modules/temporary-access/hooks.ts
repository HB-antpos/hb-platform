import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchStoreUserTemporaryAccess,
  grantStoreUserTemporaryAccess,
  revokeStoreUserTemporaryAccess,
} from "./api";
import type { TemporaryAccessFeatureKey } from "./types";

export function storeUserTemporaryAccessQueryKey(userGuid: string, storeCode: string) {
  return ["storeUserTemporaryAccess", userGuid, storeCode] as const;
}

export function useStoreUserTemporaryAccess(userGuid: string, storeCode: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: storeUserTemporaryAccessQueryKey(userGuid, storeCode ?? ""),
    enabled: enabled && Boolean(userGuid && storeCode),
    queryFn: ({ signal }) => fetchStoreUserTemporaryAccess(userGuid, storeCode!, signal),
    retry: false,
  });
}

export type TemporaryAccessChange =
  | { type: "grant"; featureKey: TemporaryAccessFeatureKey; expiresOn: string | null }
  | { type: "revoke"; featureKey: TemporaryAccessFeatureKey };

export function useChangeStoreUserTemporaryAccess(userGuid: string, storeCode: string) {
  const queryClient = useQueryClient();
  const queryKey = storeUserTemporaryAccessQueryKey(userGuid, storeCode);
  return useMutation({
    mutationFn: (change: TemporaryAccessChange) =>
      change.type === "grant"
        ? grantStoreUserTemporaryAccess({ userGuid, storeCode, featureKey: change.featureKey, expiresOn: change.expiresOn })
        : revokeStoreUserTemporaryAccess({ userGuid, storeCode, featureKey: change.featureKey }),
    // 直接采用服务端返回的最新状态；失败时重新读一次，避免界面停在「以为没改」的旧状态。
    onSuccess: (next) => queryClient.setQueryData(queryKey, next),
    onError: () => queryClient.invalidateQueries({ queryKey }),
  });
}
