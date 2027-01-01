import assert from "node:assert/strict";
import test from "node:test";

import { setSaleMarkOf } from "../../core/contracts/catalog-set-codes";

import { setSaleText } from "./set-sale-copy";

const code = {
  lookupCode: "930001",
  productCode: "P-SET",
  referenceCode: null,
  setCodeId: null,
  setItemNumber: null,
  setChildCount: null,
};

test("清单换成界面标记：有子项编号是子项，有子项数是整套，都没有的不显示", () => {
  assert.deepEqual(
    setSaleMarkOf({ ...code, setCodeId: "C1", setItemNumber: "KI-02" }),
    { kind: "child", itemNumber: "KI-02" },
  );
  assert.deepEqual(setSaleMarkOf({ ...code, setChildCount: 3 }), {
    kind: "whole-set",
    childCount: 3,
  });
  assert.equal(setSaleMarkOf(code), null);
  assert.equal(setSaleMarkOf(null), null);
});

test("套装标签的中英文案：子项带货号，整套带子项数，没分出来的说明原因", () => {
  assert.deepEqual(setSaleText("zh", { kind: "child", itemNumber: "KI-02" }), {
    tag: "子项",
    detail: "KI-02",
  });
  assert.deepEqual(setSaleText("en", { kind: "child", itemNumber: null }), {
    tag: "Set item",
    detail: null,
  });
  assert.deepEqual(setSaleText("zh", { kind: "whole-set", childCount: 3 }), {
    tag: "整套",
    detail: "3 个子项各 1 件",
  });
  assert.deepEqual(setSaleText("en", { kind: "whole-set", childCount: 12 }), {
    tag: "Whole set",
    detail: "1 each of 12 items",
  });
  assert.deepEqual(setSaleText("en", { kind: "whole-set", childCount: null }), {
    tag: "Whole set",
    detail: null,
  });
  assert.deepEqual(setSaleText("zh", { kind: "unknown" }), {
    tag: "没分出子项",
    detail: "几个子项的码或价格一样",
  });
  assert.deepEqual(setSaleText("en", { kind: "unknown" }), {
    tag: "Item unknown",
    detail: "Items share a barcode or a price",
  });
});
