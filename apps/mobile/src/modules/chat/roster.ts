// 门店群顶上排班那一行。服务端给本周和下周已发布的班，这里算三件事：
// 那一行写什么、点开以后每天谁上班、和我上次看过的比哪几天变了。
// 日期「yyyy-MM-dd」、时间「HH:mm」都是门店当地的，不按手机时区换算；「今天」也用服务端给的。
import type { ChatTranslate } from "./display";
import { isSameUser } from "./messages";
import type { ChatPerson } from "./types";

export interface RosterShift {
  userGuid: string;
  displayName: string;
  date: string;
  start: string;
  end: string;
}

export interface RosterWeek {
  /** 这一周的周一。 */
  weekStart: string;
  published: boolean;
  /** 内容每变一次加一。 */
  version: number;
  changedAt: string | null;
  /** 最后改的人；定时对账发现的变化没有。 */
  changedBy: ChatPerson | null;
  shifts: RosterShift[];
}

export interface RosterView {
  /** 门店当地的今天。没有可显示的排班时为空。 */
  today: string | null;
  weeks: RosterWeek[];
}

type Raw = Record<string, unknown>;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK_PATTERN = /^\d{2}:\d{2}$/;
const asRaw = (value: unknown): Raw | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null);
const asDate = (value: unknown): string | null => (typeof value === "string" && DATE_PATTERN.test(value) ? value : null);
const asClock = (value: unknown): string | null => (typeof value === "string" && CLOCK_PATTERN.test(value) ? value : null);

/** 格式不对的班、周整条丢掉：宁可少显示，也不显示看不懂的。 */
export function normalizeRoster(value: unknown): RosterView {
  const raw = asRaw(value);
  const today = asDate(raw?.today);
  const weeks = (Array.isArray(raw?.weeks) ? raw.weeks : []).flatMap((item): RosterWeek[] => {
    const week = asRaw(item);
    const weekStart = asDate(week?.weekStart);
    if (!week || !weekStart || typeof week.version !== "number") return [];
    const changedBy = asRaw(week.changedBy);
    const shifts = (Array.isArray(week.shifts) ? week.shifts : []).flatMap((entry): RosterShift[] => {
      const shift = asRaw(entry);
      const [date, start, end] = [asDate(shift?.date), asClock(shift?.start), asClock(shift?.end)];
      return shift && typeof shift.userGuid === "string" && shift.userGuid && date && start && end
        ? [{ userGuid: shift.userGuid, displayName: typeof shift.displayName === "string" ? shift.displayName : "", date, start, end }]
        : [];
    });
    return [{
      weekStart,
      published: week.published === true,
      version: week.version,
      changedAt: typeof week.changedAt === "string" ? week.changedAt : null,
      changedBy: typeof changedBy?.userGuid === "string" && changedBy.userGuid
        ? { userGuid: changedBy.userGuid, displayName: typeof changedBy.displayName === "string" ? changedBy.displayName : "" }
        : null,
      shifts,
    }];
  });
  return today && weeks.length > 0 ? { today, weeks } : { today: null, weeks: [] };
}

// ---- 日期。只做「yyyy-MM-dd」的加减，用 UTC 算，和手机时区无关。

const toUtc = (date: string) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));

export function addDays(date: string, days: number): string {
  return new Date(toUtc(date) + days * 86_400_000).toISOString().slice(0, 10);
}

/** 0 = 周日，和文案 time.weekdays 的键一样。 */
export const weekdayOf = (date: string) => new Date(toUtc(date)).getUTCDay();

export const weekStartOf = (date: string) => addDays(date, -((weekdayOf(date) + 6) % 7));

/** 日期里的月和日，给文案用。 */
export const monthDayOf = (date: string) => ({ month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)) });

/** 「12/14–12/20」，英文是「14/12–20/12」。灰字提示和弹层副标题共用。 */
export const describeRosterRange = (t: ChatTranslate, weekStart: string) =>
  `${t("roster.shortDate", monthDayOf(weekStart))}–${t("roster.shortDate", monthDayOf(addDays(weekStart, 6)))}`;

export const weekDatesOf = (weekStart: string) => Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));

// ---- 和上次看过的比。

/**
 * 本机记的「上次看过的样子」。不存排班本身，只存每个班的短摘要：够比出哪几天变了，但读不出谁几点上班。
 * 我自己的班前面带 *，这样我的班被删掉时也认得出是改到了我。
 */
export interface SeenWeek {
  version: number;
  published: boolean;
  days: Record<string, string[]>;
}
export type SeenRoster = Record<string, SeenWeek>;

