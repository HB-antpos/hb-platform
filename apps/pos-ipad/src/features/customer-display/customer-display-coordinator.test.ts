import assert from "node:assert/strict";
import test from "node:test";

import {
  CUSTOMER_DISPLAY_RECEIPT_QR_TIMEOUT_MS,
  CustomerDisplayCoordinator,
} from "./customer-display-coordinator";
import type {
  CustomerDisplayFrame,
  CustomerDisplayPublishResult,
} from "./customer-display-publisher";

import type { CartSnapshot } from "@/core/contracts";
import {
  clearCustomerDisplayReceiptQr,
  getCustomerDisplayReceiptQr,
} from "@/core/peripherals/customer-display/receipt-qr-store";

test("初始化和购物车变更只发布 idle/cart，且订阅与销毁均幂等", async () => {
  const cart = new MutableCart(emptyCart());
  const publisher = new RecordingPublisher();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher);

  await coordinator.initialize();
  await coordinator.initialize();
  cart.set(populatedCart());
  await publisher.waitForCount(2);

  assert.deepEqual(
    publisher.frames.map((frame) => frame.mode),
    ["idle", "cart"],
  );
  assert.equal(cart.subscriptions, 1);

  coordinator.destroy();
  coordinator.destroy();
  cart.set(emptyCart());
  await Promise.resolve();
  assert.equal(publisher.frames.length, 2);
});

test("付款、找零和成功状态在订单清车后仍使用最后一个非空购物车", async () => {
  const cart = new MutableCart(populatedCart());
  const publisher = new RecordingPublisher();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher);
  await coordinator.initialize();

  await coordinator.showPayment();
  cart.set(emptyCart());
  await coordinator.showChange(250);
  await coordinator.showSuccess(250);

  assert.deepEqual(
    publisher.frames.map((frame) => [
      frame.mode,
      frame.cart?.actualAmount.cents ?? null,
      frame.changeCents,
    ]),
    [
      ["cart", 1_234, 0],
      ["payment", 1_234, 0],
      ["change", 1_234, 250],
      ["success", 1_234, 250],
    ],
  );
});

test("显式付款状态不会被购物车订阅覆盖，返回购物车后才继续自动发布", async () => {
  const cart = new MutableCart(populatedCart());
  const publisher = new RecordingPublisher();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher);
  await coordinator.initialize();
  await coordinator.showPayment();

  cart.set(populatedCart(2_000));
  await Promise.resolve();
  assert.deepEqual(
    publisher.frames.map((frame) => frame.mode),
    ["cart", "payment"],
  );

  await coordinator.showCart();
  assert.deepEqual(
    publisher.frames.map((frame) => [frame.mode, frame.cart?.actualAmount.cents]),
    [
      ["cart", 1_234],
      ["payment", 1_234],
      ["cart", 2_000],
    ],
  );
});

test("会话失效时立即发布不含上一笔交易和广告的 idle 快照", async () => {
  const cart = new MutableCart(populatedCart());
  const publisher = new RecordingPublisher();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher);
  await coordinator.initialize();
  await coordinator.setAdvert({
    kind: "image",
    localUri: "file:///cache/customer-display/ad.jpg",
  });
  await coordinator.showSuccess(250);

  await coordinator.clearSensitiveContent();

  const cleared = publisher.frames.at(-1);
  assert.equal(cleared?.mode, "idle");
  assert.equal(cleared?.cart, null);
  assert.equal(cleared?.changeCents, 0);
  assert.equal(cleared?.advert, null);
});

