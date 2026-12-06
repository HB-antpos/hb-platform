// 设备管家子页面的路径与参数。纯字符串拼装，不依赖 expo-router（通知收件箱的跳转判定也引用这里，须能在 Node 下测试）。
export const DEVICE_AGENT_ROUTES = {
  home: "/device-agent",
  detail: "/device-agent/detail",
} as const;

/** 平板详情的四个页签，顺序即页面顺序；不带 tab 参数时停在第一个「查找设备」（远程照片也在这一页）。 */
export const DEVICE_AGENT_DETAIL_TABS = ["find", "status", "lock", "commands"] as const;
export type DeviceAgentDetailTab = (typeof DEVICE_AGENT_DETAIL_TABS)[number];
export const DEFAULT_DEVICE_AGENT_DETAIL_TAB: DeviceAgentDetailTab = "find";

/** 详情页地址。tab 可选：不传就不带参数，详情页按默认页签打开（与原来一致）。 */
export function buildDeviceAgentDetailHref(deviceId: string, tab?: DeviceAgentDetailTab): string {
  const base = `${DEVICE_AGENT_ROUTES.detail}?deviceId=${encodeURIComponent(deviceId)}`;
  return tab ? `${base}&tab=${encodeURIComponent(tab)}` : base;
}

/** 详情页的 tab 参数只认白名单里的页签，缺失或不认识的一律退回默认页签。 */
export function parseDeviceAgentDetailTab(value: string): DeviceAgentDetailTab {
  return (DEVICE_AGENT_DETAIL_TABS as readonly string[]).includes(value) ? (value as DeviceAgentDetailTab) : DEFAULT_DEVICE_AGENT_DETAIL_TAB;
}

// 设备编号与主后台 DeviceAgentCredentials 同一口径：Guid "N" 格式，32 位小写十六进制。
const DEVICE_ID_PATTERN = /^[0-9a-f]{32}$/;

/**
 * 从外部来源（如站内通知的 data）拿到的设备编号先校验再用：去首尾空白、转小写（主后台查询前也是这样规范化），
 * 不是 32 位十六进制的一律返回 null，调用方据此不跳转。
 */
export function normalizeDeviceAgentDeviceId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return DEVICE_ID_PATTERN.test(normalized) ? normalized : null;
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
