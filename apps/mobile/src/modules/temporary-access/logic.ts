import { PERMISSIONS } from "@/shared/utils/access";
import {
  TEMPORARY_ACCESS_FEATURE_KEYS,
  type StoreUserTemporaryAccess,
  type StoreUserTemporaryAccessFeature,
  type TemporaryAccessFeatureKey,
  type TemporaryAccessItem,
  type TemporaryAccessStatus,
} from "./types";

/** 每个功能对应的正式权限码：有正式权限的人不受临时权限影响。 */
export const TEMPORARY_ACCESS_PERMISSIONS: Record<TemporaryAccessFeatureKey, string> = {
  "product-query": PERMISSIONS.StoreProducts.View,
  "product-insights": PERMISSIONS.StoreProducts.View,
  "seasonal-product-insights": PERMISSIONS.SeasonalProductInsights.View,
  "price-updates": PERMISSIONS.StoreProducts.PriceUpdates,
  packing: PERMISSIONS.StorePacking.Use,
};

/** 功能名沿用工作台的叫法，避免同一个功能两个名字。 */
export const TEMPORARY_ACCESS_LABEL_KEYS: Record<TemporaryAccessFeatureKey, string> = {
  "product-query": "workbench:routes.productQuery",
  "product-insights": "workbench:routes.productInsights",
  "seasonal-product-insights": "workbench:routes.seasonalProductInsights",
  "price-updates": "workbench:routes.priceUpdates",
  packing: "workbench:routes.packing",
};

/**
 * 店员打卡上班就能用的页面：不用店长逐个授权，账号数据里没有对应的授权记录，此刻能不能用只看菜单里有没有。
 * 不能并进 TEMPORARY_ACCESS_FEATURE_KEYS，那份是店长能授予的功能。
 */
const ON_SHIFT_ROUTES: Readonly<Record<string, { permissions: readonly string[]; labelKey: string }>> = {
  "store-inventory": {
    // 有其中一个就是正式能用：管库存设置的账号只有 Manage，后端也把它当 View 用。
    permissions: [PERMISSIONS.Inventory.View, PERMISSIONS.Inventory.Manage],
    labelKey: "workbench:routes.storeInventory",
  },
  "store-reorder": {
    // 订货推荐有自己的权限码（店长、订货账号）；管库存设置的账号只有 Manage，后端也放行。
    permissions: [PERMISSIONS.Inventory.Reorder, PERMISSIONS.Inventory.Manage],
    labelKey: "workbench:routes.storeReorder",
  },
};

export function isOnShiftRoute(routeName: string): boolean {
  return routeName in ON_SHIFT_ROUTES;
}

/** 临时页面的名字；两份清单里都没有的返回 null。 */
export function temporaryRouteLabelKey(routeName: string): string | null {
  return ON_SHIFT_ROUTES[routeName]?.labelKey
    ?? TEMPORARY_ACCESS_LABEL_KEYS[routeName as TemporaryAccessFeatureKey]
    ?? null;
}

type HasPermission = (permission: string) => boolean;

/**
 * 这个账号会不会用到临时权限，决定要不要自动刷新。
 * 管理员、店长等全部功能都有正式权限的人返回 false，他们的 App 不多发任何请求。
 */
export function mayUseTemporaryAccess(input: {
  isAuthenticated: boolean;
  isReviewSession: boolean;
  hasPermission: HasPermission;
  items: readonly TemporaryAccessItem[];
}): boolean {
  if (!input.isAuthenticated || input.isReviewSession) return false;
  return (
    input.items.length > 0
    || TEMPORARY_ACCESS_FEATURE_KEYS.some((key) => !input.hasPermission(TEMPORARY_ACCESS_PERMISSIONS[key]))
    || Object.values(ON_SHIFT_ROUTES).some(({ permissions }) => !permissions.some(input.hasPermission))
  );
}

/** 某个功能此刻在哪几家店可用。服务端也只放行这些店，页面据此收窄可选分店。 */
export function activeTemporaryStoreCodes(
  items: readonly TemporaryAccessItem[],
  featureKey: TemporaryAccessFeatureKey,
): string[] {
  return items
    .filter((item) => item.featureKey === featureKey && item.status === "active")
    .map((item) => item.storeCode);
}

