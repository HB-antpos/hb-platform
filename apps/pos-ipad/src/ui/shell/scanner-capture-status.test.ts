import assert from "node:assert/strict";
import test from "node:test";

import { usePosShellStore } from "./pos-shell-store";
import {
  reportScannerCaptureStatus,
  summarizeScannerCaptureStatus,
} from "./scanner-capture-status";

const shellScanner = () => usePosShellStore.getState().scanner;

test("汇总取最活跃的状态：相机 > HID 就绪 > 未聚焦", () => {
  assert.equal(summarizeScannerCaptureStatus([]), "inactive");
  assert.equal(summarizeScannerCaptureStatus(["inactive", "capturing"]), "capturing");
  assert.equal(summarizeScannerCaptureStatus(["capturing", "camera", "inactive"]), "camera");
});

test("页面切换：旧页面晚一步报未启用，不会盖掉新页面的 HID 就绪", () => {
  const sales = Symbol("sales");
  const payment = Symbol("payment");
  reportScannerCaptureStatus(sales, "capturing");
  assert.equal(shellScanner(), "capturing");

  // 新页面先启用、旧页面后清理（以前直接覆盖时，这里会变成「未聚焦」）。
  reportScannerCaptureStatus(payment, "capturing");
  reportScannerCaptureStatus(sales, "inactive");
  assert.equal(shellScanner(), "capturing");

  // 反过来：旧页面先清理、新页面后启用，结果一样。
  reportScannerCaptureStatus(sales, "capturing");
  reportScannerCaptureStatus(payment, "inactive");
  assert.equal(shellScanner(), "capturing");

  reportScannerCaptureStatus(sales, "inactive");
  assert.equal(shellScanner(), "inactive");
});

test("重复注销是空操作，不会把别的页面的状态清掉", () => {
  const login = Symbol("login");
  const stale = Symbol("stale");
  reportScannerCaptureStatus(login, "capturing");
  reportScannerCaptureStatus(stale, "inactive");
  reportScannerCaptureStatus(stale, "inactive");
  assert.equal(shellScanner(), "capturing");
  reportScannerCaptureStatus(login, "inactive");
  assert.equal(shellScanner(), "inactive");
});
