// 设备管家子页面的路径与参数。纯字符串拼装，不依赖 expo-router。
export const DEVICE_AGENT_ROUTES = {
  home: "/device-agent",
  detail: "/device-agent/detail",
} as const;

export function buildDeviceAgentDetailHref(deviceId: string): string {
  return `${DEVICE_AGENT_ROUTES.detail}?deviceId=${encodeURIComponent(deviceId)}`;
}

/** expo-router 的搜索参数可能是 string | string[] | undefined，统一取第一个非空值。 */
export function firstParam(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === "string" ? candidate : "";
}

// react-query 键：设备管家的数据都挂在 ["device-agent"] 下。位置历史、远程照片按设备与天数分开缓存；应答码、照片字节不进缓存。
export const deviceAgentKeys = {
  all: ["device-agent"] as const,
  devices: () => ["device-agent", "devices"] as const,
  policyVersion: () => ["device-agent", "policy-version"] as const,
  locations: (deviceId: string, days: number) => ["device-agent", "locations", deviceId, days] as const,
  // 远程照片只缓存元数据（不含图片字节，图片只放在组件状态里）；拍照前检查不留缓存，每次打开弹层重新查。
  photos: (deviceId: string, days: number) => ["device-agent", "photos", deviceId, days] as const,
  photoPrecheck: (deviceId: string) => ["device-agent", "photo-precheck", deviceId] as const,
};
