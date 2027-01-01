import type {
  BalloonBookingApiPort,
  BalloonBookingApiResult,
  BalloonBookingFailure,
  BalloonBookingSearchInput,
  BalloonBookingSearchResult,
} from "./balloon-booking-api";
import {
  normalizePhone,
  normalizeSingleLine,
} from "./balloon-booking-form";
import type {
  BalloonBookingActionPayload,
  BalloonBookingChange,
  BalloonBookingQueuedAction,
  BalloonBookingRow,
  BalloonBookingStorePort,
  BalloonInflationItemSnapshot,
} from "./balloon-booking-store";
import {
  BALLOON_BOOKING_MAX_ITEMS,
  BALLOON_BOOKING_PENDING_HORIZON_MS,
  BALLOON_BOOKING_RETENTION_MS,
  type BalloonBooking,
  type BalloonBookingCancelReason,
  type BalloonBookingCashier,
  type BalloonBookingOrder,
  type BalloonBookingRecord,
} from "./balloon-booking-types";

/** 登记时最多等服务器这么久：等到了能当场发现「这张单已经登记过」，等不到就先打印，后台继续传。 */
export const BALLOON_BOOKING_REGISTER_WAIT_MS = 6_000;
/**
 * 充气商品清单多久核一次。清单很少改，但后台加完货号常会马上到收银机上试，所以不能太久；
 * 没变化时服务器只回「没变」。改这个值要同步改 WPF 的 InflationItemsInterval 和后台「充气商品」页的说明文字。
 */
export const BALLOON_INFLATION_ITEMS_INTERVAL_MS = 5 * 60_000;
/** 48 小时边界两边的时钟差：贴着边界的预定宁可多留一会儿，不能误删。 */
const HORIZON_MARGIN_MS = 5 * 60_000;

export type BalloonBookingScope = Readonly<{
  storeCode: string;
  deviceCode: string;
}>;

export type BalloonBookingSnapshot = Readonly<{
  /** 本机存着的预定：待充气的，加上还没传上去的，按取货时间从早到晚。 */
  records: readonly BalloonBookingRecord[];
  /** 服务器时间 − 本机时间。提醒按服务器时间算，平板时钟不准也不会早弹、晚弹。 */
  clockOffsetMs: number;
  /** 本店时区：选取货时间、显示钟点都按它，不按平板自己的时区。 */
  timeZoneId: string;
  /** 最近一次「被别人先处理了」的提示；界面显示后调用 dismissNotice。 */
  notice: BalloonBookingNotice | null;
}>;

/** 补传时服务器给出的不同结论，要让店员知道。 */
export type BalloonBookingNotice = Readonly<{
  id: number;
  kind: "conflict" | "order-already-booked" | "not-found" | "rejected";
  /** 最新状态（谁在哪台机器上处理的）；服务器没给时为 null。 */
  booking: BalloonBooking | null;
}>;

export type BalloonBookingRegisterInput = Readonly<{
  order: BalloonBookingOrder;
  pickupAtMs: number;
  customerName: string;
  customerPhone: string;
  note: string;
  cashier: BalloonBookingCashier;
}>;

export type BalloonBookingRegisterResult =
  /** 已存好，可以打印。synced = false 表示还没传到服务器，其他收银机暂时看不到。 */
  | Readonly<{ status: "saved"; booking: BalloonBooking; synced: boolean }>
  | Readonly<{ status: "already-booked"; booking: BalloonBooking | null }>
  | Readonly<{ status: "rejected"; failure: BalloonBookingFailure }>;

export type BalloonBookingRescheduleResult =
  | Readonly<{ status: "saved"; booking: BalloonBooking }>
  /** 没连上服务器：改取货时间必须联网，见 reschedule 的说明。 */
  | Readonly<{ status: "offline" }>
  | Readonly<{ status: "conflict"; booking: BalloonBooking | null }>
  | Readonly<{ status: "rejected"; failure: BalloonBookingFailure }>;

