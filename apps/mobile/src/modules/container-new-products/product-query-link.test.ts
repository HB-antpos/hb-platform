import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProductQueryParams, findSameItem, isAwaitingWarehouseCreation, isOpenedFromContainerNewProducts, PRODUCT_QUERY_PATH, resolveProductTap, resolveRecheck } from "./product-query-link";
import type { ContainerNewProductItem } from "./types";

function item(overrides: Partial<ContainerNewProductItem> = {}): ContainerNewProductItem {
  return {
    productCode: "P-1", hbProductNo: "HW1", quantity: null, imageUrl: null, barcode: null, retailPrice: null,
    containerNumber: null, containerCode: "C-1", estimatedStoreArrivalDate: "2026-10-27", estimatedStoreArrivalDateEnd: null,
    warehouseArrivalDate: "2026-10-23", basis: "actual", isNewProduct: true, isCreated: true, ...overrides,
  };
}

// 已建档：打开商品查询页，带商品编码与当前门店（本店没有分店价时由商品查询页补建，这里不拦）
assert.deepEqual(resolveProductTap(item(), "1013"), {
  type: "open", pathname: PRODUCT_QUERY_PATH, params: { productCode: "P-1", storeCode: "1013", source: "container-new-products" },
});
// 商品查询页靠来源标记决定要不要显示「返回 HB新品」；从底部「查询」或发票明细进来的不显示
assert.equal(isOpenedFromContainerNewProducts(buildProductQueryParams("P-1", "1013").source), true);
assert.equal(isOpenedFromContainerNewProducts(["container-new-products"]), true, "expo-router 可能把参数给成数组");
assert.equal(isOpenedFromContainerNewProducts(undefined), false);
assert.equal(isOpenedFromContainerNewProducts("local-supplier-invoices"), false);
// 旧版后端没有该字段（null = 未知）：放行
assert.equal(resolveProductTap(item({ isCreated: null }), "1013").type, "open");
// 明确未建档：不跳转，提示等仓库创建
assert.deepEqual(resolveProductTap(item({ isCreated: false }), "1013"), { type: "pending" });
assert.equal(isAwaitingWarehouseCreation(item({ isCreated: false })), true);
assert.equal(isAwaitingWarehouseCreation(item({ isCreated: null })), false);
// 新商品标记与建档状态无关：本柜新建的新品已建档时照样能打开
assert.equal(resolveProductTap(item({ isNewProduct: true, isCreated: true }), "1013").type, "open");

// 刷新后找回同一行：同一货柜同一商品，不区分大小写；别的货柜里的同一商品不算
const pendingRow = item({ productCode: "P-9", containerCode: "C-2", isCreated: false });
assert.equal(findSameItem([item({ productCode: "p-9", containerCode: "C-3" }), item({ productCode: "p-9", containerCode: "c-2" })], pendingRow)?.containerCode, "c-2");
assert.equal(findSameItem([item()], pendingRow), undefined);

// 重新检查的结论
assert.equal(resolveRecheck(null, pendingRow), "failed");
assert.equal(resolveRecheck([pendingRow], pendingRow), "stillPending");
assert.equal(resolveRecheck([{ ...pendingRow, isCreated: true }], pendingRow), "open");
assert.equal(resolveRecheck([{ ...pendingRow, isCreated: null }], pendingRow), "open");
// 刷新后该行已不在列表（货柜移出时间窗）：交给商品查询页
assert.equal(resolveRecheck([], pendingRow), "open");

// 页面源码契约：卡片可点、按 resolveProductTap 分流；未建档弹窗在「重新检查」时刷新列表再判断，不靠商品详情接口的报错文字
const currentDir = dirname(fileURLToPath(import.meta.url));
const screen = readFileSync(resolve(currentDir, "./container-new-products-screen.tsx"), "utf8");
assert.match(screen, /resolveProductTap\(item, storeCode\)/, "点击必须经 resolveProductTap 分流");
assert.match(screen, /onPress=\{\(\) => handleProductTap\(item\)\}/, "卡片必须可点击");
assert.match(screen, /resolveRecheck\(/, "重新检查必须按刷新后的列表判断");
assert.match(screen, /query\.refetch\(\)/, "重新检查必须刷新列表");
assert.doesNotMatch(screen, /getProductFastDetail/, "不能靠商品详情接口的报错文字判断是否已建档");
assert.match(screen, /t\("pendingDialog\.title"\)/, "未建档必须弹出等待提示");
assert.match(screen, /t\("labels\.notCreatedTag"\)/, "未建档卡片必须显示标签");

assert.equal((screen.match(/PRODUCT_QUERY_PATH, params: buildProductQueryParams\(target\.productCode, storeCode\)/g) ?? []).length, 1, "「重新检查」后打开也要带来源标记，否则那条路径没有返回入口");

// 商品图可点开看大图：内层 Pressable 接住点击（不触发整张卡片的跳转），没图或加载失败时不可点
assert.match(screen, /accessibilityRole="imagebutton"/, "商品图必须可点");
assert.match(screen, /<ImagePreviewModal uri=\{imageUrl\}/, "点图片打开全屏预览");
assert.match(screen, /Keyboard\.dismiss\(\);\s*setPreviewing\(true\)/, "搜货号时先收键盘，免得盖住大图");

// 商品查询页：返回入口只在来源是 HB新品 或「价格和标签」时出现（后者见 price-updates/route-contract.test.ts）；有没保存的改价先确认，正在保存 / 打印时不让走，连点不会多退一页
const productQuery = readFileSync(resolve(currentDir, "../../../app/(shell)/product-query.tsx"), "utf8");
assert.match(productQuery, /isOpenedFromContainerNewProducts\(queryParams\.source\)\s*\? \{ path: CONTAINER_NEW_PRODUCTS_PATH, label: t\("actions\.returnToNewProducts"\) \}/, "来源是 HB新品 时返回 HB新品");
assert.match(productQuery, /\{sourcePage \? \([\s\S]{0,400}?onPress=\{handleBackToSourcePage\}[\s\S]{0,80}?\{sourcePage\.label\}/, "有来源页时显示返回按钮");
const back = productQuery.slice(productQuery.indexOf("const leaveToSourcePage"), productQuery.indexOf("const storePrice = detail?.storePrice;", productQuery.indexOf("const leaveToSourcePage")));
assert.match(back, /if \(!sourcePagePath \|\| !navigation\.isFocused\(\)\) return;/, "连点第二下不能把来源页也退掉");
assert.match(back, /router\.canGoBack\(\)\) router\.back\(\)/, "用返回而不是重新打开，保留来源页的筛选等状态");
assert.ok(back.indexOf("isInvoiceExitBusy()") < back.indexOf("isStorePriceDirty(detail, initialDetail)"), "先拦正在保存 / 打印，再问未保存的改价");
assert.match(back, /Alert\.alert\([\s\S]*?onPress: leaveToSourcePage/, "有未保存的改价必须先确认");

console.log("product-query-link.test.ts: ok");
