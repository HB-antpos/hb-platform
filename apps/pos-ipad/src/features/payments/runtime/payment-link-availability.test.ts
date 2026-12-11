import assert from "node:assert/strict";
import test from "node:test";

import { paymentLinkBlocker } from "./payment-link-availability";

const PROVIDERS = ["square", "linkly-cloud", "zeller", "manual-card", "voucher"] as const;
const directReady = () => true;
const directNotReady = () => false;

test("在线和检查中：不因联网状态禁用任何付款方式", () => {
  for (const link of ["online", "checking"] as const) {
    for (const provider of PROVIDERS) {
      assert.equal(paymentLinkBlocker(provider, link, directNotReady), null);
    }
  }
});

test("有网络但服务器断开：Zeller、Square 直连、手动刷卡可用；购物券、Linkly、没开直连的 Square 不可用", () => {
  const link = "server-unreachable";
  assert.equal(paymentLinkBlocker("zeller", link, directNotReady), null);
  assert.equal(paymentLinkBlocker("manual-card", link, directNotReady), null);
  assert.equal(paymentLinkBlocker("square", link, directReady), null);
  assert.equal(paymentLinkBlocker("square", link, directNotReady), "SERVER_UNREACHABLE");
  assert.equal(paymentLinkBlocker("voucher", link, directReady), "SERVER_UNREACHABLE");
  assert.equal(paymentLinkBlocker("linkly-cloud", link, directReady), "SERVER_UNREACHABLE");
});

test("完全没有网络：只剩手动刷卡（现金不在这张表里），Square 直连也不能用", () => {
  const link = "no-network";
  assert.equal(paymentLinkBlocker("manual-card", link, directReady), null);
  for (const provider of ["square", "linkly-cloud", "zeller", "voucher"] as const) {
    assert.equal(paymentLinkBlocker(provider, link, directReady), "NETWORK_UNAVAILABLE");
  }
});