export type BalloonBookingServiceOptions = Readonly<{
  api: BalloonBookingApiPort;
  store: BalloonBookingStorePort;
  /** 每次现读；没注册时为 null，不读也不传。 */
  scope(): BalloonBookingScope | null;
  /** 还没从服务器拿到本店时区之前先用这个。 */
  fallbackTimeZoneId: string;
  now(): number;
  createId(): string;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
  reportError?(action: string, error: unknown): void;
}>;

type SettleOutcome =
  | Readonly<{ kind: "synced" }>
  | Readonly<{ kind: "failed"; failure: BalloonBookingFailure; booking: BalloonBooking | null }>
  | Readonly<{ kind: "retry-later" }>;

/**
 * 充气预定的本机服务：存、传、合并，不碰界面和打印。
 *
 * - 本机操作立即生效并落盘，再按先后逐个补传；断网时照常登记、处理。
 * - 两台同时操作以先到服务器的为准：补传时带上服务器最后确认过的版本号，
 *   对不上（409）就丢掉本机没传的操作，换成服务器的最新状态。
 * - 所有改动排成一队依次做：先写库，再改内存，最后通知界面。
 */
export class BalloonBookingService {
  private rows = new Map<string, BalloonBookingRow>();
  private queue: readonly BalloonBookingQueuedAction[] = [];
  private nextSeq = 1;
  private loadedStoreCode: string | null = null;
  private inflation = { hash: "", codes: new Set<string>() };
  private storeTimeZone: BalloonInflationItemSnapshot["timeZone"] = null;
  private inflationCheckedAtMs: number | null = null;
  private clockOffsetMs = 0;
  private notice: BalloonBookingNotice | null = null;
  private noticeSeq = 0;
  private snapshot: BalloonBookingSnapshot;
  private readonly listeners = new Set<() => void>();
  private mutation: Promise<unknown> = Promise.resolve();
  private flushing: Promise<void> | null = null;
  private flushAgain = false;
  /** 正在等登记结果的预定：被服务器拒绝时由登记页提示并删掉，不留在列表里。 */
  private readonly registering = new Map<string, (outcome: SettleOutcome) => void>();
  /** 改时间重试要用同一个 actionGuid：响应丢了再点一次，服务器才认得出是同一次。 */
  private lastReschedule: Readonly<{ key: string; actionGuid: string }> | null = null;

  public constructor(private readonly options: BalloonBookingServiceOptions) {
    this.snapshot = this.buildSnapshot();
  }

  public getSnapshot = (): BalloonBookingSnapshot => this.snapshot;

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public dismissNotice = (): void => {
    if (this.notice === null) return;
    this.notice = null;
    this.publish();
  };

  /** 服务器时间（按最近一次轮询校正）。 */
  public serverNow(): number {
    return this.options.now() + this.clockOffsetMs;
  }

  /** 读回本机存的预定和清单；换了门店会重读一次，旧门店的不显示也不上传。 */
  public async load(): Promise<void> {
    await this.mutate(async () => {
      const storeCode = this.options.scope()?.storeCode ?? null;
      if (storeCode === this.loadedStoreCode) return null;
      if (storeCode === null) {
        this.rows = new Map();
        this.queue = [];
        this.loadedStoreCode = null;
        this.publish();
        return null;
      }
      await this.options.store.purgeBefore(
        this.options.now() - BALLOON_BOOKING_RETENTION_MS,
      );
      const [saved, inflation] = await Promise.all([
        this.options.store.load(storeCode),
        this.options.store.loadInflationItems(),
      ]);
      this.rows = new Map(
        saved.rows.map((row) => [row.booking.bookingGuid, row]),
      );
      this.queue = [...saved.actions].sort((left, right) => left.seq - right.seq);
      this.nextSeq = saved.lastSeq + 1;
      if (inflation) this.setInflationItems(inflation);
      // 换了门店：马上重新核一次，时区可能不一样。
      this.inflationCheckedAtMs = null;
      this.loadedStoreCode = storeCode;
      this.publish();
      return null;
    });
  }

  /** 订单里有清单中的任意一个商品，付款完成页才出现「充气预定」。 */
  public isInflationItem(productCode: string): boolean {
    return this.inflation.codes.has(codeKey(productCode));
  }

  public inflationProductCodes(): readonly string[] {
    return [...this.inflation.codes];
  }

