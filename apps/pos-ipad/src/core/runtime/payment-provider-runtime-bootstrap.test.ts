import assert from "node:assert/strict";
import test from "node:test";

import type { SquareDirectGateway } from "../../features/payments/square/direct";
import type { VoucherProtectedTokenPort } from "../../features/payments/voucher";
import type { HbposTransport } from "../api";

import {
  createPaymentProviderRuntimeBootstrap,
  MANUAL_CARD_FALLBACK_GRACE_MS,
} from "./payment-provider-runtime-bootstrap";
import type { PosLinkState } from "./pos-link-state";

const transport = {} as HbposTransport;
const voucherTokens = {} as VoucherProtectedTokenPort;

test("持久化成功后更新共享快照，原 provider registry 即时切换且仍可恢复旧卡支付", async () => {
  let methods = { useManualCard: false, giftCardEnabled: false };
  const bootstrap = await createPaymentProviderRuntimeBootstrap({
    transport, voucherProtectedTokens: voucherTokens, readPaymentMethods: () => methods,
    extra: { provider: "square", square: { environment: "Sandbox", deviceId: "SQ", locationId: "LOC" } },
  });
  assert.equal(bootstrap.providers.getAvailability("square").available, true);
  methods = { useManualCard: true, giftCardEnabled: true };
  assert.equal(bootstrap.providers.getAvailability("square").available, false);
  assert.equal(bootstrap.providers.getAvailability("manual-card").available, true);
  assert.equal(bootstrap.providers.getAvailability("voucher").available, true);
  assert.equal(bootstrap.providers.get("square").provider, "square");
  methods = { useManualCard: false, giftCardEnabled: false };
  assert.equal(bootstrap.providers.getAvailability("square").available, true);
  assert.equal(bootstrap.providers.getAvailability("manual-card").available, false);
});

test("Square 直连只包住 Square 的请求；进付款页时按当前收款方式决定领令牌还是只补登", async () => {
  let methods = { useManualCard: false, giftCardEnabled: false };
  const wrapped: unknown[] = [];
  const warmUps: (string | null)[] = [];
  let enabled = true;
  const squareDirect = {
    isEnabled: () => enabled,
    wrap: (value: HbposTransport) => {
      wrapped.push(value);
      return value;
    },
    referenceForNewAttempt: (attemptId: string) => `REF-${attemptId}`,
    warmUp: async (environment: string | null) => {
      warmUps.push(environment);
      throw new Error("后台准备失败不能影响付款页");
    },
  } as unknown as SquareDirectGateway;
  const extra = {
    provider: "square",
    square: { environment: "sandbox", deviceId: "SQ", locationId: "LOC" },
    linkly: { environment: "Sandbox" },
  } as const;
  const bootstrap = await createPaymentProviderRuntimeBootstrap({
    transport, voucherProtectedTokens: voucherTokens, readPaymentMethods: () => methods, extra, squareDirect,
  });
  assert.deepEqual(wrapped, [transport]);
  assert.equal(bootstrap.providers.get("square").requestReferenceForNewAttempt?.("attempt-1"), "REF-attempt-1");
  assert.equal(bootstrap.isSquareDirectEnabled?.(), true);
  enabled = false;
  assert.equal(bootstrap.isSquareDirectEnabled?.(), false, "每次都读当前开关，不缓存");
  bootstrap.prepareSquareDirect?.();
  methods = { useManualCard: true, giftCardEnabled: false };
  bootstrap.prepareSquareDirect?.();
  const linkly = await createPaymentProviderRuntimeBootstrap({
    transport, voucherProtectedTokens: voucherTokens, extra: { ...extra, provider: "linkly-cloud" }, squareDirect,
  });
  linkly.prepareSquareDirect?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(warmUps, ["Sandbox", null, null]);

  // 没装直连时一切照旧：不取引用号，预热什么也不做。
  const plain = await createPaymentProviderRuntimeBootstrap({ transport, voucherProtectedTokens: voucherTokens, extra });
  assert.equal(plain.providers.get("square").requestReferenceForNewAttempt?.("attempt-1"), null);
  assert.equal(plain.isSquareDirectEnabled?.(), false);
  plain.prepareSquareDirect?.();
});

