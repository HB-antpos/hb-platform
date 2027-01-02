// 盘点的整条流程，真页面连着走：选区域 → 扫码录数 → 核对 → 提交 → 商品页变成实盘；断网、别人先动过、没有权限时页面怎么跟上。
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { hasPendingWork } from "../../account-switch/pending-work";
import { createRenderKit, INVENTORY_API } from "../test-render";
import type { InventoryStores } from "../types";

const ready = createRenderKit();
const HOME = "/store-inventory";
const AREAS = `${HOME}/stocktake?storeCode=REV001`;
const MUG = "9330000000017";
const TOWEL = "9330000000024";
const CANDLES = "9330000000031";
/** 贺卡的第三个码 */
const CARD_3 = "9330000000178";
const OPEN_ITEM = "9330000000994";

async function start(context: TestContext, href: string) {
  const kit = await ready;
  context.after(kit.unmountAll);
  kit.reset();
  return { kit, page: await kit.open(href) };
}

type Page = Awaited<ReturnType<typeof start>>["page"];

async function startArea(page: Page, area: string) {
  await page.press(new RegExp(`^${area}`));
  await page.answer("开始盘");
}

async function enter(page: Page, digits: string, confirm = "确定，下一个") {
  for (const digit of digits) await page.press(digit);
  await page.press(confirm);
}

const screen = (page: Page) => page.texts().join(" | ");

test("从首页一路盘到提交：不显示系统里的数，录完不等网络，没选完不能提交，提交后商品页变成实盘", async (context) => {
  const { kit, page } = await start(context, HOME);
  await page.press("盘点");
  assert.equal(page.path(), "/stocktake");
  assert.ok(page.has("已按打包记录算进去。签收来、还没拆的箱照常数。"), screen(page));
  await page.press(/^Aisle 1/);
  assert.equal(kit.alerts[0].title, "开始盘「Aisle 1」？");
  await page.answer("取消");
  assert.equal(kit.requests.some((request) => request.startsWith("POST")), false, "没点「开始盘」不开单");
  await startArea(page, "Aisle 1");
  assert.equal(page.path(), "/count");
  assert.ok(page.has("上次在这里盘到、还没盘的 2"), screen(page));

  // 扫一个、数一个。这一页从头到尾不能露出系统里的数（贺卡系统里是 46）。
  kit.requests.length = 0;
  await page.scan(CARD_3);
  assert.deepEqual(kit.sounds.slice(-1), ["found"]);
  assert.ok(page.has("Demo Greeting Card") && page.has("货架上的数量"), screen(page));
  assert.equal(page.isDisabled("确定，下一个"), true, "还没按数字");
  let release = (): void => undefined;
  kit.hold = new Promise((done) => { release = done; });
  await enter(page, "18");
  assert.ok(page.has("刚盘的 1") && page.has("待上传") && page.has("1 条待上传"), "还没传到服务器，已经能扫下一个了");
  await page.scan(MUG);
  assert.ok(page.has("Demo Ceramic Mug") && page.has("存放的箱"), "上次在这里盘到的，手机上就认得出，不用等网络");
  kit.hold = null;
  release();
  await kit.flush();
  assert.equal(page.has("待上传"), false, screen(page));
  for (const text of page.texts()) assert.ok(!/46|≈|当前库存|系统库存/.test(text), `录数量时露出了系统里的数：${text}`);
  assert.ok(kit.requests.every((request) => request.includes("stocktake/")), kit.requests.join());

  // 没按数字就扫下一个：换成新扫的，杯子不算盘过。按好了数字再扫，或者直接去提交，都当作确定了。
  await page.scan(TOWEL);
  for (const digit of ["1", "2"]) await page.press(digit);
  await page.scan(OPEN_ITEM);
  assert.equal(page.snackbar(), "无码商品不管库存，不用盘");
  assert.ok(page.has("刚盘的 2"), screen(page));
  await page.scan(CANDLES);
  assert.ok(page.has("是哪个子项？"));
  await page.press(/^REV-CANDLE-003-03/);
  await page.press("9");
  await page.press("去提交");

  assert.equal(page.path(), "/count-review");
  assert.ok(page.has("Aisle 1 · 提交前核对") && page.has("3 个商品 · 14:30 App Review Demo 开始"), screen(page));
  assert.ok(page.has("系统 46 → 实盘 18") && page.has("−28"), screen(page));
  assert.ok(page.has("上次在这里盘到、这次没盘到 · 1 个") && page.has("上次盘到 21 · 12-29"), screen(page));
  assert.ok(page.has("还有 1 个没选。没选的不能提交，系统不会自己清零。"));
  assert.equal(page.isDisabled("提交盘点"), true);
  await page.press("没盘，保持不变");
  assert.equal(page.isDisabled("提交盘点"), false);
  kit.bodies.length = 0;
  await page.press("提交盘点");
  assert.deepEqual(kit.bodies.map(({ missing }) => missing), [[{ productCode: "REV-PROD-001", setCodeId: "", action: "keep" }]]);

  // 录数量、核对那两页都收掉了：结果页的下面就是区域列表。
  assert.equal(page.path(), "/count-record");
  assert.ok(page.has("已提交") && page.has("系统 46 → 实盘 18"), screen(page));
  await page.back();
  assert.equal(page.path(), "/stocktake");
  assert.ok(page.has("本月已盘 1 / 4") && page.has("今天 14:30 盘过 · 3 个商品"), screen(page));
  await page.back();
  assert.ok(page.has("本月已盘 1 / 4 个区域 · Aisle 2 进行中"), "首页的进度跟着变");
  await page.unmount();

  const product = await kit.open(`${HOME}/product?storeCode=REV001&productCode=REV-PROD-006`);
  assert.ok(product.texts().includes("18") && product.has("实盘 01-01") && product.has("14:30 盘点：货架 18"), screen(product));
  await product.unmount();
});