test("锁屏清屏可保留广告：之后的广告帧和刷新都不带保留的购物车，重新登录后才放回", async () => {
  // 手动锁屏不清购物车：这里的购物车全程都有商品。
  const cart = new MutableCart(populatedCart());
  const publisher = new RecordingPublisher();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher);
  const slots: string[] = [];
  coordinator.setAdvertSlotListener((slot) => slots.push(slot));
  await coordinator.initialize();
  const firstAdvert = {
    kind: "image" as const,
    localUri: "file:///cache/customer-display/ad-1.jpg",
  };
  const secondAdvert = {
    kind: "image" as const,
    localUri: "file:///cache/customer-display/ad-2.jpg",
  };
  await coordinator.setAdvert(firstAdvert);

  await coordinator.clearSensitiveContent({ keepAdvert: true });
  const locked = publisher.frames.at(-1);
  assert.equal(locked?.mode, "idle");
  assert.equal(locked?.cart, null);
  assert.deepEqual(locked?.advert, firstAdvert);
  // 没有购物车 = 空闲全屏广告位。
  assert.deepEqual(slots, ["checkout", "idle"]);

  // 登录页期间轮播换条、缩略图晚到刷新：都不能把保留的购物车带回客显。
  await coordinator.setAdvert(secondAdvert);
  assert.equal(publisher.frames.at(-1)?.cart, null);
  assert.deepEqual(publisher.frames.at(-1)?.advert, secondAdvert);
  await coordinator.refresh();
  assert.equal(publisher.frames.at(-1)?.cart, null);
  assert.equal(publisher.frames.at(-1)?.mode, "idle");

  // 重新登录：购物车回到客显，广告位回到收银右侧位；再调一次什么都不做。
  await coordinator.revealCart();
  const resumed = publisher.frames.at(-1);
  assert.equal(resumed?.mode, "cart");
  assert.equal(resumed?.cart?.actualAmount.cents, 1_234);
  assert.deepEqual(resumed?.advert, secondAdvert);
  assert.deepEqual(slots, ["checkout", "idle", "checkout"]);
  assert.equal(coordinator.revealCart(), null);
});

test("连广告一起清屏后，晚到的广告帧同样不带保留的购物车", async () => {
  const cart = new MutableCart(populatedCart());
  const publisher = new RecordingPublisher();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher);
  await coordinator.initialize();

  await coordinator.clearSensitiveContent();
  // 停播前已在途的广告刷新可能在清屏之后才回来。
  await coordinator.setAdvert({
    kind: "image",
    localUri: "file:///cache/customer-display/ad.jpg",
  });
  assert.equal(publisher.frames.at(-1)?.cart, null);

  // 主屏明确重新展示后恢复跟随购物车。
  await coordinator.showCart();
  assert.equal(publisher.frames.at(-1)?.mode, "cart");
  assert.equal(publisher.frames.at(-1)?.cart?.actualAmount.cents, 1_234);
});

test("未初始化或没有清屏过时 revealCart 什么都不做", async () => {
  const cart = new MutableCart(populatedCart());
  const publisher = new RecordingPublisher();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher);
  assert.equal(coordinator.revealCart(), null);
  await coordinator.initialize();
  assert.equal(coordinator.revealCart(), null);
  assert.equal(publisher.frames.length, 1);
  coordinator.destroy();
});

test("广告位随展示购物车是否有商品行变化，只在变化时通知；付款与成功沿用最后非空购物车", async () => {
  const cart = new MutableCart(emptyCart());
  const publisher = new RecordingPublisher();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher);
  const slots: string[] = [];
  coordinator.setAdvertSlotListener((slot) => slots.push(slot));

  await coordinator.initialize();
  assert.deepEqual(slots, ["idle"]);

  cart.set(populatedCart());
  await publisher.waitForCount(2);
  cart.set(populatedCart(2_000));
  await publisher.waitForCount(3);
  assert.deepEqual(slots, ["idle", "checkout"]);

  await coordinator.showPayment();
  cart.set(emptyCart());
  await coordinator.showSuccess(0);
  assert.deepEqual(slots, ["idle", "checkout"]);

  // 主屏明确开始下一笔：空购物车回到空闲位。
  await coordinator.showCart();
  assert.deepEqual(slots, ["idle", "checkout", "idle"]);
});

test("监听器抛错不影响发布，清屏回到空闲位，取消监听后不再通知", async () => {
  const cart = new MutableCart(populatedCart());
  const publisher = new RecordingPublisher();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher);
  const slots: string[] = [];
  coordinator.setAdvertSlotListener((slot) => {
    slots.push(slot);
    throw new Error("playback exploded");
  });

  await coordinator.initialize();
  assert.equal(publisher.frames.length, 1);
  assert.deepEqual(slots, ["checkout"]);

  await coordinator.clearSensitiveContent();
  assert.deepEqual(slots, ["checkout", "idle"]);
  assert.equal(publisher.frames.length, 2);

  // 取消监听后不再通知。
  coordinator.setAdvertSlotListener(null);
  cart.set(populatedCart());
  await publisher.waitForCount(3);
  assert.deepEqual(slots, ["checkout", "idle"]);
});

