// 排班的两张卡片上写什么：聊天页顶上置顶的那一张，和发布、更新时群里出的那一张。只算内容，怎么摆在 roster-card-views.tsx。
// 顶上那张永远只有一张，显示现在的排班；群里那张是一条系统消息，服务端在它的 card 里带了当时的内容。
import { describeRoomTime, rosterWeekOf, type ChatTranslate } from "./display";
import { isSameUser } from "./messages";
import {
  addDays,
  describeRosterRange,
  monthDayOf,
  shiftsOn,
  weekDatesOf,
  weekdayOf,
  weekStartOf,
  type RosterChange,
  type RosterShift,
  type RosterView,
  type RosterWeek,
} from "./roster";
import type { ChatMessage, ChatPerson } from "./types";

type Raw = Record<string, unknown>;
const asRaw = (value: unknown): Raw | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null);
const isRangeList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string" && item.length > 0);
const headcount = (shifts: readonly RosterShift[]) => new Set(shifts.map((shift) => shift.userGuid.toLowerCase())).size;
const publishedWeek = (view: RosterView | undefined, weekStart: string): RosterWeek | undefined =>
  view?.weeks.find((week) => week.weekStart === weekStart && week.published);
/** 这一周是本周、下周，还是别的（过去的，或者没有排班数据时分不出来）。 */
// 文案的键都写全，不在用的地方拼：文案检查（source-contract.test.ts）才数得出哪一条没用到。
/** 谁、什么时候发布或更新的。 */
const BY_KEYS = {
  published: { by: "roster.card.publishedBy", at: "roster.card.publishedAt" },
  updated: { by: "roster.sheet.updatedBy", at: "roster.sheet.updatedAt" },
} as const;
/** 群里那张卡片的标题。 */
const TITLE_KEYS = {
  published: { this: "roster.card.thisPublished", next: "roster.card.nextPublished", other: "roster.card.otherPublished" },
  updated: { this: "roster.card.thisUpdated", next: "roster.card.nextUpdated", other: "roster.card.otherUpdated" },
} as const;

const whichWeek = (view: RosterView | undefined, weekStart: string): "this" | "next" | "other" => {
  if (!view?.today) return "other";
  const thisWeekStart = weekStartOf(view.today);
  return weekStart === thisWeekStart ? "this" : weekStart === addDays(thisWeekStart, 7) ? "next" : "other";
};

/** 现在这份排班是哪一版。排班一变、换了周就不一样：记「收起」、记「切到哪一周」时带上它，内容变了这些选择就作废。 */
export const rosterStampOf = (view: RosterView) => view.weeks.map((week) => `${week.weekStart}:${week.version}`).join("|");

// ---- 顶上置顶的那一张。

export interface RosterPinCell {
  date: string;
  /** 0 = 周日。 */
  weekday: number;
  isToday: boolean;
  /** 有我没看过的变化：角上带红点。 */
  changed: boolean;
  /** 这一天我的班；没班是空数组。 */
  mine: RosterShift[];
  /** 这一天几个人上班。自己在这家店没有班的人，格子里写它。 */
  count: number;
}

export interface RosterPinCard {
  weekStart: string;
  which: "this" | "next";
  /** 本周和下周都发布了，才给「本周 | 下周」切换。 */
  switchable: boolean;
  /** published：新发布，还没看过；updated：有没看过的修改；null：都看过了。 */
  badge: "published" | "updated" | null;
  /** 改到了我的班。 */
  mine: boolean;
  /** 这两周里有我的班。没有的多半是总部的人、临时进群的：格子里不写「休」，写每天几人。 */
  rostered: boolean;
  cells: RosterPinCell[];
  /** 卡片最下面那一行：「今天 10 人上班 · Mia 今天 10:02 更新」。 */
  footer: string;
}

/**
 * 顶上那张卡片显示哪一周、写什么。主显示最新的：刚发布或刚改过、我还没看过的那一周排最前（两周都有就先本周），
 * 看过以后回到本周；本周没发布就显示下周。自己切过「本周 | 下周」的以切的为准（picked）。
 * 两周都没发布返回 null：不摆空卡片，聊天页仍然显示原来那一行灰字。
 */
