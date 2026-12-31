// 一次打卡一张的旧卡片，还有群聊列表第二行。内容由主后台定好，这里照着显示，人人看到的一样。
// 同一个人一天合成一张的新卡片在 punch-day.ts；以前的消息没有当天内容，仍用这里的。
// 时间是门店当地的「HH:mm」，不按手机时区换算。
import type { ChatTranslate } from "./display";
import { isWithdrawnPunch } from "./punch-day";
import type { ChatMessage } from "./types";

/** 右边那一块的颜色。前四种配打卡时间，后两种配文字标签。 */
export type PunchTone = "onTime" | "late" | "veryLate" | "neutral" | "missing" | "meal";

export interface PunchCardText {
  userGuid: string;
  name: string;
  /** 上班 / 下班，跟在名字后面；未打卡和用餐没有。 */
  action: string | null;
  /** 第二行：排班时间，或用餐时间；没排班时为空。 */
  detail: string | null;
  /** 右边那一块：打卡时间，或「未打卡」「用餐中」「用餐结束」。 */
  value: string;
  isTime: boolean;
  tone: PunchTone;
}

const TONES: Record<string, PunchTone> = { on_time: "onTime", late: "late", very_late: "veryLate", neutral: "neutral" };

/** 没有颜色、没有时间的，是以后新加的或坏掉的数据，返回 null。 */
export function describePunchCard(t: ChatTranslate, message: ChatMessage): PunchCardText | null {
  const field = (name: string) => {
    const value = message.payload?.[name];
    return typeof value === "string" ? value : "";
  };
  const person = message.payload?.person as { userGuid?: string; displayName?: string } | null | undefined;
  const who = { userGuid: person?.userGuid ?? "", name: person?.displayName || t("unknownPerson") };
  const [time, endTime, start, end] = ["time", "endTime", "rosterStart", "rosterEnd"].map(field);
  const roster = start && end ? t("punch.roster", { start, end }) : null;
  switch (field("event")) {
    case "clock_in":
    case "clock_out": {
      const tone = TONES[field("tone")];
      const action = field("event") === "clock_in" ? t("punch.clockIn") : t("punch.clockOut");
      return tone && time ? { ...who, action, detail: roster, value: time, isTime: true, tone } : null;
    }
    case "not_clocked_in":
      return { ...who, action: null, detail: roster, value: t("punch.notClockedIn"), isTime: false, tone: "missing" };
    case "meal_started":
      return { ...who, action: null, detail: t("punch.mealFrom", { time }), value: t("punch.onMeal"), isTime: false, tone: "meal" };
    case "meal_ended":
      return { ...who, action: null, detail: `${time}–${endTime}`, value: t("punch.mealEnded"), isTime: false, tone: "neutral" };
    default:
      return null;
  }
}

/** 群聊列表第二行：「[打卡] Liam 下班 17:52」。英文放在句子中间，动作改小写。 */
export function describePunchLine(t: ChatTranslate, message: ChatMessage): string {
  // 改排班后撤下的「未打卡」：群里已经不显示，列表上也不能还说谁没打卡。
  const card = isWithdrawnPunch(message) ? null : describePunchCard(t, message);
  const label = t("kinds.punch");
  if (!card) return label;
  const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
  return [label, card.name, ...(card.action ? [lowerFirst(card.action), card.value] : [lowerFirst(card.value)])].join(" ");
}
