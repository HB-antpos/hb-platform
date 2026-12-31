// 同一个人、同一天、同一家店的打卡合成一张卡。每条打卡消息都带着当天的全部内容，所以只看最新一条就够了。
// 迟到早退由主后台判断，卡片上不写字，只用颜色区分；这里只管两件随时间变的事：排班结束了还没回来算早退，过了当天 24:00 还没下班卡算未打卡。
import type { ChatTranslate } from "./display";
import type { ChatMessage } from "./types";

export type PunchCellTone = "onTime" | "late" | "veryLate" | "neutral" | "missing" | "meal" | "working" | "none";

/** 卡片下面的一格。 */
export interface PunchCell {
  tone: PunchCellTone;
  /** 上班 / 下班；「上班中」「用餐中」自己就是一句话，没有。 */
  label: string | null;
  value: string;
  isTime: boolean;
  /** 跟在后面的字：从几点开始用餐。 */
  note: string | null;
}

export interface PunchDayText {
  userGuid: string;
  name: string;
  /** 一个班一段，最少一段。 */
  shifts: { roster: string; clockIn: PunchCell; clockOut: PunchCell }[];
  /** 中途离开、用餐的起止时间。 */
  extras: string[];
  /** 到这个时刻卡片会自己变，要重新画一次；不会再变时为空。 */
  changesAt: number | null;
}

interface Segment { in: string | null; inTone: PunchCellTone; out: string | null; outTone: PunchCellTone | "early" }
interface Shift { rosterStart: string | null; rosterEnd: string | null; segments: Segment[] }
interface PunchDay {
  key: string;
  /** 门店当地这一天 0 点。 */
  startsAt: number;
  shifts: Shift[];
  meals: { start: string; end: string | null }[];
}

/** 以后新加的颜色先按灰色显示，时间照样看得到。 */
const TONES: Record<string, PunchCellTone | "early"> = {
  on_time: "onTime", late: "late", very_late: "veryLate", neutral: "neutral", early: "early",
};
const DAY_MS = 24 * 60 * 60_000;

const recordOf = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const listOf = (value: unknown) => (Array.isArray(value) ? value.map(recordOf) : []);
const clockOf = (value: unknown) => (typeof value === "string" && /^\d\d:\d\d$/.test(value) ? value : null);

function readPunchDay(message: ChatMessage): PunchDay | null {
  const day = recordOf(message.payload?.day);
  const startsAt = Date.parse(`${String(day.workDate)}T00:00:00Z`) - Number(day.utcOffsetMinutes) * 60_000;
  const shifts = listOf(day.shifts).map((shift) => ({
    rosterStart: clockOf(shift.rosterStart),
    rosterEnd: clockOf(shift.rosterEnd),
    segments: listOf(shift.segments).map((segment) => {
      const inTone = TONES[String(segment.inTone)] ?? "neutral";
      return {
        in: clockOf(segment.in),
        inTone: inTone === "early" ? ("neutral" as const) : inTone,
        out: clockOf(segment.out),
        outTone: TONES[String(segment.outTone)] ?? ("neutral" as const),
      };
    }),
  }));
  if (typeof day.key !== "string" || !day.key || !Number.isFinite(startsAt) || !Array.isArray(day.shifts)) return null;
  const meals = listOf(day.meals).flatMap((meal) => {
    const start = clockOf(meal.start);
    return start ? [{ start, end: clockOf(meal.end) }] : [];
  });
  return { key: day.key, startsAt, shifts, meals };
}

/** 同一张卡的编号；以前的消息没有当天内容，返回 null，照旧一条一张。 */
export function punchDayKey(message: ChatMessage): string | null {
  return message.kind === "punch" ? readPunchDay(message)?.key ?? null : null;
}

/** 改了排班，这张卡没有班可写了：「未打卡」报早了，或者那个班取消了。聊天页不显示它，也不露出同一天更早的那几条。 */
export const isWithdrawnPunch = (message: ChatMessage): boolean =>
  message.kind === "punch" && readPunchDay(message)?.shifts.length === 0;

/** partial：后面还有没加载的消息（从置顶跳到以前的一段），后来下没下班不知道，不下结论。 */
export function describePunchDay(t: ChatTranslate, message: ChatMessage, now: number, partial: boolean): PunchDayText | null {
  const day = readPunchDay(message);
  if (!day?.shifts.length) return null;
  const at = (clock: string) => day.startsAt + (Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))) * 60_000;
  const changes: number[] = [];
  /** 过了这个时刻没有；还没过就记下来，到点重画。 */
  const passed = (time: number) => {
    if (now >= time) return true;
    changes.push(time);
    return false;
  };
  const [inLabel, outLabel] = [t("punch.in"), t("punch.out")];
  const cell = (tone: PunchCellTone, label: string | null, value: string, isTime = false, note: string | null = null): PunchCell =>
    ({ tone, label, value, isTime, note });
  const missed = (label: string) => cell("missing", label, t("punch.missed"));
  const unknown = cell("none", outLabel, "–");
  const openMeal = day.meals.find((meal) => !meal.end);
  const lastWorked = day.shifts.reduce((last, shift, index) => (shift.segments.length > 0 ? index : last), -1);

  const clockInOf = (shift: Shift) => {
    const first = shift.segments[0];
    if (!first?.in) return missed(inLabel);
    return cell(first.inTone, inLabel, first.in, true);
  };

  const clockOutOf = (shift: Shift, index: number) => {
    const last = shift.segments[shift.segments.length - 1];
    if (!last) return unknown;
    if (last.out) {
      if (last.outTone !== "early") return cell(last.outTone, outLabel, last.out, true);
      // 排班还没结束，可能一会儿就回来：先用灰色，结束了还没回来才变橘色。
      const { rosterStart, rosterEnd } = shift;
      const endsAt = rosterEnd ? at(rosterEnd) + (rosterStart && rosterEnd <= rosterStart ? DAY_MS : 0) : null;
      const isEarly = !partial && endsAt !== null && passed(endsAt);
      return cell(isEarly ? "late" : "neutral", outLabel, last.out, true);
    }
    // 后面又打了别的班的卡，这个班的下班卡肯定是漏了。
    if (index < lastWorked) return missed(outLabel);
    if (partial) return unknown;
    if (passed(day.startsAt + DAY_MS)) return missed(outLabel);
    return openMeal
      ? cell("meal", null, t("punch.eating"), false, t("punch.since", { time: openMeal.start }))
      : cell("working", null, t("punch.working"));
  };

  const shifts = day.shifts.map((shift, index) => ({
    roster: shift.rosterStart && shift.rosterEnd ? t("punch.roster", { start: shift.rosterStart, end: shift.rosterEnd }) : t("punch.noRoster"),
    clockIn: clockInOf(shift),
    clockOut: clockOutOf(shift, index),
  }));
  const range = (key: string, start: string, end: string) => t(key, { range: `${start}–${end}` });
  const away = day.shifts.flatMap(({ segments }) =>
    segments.flatMap((segment, index) => {
      const left = segments[index - 1]?.out;
      return left && segment.in ? [range("punch.away", left, segment.in)] : [];
    }),
  );
  const person = message.payload?.person as { userGuid?: string; displayName?: string } | null | undefined;
  return {
    userGuid: person?.userGuid ?? "",
    name: person?.displayName || t("unknownPerson"),
    shifts,
    extras: [...away, ...day.meals.flatMap((meal) => (meal.end ? [range("punch.meal", meal.start, meal.end)] : []))],
    changesAt: changes.length > 0 ? Math.min(...changes) : null,
  };
}
