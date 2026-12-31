import assert from "node:assert/strict";
import test from "node:test";

import {
  POS_SETTING_CHANGE_EVENT_TYPE,
  buildPosSettingChangeEvent,
  failedSettingChange,
  linklyAssignmentSummary,
  linklyPairSummary,
  paymentMethodsChangeSummary,
  paymentTerminalChangeSummary,
  printerChangeSummary,
  scanRepeatWindowChangeSummary,
  type PrinterSettingsLike,
} from "./settings-change-audit";

const printer: PrinterSettingsLike = {
  printEnabled: true,
  drawerEnabled: false,
  peripheralId: "XP-1",
  paper: "80mm",
  locale: "en",
  brandName: "HB",
  storeName: "Store One",
  address: "1 Secret St",
  phone: "0400 000 000",
  abn: "12 345 678 901",
  returnPolicy: "30 days",
  voucherTerms: "",
  installmentTerms: "",
};

test("付款方式只写变化的开关及旧值->新值；没有变化记 unchanged", () => {
  assert.equal(
    paymentMethodsChangeSummary(
      { useManualCard: false, giftCardEnabled: true },
      { useManualCard: true, giftCardEnabled: true },
    ),
    "useManualCard=false->true",
  );
  assert.equal(
    paymentMethodsChangeSummary(
      { useManualCard: true, giftCardEnabled: false },
      { useManualCard: true, giftCardEnabled: false },
    ),
    "unchanged",
  );
  // 读不到旧值时写出全部当前值。
  assert.equal(
    paymentMethodsChangeSummary(null, { useManualCard: false, giftCardEnabled: true }),
    "useManualCard=false; giftCardEnabled=true",
  );
});

test("付款终端写通道与环境变化；Square 设备 / 门店标识只写已变更", () => {
  assert.equal(
    paymentTerminalChangeSummary(
      { provider: "linkly", square: null, linkly: { environment: "Production" } },
      { provider: "zeller", square: null, linkly: null },
    ),
    "provider=linkly->zeller",
  );
  const summary = paymentTerminalChangeSummary(
    { provider: "square", square: { environment: "Sandbox", deviceId: "DEV-OLD", locationId: "LOC-1" }, linkly: null },
    { provider: "square", square: { environment: "Production", deviceId: "DEV-NEW", locationId: "LOC-1" }, linkly: null },
  );
  assert.equal(summary, "provider=square->square; environment=Sandbox->Production; squareDevice=changed");
  assert.doesNotMatch(summary, /DEV-NEW|DEV-OLD|LOC-1/u);
});

test("打印机：开关 / 纸宽写旧值->新值，门店资料只写字段名不写原文", () => {
  const summary = printerChangeSummary(printer, {
    ...printer,
    drawerEnabled: true,
    paper: "58mm",
    address: "2 Other Rd",
    phone: "0411 111 111",
  });
  assert.equal(
    summary,
    "drawerEnabled=false->true; paper=80mm->58mm; profileChanged=address,phone",
  );
  assert.doesNotMatch(summary, /Other|0411|Secret/u);
  assert.equal(printerChangeSummary(printer, { ...printer }), "unchanged");
  assert.equal(
    printerChangeSummary(printer, { ...printer, peripheralId: null }),
    "printer=cleared",
  );
});

test("Linkly 配对 / 分配只写环境、终端号与设备号，非法字符一律替换", () => {
  assert.equal(linklyPairSummary("Production", "T-100"), "environment=Production; terminal=T-100");
  assert.equal(linklyPairSummary("Production", "bad\nvalue"), "environment=Production; terminal=invalid");
  assert.equal(
    linklyAssignmentSummary("Sandbox", {
      terminalId: "T-1",
      terminalVersion: "v1",
      assignedDeviceCode: null,
      assignmentRevision: 1,
      targetDeviceCode: "POS_1042_0047",
      expectedTargetTerminalId: null,
      expectedTargetSelectionRevision: 0,
    }),
    "environment=Sandbox; terminal=T-1; device=none->POS_1042_0047",
  );
});

test("事件形状：POS_SETTING_CHANGE、orderGuid null、分区为原因码、失败附异常类型与错误码", () => {
  let id = 0;
  const event = buildPosSettingChangeEvent({
    createId: () => `0f0e0d0c-0000-4000-8000-00000000000${++id}`,
    nowIso: () => "2026-12-02T05:00:00.000Z",
    actor: { cashierId: "c-1", cashierName: "Ann", userGuid: null },
    record: failedSettingChange(
      {
        section: "PAYMENT_TERMINAL",
        action: "pair-linkly",
        mode: "linkly",
        summary: "environment=Production; terminal=T-1",
      },
      Object.assign(new Error("secret upstream text"), { code: "LINKLY_PAIR_FAILED" }),
    ),
  });
  assert.equal(event.eventType, POS_SETTING_CHANGE_EVENT_TYPE);
  assert.equal(event.orderGuid, null);
  assert.notEqual(event.eventId, event.correlationId);
  assert.deepEqual(event.payload, {
    source: "ipad-pos",
    screen: "settings",
    action: "pair-linkly",
    outcome: "Failed",
    reasonCode: "PAYMENT_TERMINAL",
    result: "failed",
    mode: "linkly",
    safeMessage: "environment=Production; terminal=T-1; Error: LINKLY_PAIR_FAILED",
    requestingCashierId: "c-1",
    requestingCashierName: "Ann",
    requestingUserGuid: null,
  });
  assert.doesNotMatch(JSON.stringify(event.payload), /secret upstream/u);
});

test("扫码枪重复读码过滤：写窗口旧值->新值；相同为 unchanged；非整数不写原值", () => {
  assert.equal(scanRepeatWindowChangeSummary(600, 800), "repeatWindowMs=600->800");
  assert.equal(scanRepeatWindowChangeSummary(700, 700), "unchanged");
  assert.equal(
    scanRepeatWindowChangeSummary(600, 650.5),
    "repeatWindowMs=600->invalid",
  );
  const event = buildPosSettingChangeEvent({
    createId: () => "7a1b2c3d-0000-4000-8000-000000000001",
    nowIso: () => "2026-12-02T00:00:00.000Z",
    actor: null,
    record: {
      section: "SCANNER",
      action: "save-scan-repeat-window",
      outcome: "Succeeded",
      result: "saved",
      summary: scanRepeatWindowChangeSummary(600, 800),
    },
  });
  assert.equal(event.eventType, POS_SETTING_CHANGE_EVENT_TYPE);
  assert.equal(event.payload.reasonCode, "SCANNER");
  assert.equal(event.payload.action, "save-scan-repeat-window");
  assert.equal(event.payload.safeMessage, "repeatWindowMs=600->800");
});
