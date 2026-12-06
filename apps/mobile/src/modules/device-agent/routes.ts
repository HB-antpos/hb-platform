// 设备管家子页面的路径与参数。纯字符串拼装，不依赖 expo-router（推送与通知收件箱的去向也从这里取，可在 Node 下测试）。
export const DEVICE_AGENT_ROUTES = {
  home: "/device-agent",
  detail: "/device-agent/detail",
} as const;

/** 详情的页签（显示顺序）。默认打开「查找设备」；搜索参数 tab 可直接打开某一页（如推送带来的 tab=battery）。 */
export const DEVICE_AGENT_DETAIL_TABS = ["find", "status", "battery", "lock", "commands"] as const;
export type DeviceAgentDetailTab = (typeof DEVICE_AGENT_DETAIL_TABS)[number];
export const DEVICE_AGENT_DEFAULT_DETAIL_TAB: DeviceAgentDetailTab = "find";

/** 搜索参数 tab → 页签；认不出的回到默认页签。 */
export function parseDeviceAgentDetailTab(value: string | null | undefined): DeviceAgentDetailTab {
  return value && (DEVICE_AGENT_DETAIL_TABS as readonly string[]).includes(value)
    ? (value as DeviceAgentDetailTab)
    : DEVICE_AGENT_DEFAULT_DETAIL_TAB;
}

export function buildDeviceAgentDetailHref(deviceId: string, tab?: DeviceAgentDetailTab): string {
  const base = `${DEVICE_AGENT_ROUTES.detail}?deviceId=${encodeURIComponent(deviceId)}`;
  return tab ? `${base}&tab=${encodeURIComponent(tab)}` : base;
}

/** 列表页「只看电池异常」的搜索参数值（与 logic.ts 的 DeviceAgentListFilter 里的 battery 同名）。 */
export const DEVICE_AGENT_BATTERY_LIST_FILTER = "battery";

export function buildDeviceAgentListHref(filter?: typeof DEVICE_AGENT_BATTERY_LIST_FILTER): string {
  return filter ? `${DEVICE_AGENT_ROUTES.home}?filter=${encodeURIComponent(filter)}` : DEVICE_AGENT_ROUTES.home;
}

/** expo-router 的搜索参数可能是 string | string[] | undefined，统一取第一个非空值。 */
export function firstParam(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === "string" ? candidate : "";
}

// ───────────── 推送 / 通知收件箱的去向 ─────────────

/** 后端通知类型：实时类电池告警（新开或升到「告警」级）、悉尼 8 点的电池每日汇总。 */
export const DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT = "device-agent.battery-alert";
export const DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY = "device-agent.battery-daily";

// 设备编号是 32 位小写十六进制（GUID 的 N 格式）；推送 / 通知 data 里的值不符合就当没有，不拼进路由。
const DEVICE_ID_PATTERN = /^[0-9a-f]{32}$/;

export function readDeviceAgentNotificationDeviceId(data: unknown): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const deviceId = (data as Record<string, unknown>).deviceId;
  return typeof deviceId === "string" && DEVICE_ID_PATTERN.test(deviceId) ? deviceId : null;
}

/**
 * 设备管家类通知点开后去哪（推送与收件箱共用，保证点推送和点收件箱同一条落点一致）：
 * - 电池告警：带合法 deviceId → 这台平板详情的「电池」页签；没有 → 设备管家列表；
 * - 电池每日汇总 → 设备管家列表，并打开「电池异常」筛选；
 * - 其它类型返回 null（不是设备管家的通知）。
 * 这里看不到权限：推送那边交给目标页自己显示「没有权限」，收件箱那边由调用方先判断能不能看设备管家。
 */
export function resolveDeviceAgentNotificationHref(type: string, data: unknown): string | null {
  if (type === DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT) {
    const deviceId = readDeviceAgentNotificationDeviceId(data);
    return deviceId ? buildDeviceAgentDetailHref(deviceId, "battery") : buildDeviceAgentListHref();
  }
  if (type === DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY) return buildDeviceAgentListHref(DEVICE_AGENT_BATTERY_LIST_FILTER);
  return null;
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
