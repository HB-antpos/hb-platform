import assert from "node:assert/strict";
import { test } from "node:test";

import { collapseRepeatedCashierScan } from "./cashier-login-repeat-read";

// 首尾数字相同的虚构条码：最容易被误判成「12 位 + 重复 1 位」。
const CODE = "2900000000012";

test("扫码枪连读：整码两遍、三遍，或第一遍后只挤进第二遍开头几位，都只取第一遍", () => {
  assert.equal(collapseRepeatedCashierScan(CODE + CODE), CODE);
  assert.equal(collapseRepeatedCashierScan(CODE + CODE + CODE), CODE);
  assert.equal(collapseRepeatedCashierScan(CODE + CODE.slice(0, 1)), CODE);
  assert.equal(collapseRepeatedCashierScan(CODE + CODE.slice(0, 2)), CODE);
  assert.equal(collapseRepeatedCashierScan(` ${CODE}${CODE} `), CODE);
});

test("不是连读的内容原样返回", () => {
  // 正常 13 位条码（含首尾数字相同）与更短的内容。
  assert.equal(collapseRepeatedCashierScan(CODE), CODE);
  assert.equal(collapseRepeatedCashierScan("1111111111111"), "1111111111111");
  assert.equal(collapseRepeatedCashierScan("1042701"), "1042701");
  assert.equal(collapseRepeatedCashierScan(""), "");
  // 超过 13 位但后段不是第一遍的重复：两个不同员工码、老系统 15 位码。
  assert.equal(
    collapseRepeatedCashierScan(`${CODE}2900000000029`),
    `${CODE}2900000000029`,
  );
  assert.equal(collapseRepeatedCashierScan("290000000001234"), "290000000001234");
  // 紧急登录二维码等含字母的内容不处理。
  const token = "HBEMERGENCY01HBEMERGENCY01";
  assert.equal(collapseRepeatedCashierScan(token), token);
});
