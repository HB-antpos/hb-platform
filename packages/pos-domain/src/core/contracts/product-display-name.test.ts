import assert from "node:assert/strict";
import test from "node:test";

import { printableProductName } from "./product-display-name";

test("换行、回车、制表符等控制字符连同两侧空白换成一个空格，首尾的去掉", () => {
  assert.equal(
    printableProductName("Fringe Door Curtain\n1*2M Gold"),
    "Fringe Door Curtain 1*2M Gold",
  );
  assert.equal(printableProductName("Elves Plush \r\n\r\n Assorted"), "Elves Plush Assorted");
  assert.equal(printableProductName("Glue\tStick\u0085Set\u007f"), "Glue Stick Set");
  assert.equal(printableProductName("\nTablecloth\r\n"), "Tablecloth");
});

test("没有控制字符的名称一个字都不动，包括连续空格和首尾空格", () => {
  for (const name of ["Tablecloth  2 Asstd", " Milk ", "圣诞袜 40cm", ""]) {
    assert.equal(printableProductName(name), name);
  }
});

test("只有控制字符的名称变成空串，非字符串原样返回，都交给调用方原有校验拒绝", () => {
  assert.equal(printableProductName("\r\n"), "");
  assert.equal(printableProductName(null), null);
  assert.equal(printableProductName(undefined), undefined);
  assert.equal(printableProductName(42), 42);
});
