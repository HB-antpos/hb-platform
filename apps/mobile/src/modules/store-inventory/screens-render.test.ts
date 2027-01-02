// 库存各页的真实渲染（壳在 test-render.ts；盘点和登记各有自己的一份，在各自目录里）。
// 钉住：没有菜单、没启用库存、没有盘点和登记权限时一个请求都不多发，入口也不显示；扫码去哪；改实收、入库、撤销、别人先动过单据、改到一半下班时页面怎么跟上。
import assert from "node:assert/strict";
import React, { act } from "react";
import { documentOf, lineOf, partOf } from "./test-data";
import { createRenderKit, INVENTORY_API } from "./test-render";
import type { InventoryStores, ReceiptDetail } from "./types";

const h = React.createElement;

async function run() {
  const kit = await createRenderKit();
  const { requests, bodies, pushed, dispatched, alerts, sounds, client, apiClient, scan, flush, mount, guard } = kit;
  const { InventoryHomeScreen } = await import("./home-screen");
  const { ProductStockCard } = await import("./product-stock-card");
  const { ProductStockScreen } = await import("./product-screen");
  const { ReceiptScreen } = await import("./receipt-screen");
  const { MovementsScreen } = await import("./movements-screen");
  const { ReceiptsScreen } = await import("./receipts-screen");
  const { StocksScreen } = await import("./stocks-screen");
  const { UndoReceiptSheet } = await import("./undo-receipt-sheet");
  const { refreshInventory, useInventoryBadge } = await import("./use-store-inventory");

  // ───────── 没开库存的：和原来一样 ─────────
  const badges: number[] = [];
  const Badge = () => {
    badges.push(useInventoryBadge());
    return null;
  };
  let storeCode = "REV001";
  let focusSetCodeId: string | null = null;
  let productCode = "REV-PROD-001";
  const card = () => h(ProductStockCard, { storeCode, productCode, focusSetCodeId, enabled: true });

  kit.routeNames = ["product-query", "workbench"];
  let page = await mount(() => h(React.Fragment, null, card(), h(Badge)));
  assert.deepEqual([requests, page.isEmpty(), badges[badges.length - 1]], [[], true, 0], "菜单里没有「库存管理」：不请求、不显示、没有角标");
  await page.unmount();

  kit.routeNames = ["product-query", "store-inventory"];
  storeCode = "REV002";
  page = await mount(card);
  assert.deepEqual(requests, ["GET settings/stores"], "这家店没启用：只看了一眼有没有启用");
  assert.equal(page.isEmpty(), true);
  await page.unmount();

  // ───────── 商品查询页的库存卡片 ─────────
  storeCode = "REV001";
  page = await mount(card);
  assert.ok(page.has("当前库存") && page.has("57") && page.has("实盘 12-29"), page.texts().join(" | "));
  await page.unmount();
  productCode = "REV-PROD-004";
  page = await mount(card);
  assert.ok(page.has("≈5") && page.has("预测 · 参考"), "预测的带「≈」");
  await page.unmount();
  productCode = "REV-PROD-007";
  page = await mount(card);
  assert.equal(page.isEmpty(), true, "没有库存数据的商品不显示");
  await page.unmount();
  productCode = "REV-PROD-003";
  page = await mount(card);
  assert.ok(page.has("27") && page.has("合 9 套") && page.has("1 个子项没货"));
  assert.equal(page.has("REV-CANDLE-003-02"), false, "各子项先收着");
  await page.press("套装 3 个子项");
  assert.ok(page.has("REV-CANDLE-003-02"));
  await page.unmount();
  focusSetCodeId = "review-set-003-1";
  page = await mount(card);
  assert.ok(page.has("子项 REV-CANDLE-003-01") && page.texts().includes("14"), "扫到子项的码，直接显示这个子项的");
  assert.equal(page.has("27"), false);
  await page.unmount();

  // ───────── 工作台角标：下班后菜单没了，缓存还在也不能再去问 ─────────
  page = await mount(() => h(Badge));
  assert.equal(badges[badges.length - 1], 4);
  assert.deepEqual(requests.splice(0).sort(), ["GET receipts/summary", "GET settings/stores"]);
  kit.routeNames = ["product-query"];
  await page.draw();
  await act(async () => { await refreshInventory(client); });
  await flush();
  assert.deepEqual([badges[badges.length - 1], requests], [0, []]);
  await page.unmount();
  kit.routeNames = ["product-query", "store-inventory", "packing"];

  // ───────── 首页 ─────────
  kit.params = {};
  page = await mount(() => h(InventoryHomeScreen));
  assert.ok(page.has("进货单 1 张 · 部分入库 3 张") && page.has("截至 14:30"), page.texts().join(" | "));
  assert.ok(page.has("本月已盘 0 / 4 个区域 · Aisle 2 进行中") && page.has("查看"), page.texts().join(" | "));
  for (const [label, href] of [
    ["盘点", "/store-inventory/stocktake?storeCode=REV001"],
    ["入库 4", "/store-inventory/receipts?storeCode=REV001"],
    ["自用", "/store-inventory/adjust?storeCode=REV001&kind=store-use"],
    ["损耗", "/store-inventory/adjust?storeCode=REV001&kind=write-off"],
  ]) {
    await page.press(label);
    assert.deepEqual(pushed.splice(0), [href]);
  }
  await page.press(/^盘点进度/);
  assert.deepEqual(pushed.splice(0), ["/store-inventory/stocktake?storeCode=REV001"]);
  assert.equal(page.count("库存列表"), 0, "四格放常用的，库存列表点上面那张卡进去");
  assert.equal(page.has("订货推荐"), false, "后面批次的");
  await page.unmount();
  kit.answerOf = (request) => (request === "GET stocktake/overview" ? { areas: [], areaCount: 0, countedAreaCountThisMonth: 0 } : null);
  page = await mount(() => h(InventoryHomeScreen));
  assert.ok(page.has("还没有盘点区域，先建一个"), page.texts().join(" | "));
  await page.unmount();

  // ───────── 没有盘点、登记权限：入口都不显示，也不去问盘点进度 ─────────
  kit.answerOf = () => null;
  const settings = (await apiClient.get<InventoryStores>(`${INVENTORY_API}settings/stores`)).data;
  const viewOnly = { ...settings, stores: settings.stores.map((store) => ({ ...store, canReceive: false, canCount: false, canAdjust: false })) };
  kit.answerOf = (request) => (request === "GET settings/stores" ? viewOnly : null);
  page = await mount(() => h(InventoryHomeScreen));
  assert.deepEqual(requests.sort(), ["GET receipts/summary", "GET settings/stores", "GET stocks/summary"]);
  for (const hidden of ["盘点", "自用", "损耗", "盘点进度"]) assert.equal(page.texts().includes(hidden), false, hidden);
  await page.press("库存列表");
  assert.deepEqual(pushed.splice(0), ["/store-inventory/stocks?storeCode=REV001"], "只能看的，第一格还是库存列表");
  await page.unmount();
  kit.params = { storeCode: "REV001", productCode: "REV-PROD-001" };
  page = await mount(() => h(ProductStockScreen));
  assert.ok(page.has("57"));
  assert.deepEqual([page.count("自用"), page.count("损耗"), page.count("盘点这个商品")], [0, 0, 0]);
  await page.unmount();
  page = await mount(() => h(ReceiptsScreen));
  assert.equal(page.count(/^其它入库/), 0);
  await page.unmount();
  kit.answerOf = () => null;

  // ───────── 路由里的店没启用：说清楚，不悄悄换成别家 ─────────
  kit.params = { storeCode: "REV002" };
  page = await mount(() => h(StocksScreen));
  assert.ok(page.has("这家店没有启用库存。"));
  assert.deepEqual(requests, ["GET settings/stores"]);
  await page.unmount();

  // ───────── 库存列表：扫码直接打开；连着扫的不重复去查 ─────────
  kit.params = { storeCode: "REV001" };
  page = await mount(() => h(StocksScreen));
  assert.ok(page.has("6 个商品") && page.has("卖超"));
  await act(async () => { await Promise.all([scan("9330000000017"), scan("9330000000024")]); });
  assert.deepEqual([pushed.splice(0), sounds.splice(0)], [["/store-inventory/product?storeCode=REV001&productCode=REV-PROD-001"], ["found"]]);
  await act(async () => { await scan("9330000000154"); });
  assert.deepEqual(pushed.splice(0), ["/store-inventory/product?storeCode=REV001&productCode=REV-PROD-003&setCodeId=review-set-003-3"]);
  sounds.length = 0;
  await act(async () => { await scan("NO-SUCH-CODE"); });
  await flush();
  assert.deepEqual([pushed, sounds, page.snackbar()], [[], ["not_found"], "没有找到 NO-SUCH-CODE"]);
  // 扫完马上点进了别的页，结果才回来：不能再把人带走，也不再响。
  sounds.length = 0;
  let release = (): void => undefined;
  kit.hold = new Promise((done) => { release = done; });
  let late = Promise.resolve();
  await act(async () => { late = scan("9330000000017"); });
  kit.isFocused = false;
  await page.draw();
  kit.hold = null;
  release();
  await act(async () => { await late; });
  assert.deepEqual([pushed, sounds], [[], []]);
  kit.isFocused = true;
  await page.unmount();

  // ───────── 商品页：预测是怎么一步步算出来的 ─────────
  kit.params = { storeCode: "REV001", productCode: "REV-PROD-002" };
  page = await mount(() => h(ProductStockScreen));
  for (const text of ["≈16", "结余 ≈−8，按 0 接着算", "半年内有 2 次进货：较可信", "供应商"]) {
    assert.equal(page.has(text), text !== "供应商", `${text}：${page.texts().join(" | ")}`);
  }
  assert.equal(page.has("预测对比"), false, "没盘过的没有");
  await page.unmount();
  kit.params = { storeCode: "REV001", productCode: "REV-PROD-003", setCodeId: "gone" };
  page = await mount(() => h(ProductStockScreen));
  assert.ok(page.has("这个子项已经不在套装里了") && page.has("当前库存（各子项合计）"));
  await page.press("盘点这个商品");
  assert.deepEqual(pushed.splice(0), ["/store-inventory/count?storeCode=REV001&productCode=REV-PROD-003"], "没选到具体哪个子项，就不带");
  await page.unmount();

  // ───────── 商品页：盘过的从盘点那一步算起，写清楚怎么凑的、盘之前估得准不准；登记、盘点带上正在看的子项 ─────────
  kit.params = { storeCode: "REV001", productCode: "REV-PROD-001" };
  page = await mount(() => h(ProductStockScreen));
  assert.ok(page.has("12-29 10:15 盘点：货架 21 ＋ 存放的箱 24 ＋ 其它区域 3") && page.texts().includes("48"), page.texts().join(" | "));
  for (const text of ["预测对比", "≈34", "少估 14", "差 29%"]) assert.ok(page.has(text), text);
  await page.press("损耗");
  assert.deepEqual(pushed.splice(0), ["/store-inventory/adjust?storeCode=REV001&kind=write-off&productCode=REV-PROD-001"]);
  await page.unmount();
  kit.params = { storeCode: "REV001", productCode: "REV-PROD-003", setCodeId: "review-set-003-2" };
  page = await mount(() => h(ProductStockScreen));
  await page.press("自用");
  await page.press("盘点这个商品");
  assert.deepEqual(pushed.splice(0), [
    "/store-inventory/adjust?storeCode=REV001&kind=store-use&productCode=REV-PROD-003&setCodeId=review-set-003-2",
    "/store-inventory/count?storeCode=REV001&productCode=REV-PROD-003&setCodeId=review-set-003-2",
  ]);
  await page.unmount();

  // ───────── 流水：盘点那条点进去看那张盘点单 ─────────
  kit.params = { storeCode: "REV001", productCode: "REV-PROD-001" };
  page = await mount(() => h(MovementsScreen));
  await page.press(/盘点Aisle 1/);
  assert.deepEqual(pushed.splice(0), ["/store-inventory/count-record?storeCode=REV001&countGuid=review-count-2"]);
  await page.unmount();

  // ───────── 入库列表 ─────────
  kit.params = { storeCode: "REV001" };
  page = await mount(() => h(ReceiptsScreen));
  assert.ok(page.has("待入库 4") && page.has("今天已入库"));
  await page.press("去签收 REV-ORDER-0002");
  assert.deepEqual(pushed.splice(0), ["/packing/receive-order?orderGuid=review-order-002"]);
  await page.press("核对入库 Demo Local Supplier");
  assert.deepEqual(pushed.splice(0), ["/store-inventory/receipt?storeCode=REV001&documentType=invoice&documentGuid=review-invoice-002"]);
  await page.press("其它入库（赠品、没有单据的到货）");
  assert.deepEqual(pushed.splice(0), ["/store-inventory/adjust?storeCode=REV001&kind=other-in"]);
  await page.unmount();
  kit.routeNames = ["store-inventory"];
  page = await mount(() => h(ReceiptsScreen));
  assert.equal(page.count("去签收 REV-ORDER-0002"), 0, "没有「分店打包」的账号不给签收入口");
  await page.press("查看 REV-ORDER-0002");
  assert.match(pushed[0], /^\/store-inventory\/receipt\?/);
  await page.unmount();

  // ───────── 核对实收：只交改过的行；没填好不能提交；改了没入库离开要问 ─────────
  kit.params = { storeCode: "REV001", documentType: "invoice", documentGuid: "review-invoice-002" };
  page = await mount(() => h(ReceiptScreen));
  assert.ok(page.has("入库 3 行 · 120 件") && page.has("和单据一样，少收多收的改一下 · 套装按子项件数算"), page.texts().join(" | "));
  assert.equal(guard().prevent, false);
  await page.type("Demo Ceramic Mug 实收", "");
  assert.equal(page.isDisabled("确认入库"), true, "清空的格子不能当成按单据全收");
  assert.ok(page.has("还有 1 格没填好"));
  await page.type("Demo Ceramic Mug 实收", "20");
  await page.type("REV-CANDLE-003-02 实收", "11");
  assert.ok(page.has("入库 3 行 · 115 件") && page.has("比单据少 5 件"));
  await page.type("Demo Greeting Card 实收", "65");
  assert.ok(page.has("入库 3 行 · 120 件") && page.has("比单据少 5 件 · 比单据多 5 件"), "抵消了也不能说和单据一样");
  await page.type("Demo Greeting Card 实收", "60");
  assert.equal(guard().prevent, true);
  act(() => guard().intercept({ data: { action: { type: "GO_BACK" } } }));
  assert.deepEqual([alerts[0].title, dispatched], ["改过的实收还没入库", []]);
  alerts[0].buttons[1].onPress?.();
  assert.deepEqual(dispatched, [{ type: "GO_BACK", source: undefined }], "确认离开后才放行");

  // 库存正忙：填好的数留着，可以再点一次。
  kit.failNextPost = { status: 409, errorCode: "INVENTORY_BUSY", message: "库存正在更新，请稍后再试" };
  requests.length = bodies.length = 0;
  await page.press("确认入库");
  assert.equal(page.snackbar(), "库存正在更新，请稍后再试");
  assert.deepEqual(requests, ["POST receipts/invoice/review-invoice-002/receive"], "没改变什么，不用重新取");
  assert.ok(page.has("入库 3 行 · 115 件"));
  await page.press("确认入库");
  const { version } = bodies[1];
  assert.ok(version, "要带上核对的是哪一版");
  assert.deepEqual(bodies[1], {
    version,
    lines: [
      { lineGuid: "REV-INV-0002-line-1", quantity: 20 },
      {
        lineGuid: "REV-INV-0002-line-2",
        children: [
          { setCodeId: "review-set-003-1", quantity: 12 },
          { setCodeId: "review-set-003-2", quantity: 11 },
          { setCodeId: "review-set-003-3", quantity: 12 },
        ],
      },
    ],
  });
  assert.equal(page.snackbar(), "已入库 3 行、115 件");
  assert.ok(page.has("今天 14:30 · App Review Demo · 3 行 · 115 件 · 套装按子项件数算"), "入完之后页面自己变成已入库");
  assert.equal(page.count("确认入库"), 0);
  assert.equal(guard().prevent, false, "入完就不用再拦");

  // 撤销：说清楚减回去多少，选原因，撤完回到可以重新入库。
  await page.press("撤销入库");
  assert.ok(page.has("3 行、115 件会从 Demo Brisbane 的库存里减回去"));
  await page.press("数量不对，要重录");
  bodies.length = 0;
  await page.press("撤销入库", "last");
  assert.deepEqual(bodies, [{ reason: "wrong-quantity" }]);
  assert.equal(page.snackbar(), "已撤销，库存减回 115 件");
  assert.ok(page.has("今天 14:30 撤销过：数量不对，要重录") && page.has("入库 3 行 · 120 件"), page.texts().join(" | "));
  await page.unmount();

  // ───────── 别人先入过了：说清楚，并换成最新的 ─────────
  page = await mount(() => h(ReceiptScreen));
  await page.type("Demo Ceramic Mug 实收", "20");
  await apiClient.post(`${INVENTORY_API}receipts/invoice/review-invoice-002/receive`, { version, lines: [] });
  await page.press("确认入库");
  assert.equal(page.snackbar(), "核对之后这张单有变化，请再核对一遍");
  assert.ok(page.has("3 行 · 120 件"), "显示的是别人入的数，不是自己填的");
  assert.deepEqual([page.count("确认入库"), guard().prevent], [0, false]);
  await page.press("撤销入库");
  await page.press("撤销入库", "last");
  await page.unmount();

  // ───────── 核对到一半单据被改了：一行都不入，没变的格子留着填过的，变了的换成新的数 ─────────
  const original = (await apiClient.get<ReceiptDetail>(`${INVENTORY_API}receipts/invoice/review-invoice-002`)).data;
  page = await mount(() => h(ReceiptScreen));
  await page.type("Demo Ceramic Mug 实收", "20");
  await page.type("Demo Greeting Card 实收", "50");
  const changed: ReceiptDetail = {
    ...original,
    version: "changed",
    lines: original.lines.map((line) => (line.productName === "Demo Greeting Card" ? { ...line, documentQuantity: 48, remainingQuantity: 48 } : line)),
  };
  kit.answerOf = (request) => (request === "GET receipts/invoice/review-invoice-002" ? changed : null);
  kit.failNextPost = { status: 409, errorCode: "DOCUMENT_CHANGED", message: "核对之后这张单有变化，请再核对一遍" };
  await page.press("确认入库");
  assert.deepEqual([page.valueOf("Demo Ceramic Mug 实收"), page.valueOf("Demo Greeting Card 实收")], ["20", "48"]);
  assert.ok(page.has("入库 3 行 · 104 件"), page.texts().join(" | "));
  assert.equal(guard().prevent, true, "填过的还在，离开照旧要问");
  bodies.length = 0;
  await page.press("确认入库");
  assert.deepEqual(bodies, [{ version: "changed", lines: [{ lineGuid: "REV-INV-0002-line-1", quantity: 20 }] }], "再提交的是新的那一版");
  kit.answerOf = () => null;
  await page.unmount();

  // ───────── 改到一半下班了：外壳要退回工作台，守卫不能再拦；页面收起来，不再去问 ─────────
  const exits: boolean[] = [];
  const Shell = ({ children }: { children?: React.ReactNode }) => {
    const hasMenu = kit.routeNames.includes("store-inventory");
    React.useEffect(() => {
      if (!hasMenu) exits.push(guard().prevent);
    }, [hasMenu]);
    return children;
  };
  page = await mount(() => h(Shell, null, h(ReceiptScreen)));
  await page.type("Demo Ceramic Mug 实收", "20");
  assert.equal(guard().prevent, true);
  kit.routeNames = ["workbench"];
  requests.length = 0;
  await page.draw();
  assert.deepEqual(exits, [false]);
  assert.ok(page.has("没有这家店的库存权限。") && !page.has("确认入库"), page.texts().join(" | "));
  await act(async () => { await refreshInventory(client); });
  await flush();
  assert.deepEqual(requests, []);
  await page.unmount();
  kit.routeNames = ["store-inventory"];

  // ───────── 单据上写的就是某一个子项的码：一行，写清楚进的是哪个子项，不说「几套」 ─────────
  kit.answerOf = (request) => (request === "GET receipts/invoice/review-invoice-002" ? {
    document: documentOf({ lineCount: 1, quantity: 12 }), storeCode: "REV001", version: "v1",
    lines: [lineOf("one", {
      itemNumber: "REV-CANDLE-003", productName: "Demo Candle Set", documentQuantity: 12, remainingQuantity: 12,
      children: [{ ...partOf("b", 12), itemNumber: "REV-CANDLE-003-02", barcode: "9330000000147" }],
    })],
  } : null);
  page = await mount(() => h(ReceiptScreen));
  assert.ok(page.has("REV-CANDLE-003 · 子项 REV-CANDLE-003-02 · 条码尾号 0147"), page.texts().join(" | "));
  assert.equal(page.valueOf("Demo Candle Set 实收"), "12");
  assert.ok(page.has("入库 1 行 · 12 件") && !page.has("套装"), page.texts().join(" | "));
  await page.unmount();

  // ───────── 撤销退货单：当时减掉的要说成加回来 ─────────
  const messages: string[] = [];
  const returned = documentOf({ status: "received", receivedLineCount: 1, receivedQuantity: -3, canUndo: true });
  kit.answerOf = (request) => (request === "POST receipts/invoice/doc-1/undo" ? { status: "pending", lineCount: 1, quantity: 3 } : null);
  page = await mount(() => h(UndoReceiptSheet, {
    document: returned, storeName: "Demo Brisbane", onClose: () => undefined, onDone: (message: string) => messages.push(message),
  }));
  assert.ok(page.has("1 行、3 件会加回 Demo Brisbane 的库存"), page.texts().join(" | "));
  await page.press("撤销入库");
  assert.deepEqual(messages, ["已撤销，库存加回 3 件"]);
  await page.unmount();

  client.clear();
  console.log("screens-render.test.ts: ok");
}

void run().catch((error) => {
  console.error(error);
  // 没收掉的页面里还有定时器，不主动退出会一直挂着。
  process.exit(1);
});