/** 此刻在这家店能不能用某个功能：有正式权限，或临时授权在这家店正在生效。 */
export function canUseFeatureAtStore(input: {
  hasPermission: HasPermission;
  items: readonly TemporaryAccessItem[];
  featureKey: TemporaryAccessFeatureKey;
  storeCode: string | null | undefined;
}): boolean {
  return (
    input.hasPermission(TEMPORARY_ACCESS_PERMISSIONS[input.featureKey])
    || (Boolean(input.storeCode)
      && activeTemporaryStoreCodes(input.items, input.featureKey).includes(input.storeCode as string))
  );
}

/**
 * 靠临时权限进入页面时的分店范围：只能选授权且正在生效的店。当前全局选中的店不在范围内时，
 * 直接用第一家授权店，不去改全局选择，免得影响其它页面。正式权限进入时原样返回。
 */
export function resolveTemporaryStoreScope<T extends { storeCode: string }>(input: {
  /** 页面在菜单里标着「临时」。 */
  temporary: boolean;
  stores: T[];
  selectedStore: T | null;
  items: readonly TemporaryAccessItem[];
  featureKey: TemporaryAccessFeatureKey;
}): { stores: T[]; selectedStore: T | null } {
  if (!input.temporary) {
    return { stores: input.stores, selectedStore: input.selectedStore };
  }
  const allowed = new Set(activeTemporaryStoreCodes(input.items, input.featureKey));
  const stores = input.stores.filter((store) => allowed.has(store.storeCode));
  const selectedStore =
    stores.find((store) => store.storeCode === input.selectedStore?.storeCode) ?? stores[0] ?? null;
  return { stores, selectedStore };
}

/** 菜单里标了「临时」的页面。 */
export function temporaryRouteNames(
  menuItems: readonly { routeName: string; temporary?: boolean }[],
): string[] {
  return menuItems.filter((item) => item.temporary === true).map((item) => item.routeName);
}

/**
 * 刚失效的临时页面：上次还在菜单里标着「临时」，这次菜单里完全没有了。
 * 还在菜单里但不再标「临时」的，是转成了正式权限，不算失效。
 */
export function findLostTemporaryRoutes(
  previousTemporaryRoutes: readonly string[],
  currentMenuItems: readonly { routeName: string }[],
): string[] {
  const current = new Set(currentMenuItems.map((item) => item.routeName));
  return previousTemporaryRoutes.filter((routeName) => !current.has(routeName));
}

/** 当前路径属于哪个页面；子页也算（例如 /packing/boxes/1 属于 packing）。 */
export function findRouteForPath(pathname: string, routeNames: readonly string[]): string | null {
  // usePathname 通常不带分组段，这里仍去掉 (shell) 之类的写法，深链和测试用的路径都能认。
  const root = pathname.split("/").find((segment) => segment && !/^\(.*\)$/.test(segment));
  return root ? routeNames.find((routeName) => routeName === root) ?? null : null;
}

/** 失效原因：服务端给了状态就照实说；没有记录说明到期或被店长收回；打卡就能用的页面只会是下班或闭店。 */
export type TemporaryAccessLostReason = "clockedOut" | "storeClosed" | "waitingClockIn" | "ended" | "offShift";

export function resolveLostReason(
  items: readonly TemporaryAccessItem[],
  routeName: string,
): TemporaryAccessLostReason {
  if (isOnShiftRoute(routeName)) return "offShift";
  const statuses = new Set(items.filter((item) => item.routeName === routeName).map((item) => item.status));
  if (statuses.has("clockedOut")) return "clockedOut";
  if (statuses.has("storeClosed")) return "storeClosed";
  // 过了零点又是新的一天：授权还在，但今天还没打卡。
  if (statuses.has("waitingClockIn")) return "waitingClockIn";
  return "ended";
}

/** 工作台说明卡的一行：同一家店、同一状态的功能合并显示。 */
export interface TemporaryAccessSummaryRow {
  key: string;
  storeCode: string;
  storeName: string;
  status: TemporaryAccessStatus;
  features: { featureKey: TemporaryAccessFeatureKey; expiresOn: string; expiresToday: boolean }[];
}

