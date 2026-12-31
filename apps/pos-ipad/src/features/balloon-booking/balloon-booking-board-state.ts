import { currentBalloonBookingReminder } from "./balloon-booking-reminders";
import type { BalloonBookingRecord } from "./balloon-booking-types";

/**
 * 充气提醒弹窗的状态机（纯函数）。
 *
 * - 到点：不在收银就弹大卡片，在收银只出顶栏提示条，响一声。
 * - 收完这一单就弹；没人处理，每收完一单再弹一次。
 * - 点「先收银」只收起这台：收完下一单再弹，一直没收银就 30 秒后弹回。
 * - 任何一台处理后，这一条从所有收银机上消失。
 */

/** 点了「先收银」却一直没开始收银：这么久以后弹回来。 */
export const BALLOON_REMINDER_IDLE_REBOUND_MS = 30_000;

export type BalloonReminder = Readonly<{
  bookingGuid: string;
  pickupAtMs: number;
  /** 哪一次提醒（到点时刻）。同一个预定的下一次提醒算新的，会再响、再弹。 */
  reminderAtMs: number;
}>;

export type BalloonReminderBoard = Readonly<{
  form: "hidden" | "strip" | "card";
  /** 已到点、还没人处理的，按取货时间从早到晚。 */
  reminders: readonly BalloonReminder[];
  selectedGuid: string | null;
  /** 已经提醒过的「预定 + 第几次」。 */
  announced: ReadonlySet<string>;
  busy: boolean;
  /** 提示条状态下出现过收银：这一单收完就弹。 */
  reopenAfterSale: boolean;
  stripSinceMs: number;
}>;

export type BalloonReminderEvent =
  | Readonly<{
      type: "tick";
      nowMs: number;
      reminders: readonly BalloonReminder[];
      /** 正在收银，或正在本机登记 / 改预定。 */
      busy: boolean;
    }>
  | Readonly<{ type: "checkout-first"; nowMs: number }>
  | Readonly<{ type: "strip-pressed" }>
  | Readonly<{ type: "select"; bookingGuid: string }>
  | Readonly<{ type: "reset" }>;

export type BalloonReminderTransition = Readonly<{
  board: BalloonReminderBoard;
  chime: boolean;
}>;

export const EMPTY_BALLOON_REMINDER_BOARD: BalloonReminderBoard = Object.freeze({
  form: "hidden",
  reminders: Object.freeze([]),
  selectedGuid: null,
  announced: new Set<string>(),
  busy: false,
  reopenAfterSale: false,
  stripSinceMs: 0,
});

const keyOf = (reminder: BalloonReminder): string =>
  `${reminder.bookingGuid}:${reminder.reminderAtMs}`;

/** 本机存着的预定里，现在该提醒的。 */
export function dueBalloonReminders(
  records: readonly BalloonBookingRecord[],
  nowMs: number,
): readonly BalloonReminder[] {
  return records
    .flatMap(({ booking }) => {
      const reminderAtMs = currentBalloonBookingReminder(booking, nowMs);
      return reminderAtMs === null
        ? []
        : [{ bookingGuid: booking.bookingGuid, pickupAtMs: booking.pickupAtMs, reminderAtMs }];
    })
    .sort((left, right) => left.pickupAtMs - right.pickupAtMs);
}

export function reduceBalloonReminders(
  board: BalloonReminderBoard,
  event: BalloonReminderEvent,
): BalloonReminderTransition {
  switch (event.type) {
    case "reset":
      return { board: EMPTY_BALLOON_REMINDER_BOARD, chime: false };
    case "checkout-first":
      return {
        board: {
          ...board,
          form: board.form === "hidden" ? "hidden" : "strip",
          reopenAfterSale: false,
          stripSinceMs: event.nowMs,
        },
        chime: false,
      };
    case "strip-pressed":
      return {
        board: { ...board, form: board.form === "hidden" ? "hidden" : "card" },
        chime: false,
      };
    case "select":
      return {
        board: board.reminders.some(
          (reminder) => reminder.bookingGuid === event.bookingGuid,
        )
          ? { ...board, selectedGuid: event.bookingGuid }
          : board,
        chime: false,
      };
    case "tick":
      return tick(board, event);
  }
}

function tick(
  board: BalloonReminderBoard,
  { busy, nowMs, reminders }: Extract<BalloonReminderEvent, { type: "tick" }>,
): BalloonReminderTransition {
  if (reminders.length === 0) {
    return board.form === "hidden"
      ? { board, chime: false }
      : { board: EMPTY_BALLOON_REMINDER_BOARD, chime: false };
  }
  const fresh = reminders.find((reminder) => !board.announced.has(keyOf(reminder)));
  const next: BalloonReminderBoard = {
    ...board,
    announced: new Set(reminders.map(keyOf)),
    busy,
    reminders,
    selectedGuid: selectionFor(board, reminders, fresh),
  };

  if (board.form === "card") {
    // 弹窗开着时开始扫码：让出屏幕，这一单收完再弹。
    // 本来就在收银、店员自己点开的，不收。
    const startedSelling = busy && !board.busy;
    return {
      board: startedSelling
        ? { ...next, form: "strip", reopenAfterSale: true, stripSinceMs: nowMs }
        : next,
      chime: fresh !== undefined,
    };
  }
  if (busy) {
    return {
      board: {
        ...next,
        form: "strip",
        reopenAfterSale: true,
        stripSinceMs: board.form === "hidden" ? nowMs : board.stripSinceMs,
      },
      chime: fresh !== undefined,
    };
  }
  const opens =
    fresh !== undefined ||
    board.reopenAfterSale ||
    nowMs - board.stripSinceMs >= BALLOON_REMINDER_IDLE_REBOUND_MS;
  return {
    board: opens ? { ...next, form: "card", reopenAfterSale: false } : next,
    chime: opens,
  };
}

/** 弹窗开着时不换人；没开着时先给刚到点的那一个看。 */
function selectionFor(
  board: BalloonReminderBoard,
  reminders: readonly BalloonReminder[],
  fresh: BalloonReminder | undefined,
): string | null {
  const stillThere = reminders.some(
    (reminder) => reminder.bookingGuid === board.selectedGuid,
  );
  if (stillThere && (board.form === "card" || !fresh)) return board.selectedGuid;
  return (fresh ?? reminders[0])?.bookingGuid ?? null;
}