test("断线退款按本机配置的 Square 环境核对；改用别的刷卡方式后，以前的 Square 付款仍能退", async () => {
  const asked: unknown[] = [];
  let refundEnabled = true;
  const squareDirect = {
    isEnabled: () => true,
    isRefundEnabled: () => refundEnabled,
    canRefundToCard: async (input: unknown) => {
      asked.push(input);
      return true;
    },
    wrap: (value: HbposTransport) => value,
  } as unknown as SquareDirectGateway;
  const square = { environment: "sandbox", deviceId: "SQ", locationId: "LOC" };
  const create = (extra: Parameters<typeof createPaymentProviderRuntimeBootstrap>[0]["extra"], direct = true) =>
    createPaymentProviderRuntimeBootstrap({
      transport, voucherProtectedTokens: voucherTokens, extra, ...(direct ? { squareDirect } : {}),
    });

  for (const provider of ["square", "linkly-cloud"] as const) {
    const bootstrap = await create({ provider, square, linkly: { environment: "Sandbox" } });
    assert.equal(bootstrap.squareDirectUploads, squareDirect);
    assert.equal(bootstrap.squareOfflineRefund?.isEnabled(), true);
    refundEnabled = false;
    assert.equal(bootstrap.squareOfflineRefund?.isEnabled(), false, "每次都读当前开关，不缓存");
    refundEnabled = true;
    assert.equal(
      await bootstrap.squareOfflineRefund?.canRefundToCard({ paymentId: provider, remainingCents: 250 }),
      true,
    );
  }
  assert.deepEqual(asked, [
    { environment: "Sandbox", paymentId: "square", remainingCents: 250 },
    { environment: "Sandbox", paymentId: "linkly-cloud", remainingCents: 250 },
  ]);

  // 没配置 Square：不知道该查哪个环境，不能断线退卡；以前直连留下的仍要登记、认领。
  const withoutSquare = await create({ provider: "linkly-cloud", linkly: { environment: "Sandbox" } });
  assert.equal(withoutSquare.squareOfflineRefund, undefined);
  assert.equal(withoutSquare.squareDirectUploads, squareDirect);
  const plain = await create({ provider: "square", square }, false);
  assert.equal(plain.squareOfflineRefund, undefined);
  assert.equal(plain.squareDirectUploads, undefined);
});

test("手动刷卡替换已配置信用卡，购物券独立启用；分期禁止手动刷卡", async () => {
  for (const giftCardEnabled of [false, true]) {
    for (const allowManualCard of [false, true]) {
      const bootstrap = await createPaymentProviderRuntimeBootstrap({
        transport, voucherProtectedTokens: voucherTokens,
        paymentMethods: { useManualCard: true, giftCardEnabled },
        allowManualCard,
        extra: { provider: "square", square: { environment: "Sandbox", deviceId: "SQ", locationId: "LOC" }, linkly: { environment: "Sandbox" } },
      });
      assert.equal(bootstrap.providers.getAvailability("square").available, false);
      assert.equal(bootstrap.providers.getAvailability("linkly-cloud").available, false);
      assert.equal(bootstrap.providers.getAvailability("manual-card").available, allowManualCard);
      assert.equal(bootstrap.providers.getAvailability("voucher").available, giftCardEnabled);
      assert.equal(bootstrap.providers.get("square").provider, "square");
    }
  }
});

test("provider bootstrap 对缺失公开配置返回稳定 unavailable，不触碰网络", async () => {
  const bootstrap = await createPaymentProviderRuntimeBootstrap({
    transport,
    extra: undefined,
    voucherProtectedTokens: voucherTokens,
  });

  assert.deepEqual(bootstrap.providers.listAvailability(), [
    {
      provider: "square",
      available: false,
      blocker: "SQUARE_CONFIGURATION_MISSING",
    },
    {
      provider: "linkly-cloud",
      available: false,
      blocker: "LINKLY_CONFIGURATION_MISSING",
    },
    {
      provider: "voucher",
      available: false,
      blocker: "VOUCHER_CONFIGURATION_DISABLED",
    },
    { provider: "manual-card", available: false, blocker: "MANUAL_CARD_CONFIGURATION_DISABLED" },
    // Zeller 适配器总是注册着（供恢复已有交易），但设置里没有选中它，新付款不可用。
    { provider: "zeller", available: false, blocker: "PAYMENT_PROVIDER_UNKNOWN" },
  ]);
  assert.equal(
    bootstrap.createLinklyOperator({
      attempts: {} as never,
      acknowledgements: {} as never,
      trustedSession: {} as never,
      permissions: {} as never,
    }),
    null,
  );
  // 开关只控制新支付，已收购物券仍须保留恢复与撤销能力。
  assert.equal(bootstrap.voucherApprovedPurchaseRelease.status, "available");
  assert.equal(bootstrap.providers.get("voucher").provider, "voucher");
  assert.equal(bootstrap.providers.get("manual-card").provider, "manual-card");
});

