import type {
  StocktakeArea,
  StocktakeCountQuery,
  StocktakeCountSummary,
  StocktakeLine,
  StocktakeStatus,
  StocktakeUnclaimed,
  StocktakeUnclaimedStatus,
} from '../../../../types/storeStocktake'
import type { StocktakeOtherArea } from '../../../../types/storeInventory'
import { formatDay, formatQuantity, shiftDay } from '../logic'
import type { Tr } from '../stockText'
import type { StocktakeFilters } from './filters'

/** 超过几天没盘就该盘了，和接口统计 overdueAreaCount 用的天数一致。 */
export const OVERDUE_DAYS = 14

// ---- 区域 ----

export type AreaState =
  | { kind: 'inactive' }
  | { kind: 'counting'; lineCount: number }
  | { kind: 'never' }
  | { kind: 'overdue'; days: number }
  | { kind: 'this-month' }
  | { kind: 'earlier'; days: number }

/** 一个区域现在是什么状态。隔得太久的排在「本月已盘」前面：月底看，月初盘的那些也该再盘了。 */
export function areaStateOf({ isActive, openCount, lastCountedAt, daysSinceCounted = 0 }: StocktakeArea, today: string): AreaState {
  if (!isActive) return { kind: 'inactive' }
  if (openCount) return { kind: 'counting', lineCount: openCount.lineCount }
  if (!lastCountedAt) return { kind: 'never' }
  if (daysSinceCounted > OVERDUE_DAYS) return { kind: 'overdue', days: daysSinceCounted }
  return lastCountedAt.slice(0, 7) === today.slice(0, 7) ? { kind: 'this-month' } : { kind: 'earlier', days: daysSinceCounted }
}

/** 正在盘的、隔得太久的、从没盘过的区域各有哪些。停用的不算；第一次盘、还没提交的算在正在盘里。 */
export function areaNames(areas: readonly StocktakeArea[]) {
  const namesOf = (matches: (area: StocktakeArea) => boolean) =>
    areas.filter((area) => area.isActive && matches(area)).map((area) => area.name)
  return {
    counting: namesOf((area) => area.openCount !== undefined),
    overdue: namesOf((area) => (area.daysSinceCounted ?? 0) > OVERDUE_DAYS),
    never: namesOf((area) => !area.lastCountedAt && !area.openCount),
  }
}

/** 上移、下移之后在用区域的新顺序；已经到头的不动，返回 null。 */
export function movedOrder(areas: readonly StocktakeArea[], areaGuid: string, step: -1 | 1): string[] | null {
  const order = areas.filter((area) => area.isActive).map((area) => area.areaGuid)
  const from = order.indexOf(areaGuid)
  const to = from + step
  if (from < 0 || to < 0 || to >= order.length) return null
  order.splice(to, 0, ...order.splice(from, 1))
  return order
}

// ---- 盘点单 ----

/** 筛选换成接口参数；「近 N 天」含今天，按开始日期算。 */
export function toCountQuery(storeCode: string, { areaGuid, status, range }: StocktakeFilters, today: string): StocktakeCountQuery {
  return { storeCode, areaGuid, status, from: range === 0 ? undefined : shiftDay(today, 1 - range) }
}

export function countStatusLabel(status: StocktakeStatus, t: Tr): string {
  switch (status) {
    case 'in-progress':
      return t('status.inProgress')
    case 'submitted':
      return t('status.submitted')
    case 'voided':
      return t('status.voided')
  }
}

/** 没有区域的是单品盘点。 */
export function countAreaLabel({ areaName }: Pick<StocktakeCountSummary, 'areaName'>, tr: Tr): string {
  return areaName || tr('movements.singleCount')
}

/** 其它区域里还有的那几件是怎么来的：过道 6：11-26 盘到 5，之后卖了 2。 */
export function otherAreaText({ areaName, countedAt, countedQuantity, soldQuantity }: StocktakeOtherArea, today: string, t: Tr): string {
  const facts = {
    area: areaName || t('detail.unknownArea'),
    date: formatDay(countedAt, today),
    counted: formatQuantity(countedQuantity),
  }
  return soldQuantity === 0
    ? t('detail.otherArea', facts)
    : t('detail.otherAreaSold', { ...facts, sold: formatQuantity(soldQuantity) })
}

/** 那之后还有进出库、又不知道货放在哪，没算进来：提醒把那个区域也盘一下。 */
export function otherAreaWarning({ movedQuantity }: StocktakeOtherArea, t: Tr): string | null {
  return movedQuantity === 0 ? null : t('detail.otherAreaMoved', { quantity: formatQuantity(Math.abs(movedQuantity)) })
}

/** 明细里有没有带金额的：没权限看金额的人，接口一个都不给。 */
export function hasAmounts(lines: readonly StocktakeLine[]): boolean {
  return lines.some((line) => line.result?.differenceAmount !== undefined)
}

// ---- 待认领的码 ----

export const UNCLAIMED_STATUSES: readonly StocktakeUnclaimedStatus[] = ['pending', 'claimed', 'dismissed']

export function unclaimedStatusLabel(status: StocktakeUnclaimedStatus, t: Tr): string {
  switch (status) {
    case 'pending':
      return t('unclaimed.pending')
    case 'claimed':
      return t('unclaimed.claimed')
    case 'dismissed':
      return t('unclaimed.dismissed')
  }
}

/** 认领到了什么商品：货号加名称。 */
export function claimedProduct({ claimedItemNumber, claimedProductName }: StocktakeUnclaimed): string {
  return [claimedItemNumber, claimedProductName].filter(Boolean).join(' ')
}
