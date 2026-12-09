// 设备管家子页面的路径与参数。纯字符串拼装，不依赖 expo-router（推送与通知收件箱的跳转判定也引用这里，须能在 Node 下测试）。
export const DEVICE_AGENT_ROUTES = {
  home: "/device-agent",
  detail: "/device-agent/detail",
  policy: "/device-agent/policy",
  // 开通新平板：生成开通码给平板扫（要 Manage）。
  enroll: "/device-agent/enroll",
} as const;

/** 策略的分类页地址（分类名见 policy-model.ts 的 DEVICE_AGENT_POLICY_CATEGORIES，页面只认那 7 个）。 */
export function buildDeviceAgentPolicyCategoryHref(category: string): string {
  return `${DEVICE_AGENT_ROUTES.policy}/${encodeURIComponent(category)}`;
}

/**
 * 平板详情的五个页签，顺序即页面顺序；不带 tab 参数时停在第一个「查找设备」（远程照片也在这一页）。
 * 收件箱点「电池告警」带 tab=battery。
 */
export const DEVICE_AGENT_DETAIL_TABS = ["find", "status", "battery", "lock", "commands"] as const;
export type DeviceAgentDetailTab = (typeof DEVICE_AGENT_DETAIL_TABS)[number];
export const DEFAULT_DEVICE_AGENT_DETAIL_TAB: DeviceAgentDetailTab = "find";

/** 详情页地址。tab 可选：不传就不带参数，详情页按默认页签打开（与原来一致）。 */
export function buildDeviceAgentDetailHref(deviceId: string, tab?: DeviceAgentDetailTab): string {
  const base = `${DEVICE_AGENT_ROUTES.detail}?deviceId=${encodeURIComponent(deviceId)}`;
  return tab ? `${base}&tab=${encodeURIComponent(tab)}` : base;
}

/** 详情页的 tab 参数只认白名单里的页签，缺失或不认识的一律退回默认页签。 */
export function parseDeviceAgentDetailTab(value: string | null | undefined): DeviceAgentDetailTab {
  return value && (DEVICE_AGENT_DETAIL_TABS as readonly string[]).includes(value)
    ? (value as DeviceAgentDetailTab)
    : DEFAULT_DEVICE_AGENT_DETAIL_TAB;
}

/** 列表页「只看电池异常」的搜索参数值（与 logic.ts 的 DeviceAgentListFilter 里的 battery 同名）。 */
export const DEVICE_AGENT_BATTERY_LIST_FILTER = "battery";
export type DeviceAgentListHrefFilter = typeof DEVICE_AGENT_BATTERY_LIST_FILTER;

/** 列表页地址。filter 可选：battery 打开「电池异常」筛选；不传就是普通列表。 */
export function buildDeviceAgentListHref(filter?: DeviceAgentListHrefFilter): string {
  return filter ? `${DEVICE_AGENT_ROUTES.home}?filter=${encodeURIComponent(filter)}` : DEVICE_AGENT_ROUTES.home;
}

/** 员工 App「设备管理」页，带上关键字（收银端 ID）：那一页会清掉其他筛选、只按它搜。 */
export function buildDeviceManagementHref(keyword: string): string {
  return `/device-management?keyword=${encodeURIComponent(keyword)}`;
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

// ───────────── 电池通知类型 ─────────────

/**
 * 后端 AppNotificationTypes：实时类电池告警（新开或升到「告警」级，站内通知 data 带 deviceId）、悉尼 8 点的电池每日汇总。
 * 两者虽以 device-agent. 开头（后端推送敏感前缀），但在后端推送豁免表（ExpoPushOptions.DefaultNonSensitiveTypes）里：
 * 系统推送锁屏显示原文，电池告警的推送 data 带 deviceId，点开直达该平板的「电池」页签。
 * 去向判定见 notifications/logic.ts 的 resolveNotificationTarget（收件箱）与 push/push-routing.ts（推送）。
 */
export const DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT = "device-agent.battery-alert";
export const DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY = "device-agent.battery-daily";

// ───────────── 丢失模式通知类型 ─────────────

/**
 * 后端 AppNotificationTypes：平板已锁（只发标记人）、丢失平板重新联网、自动拍的照片已传回。
 * 三种都是推送敏感类型：系统推送只有通用文案、不带 data，点开落到收件箱；收件箱里点这一条，
 * 按站内通知 data 的 deviceId 直达该平板的「查找设备」页签（丢失案件、照片都在那一页）。
 */
export const DEVICE_AGENT_NOTIFICATION_TYPE_LOST_LOCKED = "device-agent.lost-locked";
export const DEVICE_AGENT_NOTIFICATION_TYPE_LOST_RECONNECTED = "device-agent.lost-reconnected";
export const DEVICE_AGENT_NOTIFICATION_TYPE_LOST_PHOTO_UPLOADED = "device-agent.lost-photo-uploaded";
export const DEVICE_AGENT_LOST_NOTIFICATION_TYPES: readonly string[] = [
  DEVICE_AGENT_NOTIFICATION_TYPE_LOST_LOCKED,
  DEVICE_AGENT_NOTIFICATION_TYPE_LOST_RECONNECTED,
  DEVICE_AGENT_NOTIFICATION_TYPE_LOST_PHOTO_UPLOADED,
];

// react-query 键：设备管家的数据都挂在 ["device-agent"] 下。位置历史、远程照片按设备与天数分开缓存；
// 应答码、照片字节、丢失平板的解锁 PIN 不进缓存（所以没有 PIN 的键）。
export const deviceAgentKeys = {
  all: ["device-agent"] as const,
  devices: () => ["device-agent", "devices"] as const,
  policyVersion: () => ["device-agent", "policy-version"] as const,
  // 整份策略（列表页的策略入口与策略编辑页共用）；门店名称只用来显示和选门店。
  policy: () => ["device-agent", "policy"] as const,
  stores: () => ["device-agent", "stores"] as const,
  locations: (deviceId: string, days: number) => ["device-agent", "locations", deviceId, days] as const,
  // 远程照片只缓存元数据（不含图片字节，图片只放在组件状态里）；拍照前检查不留缓存，每次打开弹层重新查。
  photos: (deviceId: string, days: number) => ["device-agent", "photos", deviceId, days] as const,
  photoPrecheck: (deviceId: string) => ["device-agent", "photo-precheck", deviceId] as const,
  // 丢失模式：案件详情与轨迹都挂在「lost + 设备编号」下，刷新、操作后按这个前缀一起失效。
  lostCase: (deviceId: string, caseId: number) => ["device-agent", "lost", deviceId, "case", caseId] as const,
  lostTrack: (deviceId: string, caseId: number) => ["device-agent", "lost", deviceId, "track", caseId] as const,
  lostPrecheck: (deviceId: string) => ["device-agent", "lost-precheck", deviceId] as const,
};
