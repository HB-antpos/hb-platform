// 自用、损耗、其它出入库的真页面：登记完库存马上变、撤销变回来；重试不记两遍；填了没提交不会悄悄丢；没有权限时一个请求都不发。
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { hasPendingWork } from "../../account-switch/pending-work";
import { storeInventoryKeys } from "../query-keys";
import { createRenderKit, INVENTORY_API } from "../test-render";
import type { InventoryStores } from "../types";

const ready = createRenderKit();
const HOME = "/store-inventory";
const ADJUST = `${HOME}/adjust?storeCode=REV001`;
const MUG = "9330000000017";
const TOWEL = "9330000000024";
const CANDLES = "9330000000031";
const CANDLE_2 = "9330000000147";
const BOX = "9330000000079";

async function start(context: TestContext, href: string) {
  const kit = await ready;
  context.after(kit.unmountAll);
  kit.reset();
  return { kit, page: await kit.open(href) };
}

type Page = Awaited<ReturnType<typeof start>>["page"];
const screen = (page: Page) => page.texts().join(" | ");

test("从商品页登记损耗 2 件：库存马上减 2，今天登记的里能看到；撤销之后变回来", async (context) => {
  const { kit, page } = await start(context, `${HOME}/product?storeCode=REV001&productCode=REV-PROD-001`);
  assert.ok(page.texts().includes("57"), screen(page));
  await page.press("损耗");
  assert.ok(page.path() === "/adjust" && page.has("自用和损耗") && page.has("Demo Ceramic Mug") && page.has("57"), screen(page));
  assert.equal(page.valueOf("数量"), "1", "带着商品进来，先填 1 件");
  assert.ok(page.has("还没选原因") && page.isDisabled("提交损耗"));
  await page.press("数量，加 1");
  assert.ok(page.has("提交后库存") && page.texts().includes("55"), screen(page));
  await page.press("破损");
  await page.type("备注", " 卸货时碰坏 ");
  kit.bodies.length = 0;
  await page.press("提交损耗");
  const [{ requestId, ...body }] = kit.bodies;
  assert.ok(requestId);
  assert.deepEqual(body, {
    storeCode: "REV001", kind: "write-off", productCode: "REV-PROD-001", items: [{ setCodeId: "", quantity: 2 }], reason: "damaged", note: "卸货时碰坏", photoKeys: [],
  });
  assert.equal(page.snackbar(), "已登记：损耗 Demo Ceramic Mug 2 件");
  assert.ok(page.has("1 笔") && page.has("−2 · 破损 · 14:30 · App Review Demo") && page.has("卸货时碰坏"), screen(page));
  assert.equal(page.valueOf("数量"), undefined, "交完就空出来扫下一个");
  await page.back();
  assert.ok(page.path() === "/product" && page.texts().includes("55"), screen(page));

  await page.press("损耗");
  await page.press("撤销：Demo Ceramic Mug");
  assert.equal(kit.alerts[kit.alerts.length - 1].title, "撤销这笔登记？");
  await page.answer("撤销");
  assert.ok(page.has("已撤销") && page.count("撤销：Demo Ceramic Mug") === 0 && page.has("57"), screen(page));
  await page.press("数量，减 1");
  await page.back();
  assert.ok(page.path() === "/product" && page.texts().includes("57") && !page.texts().includes("55"), screen(page));
});