export function describeRosterPin(
  t: ChatTranslate,
  view: RosterView,
  changes: readonly RosterChange[],
  myGuid: string,
  picked: string | null,
  now: Date,
): RosterPinCard | null {
  const { today } = view;
  if (!today) return null;
  const thisWeekStart = weekStartOf(today);
  const nextWeekStart = addDays(thisWeekStart, 7);
  const unseen = changes.find((item) => item.weekStart === thisWeekStart) ?? changes[0];
  const week = [picked, unseen?.weekStart, thisWeekStart, nextWeekStart]
    .map((weekStart) => (weekStart ? publishedWeek(view, weekStart) : undefined))
    .find((item) => item !== undefined);
  if (!week) return null;

  const which = week.weekStart === thisWeekStart ? "this" : "next";
  const change = changes.find((item) => item.weekStart === week.weekStart);
  const cells = weekDatesOf(week.weekStart).map((date): RosterPinCell => {
    const shifts = shiftsOn(week, date);
    return {
      date,
      weekday: weekdayOf(date),
      isToday: date === today,
      changed: change?.days.includes(date) === true,
      mine: shifts.filter((shift) => isSameUser(shift.userGuid, myGuid)),
      count: headcount(shifts),
    };
  });
  const time = week.changedAt ? describeRoomTime(t, week.changedAt, now) : "";
  const name = week.changedBy?.displayName ?? "";
  // 没看过的新发布写「发布」，其余一律写「更新」：服务端只记了最后一次是谁、什么时候改的。
  const byKeys = BY_KEYS[change?.kind === "published" ? "published" : "updated"];
  const by = !time ? "" : name ? t(byKeys.by, { name, time }) : t(byKeys.at, { time });
  const headline = which === "this"
    ? t("roster.line.today", { count: cells.find((cell) => cell.isToday)?.count ?? 0 })
    : t("roster.card.startsMonday");
  return {
    weekStart: week.weekStart,
    which,
    switchable: Boolean(publishedWeek(view, thisWeekStart) && publishedWeek(view, nextWeekStart)),
    badge: change?.kind ?? null,
    mine: change?.mine === true,
    rostered: view.weeks.some((item) => item.shifts.some((shift) => isSameUser(shift.userGuid, myGuid))),
    cells,
    footer: [headline, by].filter(Boolean).join(" · "),
  };
}

// ---- 群里的那一张。

/** 一个人某一天的班，改之前、改之后各是什么（「09:00–17:30」）；没有班是空数组。 */
export interface RosterCardChange {
  person: ChatPerson;
  date: string;
  before: string[];
  after: string[];
}

/** 排班提示那条系统消息里带的卡片内容。 */
export interface RosterCardContent {
  weekStart: string;
  kind: "published" | "updated";
  /** 这一周当时是不是发布着；把班全删了就不是。 */
  published: boolean;
  /** 周一到周日，每天几人上班。 */
  counts: number[];
  /** 谁的哪天变了，按日期、姓名排。「发布」的卡片不列。 */
  changes: RosterCardChange[];
  /** 一共变了几处，可能比 changes 多（服务端只带前 100 处）。 */
  changeCount: number;
}

/** 读出卡片内容。旧版群聊服务发的提示没有 card、格式不对的，都返回 null：照旧显示一行灰字。 */
export function rosterCardOf(message: ChatMessage): RosterCardContent | null {
  const weekStart = rosterWeekOf(message);
  const card = asRaw(message.payload?.card);
  if (!weekStart || !card) return null;
  const { counts, changes } = card;
  if (!Array.isArray(counts) || counts.length !== 7 || !counts.every((count) => typeof count === "number" && count >= 0)) return null;
  if (!Array.isArray(changes)) return null;
  const parsed = changes.flatMap((item): RosterCardChange[] => {
    const change = asRaw(item);
    const person = asRaw(change?.person);
    return change && typeof person?.userGuid === "string" && person.userGuid && typeof change.date === "string"
      && /^\d{4}-\d{2}-\d{2}$/.test(change.date) && isRangeList(change.before) && isRangeList(change.after)
      ? [{
        person: { userGuid: person.userGuid, displayName: typeof person.displayName === "string" ? person.displayName : "" },
        date: change.date,
        before: change.before,
        after: change.after,
      }]
      : [];
  });
  return {
    weekStart,
    kind: message.payload?.event === "roster_published" ? "published" : "updated",
    published: card.published === true,
    counts: counts as number[],
    changes: parsed,
    changeCount: Math.max(parsed.length, typeof card.changeCount === "number" ? card.changeCount : 0),
  };
}

/**
 * 这条提示要不要画成卡片。「发布」的卡片：这一周后来又被删光了就不画；
 * 「更新」的卡片：改动又改回去、一处都不剩了就不画。不画的仍然是一行灰字。
 */
export const showsRosterCard = (card: RosterCardContent | null): card is RosterCardContent =>
  card !== null && (card.kind === "published" ? card.published : card.changes.length > 0);

/** 更新卡片上最多列几处，其余写「还有 N 处」。 */
export const ROSTER_CARD_ROWS = 3;

export interface RosterCardRow {
  key: string;
  /** 「周六 1/9」。 */
  day: string;
  name: string;
  mine: boolean;
  /** 现在的班；班没了写「班取消了」。 */
  now: string;
  /** 原来的班，划掉显示；原来没有班是 null。 */
  was: string | null;
  /** 原来没有班：「新排的班」。 */
  note: string | null;
}

