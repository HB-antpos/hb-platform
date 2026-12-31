// 贺卡任务的页面路径与通知类型。不依赖 React Native，推送和收件箱都引用。
export const SEASONAL_CARDS_PATH = "/(shell)/seasonal-cards";
export const SEASONAL_CARD_COUNT_PATH = "/(shell)/seasonal-card-count";
export const SEASONAL_CARDS_ROUTE_NAME = "seasonal-cards";

/** 后端 AppNotificationTypes.SeasonalCardTask：新任务、催办和截止前自动提醒都是这一类。 */
export const NOTIFICATION_TYPE_SEASONAL_CARD_TASK = "seasonal-card.task";

type RouteParams = Record<string, string | string[] | undefined>;

function buildHref(path: string, params: Record<string, string | null | undefined>) {
  const query = Object.entries(params)
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  return query ? `${path}?${query}` : path;
}

function firstParam(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

/** 分店编码来自通知或路由参数，先校验再拼路径。 */
export function normalizeSeasonalCardStoreCode(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(value.trim()) ? value.trim() : null;
}

/** 贺卡页；带分店就直接停在那家店。 */
export const buildSeasonalCardsHref = (storeCode?: string | null) => buildHref(SEASONAL_CARDS_PATH, { storeCode });

export const parseSeasonalCardsParams = (params: RouteParams) => ({
  storeCode: normalizeSeasonalCardStoreCode(firstParam(params.storeCode)) ?? "",
});

export interface SeasonalCardCountTarget {
  taskGuid: string;
  storeCode: string;
  supplierCode: string;
}

export const buildSeasonalCardCountHref = (target: SeasonalCardCountTarget) =>
  buildHref(SEASONAL_CARD_COUNT_PATH, { ...target });

export const parseSeasonalCardCountParams = (params: RouteParams): SeasonalCardCountTarget => ({
  taskGuid: firstParam(params.taskGuid),
  storeCode: firstParam(params.storeCode),
  supplierCode: firstParam(params.supplierCode),
});

/**
 * 点推送和点收件箱去哪：贺卡页。一条通知只说一家店时 data 带 storeCode，直接停在那家店；
 * 管几家店的合并成一条、没有 storeCode，由页面挑第一家没填完的。其他类型返回 null。
 */
export function resolveSeasonalCardNotificationHref(type: string, data?: unknown): string | null {
  if (type !== NOTIFICATION_TYPE_SEASONAL_CARD_TASK) return null;
  return buildSeasonalCardsHref(
    normalizeSeasonalCardStoreCode((data as Record<string, unknown> | null | undefined)?.storeCode)
  );
}

/** 当前是否就在贺卡页或填数量的页面（用于不在这两页弹提醒）。 */
export function isSeasonalCardsPath(pathname: string | null | undefined): boolean {
  return /\/(seasonal-cards|seasonal-card-count)\/?$/.test(pathname ?? "");
}