test("refresh 重发当前画面且不重复通知广告位", async () => {
  const cart = new MutableCart(populatedCart());
  const publisher = new RecordingPublisher();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher);
  const slots: string[] = [];
  coordinator.setAdvertSlotListener((slot) => slots.push(slot));
  await coordinator.initialize();
  await coordinator.refresh();
  assert.equal(publisher.frames.length, 2);
  assert.deepEqual(slots, ["checkout"]);
});

const RECEIPT_QR = {
  url: "https://hotbargain.vip/r/PVB5A3S1KCWH",
  shortCode: "7F3A9C2E",
  changeCents: 220,
  expectedTotalCents: 1_234,
} as const;

/** 已付款并清车后的协调器：客显回到 idle，手里保留着这一单的明细。 */
async function paidAndCleared(options: { timers?: ManualTimers } = {}) {
  clearCustomerDisplayReceiptQr();
  const cart = new MutableCart(populatedCart());
  const publisher = new RecordingPublisher();
  const timers = options.timers ?? new ManualTimers();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher, {
    setTimer: (callback, delayMs) => timers.set(callback, delayMs),
    clearTimer: (handle) => timers.clear(handle),
  });
  await coordinator.initialize();
  cart.set(emptyCart());
  await publisher.waitForCount(2);
  return { cart, publisher, coordinator, timers };
}

test("小票二维码：不点按钮时付款清车后客显直接回 idle，侧通道为空（行为与原来一致）", async () => {
  const { publisher, coordinator } = await paidAndCleared();
  assert.deepEqual(
    publisher.frames.map((frame) => frame.mode),
    ["cart", "idle"],
  );
  assert.equal(coordinator.isReceiptQrShowing(), false);
  assert.equal(getCustomerDisplayReceiptQr(), null);
  assert.equal(coordinator.hideReceiptQr(), null, "没在显示时收起是空操作");
  assert.equal(publisher.frames.length, 2);
});

test("小票二维码：点击后发布 success（沿用本单明细与找零），链接只进 JS 侧通道；再点一次收起并回到 idle", async () => {
  const { publisher, coordinator } = await paidAndCleared();
  const states: boolean[] = [];
  const unsubscribe = coordinator.subscribeReceiptQr(() => {
    states.push(coordinator.isReceiptQrShowing());
  });

  assert.equal(await coordinator.showReceiptQr(RECEIPT_QR), "shown");
  const shown = publisher.frames.at(-1)!;
  assert.equal(shown.mode, "success");
  assert.equal(shown.cart?.actualAmount.cents, 1_234);
  assert.equal(shown.changeCents, 220);
  // 快照帧里没有任何链接 / 令牌字段（原生白名单之外的字段会被丢掉，也不该经过原生）。
  assert.doesNotMatch(JSON.stringify(shown), /hotbargain|PVB5A3S1KCWH/u);
  assert.deepEqual(getCustomerDisplayReceiptQr(), {
    url: RECEIPT_QR.url,
    shortCode: RECEIPT_QR.shortCode,
  });
  assert.equal(coordinator.isReceiptQrShowing(), true);

  await coordinator.hideReceiptQr();
  const hidden = publisher.frames.at(-1)!;
  assert.equal(hidden.mode, "idle");
  assert.equal(hidden.changeCents, 0);
  assert.equal(getCustomerDisplayReceiptQr(), null);
  assert.equal(coordinator.isReceiptQrShowing(), false);
  assert.deepEqual(states, [true, false]);
  unsubscribe();
});

test("小票二维码：显示满 60 秒自动收起；手动收起后旧定时器不再生效", async () => {
  const timers = new ManualTimers();
  const { publisher, coordinator } = await paidAndCleared({ timers });

  await coordinator.showReceiptQr(RECEIPT_QR);
  assert.deepEqual(timers.pendingDelays(), [CUSTOMER_DISPLAY_RECEIPT_QR_TIMEOUT_MS]);
  assert.equal(CUSTOMER_DISPLAY_RECEIPT_QR_TIMEOUT_MS, 60_000);

  timers.fireAll();
  await publisher.waitForCount(4);
  assert.equal(publisher.frames.at(-1)?.mode, "idle");
  assert.equal(coordinator.isReceiptQrShowing(), false);
  assert.equal(getCustomerDisplayReceiptQr(), null);

  // 再显示一次后手动收起：定时器被取消。
  await coordinator.showReceiptQr(RECEIPT_QR);
  await coordinator.hideReceiptQr();
  assert.deepEqual(timers.pendingDelays(), []);
});

