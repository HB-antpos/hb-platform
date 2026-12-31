import type { SqliteConnectionPort } from "@hb/pos-db/core/db/types";

import type {
  BalloonBookingActionPayload,
  BalloonBookingChange,
  BalloonBookingQueuedAction,
  BalloonBookingRow,
  BalloonBookingStorePort,
  BalloonInflationItemSnapshot,
} from "@/features/balloon-booking/balloon-booking-store";
import type {
  BalloonBooking,
  BalloonBookingSyncState,
} from "@/features/balloon-booking/balloon-booking-types";

/** 总部维护的充气商品清单（指纹 + 商品编码），整份替换。 */
const INFLATION_ITEMS_KEY = "balloon_inflation_items_v1";

type BookingRow = Readonly<{
  store_code: string;
  booking_json: string;
  server_revision: number | null;
  sync_state: BalloonBookingSyncState;
  confirmed_at_ms: number | null;
}>;

type ActionRow = Readonly<{
  seq: number;
  store_code: string;
  booking_guid: string;
  action_guid: string;
  payload_json: string;
}>;

/** 充气预定的本机存储（M66）：预定快照 + 还没传上去的操作。规则都在 BalloonBookingService，这里只管原子读写。 */
export class SqliteBalloonBookingRepository implements BalloonBookingStorePort {
  public constructor(
    private readonly db: SqliteConnectionPort,
    private readonly nowIso: () => string,
  ) {}

  public async load(storeCode: string) {
    return this.db.withExclusiveTransaction(async (transaction) => {
      const rows = await transaction.getAll<BookingRow>(
        `SELECT store_code, booking_json, server_revision, sync_state, confirmed_at_ms
         FROM balloon_bookings WHERE store_code = ? ORDER BY pickup_at_ms`,
        [storeCode],
      );
      const actions = await transaction.getAll<ActionRow>(
        `SELECT seq, store_code, booking_guid, action_guid, payload_json
         FROM balloon_booking_actions WHERE store_code = ? ORDER BY seq`,
        [storeCode],
      );
      const last = await transaction.getFirst<{ seq: number | null }>(
        "SELECT MAX(seq) AS seq FROM balloon_booking_actions",
      );
      return {
        rows: rows.map(
          (row): BalloonBookingRow => ({
            storeCode: row.store_code,
            booking: Object.freeze(JSON.parse(row.booking_json) as BalloonBooking),
            serverRevision: row.server_revision,
            sync: row.sync_state,
            confirmedAtMs: row.confirmed_at_ms,
          }),
        ),
        actions: actions.map(
          (row): BalloonBookingQueuedAction => ({
            seq: row.seq,
            storeCode: row.store_code,
            bookingGuid: row.booking_guid,
            actionGuid: row.action_guid,
            payload: JSON.parse(row.payload_json) as BalloonBookingActionPayload,
          }),
        ),
        lastSeq: last?.seq ?? 0,
      };
    });
  }

  public async apply(change: BalloonBookingChange): Promise<void> {
    await this.db.withExclusiveTransaction(async (transaction) => {
      for (const bookingGuid of change.remove ?? []) {
        await transaction.run(
          "DELETE FROM balloon_booking_actions WHERE booking_guid = ?",
          [bookingGuid],
        );
        await transaction.run(
          "DELETE FROM balloon_bookings WHERE booking_guid = ?",
          [bookingGuid],
        );
      }
      for (const row of change.upsert ?? []) {
        await transaction.run(
          `INSERT INTO balloon_bookings (
             booking_guid, store_code, pickup_at_ms, booking_json,
             server_revision, sync_state, confirmed_at_ms, updated_at_iso
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(booking_guid) DO UPDATE SET
             store_code = excluded.store_code,
             pickup_at_ms = excluded.pickup_at_ms,
             booking_json = excluded.booking_json,
             server_revision = excluded.server_revision,
             sync_state = excluded.sync_state,
             confirmed_at_ms = excluded.confirmed_at_ms,
             updated_at_iso = excluded.updated_at_iso`,
          [
            row.booking.bookingGuid,
            row.storeCode,
            row.booking.pickupAtMs,
            JSON.stringify(row.booking),
            row.serverRevision,
            row.sync,
            row.confirmedAtMs,
            this.nowIso(),
          ],
        );
      }
      for (const seq of change.dequeue ?? []) {
        await transaction.run(
          "DELETE FROM balloon_booking_actions WHERE seq = ?",
          [seq],
        );
      }
      for (const action of change.enqueue ?? []) {
        await transaction.run(
          `INSERT INTO balloon_booking_actions (
             seq, store_code, booking_guid, action_guid, payload_json, created_at_iso
           ) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            action.seq,
            action.storeCode,
            action.bookingGuid,
            action.actionGuid,
            JSON.stringify(action.payload),
            this.nowIso(),
          ],
        );
      }
    });
  }

  public async purgeBefore(pickupBeforeMs: number): Promise<void> {
    await this.db.withExclusiveTransaction(async (transaction) => {
      await transaction.run(
        `DELETE FROM balloon_booking_actions WHERE booking_guid IN (
           SELECT booking_guid FROM balloon_bookings WHERE pickup_at_ms < ?
         )`,
        [pickupBeforeMs],
      );
      await transaction.run(
        "DELETE FROM balloon_bookings WHERE pickup_at_ms < ?",
        [pickupBeforeMs],
      );
    });
  }

  /** 缺失或损坏都当作还没拉过：下一次带空指纹去要整份。 */
  public async loadInflationItems(): Promise<BalloonInflationItemSnapshot | null> {
    const row = await this.db.getFirst<{ setting_value: unknown }>(
      "SELECT setting_value FROM app_settings WHERE setting_key = ?",
      [INFLATION_ITEMS_KEY],
    );
    if (!row || typeof row.setting_value !== "string") return null;
    try {
      const value = JSON.parse(row.setting_value) as Partial<BalloonInflationItemSnapshot> | null;
      return typeof value?.hash === "string" &&
        Array.isArray(value.productCodes) &&
        value.productCodes.every((code) => typeof code === "string")
        ? {
            hash: value.hash,
            productCodes: value.productCodes,
            timeZone:
              typeof value.timeZone?.storeCode === "string" &&
              typeof value.timeZone.id === "string"
                ? { storeCode: value.timeZone.storeCode, id: value.timeZone.id }
                : null,
          }
        : null;
    } catch {
      return null;
    }
  }

  public async saveInflationItems(
    snapshot: BalloonInflationItemSnapshot,
  ): Promise<void> {
    await this.db.withExclusiveTransaction(async (transaction) => {
      await transaction.run(
        `INSERT INTO app_settings (setting_key, setting_value, updated_at_iso)
         VALUES (?, ?, ?)
         ON CONFLICT(setting_key) DO UPDATE SET
           setting_value = excluded.setting_value,
           updated_at_iso = excluded.updated_at_iso`,
        [INFLATION_ITEMS_KEY, JSON.stringify(snapshot), this.nowIso()],
      );
    });
  }
}