export interface RosterMessageCard {
  weekStart: string;
  kind: "published" | "updated";
  /** 「下周排班已发布」「本周排班有更新」。 */
  title: string;
  /** 「1/11–1/17 · Mia 今天 15:40 发布」。 */
  subtitle: string;
  /** 改动里有我的班：标题后面带橘色的「含你的班」。 */
  mine: boolean;
  /** 发布卡片：周一到周日每天几人上班。更新卡片是 null。 */
  counts: { weekday: number; count: number }[] | null;
  /** 发布卡片上「我的班」那一行：「5 天 · 周四、周六休」。自己在这家店没有班、或者这一周已经看不到了，是 null。 */
  myLine: string | null;
  /** 这一周现在挂在聊天页顶上：发布卡片左下角写「已置顶」。 */
  pinned: boolean;
  /** 更新卡片：改了谁、哪天、从几点到几点，我自己的排最前。 */
  rows: RosterCardRow[];
  /** 没列出来的还有几处。 */
  more: number;
  /** 顶上能看到这一周：给「查看排班」。过去的周看不到了，不给。 */
  canOpen: boolean;
}

/**
 * 群里那张卡片写什么。每天几人、我的班用现在的排班（和顶上那张一致）；这一周已经过去、取不到了，每天几人用卡片里当时存的。
 * 改了谁、从几点到几点是当时的事，只用卡片里存的。
 */
export function describeRosterMessageCard(
  t: ChatTranslate,
  message: ChatMessage,
  card: RosterCardContent,
  view: RosterView | undefined,
  myGuid: string,
  now: Date,
): RosterMessageCard {
  const which = whichWeek(view, card.weekStart);
  const live = publishedWeek(view, card.weekStart);
  const separator = t("listSeparator");
  const actor = asRaw(message.payload?.actor);
  const name = typeof actor?.displayName === "string" ? actor.displayName : "";
  const time = describeRoomTime(t, message.createdAt, now);
  const byKeys = BY_KEYS[card.kind];
  const dates = weekDatesOf(card.weekStart);

  let myLine: string | null = null;
  if (card.kind === "published" && live && view?.weeks.some((week) => week.shifts.some((shift) => isSameUser(shift.userGuid, myGuid)))) {
    const off = dates.filter((date) => !shiftsOn(live, date).some((shift) => isSameUser(shift.userGuid, myGuid)));
    const days = t("roster.card.myDays", { count: 7 - off.length });
    // 休息的天数不多才逐天写出来，多了一行放不下。
    myLine = off.length === 7
      ? t("roster.card.myNone")
      : off.length >= 1 && off.length <= 3
        ? `${days} · ${t("roster.card.myOff", { days: off.map((date) => t(`time.weekdays.${weekdayOf(date)}`)).join(separator) })}`
        : days;
  }

  const ordered = [
    ...card.changes.filter((change) => isSameUser(change.person.userGuid, myGuid)),
    ...card.changes.filter((change) => !isSameUser(change.person.userGuid, myGuid)),
  ];
  const rows = card.kind === "updated"
    ? ordered.slice(0, ROSTER_CARD_ROWS).map((change): RosterCardRow => {
      const mine = isSameUser(change.person.userGuid, myGuid);
      const personName = change.person.displayName || t("unknownPerson");
      return {
        key: `${change.person.userGuid}|${change.date}`,
        day: `${t(`time.weekdays.${weekdayOf(change.date)}`)} ${t("roster.shortDate", monthDayOf(change.date))}`,
        name: mine ? t("roster.sheet.me", { name: personName }) : personName,
        mine,
        now: change.after.length > 0 ? change.after.join(separator) : t("roster.card.removed"),
        was: change.before.length > 0 ? change.before.join(separator) : null,
        note: change.before.length === 0 ? t("roster.card.added") : null,
      };
    })
    : [];

  return {
    weekStart: card.weekStart,
    kind: card.kind,
    title: t(TITLE_KEYS[card.kind][which]),
    subtitle: `${describeRosterRange(t, card.weekStart)} · ${name ? t(byKeys.by, { name, time }) : t(byKeys.at, { time })}`,
    mine: card.changes.some((change) => isSameUser(change.person.userGuid, myGuid)),
    counts: card.kind === "published"
      ? dates.map((date, index) => ({ weekday: weekdayOf(date), count: live ? headcount(shiftsOn(live, date)) : card.counts[index] }))
      : null,
    myLine,
    pinned: card.kind === "published" && live !== undefined,
    rows,
    more: card.kind === "updated" ? card.changeCount - rows.length : 0,
    canOpen: which !== "other",
  };
}
