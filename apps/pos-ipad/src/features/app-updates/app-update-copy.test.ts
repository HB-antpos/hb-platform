import assert from "node:assert/strict";
import test from "node:test";

import {
  appUpdateChineseCopy,
  appUpdateEnglishCopy,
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
