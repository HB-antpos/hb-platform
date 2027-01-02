// 盘点各页的文字。叫法和网页端一致；t 是盘点自己的文案（storeStocktake），tr 是库存各页共用的（storeInventory）。
import { dateLabel, joinParts, momentLabel, timeLabel, type Tr } from "../labels";
import { EMPTY_CELL, formatQuantity, isSameDay } from "../logic";
import type { OtherAreaCount } from "../types";
import type { CountSlot, DraftLine, PendingEntry } from "./draft";
import type { CountStatus, CountSummary, StockArea, Unclaimed } from "./types";

/** 最近几天盘过的带上星期几，比日期好认。 */
const WEEKDAY_WITHIN_DAYS = 7;

/** 哪个区域的单；没有区域的是单品盘点。 */
export function countName({ areaName, areaGuid }: { areaName?: string; areaGuid?: string }, t: Tr, tr: Tr): string {
  return areaName || (areaGuid ? t("result.unknownArea") : tr("movements.singleCount"));
}

/** 按字面日期算星期几，不做时区换算。 */
function weekdayOf(value: string): number {
  return new Date(`${value.slice(0, 10)}T00:00:00Z`).getUTCDay();
}

/** 12-28 周一盘过 · 226 个商品 / 还没盘过。 */
export function lastCountedLabel(area: StockArea, today: string, t: Tr, tr: Tr): string {
  const { lastCountedAt, lastLineCount, daysSinceCounted = 0 } = area;
  if (!lastCountedAt) return t("areas.neverYet");
  const date = dateLabel(lastCountedAt, today, tr);
  const when = isSameDay(lastCountedAt, today)
    ? t("areas.countedOn", { date: momentLabel(lastCountedAt, today, tr) })
    : daysSinceCounted < WEEKDAY_WITHIN_DAYS
      ? t("areas.countedWeekday", { date, weekday: tr(`common:dateWheel.weekdays.${weekdayOf(lastCountedAt)}`) })
      : t("areas.countedOn", { date });
  return joinParts(when, lastLineCount !== undefined && t("products", { count: lastLineCount }));
}

export function countStatusLabel(status: CountStatus, t: Tr): string {
  switch (status) {
    case "in-progress":
      return t("records.status.inProgress");
    case "submitted":
      return t("records.status.submitted");
    case "voided":
      return t("records.status.voided");
    default:
      // 以后新加的状态，旧版 App 不认识。
      return status;
  }
}

/** 谁、什么时候开始、提交、作废的，各一行。 */
export function countHistory(count: CountSummary, today: string, t: Tr, tr: Tr): string[] {
  const at = (value: string) => momentLabel(value, today, tr);
  const lines = [t("record.started", { time: at(count.startedAt), name: count.counterName })];
  if (count.submittedAt) lines.push(t("record.submitted", { time: at(count.submittedAt), name: count.submittedByName ?? "" }));
  if (count.voidedAt) {
    const values = { time: at(count.voidedAt), name: count.voidedByName ?? "", reason: count.voidReason };
    lines.push(count.voidReason ? t("record.voidedFor", values) : t("record.voided", values));
  }
  return lines;
}

// ---- 商品 ----

type Named = Partial<Pick<CountSlot, "productName" | "itemNumber" | "childItemNumber">>;

/** 名称；没有名称的写货号。套装的子项没有自己的名称，货号在下面一行。 */
export function slotName({ productName, itemNumber, childItemNumber }: Named): string {
  return productName || itemNumber || childItemNumber || EMPTY_CELL;
}

/** 名称下面那一行：货号，套装再写是哪个子项。 */
export function slotCode({ productName, itemNumber, childItemNumber }: Named, tr: Tr): string | null {
  return joinParts(
    productName && itemNumber,
    childItemNumber && tr("product.childItemNumber", { itemNumber: childItemNumber }),
  ) || null;
}

/** 手机时间写成和接口一样的字面值，后面的显示就能共用。 */
function stampOf(milliseconds: number): string {
  const date = new Date(milliseconds);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 几点盘的；今天的只写几点。 */
export function countedTime({ pendingAt, countedAt }: Pick<DraftLine, "pendingAt" | "countedAt">, today: string, tr: Tr): string {
  const value = pendingAt === undefined ? countedAt : stampOf(pendingAt);
  return value ? timeLabel(value, today, tr) : "";
}

/** 别的区域上次盘到、这次照样算进去的：过道 6：11-26 盘到 5，之后卖了 2。 */
export function otherAreaNotes(areas: readonly OtherAreaCount[], today: string, t: Tr, tr: Tr): string[] {
  return areas.flatMap(({ areaName, countedAt, countedQuantity, soldQuantity, movedQuantity }) => {
    const values = {
      area: areaName || t("result.unknownArea"),
      date: dateLabel(countedAt, today, tr),
      counted: formatQuantity(countedQuantity),
      sold: formatQuantity(soldQuantity),
    };
    return [
      soldQuantity === 0 ? t("result.otherArea", values) : t("result.otherAreaSold", values),
      // 盘过之后又进出过的没法知道放在哪个区域，只能提醒人。
      ...(movedQuantity === 0 ? [] : [t("result.otherAreaMoved", { quantity: formatQuantity(movedQuantity) })]),
    ];
  });
}

/** 服务器没收下的录入是怎么回事。单子已经关了的（closed）另外列，不走这里。 */
export function problemLabel({ problem }: PendingEntry, t: Tr): string {
  switch (problem?.status) {
    case "choose-child":
      return t("problem.chooseChild");
    case "choose-product":
      return t("problem.chooseProduct");
    case "not-found":
      return t("problem.notFound");
    case "not-tracked":
      return t("problem.notTracked");
    default:
      return problem?.message || t("problem.invalid");
  }
}

/** 3 件 · 没有照片。照片没存上的也在这里看得出来。 */
export function unclaimedDetail({ quantity, photoUrl }: Unclaimed, t: Tr): string {
  return joinParts(quantity !== undefined && t("pieces", { quantity: formatQuantity(quantity) }), !photoUrl && t("unknown.noPhoto"));
}

export function unclaimedLabel({ status, claimedProductName, claimedItemNumber }: Unclaimed, t: Tr): string {
  switch (status) {
    case "pending":
      return t("unknown.pending");
    case "claimed":
      return t("unknown.claimed", { product: claimedProductName || claimedItemNumber || "" });
    case "dismissed":
      return t("unknown.dismissed");
    default:
      return status;
  }
}