  public findByOrder(orderGuid: string): BalloonBookingRecord | null {
    const key = orderGuid.toLowerCase();
    return (
      this.snapshot.records.find(
        ({ booking }) =>
          booking.orderGuid === key && booking.status !== "Cancelled",
      ) ?? null
    );
  }

  public find(bookingGuid: string): BalloonBookingRecord | null {
    const row = this.rows.get(bookingGuid);
    return row ? toRecord(row) : null;
  }

  // —— 本机操作 ——

  /**
   * 登记：先存本机，再等服务器一小会儿。
   * 等到「已经登记过」或「不合规」就把刚存的删掉，让店员改；断网或太慢都算存好了，照常打印。
   */
  public async register(
    input: BalloonBookingRegisterInput,
  ): Promise<BalloonBookingRegisterResult> {
    await this.load();
    const scope = this.requireScope();
    const now = this.serverNow();
    const existing = this.findByOrder(input.order.orderGuid);
    // 48 小时以后的预定不在轮询里：别的收银机可能已经取消了，本机还不知道，这种交给服务器判断。
    if (
      existing &&
      (existing.sync !== "synced" ||
        existing.booking.pickupAtMs <= now + BALLOON_BOOKING_PENDING_HORIZON_MS)
    ) {
      return { status: "already-booked", booking: existing.booking };
    }
    const note = normalizeSingleLine(input.note);
    const booking: BalloonBooking = Object.freeze({
      bookingGuid: this.options.createId().toLowerCase(),
      orderGuid: input.order.orderGuid.toLowerCase(),
      orderNo: input.order.orderNo,
      pickupAtMs: input.pickupAtMs,
      timeZoneId: this.timeZoneId(),
      customerName: normalizeSingleLine(input.customerName),
      customerPhone: normalizePhone(input.customerPhone),
      note: note.length > 0 ? note : null,
      items: Object.freeze(input.order.items.slice(0, BALLOON_BOOKING_MAX_ITEMS)),
      orderTotalCents: input.order.totalCents,
      status: "Pending",
      scheduledAtMs: now,
      snoozedUntilMs: null,
      cancelReason: null,
      revision: 0,
      createdAtMs: now,
      createdByDeviceCode: scope.deviceCode,
      createdByCashierName: input.cashier.name,
      updatedAtMs: now,
      updatedByDeviceCode: scope.deviceCode,
      updatedByCashierName: input.cashier.name,
    });
    const settled = this.waitForSettlement(booking.bookingGuid);
    try {
      await this.enqueue(
        {
          storeCode: scope.storeCode,
          booking,
          serverRevision: null,
          sync: "pending",
          confirmedAtMs: null,
        },
        { kind: "create", registeredAtMs: now, cashier: input.cashier },
      );
    } catch (error) {
      settled.cancel();
      throw error;
    }
    void this.flush();
    const outcome = await settled.promise;
    if (outcome.kind === "failed") {
      return outcome.failure === "order-already-booked"
        ? { status: "already-booked", booking: outcome.booking }
        : { status: "rejected", failure: outcome.failure };
    }
    return {
      status: "saved",
      booking: this.rows.get(booking.bookingGuid)?.booking ?? booking,
      synced: outcome.kind === "synced",
    };
  }

  public complete(
    booking: BalloonBooking,
    cashier: BalloonBookingCashier | null,
  ): Promise<void> {
    return this.act(booking, cashier, { kind: "complete", cashier }, {
      status: "Completed",
      snoozedUntilMs: null,
    });
  }

  public snooze(
    booking: BalloonBooking,
    snoozedUntilMs: number,
    cashier: BalloonBookingCashier | null,
  ): Promise<void> {
    return this.act(
      booking,
      cashier,
      { kind: "snooze", snoozedUntilMs, cashier },
      { snoozedUntilMs },
    );
  }

  public cancel(
    booking: BalloonBooking,
    reason: BalloonBookingCancelReason,
    cashier: BalloonBookingCashier,
  ): Promise<void> {
    return this.act(booking, cashier, { kind: "cancel", reason, cashier }, {
      status: "Cancelled",
      cancelReason: reason,
      snoozedUntilMs: null,
    });
  }

