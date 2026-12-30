import assert from "node:assert/strict";
import test from "node:test";

import { APP_UPDATE_RESTART_BLOCK_DETAILS } from "./app-update-coordinator";
import {
  appUpdateChineseCopy,
  appUpdateEnglishCopy,
  describeRestartBlock,
  resolveAppUpdateCopy,
} from "./app-update-copy";

test("iPad 文案保持原样（默认平台 ios）", () => {
  assert.equal(resolveAppUpdateCopy("zh-CN"), appUpdateChineseCopy);
  assert.equal(resolveAppUpdateCopy("en", "ios"), appUpdateEnglishCopy);
});

test("安卓平板只换「手动重开」两句：不提 iPad 的「从屏幕底部上滑」，改说最近任务", () => {
  for (const language of ["zh-CN", "en"]) {
    const base = language === "en" ? appUpdateEnglishCopy : appUpdateChineseCopy;
    const android = resolveAppUpdateCopy(language, "android");
    const changed = Object.keys(base).filter(
      (key) => android[key as keyof typeof base] !== base[key as keyof typeof base],
    );
    assert.deepEqual(changed.sort(), ["error.restartFailed", "restartPending.body"]);
  }
  const zh = resolveAppUpdateCopy("zh-CN", "android");
  assert.match(zh["restartPending.body"], /最近任务/);
  assert.doesNotMatch(zh["restartPending.body"], /多任务界面/);
  assert.match(zh["error.restartFailed"], /最近任务/);
  assert.match(resolveAppUpdateCopy("en", "android")["restartPending.body"], /Recent apps/);
});

test("更新被拦时写明原因、去哪处理与原因代码；每个细项都有中英文案", () => {
  const zh = resolveAppUpdateCopy("zh-CN", "android");
  assert.equal(
    describeRestartBlock(zh, {
      canRestart: false,
      reason: "unresolved-payment",
      detail: "payment-linkly-ack",
    }),
    "本机还有未结清的付款。 有一笔 Linkly 刷卡在等终端确认，请保持联网稍后再试。 [payment-linkly-ack]",
  );
  assert.equal(
    describeRestartBlock(zh, { canRestart: false, reason: "active-cart" }),
    "当前交易里还有商品，收完款或清空购物车后再更新。 [active-cart]",
  );
  // 拿不到具体原因时退回通用提示。
  assert.equal(describeRestartBlock(zh, null), zh["error.notSafe"]);
  for (const copy of [appUpdateChineseCopy, appUpdateEnglishCopy]) {
    for (const detail of APP_UPDATE_RESTART_BLOCK_DETAILS) {
      assert.ok(copy[`blockDetail.${detail}`], detail);
    }
  }
});