test("bootstrap 仅在合法且可用的 Linkly 环境创建 operator，并一次性绑定 Voucher 上下文", async () => {
  const bootstrap = await createPaymentProviderRuntimeBootstrap({
    paymentMethods: { useManualCard: false, giftCardEnabled: true },
    transport,
    extra: {
      provider: "square",
      square: {
        environment: "Sandbox",
        deviceId: "square-device",
        locationId: "square-location",
      },
      linkly: { environment: "Sandbox" },
      voucher: { enabled: true },
    },
    voucherProtectedTokens: voucherTokens,
  });

  assert.deepEqual(
    bootstrap.providers
      .listAvailability()
      .map(({ provider, available }) => ({ provider, available })),
    [
      { provider: "square", available: true },
      { provider: "linkly-cloud", available: false },
      { provider: "voucher", available: true },
      { provider: "manual-card", available: false },
      { provider: "zeller", available: false },
    ],
  );
  assert.deepEqual(
    bootstrap.configurationAvailability
      .listAvailability()
      .map(({ provider, available }) => ({ provider, available })),
    [
      { provider: "square", available: true },
      { provider: "linkly-cloud", available: true },
      { provider: "voucher", available: true },
      { provider: "manual-card", available: true },
      // 配置层面 Zeller 恒为可用（它没有要读取的公开配置）；是否放行新付款由上面的通道选择决定。
      { provider: "zeller", available: true },
    ],
  );
  assert.ok(
    bootstrap.createLinklyOperator({
      attempts: {} as never,
      acknowledgements: {} as never,
      trustedSession: {
        assertActive() {},
      },
      permissions: {
        assert() {},
      },
    }),
  );
  assert.ok(bootstrap.linklyPaymentSelection);
  assert.equal(
    bootstrap.linklyTerminals?.port,
    bootstrap.linklyPaymentSelection,
  );
  assert.equal(
    bootstrap.voucherApprovedPurchaseRelease.status,
    "available",
  );
  assert.deepEqual(
    Object.keys(bootstrap.voucherApprovedPurchaseRelease).sort(),
    ["release", "status"],
  );

  bootstrap.bindVoucherContextProvider(async () => ({
    storeCode: "S001",
    cashierId: "cashier-1",
    voucherCode: "private",
    refundReason: null,
  }));
  assert.throws(
    () =>
      bootstrap.bindVoucherContextProvider(async () => ({
        storeCode: "S001",
        cashierId: "cashier-1",
        voucherCode: "other",
        refundReason: null,
      })),
    /already bound/i,
  );
});

test("双卡终端均已配置但未显式选择时，新支付全部失败关闭，旧 provider 仍保留恢复能力", async () => {
  const bootstrap = await createPaymentProviderRuntimeBootstrap({
    transport,
    extra: {
      square: {
        environment: "Sandbox",
        deviceId: "square-device",
        locationId: "square-location",
      },
      linkly: { environment: "Sandbox" },
    },
    voucherProtectedTokens: voucherTokens,
  });

  assert.deepEqual(
    bootstrap.providers.listAvailability().slice(0, 2),
    [
      {
        provider: "square",
        available: false,
        blocker: "PAYMENT_PROVIDER_UNKNOWN",
      },
      {
        provider: "linkly-cloud",
        available: false,
        blocker: "PAYMENT_PROVIDER_UNKNOWN",
      },
    ],
  );
  assert.equal(
    bootstrap.configurationAvailability.getAvailability("square")
      .available,
    true,
  );
  assert.equal(
    bootstrap.configurationAvailability.getAvailability("linkly-cloud")
      .available,
    true,
  );
  assert.equal(bootstrap.providers.get("square").provider, "square");
  assert.equal(
    bootstrap.providers.get("linkly-cloud").provider,
    "linkly-cloud",
  );
});