test("没收到答复：同一份再点用同一个编号，不会记两遍；成了才换新编号", async (context) => {
  const { kit, page } = await start(context, `${ADJUST}&kind=store-use`);
  await page.scan(MUG);
  await page.press("清洁用");
  kit.isOffline = true;
  await page.press("提交自用");
  assert.ok(page.valueOf("数量") === "1" && !page.isDisabled("提交自用"), "填的还在，能再点一次");
  assert.ok(page.has("没收到回音，不确定记上了没有。再点一次提交不会记两笔"), screen(page));
  assert.ok(!page.has("今天还没有登记") && page.count("重试") === 1, `旧清单里当然没有刚才那笔，不能拿来给人看：${screen(page)}`);
  kit.isOffline = false;
  await page.press("提交自用");
  const first = kit.bodies[0].requestId as string;
  await page.scan(MUG);
  assert.equal(page.isDisabled("提交自用"), false, "原因常常连着几个都一样，留着上一次选的");

  // 上一次其实记上了、只是没收到答复，人又改了数量再点：说清楚记的是哪一份。
  kit.failNextPost = { status: 500, errorCode: "", message: "" };
  await page.press("提交自用");
  const lost = kit.bodies[kit.bodies.length - 1];
  assert.notEqual(lost.requestId, first);
  assert.ok(page.has("没收到回音，不确定记上了没有。"), "网关报错也说不准");
  await kit.apiClient.post(`${INVENTORY_API}adjustments`, lost);
  await page.press("数量，加 1");
  await page.press("提交自用");
  assert.equal(kit.bodies[kit.bodies.length - 1].requestId, lost.requestId);
  assert.ok(page.has("记的是那一次填的：清洁用，1 件。后来改的没记上") && page.has("2 笔") && !page.has("3 笔"), screen(page));

  // 只补拍了一张照片也一样：照片没跟着记上，不能说成「已登记」。
  await page.scan(MUG);
  kit.failNextPost = { status: 502, errorCode: "", message: "" };
  await page.press("提交自用");
  await kit.apiClient.post(`${INVENTORY_API}adjustments`, kit.bodies[kit.bodies.length - 1]);
  await page.press("拍照");
  await page.press("提交自用");
  assert.equal(kit.bodies[kit.bodies.length - 1].photoKeys.length, 1);
  assert.ok(page.has("后来改的没记上，要改就先撤销那笔") && page.has("3 笔") && !page.has("1 张照片"), screen(page));

  // 编号撞上了别的登记：换一个新的，请人再点一次。
  await page.scan(MUG);
  kit.failNextPost = { status: 409, errorCode: "ADJUSTMENT_CONFLICT", message: "这个登记编号已经用过了，请重新登记" };
  await page.press("提交自用");
  const conflicted = kit.bodies[kit.bodies.length - 1].requestId;
  assert.ok(page.has("现在填的这笔还没记，请再点一次提交。"), screen(page));
  await page.press("提交自用");
  assert.notEqual(kit.bodies[kit.bodies.length - 1].requestId, conflicted);
  assert.ok(page.has("4 笔"), screen(page));

  // 明确没记上的说原因，不说不确定。
  await page.scan(MUG);
  kit.failNextPost = { status: 409, errorCode: "INVENTORY_BUSY", message: "库存正在更新，请过一会儿再试" };
  await page.press("提交自用");
  assert.ok(page.has("库存正在更新，请过一会儿再试") && !page.has("没收到回音"), screen(page));
});

test("没收到答复的那次其实记上了、后来又撤销了：再点一次不能说已登记；填的留着，再点就记上", async (context) => {
  const { kit, page } = await start(context, `${ADJUST}&kind=write-off`);
  await page.scan(MUG);
  await page.press("破损");
  kit.failNextPost = { status: 502, errorCode: "", message: "" };
  await page.press("提交损耗");
  const lost = kit.bodies[kit.bodies.length - 1];
  const { adjustments: [saved] } = (await kit.apiClient.post(`${INVENTORY_API}adjustments`, lost)).data as { adjustments: { adjustmentGuid: string }[] };
  await kit.apiClient.post(`${INVENTORY_API}adjustments/${saved.adjustmentGuid}/undo`);
  await page.press("提交损耗");
  assert.ok(page.has("后来被撤销了，所以这次没有再记") && page.snackbar() === "" && page.valueOf("数量") === "1", screen(page));
  await page.press("提交损耗");
  assert.notEqual(kit.bodies[kit.bodies.length - 1].requestId, lost.requestId);
  assert.ok(page.snackbar() === "已登记：损耗 Demo Ceramic Mug 1 件" && page.has("2 笔") && page.count("撤销：Demo Ceramic Mug") === 1, screen(page));
});

test("页面开着过了零点：今天登记的换成新一天的，昨天的不留在里面", async (context) => {
  const { kit, page } = await start(context, `${ADJUST}&kind=write-off`);
  await page.scan(MUG);
  await page.press("破损");
  await page.press("提交损耗");
  assert.ok(page.has("1 笔"), screen(page));
  const settings = (await kit.apiClient.get<InventoryStores>(`${INVENTORY_API}settings/stores`)).data;
  kit.answerOf = (request) => (request === "GET settings/stores"
    ? { ...settings, stores: settings.stores.map((store) => ({ ...store, today: "2027-01-02" })) }
    : null);
  void kit.client.invalidateQueries({ queryKey: storeInventoryKeys.stores() });
  await kit.flush();
  assert.ok(!page.has("1 笔") && page.has("今天还没有登记"), screen(page));
});