test("断网接着录：不认识的先记条码；退出去还能接着盘；联网自己补传，认不出的拍照转成待认领", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await startArea(page, "Aisle 1");
  kit.isOffline = true;
  await page.scan(MUG);
  await enter(page, "20");
  await page.scan("9349999999999");
  const offline = "断网了，录的先存在手机上，联网后自动补传。";
  assert.ok(page.has("9349999999999") && page.has("现在连不上，认不出是什么。先记下数量，联网后再认。"), screen(page));
  assert.ok(page.texts().indexOf("货架上的数量") < page.texts().indexOf(offline), "提醒排在卡片下面：窄屏上不能把数字框挤到键盘后面去");
  await enter(page, "5");
  assert.ok(page.has(offline) && page.has("2 条待上传"), screen(page));
  await page.scan("9349999999999");
  assert.ok(page.has("这里已经录过 5 件") && !page.has("现在连不上，认不出是什么"), "又扫到同一个：不再重复那句，给数字框腾地方");
  await page.press("不录这个");
  await page.press("去提交");
  assert.ok(page.has("还有 2 条没传上去，联网后再核对"), screen(page));
  await page.unmount();

  // 断网重新打开：区域列表取不到，这台手机上没盘完的还能点进去。首页连分店都取不到时也一样。
  let again = page;
  for (const href of [AREAS, HOME]) {
    again = await kit.open(href);
    assert.ok(again.has("这台手机上没盘完的") && again.has("已盘 2 个 · 2 条待上传"), screen(again));
    await again.press(/^Aisle 1/);
    assert.ok(again.path() === "/count" && again.has("刚盘的 2"), screen(again));
    if (href === AREAS) await again.unmount();
  }

  // 连上了，切回 App 就自己补传；录的是什么时候数的，按那时候算。
  kit.isOffline = false;
  kit.bodies.length = 0;
  await kit.wake();
  assert.deepEqual(kit.bodies.flatMap(({ entries }) => entries).map(({ code, productCode, quantity }) => [code ?? productCode, quantity]), [["REV-PROD-001", 20], ["9349999999999", 5]]);
  assert.ok(!again.has("待上传") && again.has("要处理的 1") && again.has("系统不认识这个码"), screen(again));
  await again.press("去提交");
  assert.ok(again.has("先把这几条处理完，再核对。"), "要人处理的没处理完，不能核对");
  await again.press("拍照记成待认领");
  await again.press("拍照");
  assert.equal(kit.files.size, 1);
  await again.press("记成待认领");
  assert.ok(again.has("系统 57 → 实盘 44") && again.has("还有 1 个不认识的码等认领，不影响提交。"), screen(again));
  assert.equal(kit.files.size, 0, "照片传上去就从手机上删掉");
  await again.press("继续盘");
  assert.ok(again.path() === "/count" && again.has("系统不认识的码 1") && again.has("待认领") && !again.has("没有照片"), screen(again));
  await again.unmount();
});