test("小票二维码：购物车出现新商品（下一单开始）时自动收起并回到购物车；空购物车通知不影响显示", async () => {
  const { cart, publisher, coordinator } = await paidAndCleared();
  await coordinator.showReceiptQr(RECEIPT_QR);
  const framesWhileShowing = publisher.frames.length;

  // 清车类通知（购物车仍为空）不收起。
  cart.set(emptyCart());
  await Promise.resolve();
  assert.equal(publisher.frames.length, framesWhileShowing);
  assert.equal(coordinator.isReceiptQrShowing(), true);

  cart.set(populatedCart(2_000));
  await publisher.waitForCount(framesWhileShowing + 1);
  const next = publisher.frames.at(-1)!;
  assert.equal(next.mode, "cart");
  assert.equal(next.cart?.actualAmount.cents, 2_000);
  assert.equal(next.changeCents, 0);
  assert.equal(coordinator.isReceiptQrShowing(), false);
  assert.equal(getCustomerDisplayReceiptQr(), null);
});

test("小票二维码：明细对不上、没有上一单或下一单已开始时不显示，客显与侧通道都不动", async () => {
  const { cart, publisher, coordinator } = await paidAndCleared();
  const before = publisher.frames.length;

  // 金额与客显保留的上一单不一致（例如恢复中心补完成的旧单）。
  assert.equal(
    await coordinator.showReceiptQr({ ...RECEIPT_QR, expectedTotalCents: 9_999 }),
    "unavailable",
  );
  // 下一单已经开始。
  cart.set(populatedCart(1_234));
  await publisher.waitForCount(before + 1);
  assert.equal(await coordinator.showReceiptQr(RECEIPT_QR), "unavailable");
  assert.equal(publisher.frames.at(-1)?.mode, "cart");
  assert.equal(getCustomerDisplayReceiptQr(), null);
  assert.equal(coordinator.isReceiptQrShowing(), false);

  // 清屏后客显不再保留任何上一单。
  cart.set(emptyCart());
  await coordinator.clearSensitiveContent();
  assert.equal(await coordinator.showReceiptQr(RECEIPT_QR), "unavailable");
  assert.equal(getCustomerDisplayReceiptQr(), null);
});

test("小票二维码：锁屏清屏、协调器销毁、显式切换其它阶段都会清空侧通道并结束显示", async () => {
  const locked = await paidAndCleared();
  await locked.coordinator.showReceiptQr(RECEIPT_QR);
  await locked.coordinator.clearSensitiveContent();
  assert.equal(getCustomerDisplayReceiptQr(), null);
  assert.equal(locked.coordinator.isReceiptQrShowing(), false);
  assert.equal(locked.publisher.frames.at(-1)?.cart, null);
  assert.deepEqual(locked.timers.pendingDelays(), []);

  const destroyed = await paidAndCleared();
  await destroyed.coordinator.showReceiptQr(RECEIPT_QR);
  destroyed.coordinator.destroy();
  assert.equal(getCustomerDisplayReceiptQr(), null);
  assert.equal(destroyed.coordinator.isReceiptQrShowing(), false);
  assert.deepEqual(destroyed.timers.pendingDelays(), []);

  // 未初始化 / 已销毁的协调器清屏会抛错，但侧通道仍然先被清空。
  assert.throws(() => destroyed.coordinator.clearSensitiveContent());

  const switched = await paidAndCleared();
  await switched.coordinator.showReceiptQr(RECEIPT_QR);
  await switched.coordinator.showSuccess(0);
  assert.equal(getCustomerDisplayReceiptQr(), null, "普通 success 不带二维码");
  assert.equal(switched.coordinator.isReceiptQrShowing(), false);
});