test("设置里选中 Zeller：只有 Zeller 可以收新的刷卡，启动时就请求加载 Zeller SDK", async () => {
  let requested = 0;
  const bootstrap = await createPaymentProviderRuntimeBootstrap({
    paymentMethods: { useManualCard: false, giftCardEnabled: false },
    transport,
    extra: { provider: "zeller", linkly: { environment: "Sandbox" } },
    voucherProtectedTokens: voucherTokens,
    zellerTerminals: { current: () => null, request: () => { requested += 1; } },
  });

  assert.equal(requested, 1);
  assert.deepEqual(bootstrap.providers.getAvailability("zeller"), {
    provider: "zeller",
    available: true,
    blocker: null,
  });
  // 同一时间只有一家刷卡通道：Linkly 即使配置完好也不接新付款。
  assert.deepEqual(bootstrap.providers.getAvailability("linkly-cloud"), {
    provider: "linkly-cloud",
    available: false,
    blocker: "PAYMENT_PROVIDER_UNKNOWN",
  });
  // 旧付款的恢复不受选择影响：原通道的适配器始终取得到。
  assert.equal(bootstrap.providers.get("linkly-cloud").provider, "linkly-cloud");
  assert.equal(bootstrap.providers.get("zeller").provider, "zeller");
});

test("开启手动刷卡后 Zeller 与其他刷卡机一样让位；没选中 Zeller 时不请求加载 SDK", async () => {
  let requested = 0;
  const terminals = { current: () => null, request: () => { requested += 1; } };
  const manual = await createPaymentProviderRuntimeBootstrap({
    paymentMethods: { useManualCard: true, giftCardEnabled: false },
    transport,
    extra: { provider: "zeller" },
    voucherProtectedTokens: voucherTokens,
    zellerTerminals: terminals,
  });
  assert.equal(manual.providers.getAvailability("zeller").available, false);
  assert.equal(manual.providers.getAvailability("manual-card").available, true);

  requested = 0;
  const square = await createPaymentProviderRuntimeBootstrap({
    transport,
    extra: {
      provider: "square",
      square: { environment: "Sandbox", deviceId: "square-device", locationId: "square-location" },
    },
    voucherProtectedTokens: voucherTokens,
    zellerTerminals: terminals,
  });
  assert.equal(requested, 0);
  assert.equal(square.providers.getAvailability("zeller").available, false);
});

test("有网络但服务器断开：Zeller 照常，购物券禁用并写明原因；没有网络：Zeller 也禁用，放出手动刷卡兜底", async () => {
  let link: PosLinkState = "online";
  const bootstrap = await createPaymentProviderRuntimeBootstrap({
    transport,
    voucherProtectedTokens: voucherTokens,
    paymentMethods: { useManualCard: false, giftCardEnabled: true },
    extra: { provider: "zeller" },
    zellerTerminals: { current: () => null, request: () => undefined },
    readLinkState: () => link,
  });
  const read = () => ({
    zeller: bootstrap.providers.getAvailability("zeller"),
    voucher: bootstrap.providers.getAvailability("voucher"),
    manual: bootstrap.providers.getAvailability("manual-card"),
  });

  assert.equal(read().zeller.available, true);
  assert.equal(read().voucher.available, true);
  assert.equal(read().manual.available, false, "在线时设置没开手动刷卡就没有");

  link = "server-unreachable";
  assert.equal(read().zeller.available, true, "Zeller 不经我们的服务器");
  assert.deepEqual(read().voucher, { provider: "voucher", available: false, blocker: "SERVER_UNREACHABLE" });
  assert.equal(read().manual.available, false, "刷卡机还能用，不需要兜底");

  link = "no-network";
  assert.deepEqual(read().zeller, { provider: "zeller", available: false, blocker: "NETWORK_UNAVAILABLE" });
  assert.deepEqual(read().voucher, { provider: "voucher", available: false, blocker: "NETWORK_UNAVAILABLE" });
  assert.deepEqual(read().manual, { provider: "manual-card", available: true, blocker: null });
  // 列表与单项结论一致：付款页按钮读的是列表。
  assert.deepEqual(
    bootstrap.providers.listAvailableProviders(),
    ["manual-card"],
  );
  // 退款路由不看联网状态：Zeller 原付款仍按「本机选的是 Zeller」处理。
  assert.equal(bootstrap.providers.getSelectionAvailability?.("zeller").available, true);
  // 旧付款的恢复不受影响。
  assert.equal(bootstrap.providers.get("zeller").provider, "zeller");

  link = "checking";
  assert.equal(read().zeller.available, true, "检查中不禁用");
  assert.equal(read().voucher.available, true);
});

