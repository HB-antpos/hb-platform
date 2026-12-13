import assert from "node:assert/strict";
import test from "node:test";

import { HidScannerRouter, type ScanRepeatSuppressedEvent } from "./hid-scanner";
import type { RoutedScanEvent } from "./types";

function createRouter(repeatWindowMs?: () => number) {
  let now = 10_000;
  const events: RoutedScanEvent[] = [];
  const suppressed: ScanRepeatSuppressedEvent[] = [];
  const router = new HidScannerRouter({
    now: () => now,
    onRepeatSuppressed: (event) => suppressed.push(event),
    ...(repeatWindowMs ? { repeatWindowMs } : {}),
  });
  router.subscribeRouted((event) => events.push(event));
  router.setCaptureActive(true);
  return {
    router,
    events,
    suppressed,
    advance(ms: number) {
      now += ms;
    },
  };
}

test("USB / 键盘模式扫码枪：同码 600ms 内的连读只加一次，隐藏输入框照常清空", () => {
  const harness = createRouter();
  harness.router.setContext("product");
  harness.router.submitTextInput("9300000000011\n");
  harness.advance(250);
  const second = harness.router.submitTextInput("9300000000011\n");
  assert.equal(second.emitted, true, "被丢弃的连读也算已处理");
  assert.equal(second.valueToRender, "");
  harness.advance(250);
  harness.router.acceptHidText("9300000000011\r");
  assert.deepEqual(
    harness.events.map((event) => event.value),
    ["9300000000011"],
  );
  assert.equal(harness.suppressed.length, 1, "一串连读只回调一次");
  assert.deepEqual(harness.suppressed[0], {
    source: "hid",
    previousSource: "hid",
    context: "product",
    gapMs: 250,
    windowMs: 600,
    valueLength: 13,
    at: 10_250,
  });
  assert.equal(
    Object.values(harness.suppressed[0]!).includes("9300000000011"),
    false,
    "诊断信息不得带条码内容",
  );

  // 收银员停顿后真的再扫一件同款：放行。
  harness.advance(601);
  harness.router.submitTextInput("9300000000011\n");
  assert.equal(harness.events.length, 2);

  // 连续扫不同商品不受影响。
  harness.advance(50);
  harness.router.submitTextInput("9300000000028\n");
  harness.advance(50);
  harness.router.submitTextInput("9300000000035\n");
  assert.equal(harness.events.length, 4);
});

test("BLE 扫码枪同样过滤；键盘与 BLE 模式同开超出跨来源 300ms 时也只加一次", () => {
  const harness = createRouter();
  const release = harness.router.acquireContext("product");
  assert.equal(harness.router.acceptBleText("ABC123\r\n"), true);
  harness.advance(200);
  assert.equal(harness.router.acceptBleText("ABC123"), true, "丢弃也返回 true，不触发「没有页面在收」提示");
  assert.equal(harness.events.length, 1);

  harness.advance(1000);
  harness.router.submitTextInput("XYZ789\n");
  harness.advance(400);
  harness.router.acceptBleText("XYZ789");
  assert.deepEqual(
    harness.events.map((event) => `${event.source}:${event.value}`),
    ["ble:ABC123", "hid:XYZ789"],
  );
  assert.equal(harness.suppressed.at(-1)?.previousSource, "hid");
  assert.equal(harness.suppressed.at(-1)?.source, "ble");
  release();
});

test("桌面扫描平台视野里有两个条码、来回读时，每件只加一次", () => {
  const harness = createRouter();
  const release = harness.router.acquireContext("product");
  for (const value of ["9300000000019", "4006381333931", "9300000000019", "4006381333931"]) {
    assert.equal(harness.router.acceptBleText(value), true);
    harness.advance(250);
  }
  assert.deepEqual(
    harness.events.map((event) => event.value),
    ["9300000000019", "4006381333931"],
  );
  // 拿走再放回（停顿超过窗口）：算真的又扫了一件。
  harness.advance(601);
  harness.router.acceptBleText("9300000000019");
  assert.equal(harness.events.length, 3);
  release();
});

test("相机不经过连读过滤；扫码测试面板如实显示每一次读码", () => {
  const harness = createRouter();
  harness.router.setContext("product");
  void harness.router.startCamera();
  harness.router.acceptCameraText("CAM-1");
  harness.advance(400);
  harness.router.acceptCameraText("CAM-1");
  assert.equal(harness.events.length, 2, "相机取景框自己有同码冷却，路由器不再二次过滤");
  void harness.router.stopCamera();

  const release = harness.router.acquireContext("scanner-test");
  harness.router.submitTextInput("TEST-1\n");
  harness.advance(100);
  harness.router.submitTextInput("TEST-1\n");
  assert.deepEqual(
    harness.events.slice(2).map((event) => event.category),
    ["scanner-test", "scanner-test"],
  );
  assert.equal(harness.suppressed.length, 0);
  release();
});

test("过滤窗口按设置实时读取", () => {
  let windowMs = 1000;
  const harness = createRouter(() => windowMs);
  harness.router.setContext("product");
  harness.router.submitTextInput("A1\n");
  harness.advance(800);
  harness.router.submitTextInput("A1\n");
  assert.equal(harness.events.length, 1, "1000ms 窗口内 800ms 的重读应丢弃");

  windowMs = 100;
  harness.advance(800);
  harness.router.submitTextInput("A1\n");
  assert.equal(harness.events.length, 2, "调到 100ms 后 800ms 的重扫应放行");
});
