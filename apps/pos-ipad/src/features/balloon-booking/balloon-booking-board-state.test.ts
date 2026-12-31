import assert from "node:assert/strict";
import test from "node:test";

import {
  dueBalloonReminders,
  EMPTY_BALLOON_REMINDER_BOARD,
  reduceBalloonReminders,
  type BalloonReminder,
  type BalloonReminderEvent,
} from "./balloon-booking-board-state";
import type { BalloonBookingRecord } from "./balloon-booking-types";

const T0 = Date.parse("2027-01-02T04:30:00Z");
const a: BalloonReminder = { bookingGuid: "a", pickupAtMs: T0 + 3_600_000, reminderAtMs: T0 };
const b: BalloonReminder = { bookingGuid: "b", pickupAtMs: T0 + 1_800_000, reminderAtMs: T0 + 60_000 };

/** 连着走几步，记下每一步的形态、选中的和响没响。 */
function run(...events: readonly BalloonReminderEvent[]) {
  let board = EMPTY_BALLOON_REMINDER_BOARD;
  const steps: string[] = [];
  for (const event of events) {
    const next = reduceBalloonReminders(board, event);
    board = next.board;
    steps.push(
      `${board.form}${board.selectedGuid ? `:${board.selectedGuid}` : ""}${next.chime ? "!" : ""}`,
    );
  }
  return steps;
}
const tick = (
  seconds: number, busy: boolean, ...reminders: readonly BalloonReminder[]
): BalloonReminderEvent => ({ type: "tick", nowMs: T0 + seconds * 1000, busy, reminders });

test("没在收银：到点就弹，响一声；一直没人处理就一直留着，不反复响", () => {
  assert.deepEqual(
    run(tick(0, false), tick(1, false, a), tick(2, false, a), tick(600, false, a)),
    ["hidden", "card:a!", "card:a", "card:a"],
  );
});

test("正在收银：只出提示条；收完就弹，没人处理每收完一单再弹一次", () => {
  assert.deepEqual(
    run(
      tick(1, true, a), tick(4, true, a), tick(5, false, a),
      { type: "checkout-first", nowMs: T0 + 6000 }, tick(7, false, a),
      tick(8, true, a), tick(20, false, a),
    ),
    ["strip:a!", "strip:a", "card:a!", "strip:a", "strip:a", "strip:a", "card:a!"],
  );
});

test("弹窗开着时扫了商品：自动收成提示条，这一单收完再弹", () => {
  assert.deepEqual(
    run(tick(1, false, a), tick(2, true, a), tick(3, true, a), tick(30, false, a)),
    ["card:a!", "strip:a", "strip:a", "card:a!"],
  );
});

test("点了「先收银」却没有收银：30 秒后弹回来", () => {
  assert.deepEqual(
    run(
      tick(1, false, a), { type: "checkout-first", nowMs: T0 + 2000 },
      tick(31, false, a), tick(32, false, a),
    ),
    ["card:a!", "strip:a", "strip:a", "card:a!"],
  );
});

test("收银中自己点开提示条：不会马上又被收走；这一单收完仍然开着", () => {
  assert.deepEqual(
    run(tick(1, true, a), { type: "strip-pressed" }, tick(2, true, a), tick(3, false, a), tick(4, true, a)),
    ["strip:a!", "card:a", "card:a", "card:a", "strip:a"],
  );
});

test("几个同时到点：取货早的排前面；弹窗开着时来了新的只响，不换人；处理掉一个接着显示下一个", () => {
  assert.deepEqual(
    run(
      tick(1, false, a), tick(61, false, b, a),
      { type: "select", bookingGuid: "b" }, { type: "select", bookingGuid: "gone" },
      tick(62, false, a), tick(63, false),
    ),
    ["card:a!", "card:a!", "card:b", "card:b", "card:a", "hidden"],
  );
  // 收起以后来了新的：弹的是新到点的那一个。
  assert.deepEqual(
    run(tick(1, false, a), { type: "checkout-first", nowMs: T0 + 2000 }, tick(3, false, b, a)),
    ["card:a!", "strip:a", "card:b!"],
  );
});

test("同一个预定的下一次提醒算新的；换了门店全部清掉", () => {
  const later = { ...a, reminderAtMs: T0 + 3000 };
  assert.deepEqual(
    run(
      tick(1, false, a), { type: "checkout-first", nowMs: T0 + 2000 },
      tick(3, false, later), { type: "reset" }, { type: "strip-pressed" },
      { type: "checkout-first", nowMs: T0 },
    ),
    ["card:a!", "strip:a", "card:a!", "hidden", "hidden", "hidden"],
  );
});

test("该提醒的：只看待充气、已经到点的，按取货时间排", () => {
  const record = (bookingGuid: string, pickupAtMs: number, status = "Pending") =>
    ({
      booking: {
        bookingGuid, pickupAtMs, status, scheduledAtMs: T0 - 86_400_000, snoozedUntilMs: null,
      },
      sync: "synced",
    }) as unknown as BalloonBookingRecord;
  assert.deepEqual(
    dueBalloonReminders(
      [
        record("late", T0 + 60 * 60_000),
        record("early", T0 - 60_000),
        record("not-yet", T0 + 121 * 60_000),
        record("done", T0, "Completed"),
      ],
      T0,
    ).map(({ bookingGuid, reminderAtMs }) => [bookingGuid, reminderAtMs - T0]),
    [["early", -31 * 60_000], ["late", 0]],
  );
});