  /** 「已充好」点错了改回来。 */
  public reopen(
    booking: BalloonBooking,
    cashier: BalloonBookingCashier | null,
  ): Promise<void> {
    return this.act(booking, cashier, { kind: "reopen", cashier }, {
      status: "Pending",
      snoozedUntilMs: null,
    });
  }

  /** 记一次补打：只留记录，传不上去也不影响打印。 */
  public async recordReprint(
    booking: BalloonBooking,
    cashier: BalloonBookingCashier | null,
  ): Promise<void> {
    if (!this.rows.has(booking.bookingGuid)) {
      // 列表里搜出来的旧预定本机没有存：直接发一次，不为它在本机留一份顾客信息。
      await this.options.api.reprint({
        bookingGuid: booking.bookingGuid,
        actionGuid: this.options.createId(),
        cashier,
      });
      return;
    }
    await this.act(booking, cashier, { kind: "reprint", cashier }, null);
  }

  /**
   * 改取货时间：必须联网。
   * 服务器按收到那一刻算「至少 30 分钟后」，断网时改了、过几小时才补传，多半会被拒，
   * 而那时顾客手里已经拿着印了新时间的单子。
   */
  public async reschedule(
    booking: BalloonBooking,
    pickupAtMs: number,
    cashier: BalloonBookingCashier,
  ): Promise<BalloonBookingRescheduleResult> {
    await this.load();
    const { bookingGuid } = booking;
    // 之前还没传的操作先传完，服务器上的版本才对得上。
    if (this.hasQueued(bookingGuid)) await this.flush();
    if (this.hasQueued(bookingGuid)) return { status: "offline" };
    const revision =
      this.rows.get(bookingGuid)?.serverRevision ?? booking.revision;
    const key = `${bookingGuid}:${revision}:${pickupAtMs}`;
    if (this.lastReschedule?.key !== key) {
      this.lastReschedule = { key, actionGuid: this.options.createId() };
    }
    let result: BalloonBookingApiResult;
    try {
      result = await this.options.api.reschedule({
        bookingGuid,
        actionGuid: this.lastReschedule.actionGuid,
        revision,
        pickupAtMs,
        cashier,
      });
    } catch (error) {
      this.report("reschedule", error);
      return { status: "offline" };
    }
    if (result.ok) {
      await this.adopt(result.booking);
      return { status: "saved", booking: result.booking };
    }
    if (result.failure === "conflict" || result.failure === "not-found") {
      if (result.booking) await this.adopt(result.booking);
      else await this.mutate(() => ({ remove: [bookingGuid] }));
      return { status: "conflict", booking: result.booking };
    }
    return { status: "rejected", failure: result.failure };
  }

  /** 列表和搜索走服务器；断网时抛错，界面改用本机存的那些。 */
  public async search(
    input: BalloonBookingSearchInput,
  ): Promise<BalloonBookingSearchResult> {
    const result = await this.options.api.search(input);
    this.applyServerTime(result.serverTimeMs, this.options.now());
    return result;
  }

  // —— 与服务器同步 ——

  /**
   * 收下一次轮询带回来的待充气预定（过点的和未来 48 小时内的）。
   * @param requestedAtMs 发出请求的本机时间：在那之后才由服务器确认过的，这份列表里可能还没有。
   */
  public async acceptServerList(
    bookings: readonly BalloonBooking[] | null,
    requestedAtMs: number,
    serverTimeMs: number | null,
  ): Promise<void> {
    await this.load();
    this.applyServerTime(serverTimeMs, this.options.now());
    // null = 服务端这次没查到预定（不是「一个都没有」）：本机的原样保留。
    if (bookings === null) return;
    await this.mutate(() => {
      const scope = this.options.scope();
      if (!scope || scope.storeCode !== this.loadedStoreCode) return null;
      const confirmedAtMs = this.options.now();
      const incoming = new Set(bookings.map((booking) => booking.bookingGuid));
      const upsert = bookings.flatMap((booking) => {
        const row = this.rows.get(booking.bookingGuid);
        // 还有操作没传：保留本机的样子和原来的版本号，让补传去分出先后。
        if (this.hasQueued(booking.bookingGuid)) return [];
        // 版本一样就没变；更旧的是在路上的旧列表，不能把刚确认过的新版本倒回去。
        if (row && booking.revision <= (row.serverRevision ?? 0)) return [];
        return [this.syncedRow(scope.storeCode, booking, confirmedAtMs)];
      });
      const horizonMs =
        this.serverNow() + BALLOON_BOOKING_PENDING_HORIZON_MS - HORIZON_MARGIN_MS;
      const remove = [...this.rows.values()]
        .filter(
          (row) =>
            row.sync === "synced" &&
            !incoming.has(row.booking.bookingGuid) &&
            !this.hasQueued(row.booking.bookingGuid) &&
            (row.confirmedAtMs ?? 0) < requestedAtMs &&
            // 48 小时以后的本来就不在这份列表里，不能当作被处理掉了。
            row.booking.pickupAtMs <= horizonMs,
        )
        .map((row) => row.booking.bookingGuid);
      return upsert.length === 0 && remove.length === 0
        ? null
        : { upsert, remove };
    });
  }