test("断网录完就回首页去弄别的：那里写着还有几条没传，连上了不用点进盘点也会传完", async (context) => {
  const { kit, page } = await start(context, HOME);
  await page.press("盘点");
  await page.press(/^Aisle 2/);
  kit.isOffline = true;
  await page.scan(MUG);
  await enter(page, "6");
  await page.back();
  await page.back();
  assert.ok(page.path() === "" && page.has("Aisle 2 进行中 · 1 条待上传"), screen(page));
  kit.isOffline = false;
  kit.bodies.length = 0;
  await kit.wake();
  assert.deepEqual(kit.bodies.flatMap(({ entries }) => entries).map(({ code, quantity }) => [code, quantity]), [[MUG, 6]]);
  assert.equal(page.has("待上传"), false, screen(page));
});

test("换了店上班、看不到那张单了：录的都留着，要清掉得先点头；不清的，能看到了会接着传", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await page.press(/^Aisle 2/);
  const gone = { status: 404, errorCode: "COUNT_NOT_FOUND", message: "找不到这张盘点单" };
  await page.scan(CARD_3);
  kit.failNextPost = gone;
  await enter(page, "9");
  assert.ok(page.has("或者你现在看不到那家店。手机上还有 1 条没记进去。"), screen(page));
  await page.press("清掉");
  assert.equal(kit.alerts[kit.alerts.length - 1].title, "清掉这 1 条？");
  await page.answer("取消");
  assert.ok(page.path() === "/count" && page.has("1 条待上传"), screen(page));
  await kit.wake();
  assert.ok(!page.has("待上传") && !page.has("打不开这张盘点单") && page.has("刚盘的 2"), screen(page));

  await page.scan(MUG);
  kit.failNextPost = gone;
  await enter(page, "3");
  await page.press("清掉");
  await page.answer("清掉");
  assert.equal(page.path(), "/stocktake");
  await page.press(/^Aisle 2/);
  assert.ok(page.has("刚盘的 2") && !page.has("待上传"), screen(page));
});

test("录的时候认得、传的时候商品已经删了：转成待认领，写的是货号", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await page.press(/^Aisle 2/);
  const { count } = (await kit.apiClient.get(`${INVENTORY_API}stocktake/counts/review-count-3`)).data as { count: object };
  kit.answerOf = (request) => (request.endsWith("/entries")
    ? { count, results: kit.bodies[kit.bodies.length - 1].entries.map(({ entryId }: { entryId: string }) => ({ entryId, status: "not-found" })) }
    : null);
  await page.scan(MUG);
  await enter(page, "3");
  assert.ok(page.has("要处理的 1") && page.has("系统不认识这个码"), screen(page));
  await page.press("拍照记成待认领");
  await page.press("记成待认领");
  const { code, quantity, photoKey } = kit.bodies[kit.bodies.length - 1];
  assert.deepEqual([code, quantity, photoKey], ["REV-MUG-001", 3, undefined]);
  assert.ok(page.has("3 件 · 没有照片") && !page.has("要处理的"), screen(page));
});

test("单品盘点：从商品页带着子项进来，录完直接看差异，提交后回来扫下一个；没扫过不开单", async (context) => {
  const { kit, page } = await start(context, `${HOME}/product?storeCode=REV001&productCode=REV-PROD-003&setCodeId=review-set-003-2`);
  await page.press("盘点这个商品");
  assert.ok(page.path() === "/count" && page.has("单品盘点") && page.has("子项 REV-CANDLE-003-02"), screen(page));
  assert.ok(page.has("1 箱，自动算进去，不用数"), screen(page));
  await enter(page, "4", "确定，看差异");
  assert.ok(page.path() === "/count-review" && page.has("系统 −1 → 实盘 10"), screen(page));
  await page.press("提交盘点");
  assert.ok(page.path() === "/count" && page.has("扫一个商品的码，数好货架上的，马上能看差多少。"), screen(page));
  assert.ok(page.has("已提交，库存改好了") && page.has("系统 −1 → 实盘 10"), `说清楚刚才改成了几件：${screen(page)}`);
  await page.back();
  assert.ok(page.path() === "/product" && page.texts().includes("10") && page.has("14:30 盘点：货架 4 ＋ 存放的箱 6"), screen(page));
  await page.unmount();

  const entry = await kit.open(AREAS);
  await entry.press("单品盘点（扫一个改一个）");
  assert.ok(entry.path() === "/count" && !kit.requests.some((request) => request.startsWith("POST")), "点进来看一眼，不会多出一张空单");
  kit.isOffline = true;
  await entry.scan(TOWEL);
  assert.equal(entry.snackbar(), "开始盘要联网，连上之后再试。");
  kit.isOffline = false;
  await entry.scan("8888888888888");
  assert.ok(entry.has("系统不认识这个码") && kit.sounds[kit.sounds.length - 1] === "not_found", screen(entry));
  await entry.press("不录这个");
  await entry.scan(TOWEL);
  await enter(entry, "7", "确定，看差异");
  await entry.press("继续盘");
  await entry.back();
  assert.equal(entry.count("单品盘点（还有 1 个没提交）"), 1);
});