test("提交到一半：返回、切换账号都先拦着，等有了结果再说", async (context) => {
  const { kit, page } = await start(context, `${ADJUST}&kind=write-off`);
  await page.scan(MUG);
  await page.press("破损");
  let release = (): void => undefined;
  kit.hold = new Promise((done) => { release = done; });
  await page.press("提交损耗");
  await page.back();
  assert.deepEqual([page.path(), kit.alerts[kit.alerts.length - 1].title, hasPendingWork()], ["/adjust", "正在提交", true]);
  kit.hold = null;
  release();
  await kit.flush();
  assert.ok(page.snackbar().startsWith("已登记") && !hasPendingWork(), screen(page));
  await page.back();
  assert.deepEqual([page.path(), kit.alerts.length], ["", 1], "提交完了就能走");
});

test("填了没提交：扫到别的商品、离开、切换账号都要先问", async (context) => {
  const { kit, page } = await start(context, ADJUST);
  assert.equal(hasPendingWork(), false);
  await page.scan(MUG);
  await page.scan(MUG);
  assert.equal(page.valueOf("数量"), "2", "同一个再扫就再加 1");
  assert.equal(hasPendingWork(), true);
  await page.scan(TOWEL);
  const alert = kit.alerts[kit.alerts.length - 1];
  assert.deepEqual([alert.title, alert.message], ["「Demo Ceramic Mug」还没提交", "换成「Demo Cotton Towel」的话，刚才填的就没了。"]);
  await page.answer("继续填");
  assert.ok(page.has("Demo Ceramic Mug") && page.valueOf("数量") === "2");
  await page.scan(TOWEL);
  await page.answer("换成这个");
  assert.ok(page.has("Demo Cotton Towel") && page.valueOf("数量") === "1", screen(page));
  await page.back();
  assert.equal(kit.alerts[kit.alerts.length - 1].title, "填的还没提交");
  await page.answer("继续填");
  assert.equal(page.path(), "/adjust");
  await page.back();
  await page.answer("离开");
  assert.deepEqual(kit.dispatched, [{ type: "GO_BACK", source: undefined }]);
  await page.unmount();
  assert.equal(hasPendingWork(), false, "页面没了就不再拦着切换账号");
});

test("套装一个子项一格：扫主码不替人猜，扫子项加到那一格；切换种类时那边没有的原因去掉", async (context) => {
  const { kit, page } = await start(context, `${ADJUST}&kind=write-off`);
  await page.scan(CANDLES);
  assert.ok(page.has("REV-CANDLE-003-01") && page.has("还没填数量"), screen(page));
  assert.equal(page.valueOf("REV-CANDLE-003-02 的数量"), "");
  await page.scan(CANDLE_2);
  await page.type("REV-CANDLE-003-03 的数量", "3");
  await page.press("过期");
  assert.ok(page.texts().includes("−2") && page.texts().includes("11"), `子项各写各的提交后库存：${screen(page)}`);
  await page.press("自用");
  assert.ok(page.has("还没选原因"), "自用没有「过期」");
  await page.press("陈列用");
  await page.press("提交自用");
  assert.deepEqual(kit.bodies[0].items, [{ setCodeId: "review-set-003-2", quantity: 1 }, { setCodeId: "review-set-003-3", quantity: 3 }]);
  assert.ok(page.has("2 笔") && page.has("REV-CANDLE-003 · 子项 REV-CANDLE-003-03"), screen(page));
});

test("照片选好就传，最多 3 张；没传上的不能提交，能重传能删；交完从手机上删掉", async (context) => {
  const { kit, page } = await start(context, `${ADJUST}&kind=write-off`);
  await page.scan(MUG);
  await page.press("被盗");
  kit.photos = null;
  await page.press("拍照");
  assert.equal(page.snackbar(), "没有相机权限，到手机设置里打开。");
  kit.photos = 5;
  await page.press("从相册选");
  assert.deepEqual([page.count(/^第 \d 张照片$/), page.count("拍照"), kit.files.size], [3, 0, 3]);
  await page.press("第 3 张照片");
  await page.answer("删掉这张");
  kit.photos = 1;
  kit.failNextPost = { status: 503, errorCode: "PHOTO_STORAGE_FAILED", message: "照片没有存上，请过一会儿再试" };
  await page.press("拍照");
  assert.ok(page.has("有照片没传上，重传或删掉") && page.isDisabled("提交损耗"), screen(page));
  await page.press("第 3 张照片");
  await page.answer("重试");
  assert.equal(page.isDisabled("提交损耗"), false, screen(page));
  kit.bodies.length = 0;
  await page.press("提交损耗");
  assert.equal(kit.bodies[0].photoKeys.length, 3);
  assert.ok(page.has("3 张照片") && kit.files.size === 0, screen(page));

  // 没提交就走了，照片也不留在手机上。
  await page.scan(MUG);
  await page.press("拍照");
  assert.equal(kit.files.size, 1);
  await page.unmount();
  assert.equal(kit.files.size, 0);
});