  /** 到时间了就核一次充气商品清单；失败下一轮再试，继续用本机那份。 */
  public async refreshInflationItems(): Promise<void> {
    await this.load();
    const storeCode = this.options.scope()?.storeCode;
    if (!storeCode) return;
    const now = this.options.now();
    if (
      this.inflationCheckedAtMs !== null &&
      now - this.inflationCheckedAtMs < BALLOON_INFLATION_ITEMS_INTERVAL_MS
    ) {
      return;
    }
    const sync = await this.options.api.fetchInflationItems(this.inflation.hash);
    // 请求途中换了门店：这份时区是旧店的，不采用，下一轮重新拿。
    if (this.options.scope()?.storeCode !== storeCode) return;
    this.inflationCheckedAtMs = now;
    const listChanged = sync.changed && sync.productCodes !== null;
    const timeZone =
      sync.timeZoneId === null
        ? this.storeTimeZone
        : { storeCode, id: sync.timeZoneId };
    if (
      !listChanged &&
      timeZone?.id === this.storeTimeZone?.id &&
      timeZone?.storeCode === this.storeTimeZone?.storeCode
    ) {
      return;
    }
    const next: BalloonInflationItemSnapshot = {
      hash: listChanged ? sync.hash : this.inflation.hash,
      productCodes:
        listChanged && sync.productCodes
          ? sync.productCodes
          : this.inflationProductCodes(),
      timeZone,
    };
    await this.options.store.saveInflationItems(next);
    this.setInflationItems(next);
    this.publish();
  }

  /** 把没传的操作按先后传上去。同一时间只跑一趟；跑的过程中又有新操作就接着再跑一趟。 */
  public flush(): Promise<void> {
    if (this.flushing) {
      this.flushAgain = true;
      return this.flushing;
    }
    this.flushing = this.runFlush()
      .catch((error: unknown) => this.report("flush", error))
      .finally(() => {
        this.flushing = null;
        // 刚好在收尾时又有新操作进来：接着再跑一趟，不用等下一次轮询。
        if (this.flushAgain) void this.flush();
      });
    return this.flushing;
  }

  private async runFlush(): Promise<void> {
    await this.load();
    // 这一趟里没传成的预定：它后面的操作也先不传，次序不能乱。
    const blocked = new Set<string>();
    do {
      this.flushAgain = false;
      for (;;) {
        const action = this.queue.find(
          (candidate) => !blocked.has(candidate.bookingGuid),
        );
        if (!action) break;
        if (this.options.scope()?.storeCode !== action.storeCode) return;
        const row = this.rows.get(action.bookingGuid);
        if (!row) {
          await this.mutate(() => ({ remove: [action.bookingGuid] }));
          continue;
        }
        let result: BalloonBookingApiResult;
        try {
          result = await this.send(action, row);
        } catch (error) {
          // 断网、超时、5xx、限流、凭据暂时失效：都留着，下一轮再传。
          this.report(action.payload.kind, error);
          blocked.add(action.bookingGuid);
          this.settle(action.bookingGuid, { kind: "retry-later" });
          continue;
        }
        await this.applyResult(action, result);
      }
    } while (this.flushAgain);
  }

