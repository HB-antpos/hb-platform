import type { SqliteConnectionPort, SqlValue } from "@hb/pos-db/core/db/types";
import {
  printableItemNumber,
  printableProductName,
} from "@hb/pos-domain/core/contracts/product-display-name";
import {
  isReceiptOrderShortCode,
  receiptOrderShortCodeFromGuid,
} from "@hb/pos-receipt-core/features/receipts/receipt-document";

import type { LocalHistoryStoreScope } from "./sqlite-local-history-store";

import type {
  BalloonBookingItem,
  BalloonBookingOrder,
} from "@/features/balloon-booking/balloon-booking-types";

type OrderLineRow = Readonly<{
  order_guid: string;
  sold_at_iso: string;
  order_cents: number;
  product_code: string;
  item_number: string | null;
  display_name: string;
  quantity: string;
  line_cents: number;
}>;

/** 已付款的订单状态：与「本机历史」能看到的一致，没收完款的不能登记预定。 */
const PAID_STATES =
  "('CompletedLocal', 'PendingSync', 'Syncing', 'Synced', 'Blocked403', 'Rejected')";

/** 充气预定要用的本机订单：只读，只看本店本机的，只取销售行（退货行不能充气）。 */
export class SqliteBalloonBookingOrders {
  public constructor(
    private readonly db: SqliteConnectionPort,
    private readonly scope: LocalHistoryStoreScope,
  ) {}

  public async find(orderGuid: string): Promise<BalloonBookingOrder | null> {
    const [order] = await this.read("o.order_guid = ?", [orderGuid]);
    return order ?? null;
  }

  /** 扫小票条码得到的 8 位短单号；极少数撞号时取最近的一张。 */
  public async findByShortCode(code: string): Promise<BalloonBookingOrder | null> {
    if (!isReceiptOrderShortCode(code)) return null;
    const [order] = await this.read(
      "UPPER(REPLACE(o.order_guid, '-', '')) LIKE ?",
      [`%${code.trim().toUpperCase()}`],
    );
    return order ?? null;
  }

  /** 某段时间里本机的全部订单，最近的在前。 */
  public list(
    soldFromMs: number,
    soldToMs: number,
  ): Promise<readonly BalloonBookingOrder[]> {
    return this.read("o.sold_at_iso >= ? AND o.sold_at_iso < ?", [
      new Date(soldFromMs).toISOString(),
      new Date(soldToMs).toISOString(),
    ]);
  }

  private async read(
    condition: string,
    parameters: readonly SqlValue[],
  ): Promise<readonly BalloonBookingOrder[]> {
    const rows = await this.db.getAll<OrderLineRow>(
      `SELECT o.order_guid, o.sold_at_iso, o.actual_amount_cents AS order_cents,
              l.product_code, l.item_number, l.display_name, l.quantity,
              l.actual_amount_cents AS line_cents
         FROM local_orders o
         INNER JOIN local_order_lines l ON l.order_guid = o.order_guid
        WHERE o.store_code = ? AND o.device_code = ? AND o.state IN ${PAID_STATES}
          AND l.line_kind = 'sale' AND ${condition}
        ORDER BY o.local_sequence DESC, l.line_sequence ASC`,
      [this.scope.storeCode, this.scope.deviceCode, ...parameters],
    );
    const orders = new Map<
      string,
      { row: OrderLineRow; items: BalloonBookingItem[] }
    >();
    for (const row of rows) {
      const quantity = Number(row.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) continue;
      const order = orders.get(row.order_guid) ?? { row, items: [] };
      order.items.push({
        productCode: row.product_code,
        itemNumber: printableItemNumber(row.item_number) || null,
        name: printableProductName(row.display_name) || row.product_code,
        quantity,
        lineTotalCents: row.line_cents,
      });
      orders.set(row.order_guid, order);
    }
    return [...orders.values()].map(({ row, items }) => ({
      orderGuid: row.order_guid,
      orderNo: receiptOrderShortCodeFromGuid(row.order_guid) ?? row.order_guid,
      soldAtMs: Date.parse(row.sold_at_iso),
      totalCents: row.order_cents,
      items,
    }));
  }
}
