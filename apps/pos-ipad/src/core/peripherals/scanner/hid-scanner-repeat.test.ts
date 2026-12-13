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
  // 两件都拿走，停够 3 秒再放回：算真的又扫了一件。
  harness.advance(3001);
  harness.router.acceptBleText("9300000000019");
  assert.equal(harness.events.length, 3);
  release();
});

test("回归：2026-12-13 在 1042 用 T27HDWB 实测的一段，三件商品留在视野里只各加一次", () => {
  const bag = "9527927400085";
  const nails = "9527941000070";
  const toy = "9527902202161";
  // 先后顺序、秒数取自测试面板；面板只精确到秒，毫秒是补的。
  // 面板没留粘连数据的完整内容：4 包以上（至少 60 字节）的按三个码都在里面算，其余不带。
  const reads: readonly (readonly [at: number, value: string, dropped?: readonly string[]])[] = [
    [55_200, bag],
    [56_100, nails, [bag, toy]],
    [56_500, bag],
    [57_000, toy],
    [58_600, bag, [nails, toy]],
    [59_250, bag],
    [59_400, toy],
    [59_900, nails, [bag, toy]],
    [60_500, bag],
    [61_400, toy],
  ];
  const harness = createRouter();
  const release = harness.router.acquireContext("product");
  for (const [at, value, dropped] of reads) {
    assert.equal(harness.router.acceptBleText(value, at, dropped), true);
  }
  assert.deepEqual(
    harness.events.map((event) => event.value),
    [bag, nails, toy],
  );
  release();
});

test("USB / 键盘模式：粘连的码只取第一个，轮流重读不重复加件", () => {
  const harness = createRouter();
  harness.router.setContext("product");
  const a = "9300000000019";
  const b = "9527902202161"; // 店内码，校验位不符也要能拆
  const c = "4006381333931";
  // 安卓原生拦截：整码一次交来。
  assert.equal(harness.router.submitTextInput(`${a}${b}${a}`).emitted, true);
  harness.advance(1200);
  harness.router.submitTextInput(b);
  harness.advance(1200);
  harness.router.submitTextInput(a);
  // iPad 隐藏输入框：逐段进来、回车结尾。
  harness.advance(1200);
  harness.router.acceptHidText(`${b}${a}`);
  harness.router.acceptHidText(`${c}\r`);
  harness.advance(1200);
  harness.router.acceptHidText(`${a}\r`);
  assert.deepEqual(
    harness.events.map((event) => event.value),
    [a, b],
  );
  // c 只在粘连数据里被丢掉过：单独读到时照常加。
  harness.router.acceptHidText(`${c}\r`);
  assert.equal(harness.events.at(-1)?.value, c);
  // 不是粘连的长码原样交出。
  harness.router.submitTextInput("93000000000194006381333932");
  assert.equal(harness.events.at(-1)?.value, "93000000000194006381333932");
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