test("单品盘点交错了：从「已提交」点进去作废，回来就不再说改好了", async (context) => {
  const { page } = await start(context, `${HOME}/count?storeCode=REV001`);
  await page.scan(MUG);
  await enter(page, "3", "确定，看差异");
  await page.press("提交盘点");
  await page.press("看这张单");
  assert.ok(page.path() === "/count-record" && page.has("已提交"), screen(page));
  await page.press("作废这张盘点单");
  await page.press("作废");
  await page.back();
  assert.ok(page.path() === "/count" && !page.has("库存改好了") && page.has("扫一个商品的码"), screen(page));
});

test("核对时回去重数：带着这个商品回到录数页，以这次为准；别处又录过的重新取一份，选过的留着", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await startArea(page, "Aisle 1");
  await page.scan(CARD_3);
  await enter(page, "18");
  // 同一个商品再扫到：默认是再加。
  await page.scan(CARD_3);
  assert.ok(page.has("这里已经录过 18 件"), screen(page));
  await enter(page, "2");
  await page.press("去提交");
  assert.ok(page.has("系统 46 → 实盘 20") && page.has("差得多的 · 可以回去再数一遍"), screen(page));
  await page.press("没货了，记 0");
  await page.press("重数");
  assert.ok(page.path() === "/count" && page.has("Demo Greeting Card") && page.has("这里已经录过 20 件"), screen(page));
  await enter(page, "45");
  await page.press("去提交");
  assert.ok(page.has("看其余 1 个") && !page.has("差得多的"), "只差 1 件，收起来");
  assert.equal(page.isDisabled("提交盘点"), false, "刚才选过的还在");
  await page.press("看其余 1 个");
  assert.ok(page.has("系统 46 → 实盘 45"), screen(page));

  // 别人用另一台手机又录了一个：不能按旧的提交。
  const countGuid = kit.pushed.map((href) => /count-review\?.*countGuid=([^&]+)/.exec(href)?.[1]).find(Boolean) as string;
  const sendEntry = (code: string, quantity: number) => kit.apiClient.post(`${INVENTORY_API}stocktake/counts/${countGuid}/entries`, {
    entries: [{ entryId: `other-${code}`, code, mode: "add", quantity, secondsAgo: 0 }],
  });
  await sendEntry(TOWEL, 3);
  await page.press("提交盘点");
  assert.ok(page.path() === "/count-review" && page.has("单子刚才又改过，重新看一下。") && page.has("系统 ≈16 → 实盘 3"), screen(page));
  assert.equal(page.isDisabled("提交盘点"), false);

  // 区域刚被停用：说清楚，录的和选的都还在，重新启用再点就行。
  kit.failNextPost = { status: 409, errorCode: "COUNT_AREA_NOT_FOUND", message: "这个区域已经停用或删除了：重新启用它再提交，或者作废这张单" };
  await page.press("提交盘点");
  assert.ok(page.path() === "/count-review" && page.has("这个区域已经停用或删除了") && page.has("系统 ≈16 → 实盘 3"), screen(page));
  await page.press("提交盘点");
  assert.ok(page.path() === "/count-record" && page.has("没货，记 0"), screen(page));
});