  private send(
    action: BalloonBookingQueuedAction,
    row: BalloonBookingRow,
  ): Promise<BalloonBookingApiResult> {
    const { booking } = row;
    const { payload } = action;
    const { api } = this.options;
    if (payload.kind === "create") {
      return api.create({
        bookingGuid: booking.bookingGuid,
        orderGuid: booking.orderGuid,
        orderNo: booking.orderNo,
        pickupAtMs: booking.pickupAtMs,
        customerName: booking.customerName,
        customerPhone: booking.customerPhone,
        note: booking.note,
        items: booking.items,
        orderTotalCents: booking.orderTotalCents,
        registeredAtMs: payload.registeredAtMs,
        cashier: payload.cashier,
      });
    }
    const input = {
      bookingGuid: booking.bookingGuid,
      actionGuid: action.actionGuid,
      revision: row.serverRevision ?? booking.revision,
      cashier: payload.cashier,
    };
    switch (payload.kind) {
      case "complete":
        return api.complete(input);
      case "reopen":
        return api.reopen(input);
      case "snooze":
        return api.snooze({ ...input, snoozedUntilMs: payload.snoozedUntilMs });
      case "cancel":
        return api.cancel({ ...input, reason: payload.reason });
      case "reprint":
        return api.reprint(input);
    }
  }

  private async applyResult(
    action: BalloonBookingQueuedAction,
    result: BalloonBookingApiResult,
  ): Promise<void> {
    const { bookingGuid } = action;
    let outcome: SettleOutcome = { kind: "synced" };
    let notice: Omit<BalloonBookingNotice, "id"> | null = null;
    await this.mutate(() => {
      const row = this.rows.get(bookingGuid);
      const confirmedAtMs = this.options.now();
      const remaining = this.queue.filter(
        (queued) =>
          queued.bookingGuid === bookingGuid && queued.seq !== action.seq,
      );
      if (!row) return { remove: [bookingGuid] };
      if (result.ok) {
        if (remaining.length === 0) {
          return {
            dequeue: [action.seq],
            ...this.settledChange(row.storeCode, result.booking, confirmedAtMs),
          };
        }
        return {
          dequeue: [action.seq],
          upsert: [
            {
              ...row,
              // 补打不改预定，返回的可能是别人刚改过的版本：不能拿它给后面的操作当依据。
              serverRevision:
                action.payload.kind === "reprint"
                  ? row.serverRevision
                  : result.booking.revision,
              confirmedAtMs,
            },
          ],
        };
      }

      outcome = {
        kind: "failed",
        failure: result.failure,
        booking: result.booking,
      };
      // 延后的时间在补传时已经过去了：这一次作废，后面的操作照传。
      if (result.failure === "snooze-time-invalid") {
        if (remaining.length > 0 || !result.booking) {
          return { dequeue: [action.seq] };
        }
        return {
          dequeue: [action.seq],
          ...this.settledChange(row.storeCode, result.booking, confirmedAtMs),
        };
      }
      const all = [action.seq, ...remaining.map((queued) => queued.seq)];
      if (action.payload.kind === "create") {
        if (
          result.failure === "order-already-booked" ||
          this.registering.has(bookingGuid)
        ) {
          // 登记页还在等：由它当场提示。没人在等（断网补传）才另外发一条提示。
          if (!this.registering.has(bookingGuid)) {
            notice = { kind: "order-already-booked", booking: result.booking };
          }
          return {
            remove: [bookingGuid],
            ...(result.booking
              ? this.pendingOnly(row.storeCode, result.booking, confirmedAtMs)
              : {}),
          };
        }
        // 已经打印给顾客了却传不上去：留在列表里标出来，不能悄悄消失。
        notice = { kind: "rejected", booking: row.booking };
        return { dequeue: all, upsert: [{ ...row, sync: "rejected" }] };
      }
      // 补打的记录传不上去无关紧要，不打扰店员。
      if (action.payload.kind !== "reprint") {
        notice = {
          kind: result.failure === "not-found" ? "not-found" : "conflict",
          booking: result.booking,
        };
      } else if (result.failure !== "not-found") {
        return remaining.length > 0
          ? { dequeue: [action.seq] }
          : { dequeue: [action.seq], upsert: [{ ...row, sync: "synced" }] };
      }
      return result.booking
        ? {
            dequeue: all,
            ...this.settledChange(row.storeCode, result.booking, confirmedAtMs),
          }
        : { remove: [bookingGuid] };
    });
    if (notice !== null) this.raiseNotice(notice);
    this.settle(bookingGuid, outcome);
  }

