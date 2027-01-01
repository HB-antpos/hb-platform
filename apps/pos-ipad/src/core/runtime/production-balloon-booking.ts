import type { PrinterPort } from "@hb/pos-domain/core/contracts/printer";
import type { RemoteOrderHistoryDetails } from "@hb/pos-domain/core/contracts/remote-history";
import {
  matchesReceiptOrderShortCode,
  receiptOrderShortCodeFromGuid,
  type ReceiptPaper,
} from "@hb/pos-receipt-core/features/receipts/receipt-document";

import type { BalloonBookingApiPort } from "../../features/balloon-booking/balloon-booking-api";
import type {
  BalloonBookingOrderLookup,
  BalloonBookingPrintOutcome,
  BalloonBookingRuntimeService,
} from "../../features/balloon-booking/balloon-booking-runtime";
import {
  BalloonBookingService,
  type BalloonBookingScope,
} from "../../features/balloon-booking/balloon-booking-service";
import { balloonBookingSlipsToEscPosBytes } from "../../features/balloon-booking/balloon-booking-slip";
import type { BalloonBookingStorePort } from "../../features/balloon-booking/balloon-booking-store";
import {
  addDays,
  dateKeyOf,
  parseDateKey,
  storeLocalToMs,
} from "../../features/balloon-booking/balloon-booking-time";
import type {
  BalloonBookingCashier,
  BalloonBookingOrder,
} from "../../features/balloon-booking/balloon-booking-types";

/**
 * 故意不收设置页的「自动打印」（printEnabled）：那个开关只管刷卡付款、现金存取后要不要自动出票。
 * 预定单是店员自己点的，也是顾客取货的凭据，选了打印机就要出票（与日结、退款小票同口径）。
 */
export type BalloonBookingPrinterSettings = Readonly<{
  peripheralId: string | null;
  paper: ReceiptPaper;
  brandName: string;
  storeName: string;
  phone: string;
}>;

/** 本机订单只读端口。 */
export type BalloonBookingOrdersPort = Readonly<{
  find(orderGuid: string): Promise<BalloonBookingOrder | null>;
  findByShortCode(code: string): Promise<BalloonBookingOrder | null>;
  list(soldFromMs: number, soldToMs: number): Promise<readonly BalloonBookingOrder[]>;
}>;

/** 全店订单只读端口（联网）。 */
export type BalloonBookingRemoteOrdersPort = Readonly<{
  /** 单号片段匹配到的订单编号。 */
  search(keyword: string): Promise<readonly string[]>;
  getDetails(orderGuid: string): Promise<RemoteOrderHistoryDetails | null>;
}>;

export type ProductionBalloonBookingDependencies = Readonly<{
  api: BalloonBookingApiPort;
  store: BalloonBookingStorePort;
  /** 每次现读：没注册时为 null。 */
  scope(): BalloonBookingScope | null;
  /** 每次现读：没人登录或会话已失效时为 null。 */
  cashier(): BalloonBookingCashier | null;
  fallbackTimeZoneId: string;
  localSwitch: Readonly<{
    load(): Promise<boolean>;
    save(enabled: boolean): Promise<void>;
  }>;
  localOrders(): BalloonBookingOrdersPort | null;
  remoteOrders(): BalloonBookingRemoteOrdersPort | null;
  now(): number;
  createId(): string;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
  readPrinterSettings(): Promise<BalloonBookingPrinterSettings>;
  printer: Pick<PrinterPort, "connect" | "print">;
  reportError(action: string, error: unknown): void;
}>;

export type ProductionBalloonBooking = Readonly<{
  runtime: BalloonBookingRuntimeService;
  /** 总部设置绑定用：保存时同时刷新界面读的内存值。 */
  settingStore: Readonly<{
    load(): Promise<boolean>;
    save(enabled: boolean): Promise<void>;
  }>;
  /** 读回本机开关和没处理完的预定；失败不阻止收银启动。 */
  initialize(): Promise<void>;
  dispose(): void;
}>;

const PERIPHERAL_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;
const CASHIER_REQUIRED = Object.freeze({ status: "cashier-required" as const });