test("提交到一半：返回、切换账号都先拦着；交上了自己跳到结果，没交上说清楚原因、可以走", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await page.press(/^Aisle 2/);
  await page.press("去提交");
  kit.failNextPost = { status: 409, errorCode: "INVENTORY_BUSY", message: "库存正在更新，请过一会儿再试" };
  await page.press("提交盘点");
  assert.ok(page.has("库存正在更新，请过一会儿再试") && !hasPendingWork(), screen(page));
  await page.back();
  assert.deepEqual([page.path(), kit.alerts.length], ["/count", 0], "没在提交就不拦");

  await page.press("去提交");
  let release = (): void => undefined;
  kit.hold = new Promise((done) => { release = done; });
  await page.press("提交盘点");
  await page.back();
  assert.deepEqual([page.path(), kit.alerts[0]?.title, hasPendingWork()], ["/count-review", "正在提交", true]);
  kit.hold = null;
  release();
  await kit.flush();
  assert.ok(page.path() === "/count-record" && page.has("已提交") && kit.alerts.length === 1, `自己跳走不能被自己拦住：${screen(page)}`);
  assert.equal(hasPendingWork(), false);
  await page.back();
  assert.equal(page.path(), "/stocktake");
});

test("正盘着，别人把单子提交了：说清楚哪几条没记进去，看过了再清掉", async (context) => {
  const { kit, page } = await start(context, AREAS);
  // 别人正在盘的，直接接着盘，不再问。
  await page.press(/^Aisle 2/);
  assert.ok(page.path() === "/count" && kit.alerts.length === 0 && page.has("刚盘的 1") && page.has("Demo Cotton Towel"), screen(page));
  await page.scan(MUG);
  const countGuid = "review-count-3";
  const review = (await kit.apiClient.get(`${INVENTORY_API}stocktake/counts/${countGuid}/review`)).data as { version: string };
  await kit.apiClient.post(`${INVENTORY_API}stocktake/counts/${countGuid}/submit`, { version: review.version, missing: [] });
  await enter(page, "6");
  assert.ok(page.has("这张单已经提交了") && page.has("下面 1 条没赶上，没记进去") && page.has("Demo Ceramic Mug"), screen(page));
  await page.press("知道了");
  assert.ok(page.path() === "/count-record" && page.has("已提交") && !page.has("Demo Ceramic Mug"), screen(page));
  await page.back();
  assert.equal(page.path(), "/stocktake");
  assert.equal(page.has("这台手机上没盘完的"), false, "看过了就不再留着");
});

test("还没选是哪个子项、还有待认领没传，单子就被作废了：一样列出来，不会悄悄没掉", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await page.press(/^Aisle 2/);
  kit.isOffline = true;
  await page.scan(CANDLES);
  await enter(page, "4");
  kit.isOffline = false;
  await kit.wake();
  assert.ok(page.has("是套装，还没选是哪个子项"), screen(page));
  await page.press("选子项");
  assert.ok(page.has("是哪个子项？") && page.has("REV-CANDLE-003-01"), screen(page));
  await page.press("不录这个");
  await page.scan("9349999999999");
  await enter(page, "2", "记成待认领");
  assert.ok(page.has("系统不认识的码 1"), screen(page));
  await kit.apiClient.post(`${INVENTORY_API}stocktake/counts/review-count-3/void`, { status: "in-progress" });
  await page.scan("9348888888888");
  await enter(page, "3", "记成待认领");
  assert.ok(page.has("这张单已经作废了") && page.has("下面 2 条没赶上，没记进去"), screen(page));
  assert.ok(page.has("Demo Scented Candle Set") && page.has("9348888888888") && !page.has("9349999999999"), "已经记上的那个不算");
});

test("服务器不收的待认领：核对之前要先处理掉，不会提交完才发现没记上", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await page.press(/^Aisle 2/);
  await page.scan("9349999999999");
  kit.failNextPost = { status: 400, errorCode: "INVALID_REQUEST", message: "待认领的内容不正确" };
  await enter(page, "2", "记成待认领");
  assert.ok(page.has("要处理的 1") && page.has("待认领没记上"), screen(page));
  await page.press("去提交");
  assert.ok(page.has("先把这几条处理完，再核对。") && page.has("9349999999999"), screen(page));
  await page.press("删掉");
  assert.ok(page.has("系统 ≈16 → 实盘 12"), `处理完自己接着核对：${screen(page)}`);
});