  // —— 内部 ——

  private async act(
    booking: BalloonBooking,
    cashier: BalloonBookingCashier | null,
    payload: BalloonBookingActionPayload,
    patch: Partial<BalloonBooking> | null,
  ): Promise<void> {
    await this.load();
    const scope = this.requireScope();
    const row = this.rows.get(booking.bookingGuid);
    if (row?.sync === "rejected") {
      // 服务器没收下这个登记，后面的操作也没处可传：只改本机，处理完就删掉。
      await this.mutate(() => {
        const current = this.rows.get(booking.bookingGuid);
        if (!current || !patch) return null;
        return patch.status === "Completed" || patch.status === "Cancelled"
          ? { remove: [booking.bookingGuid] }
          : {
              upsert: [
                {
                  ...current,
                  booking: Object.freeze({ ...current.booking, ...patch }),
                },
              ],
            };
      });
      return;
    }
    // 列表里搜出来、本机没存的预定：先按服务器的样子存一份，再走同一条路。
    const base: BalloonBookingRow = row ?? {
      storeCode: scope.storeCode,
      booking,
      serverRevision: booking.revision,
      sync: "synced",
      confirmedAtMs: null,
    };
    await this.enqueue(
      {
        ...base,
        booking: patch
          ? Object.freeze({
              ...base.booking,
              ...patch,
              updatedAtMs: this.serverNow(),
              updatedByDeviceCode: scope.deviceCode,
              updatedByCashierName: cashier?.name ?? null,
            })
          : base.booking,
        sync: "pending",
      },
      payload,
    );
    void this.flush();
  }

  private enqueue(
    row: BalloonBookingRow,
    payload: BalloonBookingActionPayload,
  ): Promise<void> {
    return this.mutate(() => {
      const seq = this.nextSeq;
      this.nextSeq += 1;
      return {
        upsert: [row],
        enqueue: [
          {
            seq,
            storeCode: row.storeCode,
            bookingGuid: row.booking.bookingGuid,
            actionGuid: this.options.createId(),
            payload,
          },
        ],
      };
    });
  }

  private adopt(booking: BalloonBooking): Promise<void> {
    return this.mutate(() => {
      const storeCode = this.options.scope()?.storeCode;
      return storeCode
        ? this.settledChange(storeCode, booking, this.options.now())
        : null;
    });
  }

  /** 服务器给出了最终样子：还待充气就存成已同步，处理完的本机不再留（姓名电话不多存）。 */
  private settledChange(
    storeCode: string,
    booking: BalloonBooking,
    confirmedAtMs: number,
  ): BalloonBookingChange {
    return booking.status === "Pending"
      ? { upsert: [this.syncedRow(storeCode, booking, confirmedAtMs)] }
      : { remove: [booking.bookingGuid] };
  }

  private pendingOnly(
    storeCode: string,
    booking: BalloonBooking,
    confirmedAtMs: number,
  ): BalloonBookingChange {
    return booking.status === "Pending" && !this.hasQueued(booking.bookingGuid)
      ? { upsert: [this.syncedRow(storeCode, booking, confirmedAtMs)] }
      : {};
  }

  private syncedRow(
    storeCode: string,
    booking: BalloonBooking,
    confirmedAtMs: number,
  ): BalloonBookingRow {
    return {
      storeCode,
      booking,
      serverRevision: booking.revision,
      sync: "synced",
      confirmedAtMs,
    };
  }

  private hasQueued(bookingGuid: string): boolean {
    return this.queue.some((action) => action.bookingGuid === bookingGuid);
  }

