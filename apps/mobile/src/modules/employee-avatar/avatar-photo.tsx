// 各处头像共用：盖在字母上面的照片。没有照片、没对我开放、图片打不开时什么都不画，露出下面的字母。
import { useEffect, useSyncExternalStore } from "react";
import { Image, StyleSheet } from "react-native";
import { useAuthStore } from "@/store/auth-store";
import { employeeAvatarApi } from "./api";
import { createThumbnailStore } from "./thumbnails";

export const avatarThumbnails = createThumbnailStore({
  fetch: (userGuids) => employeeAvatarApi.getThumbnails(userGuids),
  now: Date.now,
  defer: (run, delayMs) => void setTimeout(run, delayMs),
});

export function useAvatarUrl(userGuid: string | null | undefined): string | null {
  // 没登录、iOS 审核模式下不取，只显示字母。
  const viewer = useAuthStore((state) => (state.isAuthenticated && state.sessionKind !== "iosReview" ? (state.user?.userGUID ?? "") : ""));
  const url = useSyncExternalStore(avatarThumbnails.subscribe, () => (viewer && userGuid ? avatarThumbnails.get(viewer, userGuid) : null));
  useEffect(() => {
    if (viewer && userGuid) avatarThumbnails.want(viewer, userGuid);
  }, [viewer, userGuid]);
  return url;
}

/** 放在有固定宽高的头像容器里，铺满并带同样的圆角。 */
export function AvatarPhoto({ userGuid, radius }: { userGuid: string | null | undefined; radius: number }) {
  const url = useAvatarUrl(userGuid);
  if (!url || !userGuid) return null;
  return (
    <Image
      source={{ uri: url }}
      style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
      accessible={false}
      onError={() => avatarThumbnails.drop(userGuid, url)}
    />
  );
}