test("下班后没了盘点权限：录的还在手机上，说清楚，能手动再试", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await page.press(/^Aisle 2/);
  await page.scan(CARD_3);
  kit.failNextPost = { status: 403, errorCode: "INVENTORY_NOT_ALLOWED", message: "没有这家店的库存权限" };
  await enter(page, "9");
  assert.ok(page.has("现在没有盘点权限（可能已经下班），录的还在手机上。") && page.has("待上传"), screen(page));
  await page.press("再试一次");
  assert.ok(!page.has("待上传") && !page.has("没有盘点权限") && page.has("刚盘的 2"), screen(page));
});

test("按了数字还没点「确定」就要走：先问一句，不让这个数悄悄没了；整张单都不要了就不再问", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await startArea(page, "Checkout");
  await page.scan(CARD_3);
  await page.back();
  assert.deepEqual([page.path(), kit.alerts.length], ["/stocktake", 1], "还没按数字，直接走（那一次是问要不要开始盘）");

  await page.press(/^Checkout/);
  await page.scan(CARD_3);
  await page.press("3");
  await page.back();
  assert.deepEqual([page.path(), kit.alerts[1]?.title], ["/count", "手上这个还没存"]);
  await page.answer("继续录");
  await page.press("确定，下一个");
  assert.ok(page.has("刚盘的 1"), screen(page));
  await page.scan("9349999999999");
  await page.press("拍照");
  await page.back();
  assert.deepEqual([page.path(), kit.alerts.length], ["/count", 3], "只拍了照片也算填过");
  await page.answer("离开");
  assert.equal(page.path(), "/stocktake");

  await page.press(/^Checkout/);
  assert.ok(page.has("刚盘的 1"), "点过确定的还在");
  await page.scan(CARD_3);
  await page.press("5");
  await page.press("更多");
  await page.press("不盘了（作废）");
  await page.press("作废");
  assert.deepEqual([page.path(), kit.alerts.length], ["/stocktake", 3]);
});

test("删掉一行、整张作废；作废过的单只能看，不能再作废", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await startArea(page, "Checkout");
  await page.scan(CARD_3);
  await enter(page, "3");
  await page.press(/^Demo Greeting Card/);
  await page.press("删掉这一行");
  assert.equal(kit.alerts[kit.alerts.length - 1].title, "删掉「Demo Greeting Card」这一行？");
  await page.answer("删掉这一行");
  assert.ok(page.has("从第一个货架开始，扫一个数一个。") && !page.has("刚盘的"), screen(page));
  await page.press("更多");
  await page.press("不盘了（作废）");
  await page.type("原因", "点错了");
  await page.press("作废");
  assert.equal(page.path(), "/stocktake");
  assert.ok(page.has("还没盘过"), screen(page));
  await page.press("盘点记录");
  await page.press("已作废");
  await page.press(/^Checkout/);
  assert.ok(page.path() === "/count-record" && page.has("14:30 App Review Demo 作废：点错了") && page.has("没提交就作废了，没有差异。"), screen(page));
  assert.equal(page.count("作废这张盘点单"), 0);
  await page.back();

  // 提交过的也能作废：库存退回盘点之前的算法。
  await page.press("已提交");
  await page.press(/^Aisle 1/);
  await page.press("作废这张盘点单");
  assert.ok(page.has("作废后库存会退回盘点之前的算法，流水里留一条反向记录。"));
  kit.bodies.length = 0;
  await page.press("作废");
  assert.deepEqual(kit.bodies, [{ status: "submitted" }], "带上看到的状态：别人刚动过就不会作废错");
  assert.ok(page.has("已经作废，不算进库存。下面是提交时的结果。") && page.has("系统 63 → 实盘 48"), screen(page));
});