test("其它入库是加；没有库存数据的入库之后就有了，别的只进统计；无码商品不用登记；找不到的说清楚", async (context) => {
  const { kit, page } = await start(context, `${HOME}/receipts?storeCode=REV001`);
  await page.press("其它入库（赠品、没有单据的到货）");
  assert.ok(page.has("其它出入库") && page.count("其它出库") === 1, screen(page));
  await page.type("扫码，或输入货号、条码", "REV-TOWEL-002");
  await page.scan(TOWEL);
  assert.ok(page.texts().includes("≈16") && page.texts().includes("≈17"), `估的加上 1 件还是估的：${screen(page)}`);
  await page.press("赠品");
  await page.press("提交其它入库");
  assert.ok(page.has("+1 · 赠品"), screen(page));
  await page.scan(BOX);
  assert.ok(page.has("现在没有库存数据，登记之后就有了") && !page.has("不改库存"), screen(page));
  await page.press("其它出库");
  assert.ok(page.has("没有库存数据：只记进统计，不改库存") && !page.has("登记之后就有了"), screen(page));
  await page.press("其它入库");
  await page.press("数量，加 1");
  await page.press("数量，加 1");
  await page.press("赠品");
  await page.press("提交其它入库");
  await page.scan(BOX);
  assert.ok(page.texts().includes("≈2") && page.texts().includes("≈3") && !page.has("没有库存数据"), `入了 3 件、当天卖了 1 件，从此有数：${screen(page)}`);
  await page.press("数量，减 1");
  await page.scan("9330000000994");
  assert.equal(page.snackbar(), "这是无码商品，不管库存，不用登记");
  await page.scan("NO-SUCH-CODE");
  assert.equal(page.snackbar(), "没有这个货号或条码：NO-SUCH-CODE");
  assert.deepEqual(kit.sounds.slice(-2), ["blocked", "not_found"]);
});

test("一个码对上几个商品：列出来选", async (context) => {
  const { kit, page } = await start(context, ADJUST);
  const productOf = async (productCode: string) =>
    ((await kit.apiClient.get(`${INVENTORY_API}adjustments/lookup`, { params: { storeCode: "REV001", productCode } })).data as { product: object }).product;
  const candidates = [await productOf("REV-PROD-001"), await productOf("REV-PROD-002")];
  kit.answerOf = (request) => (request === "GET adjustments/lookup" ? { status: "choose-product", isCaseCode: false, candidates } : null);
  await page.scan("SHARED");
  assert.ok(page.has("这个码对上了几个商品，选一个") && page.has("SHARED"), screen(page));
  await page.press(/^Demo Cotton Towel/);
  assert.ok(page.valueOf("数量") === "1" && !page.has("选一个"), screen(page));
});

test("没启用的店、没有菜单、没有登记权限：一个登记的请求都不发", async (context) => {
  const { kit, page } = await start(context, ADJUST);
  await page.unmount();
  const settings = (await kit.apiClient.get<InventoryStores>(`${INVENTORY_API}settings/stores`)).data;
  kit.routeNames = ["workbench"];
  let opened = await kit.open(ADJUST);
  assert.deepEqual(kit.requests, []);
  await opened.unmount();
  kit.routeNames = ["store-inventory"];
  opened = await kit.open(`${HOME}/adjust?storeCode=REV002&kind=write-off&productCode=REV-PROD-001`);
  assert.deepEqual(kit.requests, ["GET settings/stores"]);
  assert.ok(opened.has("这家店没有启用库存。"), screen(opened));
  await opened.unmount();
  kit.answerOf = (request) => (request === "GET settings/stores"
    ? { ...settings, stores: settings.stores.map((store) => ({ ...store, canAdjust: false })) }
    : null);
  opened = await kit.open(ADJUST);
  assert.deepEqual(kit.requests, ["GET settings/stores"]);
  assert.ok(opened.has("没有这家店的库存权限。"), screen(opened));
});
