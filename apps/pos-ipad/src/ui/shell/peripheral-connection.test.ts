import assert from "node:assert/strict";
import test from "node:test";

import {
  PERIPHERAL_CONNECTION_ICON,
  printerConnectionOfPeripheralId,
} from "./peripheral-connection";

test("安卓平板按设备 ID 前缀区分 USB / 经典蓝牙 / 低功耗蓝牙", () => {
  assert.equal(printerConnectionOfPeripheralId("usb:0416-5011", true), "usb");
  assert.equal(printerConnectionOfPeripheralId(" USB:0416-5011 ", true), "usb");
  assert.equal(printerConnectionOfPeripheralId("spp:00:11:22:33:44:55", true), "spp");
  assert.equal(printerConnectionOfPeripheralId("ble:AA:BB:CC:DD:EE:FF", true), "ble");
  assert.equal(printerConnectionOfPeripheralId("AA:BB:CC:DD:EE:FF", true), "ble");
});

test("非安卓平板只有低功耗蓝牙：任何前缀都按低功耗蓝牙算", () => {
  assert.equal(printerConnectionOfPeripheralId("usb:0416-5011", false), "ble");
  assert.equal(printerConnectionOfPeripheralId("spp:00:11:22:33:44:55", false), "ble");
  assert.equal(printerConnectionOfPeripheralId("6F1C2A40-0000-4000-8000-000000000000", false), "ble");
});

test("没保存打印机（空 / 空白 / null）返回 null，顶栏只显示打印机图标", () => {
  for (const id of [null, undefined, "", "   "]) {
    assert.equal(printerConnectionOfPeripheralId(id, true), null);
    assert.equal(printerConnectionOfPeripheralId(id, false), null);
  }
});

test("连接方式图标与设置页「外设」磁贴一致", () => {
  assert.deepEqual(PERIPHERAL_CONNECTION_ICON, {
    usb: "usb",
    ble: "bluetooth",
    spp: "bluetooth-transfer",
    hid: "keyboard-outline",
    camera: "camera-outline",
  });
});