test("小票二维码：客显发布失败时不停在「正在显示」，侧通道清空并回到跟随购物车", async () => {
  clearCustomerDisplayReceiptQr();
  const cart = new MutableCart(populatedCart());
  const publisher = new RecordingPublisher();
  const coordinator = new CustomerDisplayCoordinator(cart, publisher, {
    setTimer: () => "timer",
    clearTimer: () => undefined,
  });
  await coordinator.initialize();
  cart.set(emptyCart());
  await publisher.waitForCount(2);

  publisher.failNext = true;
  assert.equal(await coordinator.showReceiptQr(RECEIPT_QR), "unavailable");
  assert.equal(coordinator.isReceiptQrShowing(), false);
  assert.equal(getCustomerDisplayReceiptQr(), null);
  await publisher.waitForCount(4);
  assert.equal(publisher.frames.at(-1)?.mode, "idle");
});

/** 手动推进的定时器：断言 60 秒自动收起而不用真等。 */
class ManualTimers {
  private nextHandle = 1;
  private readonly pending = new Map<
    number,
    Readonly<{ callback: () => void; delayMs: number }>
  >();

  public set(callback: () => void, delayMs: number): number {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.pending.set(handle, { callback, delayMs });
    return handle;
  }

  public clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }

  public pendingDelays(): number[] {
    return [...this.pending.values()].map((timer) => timer.delayMs);
  }

  public fireAll(): void {
    const timers = [...this.pending.values()];
    this.pending.clear();
    for (const timer of timers) timer.callback();
  }
}

class MutableCart {
  private readonly listeners = new Set<() => void>();
  public subscriptions = 0;

  public constructor(private current: CartSnapshot) {}

  public getSnapshot(): CartSnapshot {
    return this.current;
  }

  public subscribe(listener: () => void): () => void {
    this.subscriptions += 1;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public set(snapshot: CartSnapshot): void {
    this.current = snapshot;
    for (const listener of this.listeners) listener();
  }
}

class RecordingPublisher {
  public readonly frames: CustomerDisplayFrame[] = [];
  private readonly waiters: Readonly<{
    count: number;
    resolve(): void;
  }>[] = [];

  /** 置 true 后下一次发布返回 failed（模拟客显桥接拒收）。 */
  public failNext = false;

  public async publish(
    frame: CustomerDisplayFrame,
  ): Promise<CustomerDisplayPublishResult> {
    this.frames.push(frame);
    this.resolveWaiters();
    if (this.failNext) {
      this.failNext = false;
      return {
        status: "failed",
        revision: this.frames.length,
        errorCode: "DISPLAY_PUBLISH_FAILED",
      };
    }
    return {
      status: "published",
      revision: this.frames.length,
    };
  }

  public waitForCount(count: number): Promise<void> {
    if (this.frames.length >= count) return Promise.resolve();
    return new Promise((resolve) => {
      this.waiters.push({ count, resolve });
    });
  }

  private resolveWaiters(): void {
    for (let index = this.waiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.waiters[index];
      if (waiter && this.frames.length >= waiter.count) {
        this.waiters.splice(index, 1);
        waiter.resolve();
      }
    }
  }
}

function emptyCart(): CartSnapshot {
  return {
    revision: 1,
    mode: "sale",
    lines: [],
    subtotal: { currency: "AUD", cents: 0 },
    discount: { currency: "AUD", cents: 0 },
    actualAmount: { currency: "AUD", cents: 0 },
  };
}

function populatedCart(cents = 1_234): CartSnapshot {
  return {
    revision: cents,
    mode: "sale",
    lines: [
      {
        lineId: "line-1",
        productCode: "P-1",
        itemNumber: "I-1",
        lookupCode: "930000000001",
        displayName: "Tea",
        quantity: "2",
        unitPrice: { currency: "AUD", cents: 667 },
        discount: { currency: "AUD", cents: 100 },
        actualAmount: { currency: "AUD", cents },
        priceSource: "catalog",
        syncProvenance: { referenceCode: null, priceSource: 0 },
        kind: "sale",
        returnSourceKey: null,
        originalOrderGuid: null,
        originalOrderDetailGuid: null,
      },
    ],
    subtotal: { currency: "AUD", cents: cents + 100 },
    discount: { currency: "AUD", cents: 100 },
    actualAmount: { currency: "AUD", cents },
  };
}