const STATUS_ORDER: Record<TemporaryAccessStatus, number> = {
  active: 0,
  waitingClockIn: 1,
  clockedOut: 2,
  storeClosed: 3,
};

export function summarizeTemporaryAccess(items: readonly TemporaryAccessItem[]): TemporaryAccessSummaryRow[] {
  const rows = new Map<string, TemporaryAccessSummaryRow>();
  for (const item of items) {
    const key = `${item.status}:${item.storeCode}`;
    const row = rows.get(key) ?? {
      key,
      storeCode: item.storeCode,
      storeName: item.storeName,
      status: item.status,
      features: [],
    };
    row.features.push({
      featureKey: item.featureKey,
      expiresOn: item.expiresOn,
      expiresToday: item.expiresToday,
    });
    rows.set(key, row);
  }
  return [...rows.values()]
    .map((row) => ({
      ...row,
      features: [...row.features].sort(
        (a, b) =>
          TEMPORARY_ACCESS_FEATURE_KEYS.indexOf(a.featureKey) - TEMPORARY_ACCESS_FEATURE_KEYS.indexOf(b.featureKey),
      ),
    }))
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.storeName.localeCompare(b.storeName));
}

/** yyyy-MM-dd 按当前语言显示成「12月10日」/「10 Dec」；跨年时带上年份。不经过时区换算。 */
export function formatExpiryDate(expiresOn: string, locale: string, storeToday?: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiresOn);
  if (!match) return expiresOn;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const currentYear = storeToday?.slice(0, 4) || String(new Date().getFullYear());
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(match[1] === currentYear ? {} : { year: "numeric" }),
  }).format(date);
}

/** 店长授权弹层里每一行的形态。 */
export type GrantRowMode =
  /** 没授权，可以打开。 */
  | "off"
  /** 已授权，可以关掉或改期限。 */
  | "on"
  /** 员工本来就有正式权限，不需要授。 */
  | "permanent"
  /** 操作人自己没有这个功能，不能授；已有授权仍可收回（见 "on"）。 */
  | "notOwned"
  /** 服务端总开关关着，不能新授。 */
  | "disabled";

export function resolveGrantRowMode(
  access: Pick<StoreUserTemporaryAccess, "enabled">,
  feature: StoreUserTemporaryAccessFeature,
): GrantRowMode {
  // 已有授权永远能关掉，不受总开关、正式权限、操作人权限影响。
  if (feature.grant) return "on";
  if (feature.hasPermanentAccess) return "permanent";
  if (!access.enabled) return "disabled";
  return feature.canGrant ? "off" : "notOwned";
}

/** 改期限等于重新授予，条件与新授相同；不满足时只能收回。 */
export function canChangeExpiry(
  access: Pick<StoreUserTemporaryAccess, "enabled">,
  feature: StoreUserTemporaryAccessFeature,
): boolean {
  return Boolean(feature.grant) && access.enabled && feature.canGrant && !feature.hasPermanentAccess;
}

/** 人员详情那一行的摘要：使用中几项 / 已授几项 / 没授。 */
export function summarizeGrants(access: StoreUserTemporaryAccess): { granted: number; active: number } {
  const grants = access.features.flatMap((feature) => (feature.grant ? [feature.grant] : []));
  return { granted: grants.length, active: grants.filter((grant) => grant.status === "active").length };
}

const ERROR_KEYS: Record<string, string> = {
  TEMPORARY_ACCESS_DISABLED: "disabled",
  TEMPORARY_ACCESS_FEATURE_INVALID: "featureInvalid",
  TEMPORARY_ACCESS_FEATURE_NOT_OWNED: "featureNotOwned",
  TEMPORARY_ACCESS_EXPIRY_INVALID: "expiryInvalid",
  STORE_NOT_FOUND: "storeNotFound",
  STORE_SCOPE_DENIED: "storeDenied",
  USER_SCOPE_DENIED: "userDenied",
};

/** 业务错误码对应的文案键（temporaryAccess:errors 下）；不认识的返回 null，由通用错误提示处理。 */
export function temporaryAccessErrorKey(error: unknown): string | null {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" ? ERROR_KEYS[code] ?? null : null;
}
