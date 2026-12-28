/**
 * 判断系统是否只给了「大致位置」。纯逻辑，不依赖 expo / react-native，可直接用 tsx 做单测。
 *
 * 安卓 12 起用户可以只给大致位置：expo 仍返回 status = granted，只在 android.accuracy 里标 coarse。
 * 此时坐标被模糊到公里级且很少刷新——打卡等不到本次扫码的新坐标，登录会把模糊坐标当审计位置存下来。
 */
export interface LocationPermissionLike {
  status?: string;
  android?: { accuracy?: string } | null;
}

export function isApproximateLocationOnly(permission: LocationPermissionLike | null | undefined) {
  return permission?.status === "granted" && permission.android?.accuracy === "coarse";
}
