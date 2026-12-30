import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeScanRepeatWindowMs,
  parseScanRepeatWindowMs,
  SCAN_ALTERNATING_REREAD_WINDOW_MS,
  SCAN_REPEAT_WINDOW_DEFAULT_MS,
  ScanRepeatGuard,
  ScanRepeatLogThrottle,
} from "./scan-repeat-guard";

test("窗口规整：非数字回落默认值，按 100ms 取整并夹到 100～1000", () => {
  assert.equal(normalizeScanRepeatWindowMs(Number.NaN), SCAN_REPEAT_WINDOW_DEFAULT_MS);
  assert.equal(normalizeScanRepeatWindowMs(Number.POSITIVE_INFINITY), 600);
  assert.equal(normalizeScanRepeatWindowMs(50), 100);
  assert.equal(normalizeScanRepeatWindowMs(1234), 1000);
  assert.equal(normalizeScanRepeatWindowMs(640), 600);
  assert.equal(normalizeScanRepeatWindowMs(650), 700);
});

test("读本机值：只认范围内、落在步长上的整数，其余返回 null", () => {
  assert.equal(parseScanRepeatWindowMs("600"), 600);
  assert.equal(parseScanRepeatWindowMs(" 300 "), 300);
  assert.equal(parseScanRepeatWindowMs(1000), 1000);
  assert.equal(parseScanRepeatWindowMs(100), 100);
  for (const raw of ["650", "50", "1100", "-100", "6e2", "abc", "", null, undefined, 600.5, {}]) {
    assert.equal(parseScanRepeatWindowMs(raw), null, `应拒绝 ${String(raw)}`);
  }
});

test("同码在窗口内的连读被丢弃，一直对着条码时整串只放行第一次", () => {
  const guard = new ScanRepeatGuard();
  assert.deepEqual(guard.check("9300000000011", "hid", 0), { accepted: true });
  assert.deepEqual(guard.check("9300000000011", "hid", 250), {
    accepted: false,
    gapMs: 250,
    windowMs: 600,
    firstInRun: true,
    previousSource: "hid",
  });
  // 关键：基准时间随每次读码刷新，距第一次已 1200ms，但距上一次只有 250ms，仍算连读。
  for (const at of [500, 750, 1000, 1250]) {
    const decision = guard.check("9300000000011", "hid", at);
    assert.equal(decision.accepted, false, `${at}ms 的连读应被丢弃`);
    assert.equal(!decision.accepted && decision.firstInRun, false, "同一串只报第一次");
  }
  // 停顿超过窗口后再扫：算新的一次。
  assert.deepEqual(guard.check("9300000000011", "hid", 1851), { accepted: true });
});

test("换了别的码一律放行；窗口边界含 600ms 本身", () => {
  const guard = new ScanRepeatGuard();
  assert.equal(guard.check("A", "hid", 0).accepted, true);
  assert.equal(guard.check("B", "hid", 10).accepted, true);
  assert.equal(guard.check("C", "hid", 20).accepted, true);
  assert.equal(guard.check("C", "hid", 620).accepted, false, "间隔正好 600ms 仍按连读丢弃");
  assert.equal(guard.check("C", "hid", 1221).accepted, true);
});

test("两个码来回读（A、B、A、B…）：各只放行一次，移开超过窗口后再扫照常放行", () => {
  const guard = new ScanRepeatGuard();
  const accepted: string[] = [];
  const firstInRun: string[] = [];
  for (let index = 0; index < 8; index += 1) {
    const value = index % 2 === 0 ? "A" : "B";
    const decision = guard.check(value, "ble", index * 250);
    if (decision.accepted) accepted.push(value);
    // 同一个码相隔 500ms：间隔按各自上一次算，不是按上一个码算。
    else assert.equal(decision.gapMs, 500);
    if (!decision.accepted && decision.firstInRun) firstInRun.push(value);
  }
  assert.deepEqual(accepted, ["A", "B"]);
  assert.deepEqual(firstInRun, ["A", "B"], "每个码的连读各报一次");
  // A 最后一次在 1500ms、B 在 1750ms：各按自己的上一次算，停够 3 秒就放行，不受对方影响。
  assert.equal(guard.check("A", "ble", 4501).accepted, true);
  assert.equal(guard.check("B", "ble", 4502).accepted, false);
});