/** FNV-1a 32 位。只用来比「是不是同一个班」，碰巧撞上也只是少提示一次。 */
function digest(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

const shiftMark = (shift: RosterShift, myGuid: string) =>
  `${isSameUser(shift.userGuid, myGuid) ? "*" : ""}${digest(`${shift.userGuid.toLowerCase()}|${shift.start}|${shift.end}`)}`;

function marksByDay(week: RosterWeek, myGuid: string): Record<string, string[]> {
  const days: Record<string, string[]> = {};
  for (const shift of week.shifts) (days[shift.date] ??= []).push(shiftMark(shift, myGuid));
  for (const marks of Object.values(days)) marks.sort();
  return days;
}

/** 把现在看到的记成「看过了」。只留服务端还在给的那几周，过去的自然丢掉。 */
export function seenOf(view: RosterView, myGuid: string): SeenRoster {
  return Object.fromEntries(
    view.weeks.map((week) => [week.weekStart, { version: week.version, published: week.published, days: marksByDay(week, myGuid) }]),
  );
}

export interface RosterChange {
  weekStart: string;
  /** published：这一周是新发布的（我没见过它发布的样子）；updated：发布以后又改了。 */
  kind: "published" | "updated";
  /** 变了的日期，从早到晚。新发布的一周为空：整周都是新的，不逐天标。 */
  days: string[];
  /** 改到了我的班。 */
  mine: boolean;
  /** 改过的班，键见 shiftKeyOf。弹层里带「已改」。 */
  shiftKeys: ReadonlySet<string>;
}

export const shiftKeyOf = (shift: RosterShift) => `${shift.userGuid}|${shift.date}|${shift.start}|${shift.end}`;

/** 和上次看过的比，哪几周有我没看过的变化。只是同事改了名字不算。 */
export function unseenChanges(view: RosterView, seen: SeenRoster, myGuid: string): RosterChange[] {
  return view.weeks.flatMap((week): RosterChange[] => {
    const before = seen[week.weekStart];
    if (before?.version === week.version) return [];
    if (!before?.published) {
      return week.published ? [{ weekStart: week.weekStart, kind: "published", days: [], mine: false, shiftKeys: new Set() }] : [];
    }

    const now = marksByDay(week, myGuid);
    const days = [...new Set([...Object.keys(before.days), ...Object.keys(now)])]
      .filter((date) => (before.days[date] ?? []).join() !== (now[date] ?? []).join())
      .sort();
    if (days.length === 0) return [];
    const changedMarks = (date: string, from: Record<string, string[]>, to: Record<string, string[]>) =>
      (from[date] ?? []).filter((mark) => !(to[date] ?? []).includes(mark));
    return [{
      weekStart: week.weekStart,
      kind: "updated",
      days,
      // 我的班没了，或者多了、改了，都算。
      mine: days.some((date) => [...changedMarks(date, before.days, now), ...changedMarks(date, now, before.days)].some((mark) => mark.startsWith("*"))),
      shiftKeys: new Set(
        week.shifts
          .filter((shift) => days.includes(shift.date) && !(before.days[shift.date] ?? []).includes(shiftMark(shift, myGuid)))
          .map(shiftKeyOf),
      ),
    }];
  });
}

// ---- 顶上那一行写什么。

export interface RosterLine {
  text: string;
  /** update：有我没看过的变化，蓝色加粗；normal：平时；muted：还没发布，灰色。 */
  tone: "update" | "normal" | "muted";
  /** 橘色标记「含你的班」。 */
  mine: boolean;
}

const range = (shift: RosterShift) => `${shift.start}–${shift.end}`;
const byStart = (left: RosterShift, right: RosterShift) =>
  left.start.localeCompare(right.start) || left.end.localeCompare(right.end) || left.displayName.localeCompare(right.displayName);

/** 这一天谁上班，按上班时间排。 */
export const shiftsOn = (week: RosterWeek | undefined, date: string) =>
  (week?.shifts ?? []).filter((shift) => shift.date === date).sort(byStart);

/** 这一天我的班，「09:00–17:30」；一天两个班用顿号连起来。没班是空。 */
export const myRangeOn = (week: RosterWeek | undefined, date: string, myGuid: string, separator: string) =>
  shiftsOn(week, date).filter((shift) => isSameUser(shift.userGuid, myGuid)).map(range).join(separator);

/** 没有可显示的排班（不是门店群、这家店没同步、太久没对上账）返回 null：不显示这一行。 */
export function describeRosterLine(t: ChatTranslate, view: RosterView, changes: readonly RosterChange[], myGuid: string): RosterLine | null {
  const { today } = view;
  if (!today || view.weeks.length === 0) return null;
  const thisWeekStart = weekStartOf(today);
  const thisWeek = view.weeks.find((week) => week.weekStart === thisWeekStart);
  const nextWeek = view.weeks.find((week) => week.weekStart === addDays(thisWeekStart, 7));

  const change = changes.find((item) => item.weekStart === thisWeekStart) ?? changes[0];
  if (change) {
    const isNext = change.weekStart !== thisWeekStart;
    if (change.kind === "published") {
      return { text: isNext ? t("roster.line.nextPublished") : t("roster.line.thisPublished"), tone: "update", mine: false };
    }
    const days = change.days.map((date) => t(`time.weekdays.${weekdayOf(date)}`)).join(t("listSeparator"));
    return { text: isNext ? t("roster.line.nextUpdated", { days }) : t("roster.line.updated", { days }), tone: "update", mine: change.mine };
  }

  if (thisWeek?.published) {
    const count = new Set(shiftsOn(thisWeek, today).map((shift) => shift.userGuid.toLowerCase())).size;
    const headline = t("roster.line.today", { count });
    // 两周里都没有我的班：多半是总部的人，或者临时进群的，不写「我今天休息」。
    const rostered = view.weeks.some((week) => week.shifts.some((shift) => isSameUser(shift.userGuid, myGuid)));
    if (!rostered) return { text: headline, tone: "normal", mine: false };
    const mine = myRangeOn(thisWeek, today, myGuid, t("listSeparator"));
    return { text: `${headline} · ${mine ? t("roster.line.myShift", { range: mine }) : t("roster.line.myDayOff")}`, tone: "normal", mine: false };
  }
  if (nextWeek?.published) return { text: t("roster.line.nextPublished"), tone: "normal", mine: false };
  return { text: t("roster.line.unpublished"), tone: "muted", mine: false };
}

// ---- 点开以后的弹层。

export interface RosterDay {
  date: string;
  /** 0 = 周日。 */
  weekday: number;
  isToday: boolean;
  /** 这一天我的班；没班是空数组。 */
  mine: RosterShift[];
  /** 有我没看过的变化：右上角红点。 */
  changed: boolean;
}

export interface RosterSheetWeek {
  weekStart: string;
  /** 没有这一周的数据，或者还没发布：弹层里写「还没发布」。 */
  published: boolean;
  week: RosterWeek | undefined;
  days: RosterDay[];
}

/** 弹层里的「本周」「下周」。下周没数据也给一项，里面写「还没发布」。 */
export function sheetWeeksOf(view: RosterView, changes: readonly RosterChange[], myGuid: string): RosterSheetWeek[] {
  if (!view.today) return [];
  const { today } = view;
  const thisWeekStart = weekStartOf(today);
  return [thisWeekStart, addDays(thisWeekStart, 7)].map((weekStart) => {
    const week = view.weeks.find((item) => item.weekStart === weekStart);
    const changedDays = changes.find((item) => item.weekStart === weekStart)?.days ?? [];
    return {
      weekStart,
      published: week?.published === true,
      week,
      days: weekDatesOf(weekStart).map((date) => ({
        date,
        weekday: weekdayOf(date),
        isToday: date === today,
        mine: shiftsOn(week, date).filter((shift) => isSameUser(shift.userGuid, myGuid)),
        changed: changedDays.includes(date),
      })),
    };
  });
}

/** 从卡片点进排班弹层时，指定先看哪一周（和哪一天）。 */
export interface RosterTarget {
  weekStart: string;
  date?: string;
}

/**
 * 点开时先看哪一周哪一天：有没看过的变化就看变化（先本周），否则看今天。
 * target：从卡片点进来的。没指定哪天时，有今天看今天，否则看那一周第一个有变化的天，再不然是周一。
 */
export function initialSelectionOf(
  view: RosterView,
  changes: readonly RosterChange[],
  target?: RosterTarget,
): { weekStart: string; date: string } | null {
  if (!view.today) return null;
  const thisWeekStart = weekStartOf(view.today);
  if (target && (target.weekStart === thisWeekStart || target.weekStart === addDays(thisWeekStart, 7))) {
    const { weekStart } = target;
    const changed = changes.find((item) => item.weekStart === weekStart)?.days[0];
    return { weekStart, date: target.date ?? (weekStart === thisWeekStart ? view.today : changed ?? weekStart) };
  }
  const change = changes.find((item) => item.weekStart === thisWeekStart) ?? changes[0];
  if (!change) return { weekStart: thisWeekStart, date: view.today };
  const firstDay = change.days[0] ?? (change.weekStart === thisWeekStart ? view.today : change.weekStart);
  return { weekStart: change.weekStart, date: firstDay };
}
