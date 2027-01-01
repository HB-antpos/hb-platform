// 库存各页的真实渲染：真页面 + 真取数（TanStack Query）+ 真文案，只把 react-native / paper 换成空壳、把接口客户端换成审核模式的假后端。
// 钉住：没有菜单、没启用库存时一个请求都不多发；扫码去哪；改实收、入库、撤销、别人先动过单据、改到一半下班时页面怎么跟上。
import assert from "node:assert/strict";
import Module from "node:module";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from "axios";
import { createInstance } from "i18next";
import React, { act } from "react";
import { createIosReviewDataStore } from "../ios-review/data-store";
import { createIosReviewAxiosAdapter, createIosReviewTransport } from "../ios-review/transport";
import { unwrapApiEnvelope } from "../../shared/api/api-envelope";
import commonZh from "../../locales/zh/common.json";
import zh from "../../locales/zh/screens/storeInventory.json";
import { documentOf, lineOf, partOf } from "./test-data";
import type { ReceiptDetail } from "./types";

type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));

const BASE = "/react/v1/store-inventory/";

async function run() {
  Object.assign(globalThis, { __DEV__: false, IS_REACT_ACT_ENVIRONMENT: true, React });
  const mockModule = (name: string, exports: object) => {
    const filename = require.resolve(name);
    const module = new Module(filename);
    module.filename = filename;
    module.loaded = true;
    module.exports = exports;
    require.cache[filename] = module;
  };
  const rendererReactFilename = require.resolve("react", { paths: [require.resolve("test-renderer")] });
  if (rendererReactFilename !== require.resolve("react")) mockModule(rendererReactFilename, React);
  const h = React.createElement;
  const host = (type: string) => {
    const Stub = (props: Record<string, unknown>) => h(type, props);
    Stub.displayName = type;
    return Stub;
  };
  const hosts = (...names: string[]) => Object.fromEntries(names.map((name) => [name, host(name)]));
  const slot = (value: unknown) => (typeof value === "function" ? h(value as React.FC) : value as React.ReactNode);

  // ───────── 空壳 ─────────
  const alerts: { title: string; buttons: { text: string; onPress?: () => void }[] }[] = [];
  mockModule("react-native", {
    ...hosts("View", "Pressable", "ScrollView", "ActivityIndicator", "TextInput", "RefreshControl", "KeyboardAvoidingView"),
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    Platform: { OS: "ios", select: (values: Record<string, unknown>) => values.ios ?? values.default },
    Keyboard: { dismiss: () => undefined },
    Alert: { alert: (title: string, _: string, buttons: { text: string; onPress?: () => void }[]) => alerts.push({ title, buttons }) },
    FlatList: (props: Record<string, any>) => h(
      "FlatList",
      null,
      slot(props.ListHeaderComponent),
      props.data.length === 0
        ? slot(props.ListEmptyComponent)
        : props.data.map((item: unknown, index: number) => h(React.Fragment, { key: props.keyExtractor(item, index) }, props.renderItem({ item, index }))),
      slot(props.ListFooterComponent),
    ),
  });
  mockModule("react-native-paper", {
    ...hosts("Text", "ActivityIndicator"),
    Button: ({ children, ...props }: { children?: React.ReactNode }) => h("Pressable", props, children),
    Searchbar: host("TextInput"),
    Snackbar: ({ visible, children }: { visible: boolean; children?: React.ReactNode }) => (visible ? h("Snackbar", null, children) : null),
  });
  mockModule("@expo/vector-icons", { MaterialCommunityIcons: host("Icon") });
  mockModule("react-native-safe-area-context", { SafeAreaView: host("SafeAreaView") });
  const pushed: string[] = [];
  let params: Record<string, string> = {};
  const noGuard = { prevent: false, intercept: (_: object): void => undefined };
  let guard = noGuard;
  let focused = true;
  const router = { push: (href: string) => pushed.push(href), replace: (href: string) => pushed.push(`replace ${href}`), back: () => undefined, canGoBack: () => true };
  const dispatched: unknown[] = [];
  mockModule("expo-router", {
    useRouter: () => router,
    useLocalSearchParams: () => params,
    useIsFocused: () => focused,
    useNavigation: () => ({ dispatch: (action: unknown) => dispatched.push(action) }),
  });
  mockModule("expo-router/react-navigation", {
    // 和真的一样：布局阶段登记，页面卸载时解除。
    usePreventRemove: (prevent: boolean, intercept: (event: object) => void) => {
      React.useLayoutEffect(() => {
        guard = { prevent, intercept };
        return () => { guard = noGuard; };
      });
      return () => undefined;
    },
  });

  // ───────── 别的模块：只留接口 ─────────
  const components = (path: string, stubs: object) => mockModule(require.resolve(path), stubs);
  components("../warehouse-picking/components/PickHeader", {
    PickHeader: ({ title, subtitle, right }: { title: string; subtitle?: string; right?: React.ReactNode }) =>
      h("Header", null, h("Text", null, title), subtitle ? h("Text", null, subtitle) : null, right),
  });
  components("../warehouse-picking/components/PickCameraSheet", { PickCameraSheet: () => null });
  components("../warehouse-picking/components/ProductThumb", { ProductThumb: () => null });
  components("../../components/ui/PreviewableImage", { PreviewableImage: () => null });
  components("../../components/ui/OptionPickerSheet", { OptionPickerSheet: () => null });
  components("../../components/ui/StorePickerModal", { StorePickerModal: () => null });
  components("../../components/ui/BusinessSheet", {
    BusinessSheet: ({ visible, title, children, footer }: { visible: boolean; title: string; children: React.ReactNode; footer: React.ReactNode }) =>
      (visible ? h("Sheet", null, h("Text", null, title), children, footer) : null),
  });
  components("../../components/attendance/approvals/approval-ui", { PatternFill: () => null });
  components("../../components/sales-orders", { SalesOrderDetailSheet: () => null });
  components("../sales-orders/api", { fetchSalesOrderDetail: async () => null });
  components("../sales-orders/invoice", {});
  const sounds: string[] = [];
  components("../scanner/scan-sound", { playScanFeedbackSound: (sound: string) => sounds.push(sound), preloadScanFeedbackSounds: () => undefined });
  let scan: (code: string) => Promise<void> = async () => undefined;
  components("../scanner/use-hid-barcode-scanner", {
    useHidBarcodeScanner: (options: { onScan: typeof scan }) => {
      scan = options.onScan;
      return { pauseHiddenInputFocus: () => undefined, resumeHiddenInputFocus: () => undefined, textInputProps: null };
    },
  });
  let routeNames: string[] = [];
  components("../navigation/access-context", { useAppNavigationAccess: () => ({ orderedVisibleRouteNames: routeNames }) });
  components("../../store/cart-store", { useCartStore: (pick: (state: object) => unknown) => pick({ selectedStore: { storeCode: "REV001" } }) });
  components("../../store/auth-store", {
    useAuthStore: (pick: (state: object) => unknown) =>
      pick({ isAuthenticated: true, access: { hasPermission: () => false }, iosReviewOfflineGuardActive: true }),
  });
  const i18n = createInstance();
  await i18n.init({
    lng: "zh",
    resources: { zh: { storeInventory: zh, common: commonZh } },
    ns: ["storeInventory", "common"],
    defaultNS: "storeInventory",
    interpolation: { escapeValue: false },
  });
  components("../../shared/i18n/use-app-translation", { useAppTranslation: () => ({ t: i18n.t, language: "zh" }) });

  // ───────── 假后端：记下每个请求；可以让下一个提交失败、让返回晚一点到、换掉某个请求的返回（演示数据里没有的情况）─────────
  const requests: string[] = [];
  const bodies: { version?: string; [key: string]: unknown }[] = [];
  let failNextPost: { status: number; errorCode: string; message: string } | null = null;
  let hold: Promise<void> | null = null;
  let answerOf: (request: string) => object | null = () => null;
  const backend = createIosReviewAxiosAdapter(createIosReviewTransport(createIosReviewDataStore(new Date("2027-01-01T04:30:00Z"))));
  const apiClient = axios.create({
    adapter: async (config: InternalAxiosRequestConfig) => {
      const method = (config.method ?? "get").toUpperCase();
      const request = `${method} ${config.url?.replace(BASE, "")}`;
      requests.push(request);
      if (hold) await hold;
      if (method === "POST") bodies.push(JSON.parse(String(config.data)));
      if (method === "POST" && failNextPost) {
        const { status, ...data } = failNextPost;
        failNextPost = null;
        throw new AxiosError("Request failed", "ERR_BAD_REQUEST", config, undefined, { status, data: { success: false, ...data } } as AxiosResponse);
      }
      const answer = answerOf(request);
      return answer ? ({ data: answer, status: 200, statusText: "OK", headers: {}, config } as AxiosResponse) : backend(config);
    },
  });
  apiClient.interceptors.response.use((response) => ({ ...response, data: unwrapApiEnvelope(response.data) }));
  components("../../shared/api/client", { apiClient });

  const { createRoot } = await import("test-renderer");
  const { InventoryHomeScreen } = await import("./home-screen");
  const { ProductStockCard } = await import("./product-stock-card");
  const { ProductStockScreen } = await import("./product-screen");
  const { ReceiptScreen } = await import("./receipt-screen");
  const { ReceiptsScreen } = await import("./receipts-screen");
  const { StocksScreen } = await import("./stocks-screen");
  const { UndoReceiptSheet } = await import("./undo-receipt-sheet");
  const { refreshInventory, useInventoryBadge } = await import("./use-store-inventory");

  const flush = async () => {
    for (let index = 0; index < 8; index += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const mount = async (render: () => React.ReactElement) => {
    requests.length = bodies.length = pushed.length = alerts.length = sounds.length = 0;
    client.clear();
    const root = createRoot();
    const draw = async () => {
      await act(async () => root.render(h(QueryClientProvider, { client }, render())));
      await flush();
    };
    await draw();
    const container = root.container as unknown as { queryAll: (predicate: (node: Node) => boolean) => Node[] };
    const all = (type: string) => container.queryAll((node) => node.type === type);
    const buttons = (label: string) => all("Pressable").filter((node) => node.props.accessibilityLabel === label || textOf(node) === label);
    return {
      draw,
      texts: () => all("Text").map(textOf),
      has: (text: string) => all("Text").some((node) => textOf(node).includes(text)),
      isEmpty: () => container.queryAll(() => true).length === 0,
      snackbar: () => all("Snackbar").map(textOf).join(),
      isDisabled: (label: string) => Boolean(buttons(label)[0]?.props.disabled),
      count: (label: string) => buttons(label).length,
      /** 输入框里现在的字；label 写开头就行。 */
      valueOf: (label: string) => all("TextInput").find((node) => String(node.props.accessibilityLabel).startsWith(label))?.props.value as string | undefined,
      /** 弹层画在页面后面；页面和弹层有同名按钮时，最后一个才是弹层里的。 */
      press: async (label: string, where: "first" | "last" = "first") => {
        const matches = buttons(label);
        const node = where === "first" ? matches[0] : matches[matches.length - 1];
        assert.ok(node, `找不到「${label}」，现有：${all("Pressable").map((item) => item.props.accessibilityLabel ?? textOf(item)).join(" | ")}`);
        assert.ok(!node.props.disabled, `「${label}」点不了`);
        await act(async () => { node.props.onPress(); });
        await flush();
      },
      type: async (label: string, value: string) => {
        const node = all("TextInput").find((item) => String(item.props.accessibilityLabel).startsWith(label));
        assert.ok(node, `找不到输入框「${label}」，现有：${all("TextInput").map((item) => item.props.accessibilityLabel).join(" | ")}`);
        await act(async () => { node.props.onChangeText(value); });
      },
      unmount: () => act(async () => root.unmount()),
    };
  };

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

  routeNames = ["product-query", "workbench"];
  let page = await mount(() => h(React.Fragment, null, card(), h(Badge)));
  assert.deepEqual([requests, page.isEmpty(), badges[badges.length - 1]], [[], true, 0], "菜单里没有「库存管理」：不请求、不显示、没有角标");
  await page.unmount();

  routeNames = ["product-query", "store-inventory"];
  storeCode = "REV002";
  page = await mount(card);
  assert.deepEqual(requests, ["GET settings/stores"], "这家店没启用：只看了一眼有没有启用");
  assert.equal(page.isEmpty(), true);
  await page.unmount();

  // ───────── 商品查询页的库存卡片 ─────────
  storeCode = "REV001";
  page = await mount(card);
  assert.ok(page.has("当前库存") && page.has("43") && page.has("入库累计"), page.texts().join(" | "));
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
  assert.ok(page.has("子项 REV-CANDLE-003-01") && page.has("13"), "扫到子项的码，直接显示这个子项的");
  assert.equal(page.has("27"), false);
  await page.unmount();

  // ───────── 工作台角标：下班后菜单没了，缓存还在也不能再去问 ─────────
  page = await mount(() => h(Badge));
  assert.equal(badges[badges.length - 1], 4);
  assert.deepEqual(requests.splice(0).sort(), ["GET receipts/summary", "GET settings/stores"]);
  routeNames = ["product-query"];
  await page.draw();
  await act(async () => { await refreshInventory(client); });
  await flush();
  assert.deepEqual([badges[badges.length - 1], requests], [0, []]);
  await page.unmount();
  routeNames = ["product-query", "store-inventory", "packing"];

  // ───────── 首页 ─────────
  params = {};
  page = await mount(() => h(InventoryHomeScreen));
  assert.ok(page.has("进货单 1 张 · 部分入库 3 张") && page.has("截至 14:30"), page.texts().join(" | "));
  await page.press("入库 4");
  assert.deepEqual(pushed, ["/store-inventory/receipts?storeCode=REV001"]);
  for (const later of ["盘点", "自用", "损耗", "订货推荐"]) assert.equal(page.has(later), false, `${later} 是后面批次的`);
  await page.unmount();

  // ───────── 路由里的店没启用：说清楚，不悄悄换成别家 ─────────
  params = { storeCode: "REV002" };
  page = await mount(() => h(StocksScreen));
  assert.ok(page.has("这家店没有启用库存。"));
  assert.deepEqual(requests, ["GET settings/stores"]);
  await page.unmount();

  // ───────── 库存列表：扫码直接打开；连着扫的不重复去查 ─────────
  params = { storeCode: "REV001" };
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
  hold = new Promise((done) => { release = done; });
  let late = Promise.resolve();
  await act(async () => { late = scan("9330000000017"); });
  focused = false;
  await page.draw();
  hold = null;
  release();
  await act(async () => { await late; });
  assert.deepEqual([pushed, sounds], [[], []]);
  focused = true;
  await page.unmount();

  // ───────── 商品页：预测是怎么一步步算出来的 ─────────
  params = { storeCode: "REV001", productCode: "REV-PROD-002" };
  page = await mount(() => h(ProductStockScreen));
  for (const text of ["≈16", "结余 ≈−8，按 0 接着算", "半年内有 2 次进货：较可信", "供应商"]) {
    assert.equal(page.has(text), text !== "供应商", `${text}：${page.texts().join(" | ")}`);
  }
  await page.unmount();
  params = { storeCode: "REV001", productCode: "REV-PROD-003", setCodeId: "gone" };
  page = await mount(() => h(ProductStockScreen));
  assert.ok(page.has("这个子项已经不在套装里了") && page.has("当前库存（各子项合计）"));
  await page.unmount();

  // ───────── 入库列表 ─────────
  params = { storeCode: "REV001" };
  page = await mount(() => h(ReceiptsScreen));
  assert.ok(page.has("待入库 4") && page.has("今天已入库"));
  await page.press("去签收 REV-ORDER-0002");
  assert.deepEqual(pushed.splice(0), ["/packing/receive-order?orderGuid=review-order-002"]);
  await page.press("核对入库 Demo Local Supplier");
  assert.deepEqual(pushed.splice(0), ["/store-inventory/receipt?storeCode=REV001&documentType=invoice&documentGuid=review-invoice-002"]);
  await page.unmount();
  routeNames = ["store-inventory"];
  page = await mount(() => h(ReceiptsScreen));
  assert.equal(page.count("去签收 REV-ORDER-0002"), 0, "没有「分店打包」的账号不给签收入口");
  await page.press("查看 REV-ORDER-0002");
  assert.match(pushed[0], /^\/store-inventory\/receipt\?/);
  await page.unmount();

  // ───────── 核对实收：只交改过的行；没填好不能提交；改了没入库离开要问 ─────────
  params = { storeCode: "REV001", documentType: "invoice", documentGuid: "review-invoice-002" };
  page = await mount(() => h(ReceiptScreen));
  assert.ok(page.has("入库 3 行 · 120 件") && page.has("和单据一样，少收多收的改一下 · 套装按子项件数算"), page.texts().join(" | "));
  assert.equal(guard.prevent, false);
  await page.type("Demo Ceramic Mug 实收", "");
  assert.equal(page.isDisabled("确认入库"), true, "清空的格子不能当成按单据全收");
  assert.ok(page.has("还有 1 格没填好"));
  await page.type("Demo Ceramic Mug 实收", "20");
  await page.type("REV-CANDLE-003-02 实收", "11");
  assert.ok(page.has("入库 3 行 · 115 件") && page.has("比单据少 5 件"));
  await page.type("Demo Greeting Card 实收", "65");
  assert.ok(page.has("入库 3 行 · 120 件") && page.has("比单据少 5 件 · 比单据多 5 件"), "抵消了也不能说和单据一样");
  await page.type("Demo Greeting Card 实收", "60");
  assert.equal(guard.prevent, true);
  act(() => guard.intercept({ data: { action: { type: "GO_BACK" } } }));
  assert.deepEqual([alerts[0].title, dispatched], ["改过的实收还没入库", []]);
  alerts[0].buttons[1].onPress?.();
  assert.deepEqual(dispatched, [{ type: "GO_BACK", source: undefined }], "确认离开后才放行");

  // 库存正忙：填好的数留着，可以再点一次。
  failNextPost = { status: 409, errorCode: "INVENTORY_BUSY", message: "库存正在更新，请稍后再试" };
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
  assert.equal(guard.prevent, false, "入完就不用再拦");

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
  await apiClient.post(`${BASE}receipts/invoice/review-invoice-002/receive`, { version, lines: [] });
  await page.press("确认入库");
  assert.equal(page.snackbar(), "核对之后这张单有变化，请再核对一遍");
  assert.ok(page.has("3 行 · 120 件"), "显示的是别人入的数，不是自己填的");
  assert.deepEqual([page.count("确认入库"), guard.prevent], [0, false]);
  await page.press("撤销入库");
  await page.press("撤销入库", "last");
  await page.unmount();

  // ───────── 核对到一半单据被改了：一行都不入，没变的格子留着填过的，变了的换成新的数 ─────────
  const original = (await apiClient.get<ReceiptDetail>(`${BASE}receipts/invoice/review-invoice-002`)).data;
  page = await mount(() => h(ReceiptScreen));
  await page.type("Demo Ceramic Mug 实收", "20");
  await page.type("Demo Greeting Card 实收", "50");
  const changed: ReceiptDetail = {
    ...original,
    version: "changed",
    lines: original.lines.map((line) => (line.productName === "Demo Greeting Card" ? { ...line, documentQuantity: 48, remainingQuantity: 48 } : line)),
  };
  answerOf = (request) => (request === "GET receipts/invoice/review-invoice-002" ? changed : null);
  failNextPost = { status: 409, errorCode: "DOCUMENT_CHANGED", message: "核对之后这张单有变化，请再核对一遍" };
  await page.press("确认入库");
  assert.deepEqual([page.valueOf("Demo Ceramic Mug 实收"), page.valueOf("Demo Greeting Card 实收")], ["20", "48"]);
  assert.ok(page.has("入库 3 行 · 104 件"), page.texts().join(" | "));
  assert.equal(guard.prevent, true, "填过的还在，离开照旧要问");
  bodies.length = 0;
  await page.press("确认入库");
  assert.deepEqual(bodies, [{ version: "changed", lines: [{ lineGuid: "REV-INV-0002-line-1", quantity: 20 }] }], "再提交的是新的那一版");
  answerOf = () => null;
  await page.unmount();

  // ───────── 改到一半下班了：外壳要退回工作台，守卫不能再拦；页面收起来，不再去问 ─────────
  const exits: boolean[] = [];
  const Shell = ({ children }: { children?: React.ReactNode }) => {
    const hasMenu = routeNames.includes("store-inventory");
    React.useEffect(() => {
      if (!hasMenu) exits.push(guard.prevent);
    }, [hasMenu]);
    return children;
  };
  page = await mount(() => h(Shell, null, h(ReceiptScreen)));
  await page.type("Demo Ceramic Mug 实收", "20");
  assert.equal(guard.prevent, true);
  routeNames = ["workbench"];
  requests.length = 0;
  await page.draw();
  assert.deepEqual(exits, [false]);
  assert.ok(page.has("没有这家店的库存权限。") && !page.has("确认入库"), page.texts().join(" | "));
  await act(async () => { await refreshInventory(client); });
  await flush();
  assert.deepEqual(requests, []);
  await page.unmount();
  routeNames = ["store-inventory"];

  // ───────── 单据上写的就是某一个子项的码：一行，写清楚进的是哪个子项，不说「几套」 ─────────
  answerOf = (request) => (request === "GET receipts/invoice/review-invoice-002" ? {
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
  answerOf = (request) => (request === "POST receipts/invoice/doc-1/undo" ? { status: "pending", lineCount: 1, quantity: 3 } : null);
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
  process.exitCode = 1;
});