test("轮流重读：中间夹过别的码时按 3 秒判重复，没夹过的仍按设置窗口", () => {
  const guard = new ScanRepeatGuard();
  assert.equal(guard.check("A", "ble", 0).accepted, true);
  assert.equal(guard.check("B", "ble", 1200).accepted, true);
  assert.deepEqual(guard.check("A", "ble", 2400), {
    accepted: false,
    gapMs: 2400,
    windowMs: SCAN_ALTERNATING_REREAD_WINDOW_MS,
    firstInRun: true,
    previousSource: "ble",
  });
  // 关键：真的是 A、B、A 三件时，第三件被吞后马上补扫一次，中间没夹别的码，能加上。
  assert.equal(guard.check("A", "ble", 3100).accepted, true, "补扫要能加上");

  // 先扫别的、再连扫两件同款：两件之间没夹别的码，第二件不能吞。
  guard.reset();
  assert.equal(guard.check("B", "ble", 10_000).accepted, true);
  assert.equal(guard.check("A", "ble", 11_000).accepted, true);
  assert.equal(guard.check("A", "ble", 11_700).accepted, true);

  // 边界：正好 3 秒仍算重复，超过就是新的一次。
  guard.reset();
  guard.check("A", "ble", 20_000);
  guard.check("B", "ble", 20_100);
  assert.equal(guard.check("A", "ble", 23_000).accepted, false);
  guard.check("B", "ble", 23_050);
  assert.equal(guard.check("A", "ble", 26_001).accepted, true);
});

test("粘连数据里丢掉的码：刷新已加过的码，没加过的不登记", () => {
  const guard = new ScanRepeatGuard();
  assert.equal(guard.check("B", "ble", 0).accepted, true);
  assert.equal(guard.check("A", "ble", 1000, ["B", "C"]).accepted, true);
  // A 的同一条里就夹着别的码：下一次单独读到 A 仍按轮流重读处理。
  assert.equal(guard.check("A", "ble", 2500).accepted, false);
  // B 单独读到已隔 3.9 秒，但 1 秒时在粘连数据里露过面，距那次只有 2.9 秒：没离开过视野。
  const decision = guard.check("B", "ble", 3900);
  assert.equal(decision.accepted, false);
  assert.equal(!decision.accepted && decision.gapMs, 2900);
  // C 只在粘连数据里被丢掉过、从没加进去：单独读到时必须放行，否则这件就漏了。
  assert.equal(guard.check("C", "ble", 3950).accepted, true);
});

test("USB / 键盘模式同样按轮流重读处理：同一台感应扫码平台可能接蓝牙，也可能接 USB", () => {
  const guard = new ScanRepeatGuard();
  assert.equal(guard.check("A", "hid", 0).accepted, true);
  assert.equal(guard.check("B", "hid", 1200).accepted, true);
  assert.equal(guard.check("A", "hid", 2400).accepted, false);
  assert.equal(guard.check("A", "hid", 3100).accepted, true, "补扫照样能加上");
});

test("窗口每次读取，设置页调整后立即生效；时钟回拨按新扫码放行", () => {
  let windowMs = 600;
  const guard = new ScanRepeatGuard(() => windowMs);
  assert.equal(guard.check("A", "ble", 1000).accepted, true);
  windowMs = 100;
  assert.equal(guard.check("A", "ble", 1250).accepted, true, "窗口调到 100ms 后 250ms 重扫应放行");
  windowMs = 1000;
  assert.equal(guard.check("A", "ble", 2000).accepted, false);
  assert.equal(guard.check("A", "ble", 1500).accepted, true, "时间倒退不吞码");
});

test("报告上一次的来源：键盘模式与 BLE 模式同时开着时能在日志里区分", () => {
  const guard = new ScanRepeatGuard();
  guard.check("A", "hid", 0);
  const decision = guard.check("A", "ble", 400);
  assert.equal(decision.accepted, false);
  assert.equal(!decision.accepted && decision.previousSource, "hid");
  guard.reset();
  assert.equal(guard.check("A", "ble", 450).accepted, true, "reset 后重新开始");
});

test("日志限流：开头几条全记，之后每段时间一条并带上跳过数", () => {
  const throttle = new ScanRepeatLogThrottle(2, 1000);
  assert.deepEqual(throttle.take(0), { skippedSinceLast: 0 });
  assert.deepEqual(throttle.take(10), { skippedSinceLast: 0 });
  assert.equal(throttle.take(20), null);
  assert.equal(throttle.take(30), null);
  assert.deepEqual(throttle.take(1010), { skippedSinceLast: 2 });
  assert.equal(throttle.take(1020), null);
  assert.deepEqual(throttle.take(5), { skippedSinceLast: 1 }, "时钟回拨不卡住日志");
});