test("服务器断开时 Square 只有直连就绪才可用；没开直连就禁用并放出手动刷卡", async () => {
  let link: PosLinkState = "server-unreachable";
  let directReady = true;
  const asked: (string | null)[] = [];
  const squareDirect = {
    isEnabled: () => true,
    wrap: (value: HbposTransport) => value,
    canChargeWithoutServer: (environment: string | null) => {
      asked.push(environment);
      return directReady;
    },
  } as unknown as SquareDirectGateway;
  const bootstrap = await createPaymentProviderRuntimeBootstrap({
    transport,
    voucherProtectedTokens: voucherTokens,
    paymentMethods: { useManualCard: false, giftCardEnabled: false },
    extra: { provider: "square", square: { environment: "Sandbox", deviceId: "SQ", locationId: "LOC" } },
    squareDirect,
    readLinkState: () => link,
  });

  assert.equal(bootstrap.providers.getAvailability("square").available, true);
  assert.deepEqual(asked, ["Sandbox"], "按本机配置的 Square 环境查令牌");
  assert.equal(bootstrap.providers.getAvailability("manual-card").available, false);

  directReady = false;
  assert.deepEqual(bootstrap.providers.getAvailability("square"), {
    provider: "square", available: false, blocker: "SERVER_UNREACHABLE",
  });
  assert.equal(bootstrap.providers.getAvailability("manual-card").available, true);

  // 没有网络时直连也刷不了。
  directReady = true;
  link = "no-network";
  assert.deepEqual(bootstrap.providers.getAvailability("square"), {
    provider: "square", available: false, blocker: "NETWORK_UNAVAILABLE",
  });

  // 没装直连：服务器断开时 Square 一律不可用。
  link = "server-unreachable";
  const plain = await createPaymentProviderRuntimeBootstrap({
    transport,
    voucherProtectedTokens: voucherTokens,
    extra: { provider: "square", square: { environment: "Sandbox", deviceId: "SQ", locationId: "LOC" } },
    readLinkState: () => link,
  });
  assert.equal(plain.providers.getAvailability("square").blocker, "SERVER_UNREACHABLE");
});

test("Linkly 经我们的服务器：两种离线都禁用", async () => {
  let link: PosLinkState = "server-unreachable";
  const bootstrap = await createPaymentProviderRuntimeBootstrap({
    transport,
    voucherProtectedTokens: voucherTokens,
    extra: { provider: "linkly", linkly: { environment: "Sandbox" } },
    readLinkState: () => link,
  });
  assert.equal(bootstrap.providers.getAvailability("linkly-cloud").blocker, "SERVER_UNREACHABLE");
  assert.equal(bootstrap.providers.getAvailability("manual-card").available, true);
  link = "no-network";
  assert.equal(bootstrap.providers.getAvailability("linkly-cloud").blocker, "NETWORK_UNAVAILABLE");
});

test("手动刷卡兜底：联网恢复后再保留 10 分钟；不允许手动刷卡的收款线和没选刷卡机的门店不兜底", async () => {
  let link: PosLinkState = "no-network";
  let nowMs = 1_000_000;
  const create = (overrides: Partial<Parameters<typeof createPaymentProviderRuntimeBootstrap>[0]> = {}) =>
    createPaymentProviderRuntimeBootstrap({
      transport,
      voucherProtectedTokens: voucherTokens,
      paymentMethods: { useManualCard: false, giftCardEnabled: false },
      extra: { provider: "zeller" },
      zellerTerminals: { current: () => null, request: () => undefined },
      readLinkState: () => link,
      nowMs: () => nowMs,
      ...overrides,
    });
  const bootstrap = await create();
  assert.equal(bootstrap.providers.getAvailability("manual-card").available, true);

  // 收银员正在独立刷卡机上收款，这时网络恢复：回来确认时手动刷卡必须还在。
  link = "online";
  nowMs += MANUAL_CARD_FALLBACK_GRACE_MS - 1;
  assert.equal(bootstrap.providers.getAvailability("manual-card").available, true);
  assert.equal(bootstrap.providers.getAvailability("zeller").available, true);
  nowMs += 1;
  assert.deepEqual(bootstrap.providers.getAvailability("manual-card"), {
    provider: "manual-card", available: false, blocker: "MANUAL_CARD_CONFIGURATION_DISABLED",
  });

  // 一直在线、从没兜底过：不会凭空放出手动刷卡。
  const alwaysOnline = await create();
  assert.equal(alwaysOnline.providers.getAvailability("manual-card").available, false);

  link = "no-network";
  const notAllowed = await create({ allowManualCard: false });
  assert.equal(notAllowed.providers.getAvailability("manual-card").available, false);
  // 没选任何刷卡机：本来就没有刷卡，不因为断网多出手动刷卡。
  const noCard = await create({ extra: {} });
  assert.equal(noCard.providers.getAvailability("manual-card").available, false);
});
