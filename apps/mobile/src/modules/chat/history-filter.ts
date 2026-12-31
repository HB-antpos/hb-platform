// 查找聊天记录的条件：日期、说话人、只看图片，可以同时用。筛选由服务端做，这里只把选的条件变成请求参数。
import { formatWheelDate, getWheelToday, parseWheelDate, type WheelDateRange } from "@/components/ui/date-wheel/wheel-date";
import type { ChatTranslate } from "./display";
import type { ChatMessage, ChatPerson, MessageKind, MessagePage } from "./types";

export interface HistoryFilter {
  range: WheelDateRange | null;
  sender: ChatPerson | null;
  imagesOnly: boolean;
}

export interface HistoryQuery {
  kinds: readonly MessageKind[];
  senderGuid?: string;
  /** 从这一刻起（含）。 */
  from?: string;
  /** 到这一刻为止（不含）。 */
  to?: string;
}

export const NO_FILTER: HistoryFilter = { range: null, sender: null, imagesOnly: false };
export const HISTORY_PAGE_SIZE = 30;

/** 人说的话。群通知和打卡卡片一天几十条，会把要找的淹没，不列出来。 */
const SPOKEN_KINDS: readonly MessageKind[] = ["text", "image", "voice", "file", "product", "order"];

/** 手机时区里这一天的 0 点，和聊天页上显示的日期一致。跨夏令时的那天不是 24 小时，所以按日历加天数。 */
function startOfDay(date: string, plusDays = 0): string | undefined {
  const parts = parseWheelDate(date);
  return parts ? new Date(parts.year, parts.month - 1, parts.day + plusDays).toISOString() : undefined;
}

export function toHistoryQuery({ range, sender, imagesOnly }: HistoryFilter): HistoryQuery {
  return {
    kinds: imagesOnly ? ["image"] : SPOKEN_KINDS,
    ...(sender ? { senderGuid: sender.userGuid } : {}),
    ...(range ? { from: startOfDay(range.startDate), to: startOfDay(range.endDate, 1) } : {}),
  };
}

/** 文字只保留 12 个月，再早的没有可查的。 */
export const earliestHistoryDate = (now: Date) => getWheelToday(new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()));

/** 「12-20 至 12-26」；同一天只写一个，不是今年的带上年份。 */
export function describeHistoryRange(t: ChatTranslate, { startDate, endDate }: WheelDateRange, now: Date): string {
  const short = (date: string) => {
    const parts = parseWheelDate(date);
    return parts?.year === now.getFullYear() ? formatWheelDate(parts).slice(5) : date;
  };
  return startDate === endDate ? short(startDate) : t("history.range", { start: short(startDate), end: short(endDate) });
}

/** 每页里是从旧到新，页和页之间是从新到旧；列表要从新到旧。 */
export const flattenHistory = (pages: readonly MessagePage[] | undefined): ChatMessage[] =>
  pages?.flatMap((page) => [...page.items].reverse()) ?? [];

/** 往前翻：从这一页最早的一条接着找。 */
export const nextHistoryCursor = (page: MessagePage): number | null => (page.hasMore ? page.items[0]?.seq ?? null : null);