export function createProductionBalloonBooking(
  deps: ProductionBalloonBookingDependencies,
): ProductionBalloonBooking {
  const service = new BalloonBookingService({
    api: deps.api,
    store: deps.store,
    scope: deps.scope,
    fallbackTimeZoneId: deps.fallbackTimeZoneId,
    now: deps.now,
    createId: deps.createId,
    setTimeout: deps.setTimeout,
    clearTimeout: deps.clearTimeout,
    reportError: deps.reportError,
  });

  let enabled = false;
  const enabledListeners = new Set<() => void>();
  const applyEnabled = (next: boolean): void => {
    if (enabled === next) return;
    enabled = next;
    for (const listener of [...enabledListeners]) {
      try {
        listener();
      } catch (error) {
        // 界面订阅方出错不能影响设置同步。
        deps.reportError("notify-enabled", error);
      }
    }
  };

  const loadOrder = async (orderGuid: string) =>
    (await deps.localOrders()?.find(orderGuid)) ?? null;

  const findOrderByReceiptCode = async (
    code: string,
  ): Promise<BalloonBookingOrderLookup> => {
    const local = await deps.localOrders()?.findByShortCode(code);
    if (local) return { status: "found", order: local };
    const remote = deps.remoteOrders();
    if (!remote) return { status: "not-found" };
    try {
      const orderGuid = (await remote.search(code.trim())).find((candidate) =>
        matchesReceiptOrderShortCode(candidate, code),
      );
      const details = orderGuid ? await remote.getDetails(orderGuid) : null;
      const order = details ? orderFromRemote(details) : null;
      return order ? { status: "found", order } : { status: "not-found" };
    } catch (error) {
      deps.reportError("find-order", error);
      return { status: "offline" };
    }
  };

  const print: BalloonBookingRuntimeService["print"] = async (
    input,
  ): Promise<BalloonBookingPrintOutcome> => {
    try {
      const settings = await deps.readPrinterSettings();
      if (
        settings.peripheralId === null ||
        !PERIPHERAL_ID_PATTERN.test(settings.peripheralId)
      ) {
        return "skipped";
      }
      const soldAtMs =
        input.soldAtMs ??
        (await loadOrder(input.booking.orderGuid))?.soldAtMs ??
        null;
      const bytes = balloonBookingSlipsToEscPosBytes({
        booking: input.booking,
        soldAtMs,
        paper: settings.paper,
        reprint: input.reprint,
        brandName: settings.brandName,
        storeName: settings.storeName,
        storeCode: deps.scope()?.storeCode ?? "",
        storePhone: settings.phone,
      });
      await deps.printer.connect(settings.peripheralId);
      const result = await deps.printer.print(
        `balloon-booking:${input.booking.bookingGuid}:${deps.createId()}`,
        bytes,
      );
      if (result.status !== "printed") return "failed";
    } catch (error) {
      deps.reportError("print", error);
      return "failed";
    }
    if (input.reprint) {
      // 只是留个记录，不让店员等，也不因为它失败而说没打出来。
      void service
        .recordReprint(input.booking, deps.cashier())
        .catch((error: unknown) => deps.reportError("record-reprint", error));
    }
    return "printed";
  };

  const runtime: BalloonBookingRuntimeService = Object.freeze({
    isEnabled: () => enabled,
    subscribeEnabled: (listener) => {
      enabledListeners.add(listener);
      return () => {
        enabledListeners.delete(listener);
      };
    },
    getSnapshot: service.getSnapshot,
    subscribe: service.subscribe,
    dismissNotice: service.dismissNotice,
    serverNow: () => service.serverNow(),
    isInflationItem: (productCode) => service.isInflationItem(productCode),
    findByOrder: (orderGuid) => service.findByOrder(orderGuid),
    search: (input) => service.search(input),
    register: async (input) => {
      const cashier = deps.cashier();
      return cashier ? service.register({ ...input, cashier }) : CASHIER_REQUIRED;
    },
    complete: (booking) => service.complete(booking, deps.cashier()),
    snooze: (booking, snoozedUntilMs) =>
      service.snooze(booking, snoozedUntilMs, deps.cashier()),
    reopen: (booking) => service.reopen(booking, deps.cashier()),
    cancel: async (booking, reason) => {
      const cashier = deps.cashier();
      if (!cashier) return CASHIER_REQUIRED;
      await service.cancel(booking, reason, cashier);
      return { status: "saved" };
    },
    reschedule: async (booking, pickupAtMs) => {
      const cashier = deps.cashier();
      return cashier
        ? service.reschedule(booking, pickupAtMs, cashier)
        : CASHIER_REQUIRED;
    },
    loadOrder,
    listTodayOrders: async () => {
      const orders = deps.localOrders();
      if (!orders) return [];
      const zone = service.getSnapshot().timeZoneId;
      const today = dateKeyOf(service.serverNow(), zone);
      const startOf = (dateKey: string) =>
        storeLocalToMs({ ...parseDateKey(dateKey), hour: 0, minute: 0 }, zone);
      const from = startOf(today);
      const to = startOf(addDays(today, 1));
      if (from === null || to === null) return [];
      return (await orders.list(from, to)).filter((order) =>
        order.items.some((item) => service.isInflationItem(item.productCode)),
      );
    },
    findOrderByReceiptCode,
    print,
    acceptServerList: (bookings, requestedAtMs, serverTimeMs) =>
      service.acceptServerList(bookings, requestedAtMs, serverTimeMs),
    syncInBackground: () => {
      void service.flush();
      if (!enabled) return;
      void service
        .refreshInflationItems()
        .catch((error: unknown) => deps.reportError("inflation-items", error));
    },
  });

  return Object.freeze({
    runtime,
    settingStore: Object.freeze({
      load: () => deps.localSwitch.load(),
      save: async (next: boolean) => {
        await deps.localSwitch.save(next);
        applyEnabled(next);
      },
    }),
    initialize: async () => {
      try {
        applyEnabled(await deps.localSwitch.load());
        await service.load();
      } catch (error) {
        // 读不到就按默认关闭，不阻止收银启动。
        deps.reportError("initialize", error);
      }
    },
    dispose: () => {
      enabledListeners.clear();
    },
  });
}

function orderFromRemote(
  details: RemoteOrderHistoryDetails,
): BalloonBookingOrder | null {
  const items = details.lines.flatMap((line) => {
    const quantity = Number(line.quantity);
    return line.kind === "sale" && Number.isFinite(quantity) && quantity > 0
      ? [
          {
            productCode: line.productCode,
            itemNumber: line.itemNumber,
            name: line.displayName,
            quantity,
            lineTotalCents: line.actualAmountCents,
          },
        ]
      : [];
  });
  return items.length === 0
    ? null
    : {
        orderGuid: details.orderGuid,
        orderNo:
          receiptOrderShortCodeFromGuid(details.orderGuid) ?? details.orderGuid,
        soldAtMs: Date.parse(details.soldAtIso),
        totalCents: details.actualAmountCents,
        items,
      };
}
