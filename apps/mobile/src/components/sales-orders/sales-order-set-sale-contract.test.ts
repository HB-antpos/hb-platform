import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const directory = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(resolve(directory, file), "utf8");
const sheet = read("SalesOrderDetailSheet.tsx");
const label = read("SetSaleLabel.tsx");
const view = read("SalesOrdersView.tsx");

// 销售行和退货行共用同一种行，都带上卖的是哪个子项；不是套装的行什么都不多显示。
assert.match(sheet, /<SetSaleLabel line=\{line\} \/>/, "明细行显示套装子项");
assert.equal((sheet.match(/<OrderLine\b/g) ?? []).length, 2, "销售行、退货行用同一个组件");
assert.match(label, /default:\s*return null;/, "没有套装标记的行不显示标签");

// 退货另起一块，几种几件仍只数销售行；整单只有退货时不能再写「没有商品明细」。
assert.match(sheet, /summarizeSalesOrderLines\(detail\.lines\)/);
assert.match(sheet, /detail\.lines\.length === 0 && detail\.returns\.length === 0/);

// 按子项搜到的，卡片上写子项货号。
assert.match(view, /code: matched\.setItemNumber \?\? matched\.itemNumber \?\? matched\.productCode/);

const keys = [...label.matchAll(/t\("setSale\.([A-Za-z]+)"/g)].map((match) => match[1]);
assert.equal(keys.length, 6);
for (const language of ["zh", "en"]) {
  const locale = JSON.parse(read(`../../locales/${language}/screens/salesOrders.json`));
  for (const key of keys) assert.equal(typeof locale.setSale?.[key], "string", `${language} 缺少 setSale.${key}`);
  for (const key of ["returns", "originalReceipt"]) assert.equal(typeof locale.detail[key], "string", `${language} 缺少 detail.${key}`);
}

console.log("sales-order-set-sale-contract.test.ts: ok");
