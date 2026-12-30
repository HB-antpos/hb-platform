import assert from "node:assert/strict";
import test from "node:test";

import {
  createReceiptQrRuntime,
  type ReceiptQrDisplayPort,
} from "./receipt-qr-runtime";

import type { CustomerDisplayReceiptQrRequest } from "@/features/customer-display/customer-display-coordinator";

const ORDER_GUID = "6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2e";
const TOKEN = "PVB5A3S1KCWH";

class FakeDisplay implements ReceiptQrDisplayPort {
  public readonly requests: CustomerDisplayReceiptQrRequest[] = [];
  public hides = 0;
  public showing = false;
  public result: "shown" | "unavailable" = "shown";
  private readonly listeners = new Set<() => void>();

  public async showReceiptQr(request: CustomerDisplayReceiptQrRequest) {
    this.requests.push(request);
    if (this.result === "shown") this.setShowing(true);
    return this.result;
  }

  public hideReceiptQr() {
    this.hides += 1;
    this.setShowing(false);
    return Promise.resolve(null);
  }

  public isReceiptQrShowing() {
    return this.showing;
  }

  public subscribeReceiptQr(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setShowing(next: boolean) {
    if (this.showing === next) return;
    this.showing = next;
    for (const listener of this.listeners) listener();
  }
}

function harness(
  options: Readonly<{
    stored?: boolean;
    display?: FakeDisplay | null;
    tokens?: (orderGuid: string) => Promise<string>;
  }> = {},
) {
  const local = { value: options.stored ?? false, saves: [] as boolean[] };
  const cashier = { trusted: true };
  const tokenCalls: string[] = [];
  const display = options.display === undefined ? new FakeDisplay() : options.display;
  const runtime = createReceiptQrRuntime({
    tokens: {
      tokenForOrder: async (orderGuid) => {
        tokenCalls.push(orderGuid);
        return options.tokens ? options.tokens(orderGuid) : TOKEN;
      },
    },
    display,
    localSwitch: {
      load: async () => local.value,
      save: async (enabled) => {
        local.saves.push(enabled);
        local.value = enabled;
      },
    },
    hasTrustedCashier: () => cashier.trusted,
  });
  return { runtime, local, cashier, tokenCalls, display };
}

const SHOW = { orderGuid: ORDER_GUID, changeCents: 220, totalCents: 4_780 } as const;

test("开关默认关闭：不显示、不派生令牌，订单上传不带令牌", async () => {
  const { runtime, tokenCalls, display } = harness();
  await runtime.initialize();

  assert.equal(runtime.service.isEnabled(), false);
  assert.equal(await runtime.service.show(SHOW), "unavailable");
  assert.equal(await runtime.orderSyncTokens.tokenForOrder(ORDER_GUID), null);
  assert.deepEqual(tokenCalls, []);
  assert.equal(display?.requests.length, 0);
});

test("启动时用本机持久值初始化；开关打开后上传带令牌、显示用固定域名链接与订单短码", async () => {
  const { runtime, display } = harness({ stored: true });
  assert.equal(runtime.service.isEnabled(), false, "initialize 之前是默认关闭");
  await runtime.initialize();
  assert.equal(runtime.service.isEnabled(), true);

  assert.equal(await runtime.orderSyncTokens.tokenForOrder(ORDER_GUID), TOKEN);
  assert.equal(await runtime.service.show(SHOW), "shown");
  assert.deepEqual(display?.requests, [
    {
      url: "https://hotbargain.vip/r/PVB5A3S1KCWH",
      shortCode: "7F3A9C2E",
      changeCents: 220,
      expectedTotalCents: 4_780,
    },
  ]);
  assert.equal(runtime.service.isShowing(), true);
});

test("设置写穿：save 先落盘再刷新内存值并通知订阅方；关掉开关时立刻收起客显二维码", async () => {
  const { runtime, local, display } = harness();
  await runtime.initialize();
  let notified = 0;
  const unsubscribe = runtime.service.subscribeEnabled(() => {
    notified += 1;
  });

  await runtime.settingStore.save(true);
  assert.deepEqual(local.saves, [true]);
  assert.equal(runtime.service.isEnabled(), true);
  assert.equal(notified, 1);
  assert.equal(await runtime.settingStore.load(), true);

  assert.equal(await runtime.service.show(SHOW), "shown");
  await runtime.settingStore.save(false);
  assert.equal(runtime.service.isEnabled(), false);
  assert.equal(notified, 2);
  assert.equal(display?.hides, 1, "关闭开关时收起正在显示的二维码");
  assert.equal(runtime.service.isShowing(), false);
  assert.equal(await runtime.orderSyncTokens.tokenForOrder(ORDER_GUID), null);

  // 值没变不重复通知；取消订阅后不再通知。
  await runtime.settingStore.save(false);
  assert.equal(notified, 2);
  unsubscribe();
  await runtime.settingStore.save(true);
  assert.equal(notified, 2);
});

test("本机键值写入失败时内存值不变（不会出现界面已开、本机没存上的状态）", async () => {
  const cashier = { trusted: true };
  const runtime = createReceiptQrRuntime({
    tokens: { tokenForOrder: async () => TOKEN },
    display: new FakeDisplay(),
    localSwitch: {
      load: async () => false,
      save: async () => {
        throw new Error("disk full");
      },
    },
    hasTrustedCashier: () => cashier.trusted,
  });
  await runtime.initialize();
  await assert.rejects(runtime.settingStore.save(true));
  assert.equal(runtime.service.isEnabled(), false);
});

test("锁屏 / 未登录、订单号不是 GUID、取不到本机密钥、没有客显时都按没显示处理且不抛出", async () => {
  const locked = harness({ stored: true });
  await locked.runtime.initialize();
  locked.cashier.trusted = false;
  assert.equal(await locked.runtime.service.show(SHOW), "unavailable");
  assert.deepEqual(locked.tokenCalls, [], "锁屏后不派生令牌");

  const invalid = harness({ stored: true });
  await invalid.runtime.initialize();
  assert.equal(
    await invalid.runtime.service.show({ ...SHOW, orderGuid: "payment:1:2" }),
    "unavailable",
  );
  assert.equal(invalid.display?.requests.length, 0);

  const failing = harness({
    stored: true,
    tokens: async () => {
      throw new Error("keychain unavailable");
    },
  });
  await failing.runtime.initialize();
  assert.equal(await failing.runtime.service.show(SHOW), "unavailable");
  assert.equal(failing.display?.requests.length, 0);

  const noDisplay = harness({ stored: true, display: null });
  await noDisplay.runtime.initialize();
  assert.equal(await noDisplay.runtime.service.show(SHOW), "unavailable");
  assert.equal(noDisplay.runtime.service.isShowing(), false);
  await noDisplay.runtime.service.hide();
  // 没有客显也照常随订单上传令牌（开关开着）。
  assert.equal(await noDisplay.runtime.orderSyncTokens.tokenForOrder(ORDER_GUID), TOKEN);
});

test("派生令牌期间开关被关掉或收银员锁屏：不再把二维码推上客显", async () => {
  let release: (token: string) => void = () => undefined;
  const pending = new Promise<string>((resolve) => {
    release = resolve;
  });
  const { runtime, display, cashier } = harness({
    stored: true,
    tokens: () => pending,
  });
  await runtime.initialize();

  const showing = runtime.service.show(SHOW);
  cashier.trusted = false;
  release(TOKEN);
  assert.equal(await showing, "unavailable");
  assert.equal(display?.requests.length, 0);
});

test("客显显示状态订阅透传；客显端失败时返回 unavailable", async () => {
  const display = new FakeDisplay();
  const { runtime } = harness({ stored: true, display });
  await runtime.initialize();
  let changes = 0;
  const unsubscribe = runtime.service.subscribeShowing(() => {
    changes += 1;
  });

  assert.equal(await runtime.service.show(SHOW), "shown");
  assert.equal(changes, 1);
  await runtime.service.hide();
  assert.equal(changes, 2);

  display.result = "unavailable";
  assert.equal(await runtime.service.show(SHOW), "unavailable");
  assert.equal(runtime.service.isShowing(), false);
  unsubscribe();
});
