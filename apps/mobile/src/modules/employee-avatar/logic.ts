// 头像提醒、状态和等待天数的纯逻辑，不依赖 React Native。
import type { AvatarIssue, MyAvatar } from "./types";

/** 连续这么多次没过自动检查，就可以直接交给店长看，免得有人一直拍不过。 */
export const FAILS_BEFORE_MANUAL_REVIEW = 3;

/** 手机本地的日期 YYYY-MM-DD，「明天再提醒」按这个比较。 */
export function localDay(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export type AvatarReminder = { kind: "due"; dueAt: string | null } | { kind: "overdue"; dueAt: string } | { kind: "rejected" };

/**
 * 「我的」页要不要提醒。已有通过的头像、或已经交了在等审核的不提醒。
 * 期限内点过「明天再提醒」当天不再出现；过期后一直在。没过期的「被退回」同样可以收起。
 */
export function resolveReminder(mine: MyAvatar | undefined, snoozedDay: string | null, now: Date): AvatarReminder | null {
  if (!mine?.enabled || mine.hasCurrent || mine.status === "Pending") return null;
  if (mine.dueAt && Date.parse(mine.dueAt) <= now.getTime()) return { kind: "overdue", dueAt: mine.dueAt };
  if (snoozedDay === localDay(now)) return null;
  return mine.status === "Rejected" ? { kind: "rejected" } : { kind: "due", dueAt: mine.dueAt };
}

/** 个人信息页名字下面的小标签；已通过、没有要办的事时不显示。 */
export function resolveStatusTag(mine: MyAvatar): "missing" | "pending" | "rejected" | null {
  if (mine.status === "Pending") return "pending";
  if (mine.status === "Rejected") return "rejected";
  return mine.hasCurrent ? null : "missing";
}

/** 等了几天：按手机本地的日历日算，今天交的是 0。 */
export function waitingDays(submittedAt: string | null, now: Date): number {
  if (!submittedAt) return 0;
  const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return Math.max(0, Math.round((startOfDay(now) - startOfDay(new Date(submittedAt))) / 86_400_000));
}

/** 居中裁成 3:4。预览框就是 3:4，裁掉的是画面外多拍到的边。 */
export function cropToPortrait(width: number, height: number) {
  const cropWidth = Math.min(width, Math.round((height * 3) / 4));
  const cropHeight = Math.min(height, Math.round((width * 4) / 3));
  return {
    originX: Math.floor((width - cropWidth) / 2),
    originY: Math.floor((height - cropHeight) / 2),
    width: cropWidth,
    height: cropHeight,
  };
}

/** 不合格时逐条列出哪些过了、哪些没过。脸都没找到时其他几条无从判断，不列。 */
export const CHECK_POINTS = {
  onePerson: ["MultipleFaces"],
  halfBody: ["TooFar", "TooClose", "OffCentre"],
  frontal: ["NotFrontal"],
  light: ["TooDark", "TooBright"],
  sharp: ["Blurry"],
} as const satisfies Record<string, readonly AvatarIssue[]>;

export type CheckPoint = keyof typeof CHECK_POINTS;

export function describeCheckPoints(issues: readonly AvatarIssue[]): { point: CheckPoint; ok: boolean }[] {
  if (issues.includes("NoFace")) return [];
  return (Object.keys(CHECK_POINTS) as CheckPoint[]).map((point) => ({
    point,
    ok: !CHECK_POINTS[point].some((issue) => issues.includes(issue)),
  }));
}
