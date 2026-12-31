import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// 2026-12-18 用户要求：员工 App 所有手动输入的日期都换成年 / 月 / 日滚轮，不再弹键盘手输。
// 这里锁住已换的页面，防止以后又改回 TextInput 手输。时间（时:分）输入不在此列。
const root = resolve(__dirname, "../../../..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

const rangePages = [
  "src/components/product-insights/BranchSalesSheet.tsx",
  "src/components/warehouse-product-insights/InsightRangeSheet.tsx",
  "src/components/sales-orders/SalesOrderFilterSheet.tsx",
  "src/components/seasonal-product-insights/SeasonalRangeSheet.tsx",
];
const singleDatePages = [
  "src/components/local-supplier-invoices/header-edit-sheet.tsx",
  "src/modules/containers/container-list-screen.tsx",
];

for (const path of [...rangePages, ...singleDatePages]) {
  const source = read(path);
  assert.doesNotMatch(source, /placeholder="YYYY-MM-DD"/, `${path} 不能再用手输日期框`);
  assert.doesNotMatch(source, /numbers-and-punctuation/, `${path} 日期不能再弹数字键盘`);
  assert.match(source, /DEFAULT_WHEEL_MIN_DATE/, `${path} 滚轮从 2020 年起`);
}

for (const path of rangePages) {
  const source = read(path);
  assert.match(source, /<DateRangeWheelInline\b/, `${path} 起止日期用内嵌滚轮`);
  assert.match(source, /maxDate=\{getWheelToday\(\)\}/, `${path} 查询区间最晚到今天`);
}

// 发票：单据日期必填、入库日期可清空。
const invoice = read("src/components/local-supplier-invoices/header-edit-sheet.tsx");
assert.match(invoice, /<DateWheelInlineGroup\b/);
assert.match(invoice, /key: "inboundDate"[\s\S]*?allowClear: true/, "入库日期可留空");
assert.doesNotMatch(invoice, /key: "orderDate"[^}]*allowClear/, "单据日期必填，不给清除");
assert.match(invoice, /maxDate=\{getWheelEndOfNextYear\(\)\}/);

// 新建货柜：装柜 / 预计到岸日期都可留空，预计到岸可选到明年年底。
const containers = read("src/modules/containers/container-list-screen.tsx");
assert.match(containers, /<DateWheelInlineGroup\b/);
assert.equal(containers.match(/allowClear: true/g)?.length, 2, "两个日期都可留空");
assert.match(containers, /maxDate=\{getWheelEndOfNextYear\(\)\}/);
assert.match(containers, /<ScrollView\s+style=\{\{ maxHeight: windowHeight \* 0\.8 \}\}/, "对话框限高可滚，滚轮展开后不顶出屏幕");

// 内嵌滚轮：滚动即回传、外层按钮才生效；只在原地展开，不再叠弹层。
const inline = read("src/components/ui/date-wheel/DateWheelInline.tsx");
assert.doesNotMatch(inline, /BusinessSheet|<Modal/, "内嵌滚轮不能再开一层弹层");
assert.match(inline, /widenWheelBounds/, "已存的日期在范围外时照样显示原值");

console.log("date-wheel-adoption-contract.test.ts: ok");