test("区域管理：加、改名、换顺序、停用、删除；一个区域都没有时先引导建", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await page.press("区域管理");
  await page.press("新增区域");
  await page.type("区域名称", " 仓库门口 ");
  await page.press("添加");
  await page.press("仓库门口：上移");
  await page.press("Checkout");
  await page.type("区域名称", "Aisle 1");
  await page.press("改名");
  assert.ok(page.has("已经有叫这个名字的区域"), screen(page));
  await page.type("区域名称", "Counter");
  await page.press("改名");
  await page.press("Aisle 3");
  await page.press("删除");
  assert.ok(page.has("「Aisle 3」开过盘点单，已改成停用"), screen(page));
  await page.press("Aisle 2");
  await page.press("停用");
  assert.ok(page.has("这个区域还有没提交的盘点单"), screen(page));
  await page.press("取消");
  const overview = (await kit.apiClient.get(`${INVENTORY_API}stocktake/overview`, { params: { storeCode: "REV001" } })).data as { areas: { name: string; isActive: boolean }[] };
  assert.deepEqual(overview.areas.map(({ name, isActive }) => [name, isActive]), [
    ["Aisle 1", true], ["Aisle 2", true], ["仓库门口", true], ["Counter", true], ["Aisle 3", false], ["Window display", false],
  ]);
  await page.unmount();

  kit.reset();
  let areas: object[] = [];
  kit.answerOf = (request) => {
    if (request === "POST stocktake/areas") {
      const name = kit.bodies[kit.bodies.length - 1].name as string;
      areas = [...areas, { areaGuid: name, name, sortOrder: areas.length, isActive: true }];
      return { areaGuid: name };
    }
    return request === "GET stocktake/overview"
      ? { storeCode: "REV001", today: "2027-01-01", stockDate: "2027-01-01", canCount: true, canEditAreas: true, areas, areaCount: areas.length, countedAreaCountThisMonth: 0, storedCartonCount: 0, storedCartonQuantity: 0, untrackedProductCount: 0 }
      : null;
  };
  const empty = await kit.open(AREAS);
  assert.ok(empty.has("先把店分成几个区域") && !empty.has("存放的箱不用数"), screen(empty));
  await empty.press("过道 1");
  await empty.press("收银台");
  assert.ok(empty.has("本月已盘 0 / 2") && empty.count("过道 1") === 0 && empty.count("过道 2") === 1, screen(empty));
});

test("没启用的店、没有菜单、没有盘点权限：一个盘点的请求都不发", async (context) => {
  const { kit, page } = await start(context, AREAS);
  await page.unmount();
  const settings = (await kit.apiClient.get<InventoryStores>(`${INVENTORY_API}settings/stores`)).data;
  const paths = ["stocktake", "count", "count?countGuid=review-count-3", "count-review?countGuid=review-count-3", "count-records", "count-record?countGuid=review-count-3"];
  const hrefOf = (path: string, storeCode: string) => `${HOME}/${path}${path.includes("?") ? "&" : "?"}storeCode=${storeCode}`;
  for (const path of paths) {
    kit.routeNames = ["workbench"];
    let opened = await kit.open(hrefOf(path, "REV001"));
    assert.deepEqual(kit.requests, [], `没有菜单：${path}`);
    await opened.unmount();
    kit.routeNames = ["store-inventory"];
    opened = await kit.open(hrefOf(path, "REV002"));
    assert.deepEqual(kit.requests, ["GET settings/stores"], `没启用：${path}`);
    assert.ok(opened.has("这家店没有启用库存。"), screen(opened));
    await opened.unmount();
  }
  kit.answerOf = (request) => (request === "GET settings/stores"
    ? { ...settings, stores: settings.stores.map((store) => ({ ...store, canCount: false })) }
    : null);
  for (const path of ["count", "count-review?countGuid=review-count-3"]) {
    const opened = await kit.open(hrefOf(path, "REV001"));
    assert.deepEqual(kit.requests, ["GET settings/stores"], path);
    assert.ok(opened.has("没有这家店的库存权限。"), screen(opened));
    await opened.unmount();
  }
  // 链接里没带是哪张单：说清楚，不一直转圈，也不拿空的编号去问。
  kit.answerOf = () => null;
  for (const path of ["count-review", "count-record"]) {
    const opened = await kit.open(hrefOf(path, "REV001"));
    assert.ok(opened.has("找不到这张盘点单。"), screen(opened));
    assert.deepEqual(kit.requests, ["GET settings/stores"], path);
    await opened.unmount();
  }
  // App 先更新、后端还是旧版：分店设置里没有这两项，首页和原来一样，不去问还没有的接口。
  kit.answerOf = (request) => (request === "GET settings/stores"
    ? { ...settings, stores: settings.stores.map(({ canCount: _count, canAdjust: _adjust, ...store }) => store) }
    : null);
  const home = await kit.open(HOME);
  assert.ok(kit.requests.length > 1 && !kit.requests.some((request) => /stocktake|adjustments/.test(request)), kit.requests.join());
  assert.ok(home.count("库存列表") === 1 && home.has("入库"), screen(home));
  assert.equal(home.count("盘点") + home.count("自用") + home.count("损耗") + home.count("盘点进度"), 0, screen(home));
  await home.unmount();
});