  /**
   * 排队执行一次改动：算出要改什么（同步），写库，写成了才改内存。
   * 写库失败时内存保持原样，界面上不会出现「看着存了、重启就没了」的预定。
   */
  private mutate(
    decide: () => BalloonBookingChange | null | Promise<BalloonBookingChange | null>,
  ): Promise<void> {
    const run = this.mutation.then(async () => {
      const change = await decide();
      if (!change) return;
      await this.options.store.apply(change);
      this.commit(change);
      this.publish();
    });
    this.mutation = run.catch(() => undefined);
    return run;
  }

  /** 次序与写库一致：先删，再存，再动队列。 */
  private commit(change: BalloonBookingChange): void {
    const removed = new Set(change.remove ?? []);
    const dequeued = new Set(change.dequeue ?? []);
    const rows = new Map(this.rows);
    for (const bookingGuid of removed) rows.delete(bookingGuid);
    for (const row of change.upsert ?? []) rows.set(row.booking.bookingGuid, row);
    this.rows = rows;
    this.queue = [
      ...this.queue.filter(
        (action) =>
          !removed.has(action.bookingGuid) && !dequeued.has(action.seq),
      ),
      ...(change.enqueue ?? []),
    ];
  }

  private buildSnapshot(): BalloonBookingSnapshot {
    return Object.freeze({
      records: Object.freeze(
        [...this.rows.values()]
          .map(toRecord)
          .sort((left, right) => left.booking.pickupAtMs - right.booking.pickupAtMs),
      ),
      clockOffsetMs: this.clockOffsetMs,
      timeZoneId: this.timeZoneId(),
      notice: this.notice,
    });
  }

  private publish(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        this.report("notify", error);
      }
    }
  }

  private raiseNotice(notice: Omit<BalloonBookingNotice, "id">): void {
    this.noticeSeq += 1;
    this.notice = Object.freeze({ ...notice, id: this.noticeSeq });
    this.publish();
  }

  private applyServerTime(serverTimeMs: number | null, nowMs: number): void {
    if (serverTimeMs === null || !Number.isFinite(serverTimeMs)) return;
    const offset = serverTimeMs - nowMs;
    // 网络快慢会让差值每次都抖一点；一秒以内不算变，免得每次轮询都重画。
    if (Math.abs(offset - this.clockOffsetMs) < 1_000) return;
    this.clockOffsetMs = offset;
    this.publish();
  }

  private setInflationItems(snapshot: BalloonInflationItemSnapshot): void {
    this.inflation = {
      hash: snapshot.hash,
      codes: new Set(snapshot.productCodes.map(codeKey)),
    };
    this.storeTimeZone = snapshot.timeZone;
  }

  private timeZoneId(): string {
    return this.storeTimeZone !== null &&
      this.storeTimeZone.storeCode === this.options.scope()?.storeCode
      ? this.storeTimeZone.id
      : this.options.fallbackTimeZoneId;
  }

  private requireScope(): BalloonBookingScope {
    const scope = this.options.scope();
    if (!scope) throw new Error("BALLOON_BOOKING_DEVICE_NOT_REGISTERED");
    return scope;
  }

  private waitForSettlement(bookingGuid: string): Readonly<{
    promise: Promise<SettleOutcome>;
    cancel(): void;
  }> {
    let finish: (outcome: SettleOutcome) => void = () => undefined;
    const promise = new Promise<SettleOutcome>((resolve) => {
      const timer = this.options.setTimeout(
        () => finish({ kind: "retry-later" }),
        BALLOON_BOOKING_REGISTER_WAIT_MS,
      );
      finish = (outcome) => {
        this.registering.delete(bookingGuid);
        this.options.clearTimeout(timer);
        resolve(outcome);
      };
    });
    this.registering.set(bookingGuid, (outcome) => finish(outcome));
    return { promise, cancel: () => finish({ kind: "retry-later" }) };
  }

  private settle(bookingGuid: string, outcome: SettleOutcome): void {
    this.registering.get(bookingGuid)?.(outcome);
  }

  private report(action: string, error: unknown): void {
    this.options.reportError?.(action, error);
  }
}

function toRecord(row: BalloonBookingRow): BalloonBookingRecord {
  return Object.freeze({ booking: row.booking, sync: row.sync });
}

/** 商品编码不分大小写：主库排序规则就不分。 */
function codeKey(productCode: string): string {
  return productCode.trim().toUpperCase();
}
