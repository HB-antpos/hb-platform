// 订货推荐各页的真实渲染：真页面 + 真取数（TanStack Query）+ 真文案，只把 react-native / paper 换成空壳、把接口客户端换成审核模式的假后端。
// 钉住：没有菜单、没启用库存时一个请求都不多发；看不到进货价的账号不出现金额；换了分店或供应商不把上一家的数据当成这一家的；
// 改数量、复制清单、标已下单、取消、加进购物车、加入订货、不要之后页面怎么跟上。
import assert from "node:assert/strict";
import Module from "node:module";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from "axios";
import { createInstance } from "i18next";
import React, { act } from "react";
import { resetIosReviewAppRouteState } from "../ios-review/app-routes";
import { createIosReviewDataStore } from "../ios-review/data-store";
import { createIosReviewAxiosAdapter, createIosReviewTransport } from "../ios-review/transport";
import { unwrapApiEnvelope } from "../../shared/api/api-envelope";
import commonZh from "../../locales/zh/common.json";
import inventoryZh from "../../locales/zh/screens/storeInventory.json";
import zh from "../../locales/zh/screens/storeReorder.json";
import { itemOf, opportunityOf, overviewOf, storeOf, supplierOf } from "./test-data";

type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));
const inside = (node: Node): Node[] => node.children.flatMap((child) => (typeof child === "string" ? [] : [child, ...inside(child)]));
const shorten = (url = "") => url.replace("/react/v1/store-inventory/", "").replace("/react/v1/", "");

const STORE = "REV001";
const LOCAL = "REV-SUP-001";
const WAREHOUSE = "200";
const CANDLES = "Demo Scented Candle Set";
const CARD = "Demo Greeting Card";
const TOWEL = "Demo Cotton Towel";
const MUG = "Demo Ceramic Mug";
const COASTER = "Demo Bamboo Coaster Set";
const MAT = "Demo Picnic Mat";

/** 打卡上班的店员拿到的数：进货价和按进货价算的金额都是空的。 */
const COST_FIELDS = new Set(["purchasePrice", "suggestedAmount", "dueAmount", "minOrderAmount", "firstOrderAmount"]);
function withoutCost(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCost);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !COST_FIELDS.has(key)).map(([key, item]) => [key, key === "canSeeCost" ? false : withoutCost(item)]),
  );
}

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
  const alerts: { title: string; message: string; buttons: { text: string; onPress?: () => void }[] }[] = [];
  mockModule("react-native", {
    ...hosts("View", "Pressable", "ScrollView", "ActivityIndicator", "TextInput", "RefreshControl"),
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    Platform: { OS: "ios", select: (values: Record<string, unknown>) => values.ios ?? values.default },
    Alert: { alert: (title: string, message: string, buttons: { text: string; onPress?: () => void }[]) => alerts.push({ title, message, buttons }) },
    FlatList: (props: Record<string, any>) => h(
      "FlatList",
      { refreshControl: props.refreshControl },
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
    Snackbar: ({ visible, children }: { visible: boolean; children?: React.ReactNode }) => (visible ? h("Snackbar", null, children) : null),
  });
  mockModule("@expo/vector-icons", { MaterialCommunityIcons: host("Icon") });
  mockModule("react-native-safe-area-context", { SafeAreaView: host("SafeAreaView") });
  const pushed: string[] = [];
  let params: Record<string, string> = {};
  let focused = true;
  const router = { push: (href: string) => pushed.push(href), replace: (href: string) => pushed.push(`replace ${href}`), back: () => undefined, canGoBack: () => true };
  mockModule("expo-router", { useRouter: () => router, useLocalSearchParams: () => params, useIsFocused: () => focused });
  const copied: string[] = [];
  mockModule("expo-clipboard", { setStringAsync: async (text: string) => { copied.push(text); return true; } });

  // ───────── 别的模块：只留接口 ─────────
  const components = (path: string, stubs: object) => mockModule(require.resolve(path), stubs);
  components("../warehouse-picking/components/PickHeader", {
    PickHeader: ({ title, subtitle, right }: { title: string; subtitle?: string; right?: React.ReactNode }) =>
      h("Header", null, h("Text", null, title), subtitle ? h("Text", null, subtitle) : null, right),
  });
  components("../../components/ui/StorePickerModal", {
    // 打开以后每家店一个按钮，点了就是选了这家。
    StorePickerModal: ({ visible, stores, onSelectStore }: { visible: boolean; stores: { storeCode: string }[]; onSelectStore: (store: object) => void }) =>
      (visible ? h("Picker", null, stores.map((store) => h("Pressable", { key: store.storeCode, accessibilityLabel: `pick ${store.storeCode}`, onPress: () => onSelectStore(store) }))) : null),
  });
  components("../../components/ui/BusinessSheet", {
    BusinessSheet: ({ visible, title, subtitle, children, footer, onDismiss }: {
      visible: boolean; title: string; subtitle?: string; children: React.ReactNode; footer?: React.ReactNode; onDismiss: () => void;
    }) => (visible
      ? h("Sheet", null, h("Text", null, title), subtitle ? h("Text", null, subtitle) : null, children, footer, h("Pressable", { accessibilityLabel: "close-sheet", onPress: onDismiss }))
      : null),
  });
  let routeNames: string[] = [];
  components("../navigation/access-context", { useAppNavigationAccess: () => ({ orderedVisibleRouteNames: routeNames }) });
  components("../../store/cart-store", { useCartStore: (pick: (state: object) => unknown) => pick({ selectedStore: { storeCode: STORE } }) });
  const i18n = createInstance();
  await i18n.init({
    lng: "zh",
    resources: { zh: { storeReorder: zh, storeInventory: inventoryZh, common: commonZh } },
    ns: ["storeReorder", "storeInventory", "common"],
    defaultNS: "common",
    interpolation: { escapeValue: false },
  });
  components("../../shared/i18n/use-app-translation", {
    // 和 react-i18next 一样只认第一个命名空间：不带前缀的键在别的命名空间里是找不到的，页面上会直接露出键名。
    useAppTranslation: (namespaces: string | string[]) => ({ t: i18n.getFixedT("zh", Array.isArray(namespaces) ? namespaces[0] : namespaces), language: "zh" }),
  });

  // ───────── 假后端：记下每个请求；可以让某个请求失败、让返回晚一点到、换掉某个请求的返回（演示数据里没有的情况）、把进货价藏起来 ─────────
  type Failure = { status: number; errorCode?: string; message: string };
  const requests: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const queries: Record<string, unknown>[] = [];
  let failNextPost: Failure | null = null;
  let failOf: (request: string) => Failure | null = () => null;
  let hold: Promise<void> | null = null;
  let answerOf: (request: string, query: Record<string, unknown>) => object | null = () => null;
  let hideCost = false;
  // 布里斯班 2027-01-01 14:30。
  const dataStore = createIosReviewDataStore(new Date("2027-01-01T04:30:00Z"));
  const backend = createIosReviewAxiosAdapter(createIosReviewTransport(dataStore));
  const apiClient = axios.create({
    adapter: async (config: InternalAxiosRequestConfig) => {
      const method = (config.method ?? "get").toUpperCase();
      const request = `${method} ${shorten(config.url)}`;
      const query = (config.params ?? {}) as Record<string, unknown>;
      requests.push(request);
      if (method === "GET") queries.push({ request, ...query });
      if (hold) await hold;
      if (method === "POST") bodies.push(JSON.parse(String(config.data)));
      const failure = (method === "POST" ? failNextPost : null) ?? failOf(request);
      if (failure) {
        if (method === "POST") failNextPost = null;
        const { status, ...data } = failure;
        throw new AxiosError("Request failed", "ERR_BAD_REQUEST", config, undefined, { status, data: { success: false, ...data } } as AxiosResponse);
      }
      const answer = answerOf(request, query);
      const response = answer ? ({ data: answer, status: 200, statusText: "OK", headers: {}, config } as AxiosResponse) : await backend(config);
      return hideCost ? { ...response, data: withoutCost(response.data) } : response;
    },
  });
  apiClient.interceptors.response.use((response) => ({ ...response, data: unwrapApiEnvelope(response.data) }));
  components("../../shared/api/client", { apiClient });

  const { createRoot } = await import("test-renderer");
  const { ReorderHomeScreen } = await import("./home-screen");
  const { ReorderSupplierScreen } = await import("./supplier-screen");
  const { refreshReorder } = await import("./use-store-reorder");

  const flush = async () => {
    for (let index = 0; index < 12; index += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const mount = async (render: () => React.ReactElement) => {
    requests.length = bodies.length = queries.length = pushed.length = alerts.length = copied.length = 0;
    client.clear();
    const root = createRoot();
    const draw = async () => {
      await act(async () => root.render(h(QueryClientProvider, { client }, render())));
      await flush();
    };
    await draw();
    const container = root.container as unknown as { queryAll: (predicate: (node: Node) => boolean) => Node[] };
    const all = (type: string) => container.queryAll((node) => node.type === type);
    // 供应商卡片的读屏标签是「名称, 该订几个, 最紧的还能卖几天」：用名称也找得到它。
    const buttons = (label: string) => all("Pressable").filter((node) => node.props.accessibilityLabel === label
      || String(node.props.accessibilityLabel).startsWith(`${label}, `) || textOf(node) === label);
    const textsIn = (nodes: Node[]) => nodes.flatMap(inside).filter((node) => node.type === "Text").map(textOf);
    return {
      draw,
      texts: () => all("Text").map(textOf),
      has: (text: string) => all("Text").some((node) => textOf(node).includes(text)),
      snackbar: () => all("Snackbar").map(textOf).join(),
      /** 找不到也算错：按钮没画出来和画出来点不了不是一回事。 */
      isDisabled: (label: string, where: "first" | "last" = "first") => {
        const matches = buttons(label);
        const node = where === "first" ? matches[0] : matches[matches.length - 1];
        assert.ok(node, `找不到「${label}」，现有：${all("Pressable").map((item) => item.props.accessibilityLabel ?? textOf(item)).join(" | ")}`);
        return Boolean(node.props.disabled);
      },
      isChecked: (label: string) => Boolean(buttons(label)[0]?.props.accessibilityState?.checked),
      count: (label: string) => buttons(label).length,
      isLoading: () => all("ActivityIndicator").length > 0,
      /** 加减器中间的数：这个商品这次订几个。 */
      quantity: (name: string) => all("Text").filter((node) => String(node.props.accessibilityLabel).startsWith(`${name} 订 `)).map(textOf).join(),
      /** 首页一张供应商卡片上的字，从上到下。 */
      cardTexts: (label: string) => textsIn(buttons(label)),
      sheetTexts: () => textsIn(all("Sheet")),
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
      /** 下拉刷新。 */
      pull: async () => {
        const node = [...all("ScrollView"), ...all("FlatList")].find((item) => item.props.refreshControl);
        assert.ok(node, "这一页不能下拉刷新");
        await act(async () => { node.props.refreshControl.props.onRefresh(); });
        await flush();
      },
      unmount: () => act(async () => root.unmount()),
    };
  };
  /** 让请求先不回来，等 release() 再放行。 */
  const holdRequests = () => {
    let release = (): void => undefined;
    hold = new Promise((done) => { release = done; });
    return async () => {
      hold = null;
      release();
      await flush();
    };
  };
  const posts = () => requests.filter((request) => request.startsWith("POST"));
  const resetBackend = () => resetIosReviewAppRouteState(dataStore);
  const everything = ["workbench", "store-inventory", "store-reorder", "cart"];
  const home = () => h(ReorderHomeScreen);
  const supplier = () => h(ReorderSupplierScreen);

  // ───────── 没有菜单、没启用库存：到这里为止，一个请求都不多发 ─────────
  routeNames = ["workbench", "store-inventory", "cart"];
  params = { storeCode: STORE, supplierCode: LOCAL };
  let page = await mount(supplier);
  assert.ok(page.has("你没有这家店订货推荐的权限。"), page.texts().join(" | "));
  assert.deepEqual([...requests], [], "菜单里没有「订货推荐」：不请求");
  await page.unmount();

  routeNames = everything;
  params = { storeCode: "REV002", supplierCode: LOCAL };
  page = await mount(supplier);
  assert.ok(page.has("这家店没有启用库存。"), "路由里的店没启用：说清楚，不悄悄换成别家");
  assert.deepEqual(requests, ["GET reorder/stores"]);
  await page.unmount();

  const noStores = (canManage: boolean) => (request: string) =>
    (request === "GET reorder/stores" ? { canManage, canSeeCost: canManage, stores: [storeOf("REV002", { storeName: "Demo Gold Coast", isEnabled: false })] } : null);
  answerOf = noStores(false);
  page = await mount(home);
  assert.ok(page.has("你名下还没有启用库存的分店。"), page.texts().join(" | "));
  assert.deepEqual(requests, ["GET reorder/stores"], "一家启用的店都没有：不再发别的请求");
  await page.unmount();
  answerOf = noStores(true);
  page = await mount(home);
  assert.ok(page.has("还没有分店启用库存。到网页后台「分店库存」的「库存设置」里打开。"));
  assert.deepEqual(requests, ["GET reorder/stores"]);
  await page.unmount();
  answerOf = () => null;

  // ───────── 首页：这家店今天哪几家供应商该订了 ─────────
  page = await mount(home);
  assert.deepEqual(requests, ["GET reorder/stores", "GET reorder/overview"]);
  assert.ok(page.has("订货推荐") && page.has("Demo Brisbane") && page.has("今天 05:00 更新"), page.texts().join(" | "));
  assert.deepEqual([page.isChecked("该订了 2"), page.count("可以等 0"), page.count("全部 2")], [true, 1, 1], "有该订的：先看该订的");
  assert.deepEqual(page.cardTexts("Demo Local Supplier"), [
    "Demo Local Supplier", "建议订 1 个商品 · 约 $171.00", "最紧的还能卖 6 天", "别店好卖 3", "已下单 1 笔，在等货 · 最近 12-30", "上次进货 01-01",
  ]);
  // 编码 200 的供应商写「仓库」，不写它在主档里的名称。
  assert.deepEqual(page.cardTexts("仓库"), [
    "仓库", "建议订 1 个商品 · 约 $122.40", "最紧的还能卖 10 天", "可加进购物车", "另有 1 个库存没数，先盘点", "上次进货 12-31",
  ]);
  assert.equal(page.isDisabled("Demo Brisbane"), true, "只有一家启用的店：不用切换");
  await page.press("Demo Local Supplier");
  await page.press("仓库");
  assert.deepEqual(pushed.splice(0), [
    "/store-reorder/supplier?storeCode=REV001&supplierCode=REV-SUP-001",
    "/store-reorder/supplier?storeCode=REV001&supplierCode=200",
  ]);
  await page.press("可以等 0");
  assert.ok(page.has("没有可以等的供应商。") && page.count("Demo Local Supplier") === 0);
  await page.press("全部 2");
  assert.deepEqual([page.count("Demo Local Supplier"), page.count("仓库")], [1, 1]);
  // 下拉只是重新取数：App 里不做「重新计算」。
  requests.length = 0;
  await page.pull();
  assert.deepEqual([...requests].sort(), ["GET reorder/overview", "GET reorder/stores"]);
  assert.equal(page.texts().some((text) => text.includes("重新计算")), false);
  // 用不了订货购物车的账号：仓库的货不写「可加进购物车」。
  routeNames = ["workbench", "store-reorder"];
  await page.draw();
  assert.equal(page.has("可加进购物车"), false);
  routeNames = everything;
  await page.unmount();

  // 还没算过的店：说什么时候会算，不再重复一句「没有」。
  const overviewAt = (patch: object, suppliers = [] as ReturnType<typeof supplierOf>[]) => (request: string) =>
    (request === "GET reorder/overview" ? overviewOf(suppliers, { storeCode: STORE, storeName: "Demo Brisbane", today: "2027-01-01", runDate: "2027-01-01", calculatedAt: "2027-01-01T05:00:00", ...patch }) : null);
  answerOf = overviewAt({ runDate: undefined, calculatedAt: undefined });
  page = await mount(home);
  assert.ok(page.has("今天还没有算过，05:00 之后会自动算"), page.texts().join(" | "));
  assert.deepEqual([page.has("这家店现在没有订货推荐。"), page.count("全部 0")], [false, 0]);
  await page.unmount();
  answerOf = overviewAt({});
  page = await mount(home);
  assert.ok(page.has("今天 05:00 更新") && page.has("这家店现在没有订货推荐。"), page.texts().join(" | "));
  await page.unmount();
  // 不是今天算的带日期；今天没有该订的直接列全部；只有别店好卖的供应商只在「全部」里。
  answerOf = overviewAt({ runDate: "2026-12-31", calculatedAt: "2026-12-31T05:00:00" }, [
    supplierOf("S8", { supplierName: "Demo Card Supplier", canWaitCount: 2, minDaysOfCover: 20.5 }),
    supplierOf("S7", { supplierName: "Demo Gift Supplier", opportunityCount: 4 }),
  ]);
  page = await mount(home);
  assert.ok(page.has("12-31 05:00 更新"), page.texts().join(" | "));
  assert.deepEqual([page.count("该订了 0"), page.count("可以等 1"), page.isChecked("全部 2")], [1, 1, true]);
  assert.deepEqual(page.cardTexts("Demo Card Supplier"), ["Demo Card Supplier", "暂时不用订", "最紧的还能卖 20 天"]);
  assert.deepEqual(page.cardTexts("Demo Gift Supplier"), ["Demo Gift Supplier", "暂时不用订", "别店好卖 4"]);
  await page.press("可以等 1");
  assert.deepEqual([page.count("Demo Card Supplier"), page.count("Demo Gift Supplier")], [1, 0]);
  await page.press("该订了 0");
  assert.ok(page.has("今天没有该订的供应商。"));
  await page.unmount();

  // 换分店：新的还没取到之前，不能把上一家的供应商留在屏幕上。
  answerOf = (request, query) => {
    if (request === "GET reorder/stores") return { canManage: true, canSeeCost: true, stores: [storeOf(STORE, { storeName: "Demo Brisbane" }), storeOf("REV002", { storeName: "Demo Gold Coast" })] };
    return request === "GET reorder/overview" && query.storeCode === "REV002"
      ? overviewOf([supplierOf("S8", { supplierName: "Demo Card Supplier", dueCount: 1, minDaysOfCover: 3.2 })], { storeCode: "REV002", storeName: "Demo Gold Coast", today: "2027-01-01", runDate: "2027-01-01", calculatedAt: "2027-01-01T05:00:00" })
      : null;
  };
  page = await mount(home);
  assert.equal(page.count("Demo Local Supplier"), 1);
  await page.press("切换分店，现在是 Demo Brisbane");
  let release = holdRequests();
  await page.press("pick REV002");
  assert.deepEqual([page.count("Demo Local Supplier"), page.isLoading(), page.has("Demo Gold Coast")], [0, true, true], "换了店：上一家店的供应商马上收起来");
  await release();
  assert.deepEqual([page.count("Demo Local Supplier"), page.count("Demo Card Supplier")], [0, 1]);
  assert.deepEqual(queries[queries.length - 1], { request: "GET reorder/overview", storeCode: "REV002" });
  await page.unmount();
  answerOf = () => null;

  // ───────── 供应商明细（澳洲供应商）─────────
  params = { storeCode: STORE, supplierCode: LOCAL };
  page = await mount(supplier);
  assert.deepEqual([...requests].sort(), ["GET reorder/items", "GET reorder/opportunities", "GET reorder/overview", "GET reorder/stores"], "不是仓库的货不取购物车；已下单那一块收着，先不取");
  assert.deepEqual(queries.filter((query) => query.request !== "GET reorder/stores" && query.request !== "GET reorder/overview"), [
    { request: "GET reorder/items", storeCode: STORE, supplierCode: LOCAL, all: true },
    { request: "GET reorder/opportunities", storeCode: STORE, supplierCode: LOCAL, limit: 30 },
  ]);
  assert.ok(page.has("Demo Local Supplier") && page.has("Demo Brisbane") && page.has("订货周期 14 天 · 到货 7 天 · 安全 7 天"), page.texts().join(" | "));
  assert.deepEqual([page.isChecked("建议订 2"), page.count("库存没数 0"), page.count("可以等 0"), page.count("别店好卖 3")], [true, 1, 1, 1]);
  // 该订了的：默认数量就是建议量；紧的标红那句、套装几个子项、哪个子项没货、已订了多少都写出来。
  for (const text of [
    CANDLES, "REV-CANDLE-003 · 最小订货量 6 · 3 个子项", "库存 9 · 预计日均 1.3 · 还能卖 6 天", "入库累计", "1 个子项没货",
    "去年同期往后 28 天卖了 48", "已订 12 · 12-30 下单", "为什么是 18",
    // 已订够了的：标出来，默认 0。盘点过的写是哪天盘的，和库存页同一个说法。
    CARD, "已订够了", "REV-CARD-006 · 最小订货量 12", "库存 46 · 预计日均 2 · 还能卖 23 天", "实盘 12-29", "已订 60 · 12-30 下单", "为什么不用订",
    "合计 1 个商品 · 约 $171.00", "起订金额 $300.00，还差 $129.00",
  ]) assert.ok(page.has(text), `${text}：${page.texts().join(" | ")}`);
  assert.deepEqual([page.quantity(CANDLES), page.quantity(CARD)], ["18", "0"]);
  assert.deepEqual([page.count("复制订货清单"), page.count("已下单"), page.count("加进购物车")], [1, 1, 0]);

  // 加减器：一次走一个最小订货量，最小 0；合计和起订金额按改过的数量现算。
  await page.press(`${CANDLES} 增加`);
  assert.deepEqual([page.quantity(CANDLES), page.has("合计 1 个商品 · 约 $228.00"), page.has("起订金额 $300.00，还差 $72.00")], ["24", true, true]);
  await page.press(`${CARD} 增加`);
  await page.press(`${CARD} 增加`);
  await page.press(`${CARD} 增加`);
  await page.press(`${CARD} 增加`);
  await page.press(`${CARD} 增加`);
  await page.press(`${CARD} 增加`);
  assert.deepEqual([page.quantity(CARD), page.has("合计 2 个商品 · 约 $307.20"), page.has("已够起订金额 $300.00")], ["72", true, true]);
  for (let index = 0; index < 6; index += 1) await page.press(`${CARD} 减少`);
  for (let index = 0; index < 4; index += 1) await page.press(`${CANDLES} 减少`);
  assert.deepEqual([page.quantity(CANDLES), page.quantity(CARD), page.isDisabled(`${CANDLES} 减少`)], ["0", "0", true]);
  assert.ok(page.has("合计 0 个商品") && !page.has("约 $"), "一个都不订：不写金额");
  assert.deepEqual([page.isDisabled("复制订货清单"), page.isDisabled("已下单")], [true, true]);
  for (let index = 0; index < 3; index += 1) await page.press(`${CANDLES} 增加`);
  assert.equal(page.quantity(CANDLES), "18");
  assert.deepEqual(posts(), [], "数量只改在本机");

  // 为什么建议订 18：每一步都是接口给的数。
  await page.press("为什么是 18");
  assert.deepEqual(page.sheetTexts(), [
    "为什么建议订 18", CANDLES,
    "预计日均", "1.3", "近 28 天卖了 17.33，日均 0.6", "去年同期往后 28 天日均 1.7 × 今年同比 1.2", "两个数各占一半",
    "要覆盖的天数", "28 天", "订货周期 14 + 到货 7 + 安全 7",
    "目标库存", "37.47", "预计日均 × 要覆盖的天数",
    "减 当前库存", "9",
    "减 已订未到", "12", "12-30 下单",
    "按最小订货量 6 向上取整", "18",
  ]);
  assert.equal(page.count("看这个商品的库存"), 0, "库存不是估的：不提盘点");
  await page.press("close-sheet");
  // 已订够了的也讲得清：库存加上已订的超过目标库存，最后是 0。
  await page.press("为什么不用订");
  assert.deepEqual(page.sheetTexts(), [
    "为什么这次不用订", CARD,
    "预计日均", "2", "近 28 天卖了 56，日均 2", "没有去年的数据，只用近 28 天",
    "要覆盖的天数", "28 天", "订货周期 14 + 到货 7 + 安全 7",
    "目标库存", "56", "预计日均 × 要覆盖的天数",
    "减 当前库存", "46",
    "减 已订未到", "60", "12-30 下单",
    "库存加上已订的够了，这次不用订", "0",
  ]);
  await page.press("close-sheet");
  assert.deepEqual(page.sheetTexts(), []);

  // 复制订货清单：供应商、分店、日期，每行「货号 名称 × 数量」，不带进货价。
  await page.press("复制订货清单");
  assert.deepEqual(copied.splice(0), ["Demo Local Supplier\nDemo Brisbane · 2027-01-01\nREV-CANDLE-003 Demo Scented Candle Set × 18"]);
  assert.equal(page.snackbar(), "已复制 1 个商品的订货清单");

  // 别店好卖：先列出来，定一个首批数量加入订货。
  await page.press("别店好卖 3");
  for (const text of [
    "别的分店卖得好、这家店还没有的商品。首批数量是按各店的平均销量估的，可以改。",
    COASTER, "REV-COASTER-021", "12 家店在卖 · 店均近 28 天 42", "去年同期往后 28 天是近 28 天的 86%", "标价 $4.99 · 进货价 $2.10 · 最小订货量 12", "首批",
    MAT, "新品", "标价 $14.99 · 进货价 $6.40 · 最小订货量 6",
    "Demo Lunch Box", "去年同期往后 28 天是近 28 天的 110%",
  ]) assert.ok(page.has(text), `${text}：${page.texts().join(" | ")}`);
  assert.deepEqual([page.quantity(COASTER), page.quantity(MAT), page.quantity("Demo Lunch Box")], ["60", "30", "40"]);
  // 首批最少一个最小订货量。
  for (let index = 0; index < 4; index += 1) await page.press(`${COASTER} 减少`);
  assert.deepEqual([page.quantity(COASTER), page.isDisabled(`${COASTER} 减少`)], ["12", true]);
  for (let index = 0; index < 3; index += 1) await page.press(`${COASTER} 增加`);
  requests.length = bodies.length = 0;
  await page.press(`把 ${COASTER} 加入订货`);
  assert.deepEqual([posts(), bodies], [["POST reorder/opportunities/add"], [{ storeCode: STORE, productCode: "REV-PROD-021", quantity: 48 }]]);
  assert.equal(page.snackbar(), "已加入订货");
  assert.ok(page.has("已加入订货 × 48") && page.count("撤回") === 1 && page.count(`把 ${COASTER} 加入订货`) === 0, page.texts().join(" | "));
  // 订货清单 = 数量大于 0 的行 + 已加入订货的别店好卖。
  assert.ok(page.has("合计 2 个商品 · 约 $271.80") && page.has("含别店好卖 1 个") && page.has("起订金额 $300.00，还差 $28.20"), page.texts().join(" | "));
  await page.press("复制订货清单");
  assert.deepEqual(copied.splice(0), [
    "Demo Local Supplier\nDemo Brisbane · 2027-01-01\nREV-CANDLE-003 Demo Scented Candle Set × 18\nREV-COASTER-021 Demo Bamboo Coaster Set × 48",
  ]);
  requests.length = bodies.length = 0;
  await page.press("撤回");
  assert.deepEqual([posts(), bodies, page.snackbar()], [["POST reorder/opportunities/remove"], [{ storeCode: STORE, productCode: "REV-PROD-021" }], "已撤回"]);
  assert.ok(page.has("合计 1 个商品 · 约 $171.00") && !page.has("含别店好卖"), page.texts().join(" | "));

  // 不要：选一个原因；别人先处理过的说清楚，弹层留着；成功后从列表里去掉，照接口给的日期说多久不再推荐。
  await page.press(`不要 ${MAT}`);
  assert.deepEqual(page.sheetTexts(), ["不要这个商品", MAT, "原因", "店里放不下", "不适合这家店的客人", "已经有类似的商品", "以前卖过，不好卖", "其它"]);
  assert.equal(page.isDisabled("不要", "last"), false, "默认选着第一个原因，直接可以确认");
  // 选了「其它」必须写一句，不然留下的是一条看不出原因的记录。
  await page.press("其它");
  assert.deepEqual([page.valueOf("写一下原因，最多 200 字"), page.isDisabled("不要", "last")], ["", true]);
  await page.type("写一下原因", "   ");
  assert.equal(page.isDisabled("不要", "last"), true, "只有空格不算写了");
  await page.type("写一下原因", "  货架已经满了 ");
  assert.equal(page.isDisabled("不要", "last"), false);
  failNextPost = { status: 404, errorCode: "REORDER_OPPORTUNITY_NOT_FOUND", message: "这个商品已经不在推荐里了，刷新后再看" };
  requests.length = bodies.length = 0;
  await page.press("不要", "last");
  assert.ok(page.sheetTexts().includes("这个商品已经不在推荐里了，刷新后再看"), page.sheetTexts().join(" | "));
  assert.deepEqual(bodies, [{ storeCode: STORE, productCode: "REV-PROD-022", reason: "货架已经满了" }], "「其它」存自己写的那句");
  await page.press("店里放不下");
  requests.length = bodies.length = 0;
  await page.press("不要", "last");
  assert.deepEqual(bodies, [{ storeCode: STORE, productCode: "REV-PROD-022", reason: "店里放不下" }], "预设的原因存界面上看到的那句");
  assert.equal(page.snackbar(), "已去掉，04-01 之前不再推荐");
  assert.deepEqual([page.sheetTexts(), page.has(MAT), page.count("别店好卖 2")], [[], false, 1]);

  // 已下单：先确认；提交中按钮点不了，连点两下也只发一次；成功后各行变成已订够了，订单里的别店好卖不再列。
  await page.press(`把 ${COASTER} 加入订货`);
  await page.press("建议订 2");
  alerts.length = requests.length = bodies.length = 0;
  await page.press("已下单");
  assert.deepEqual(
    [alerts[0].title, alerts[0].message, alerts[0].buttons.map((button) => button.text), posts()],
    ["已经向 Demo Local Supplier 下单了？", "这 2 个商品会算进已订未到，到货入库后自动结清。", ["取消", "已下单"], []],
  );
  failNextPost = { status: 409, errorCode: "INVENTORY_BUSY", message: "这家店的订货推荐正在重算，请稍后再试" };
  await act(async () => { alerts[0].buttons[1].onPress?.(); });
  await flush();
  assert.equal(page.snackbar(), "这家店的订货推荐正在重算，请稍后再试");
  assert.deepEqual([page.quantity(CANDLES), page.isDisabled("已下单")], ["18", false], "没成：数量留着，可以再点");
  requests.length = bodies.length = 0;
  release = holdRequests();
  await act(async () => {
    alerts[0].buttons[1].onPress?.();
    alerts[0].buttons[1].onPress?.();
  });
  await flush();
  assert.deepEqual([page.isDisabled("已下单"), page.isDisabled("复制订货清单"), page.isDisabled(`${CANDLES} 增加`)], [true, true, true]);
  await release();
  assert.deepEqual(posts(), ["POST reorder/placed-orders"]);
  assert.deepEqual(bodies, [{ storeCode: STORE, supplierCode: LOCAL, lines: [{ productCode: "REV-PROD-003", quantity: 18 }, { productCode: "REV-PROD-021", quantity: 48 }] }]);
  assert.equal(page.snackbar(), "已标记下单，01-31 还没到货会自动失效");
  assert.ok(page.has("已订 30 · 12-30 下单") && page.has("合计 0 个商品") && page.has("已下单 2 笔，在等货 · 最近 01-01"), page.texts().join(" | "));
  assert.deepEqual([page.quantity(CANDLES), page.isDisabled("已下单"), page.count("别店好卖 1")], ["0", true, 1]);

  // 在等货的已下单：展开才取；只列还在等货的；点错了可以取消，取消前先确认。
  requests.length = 0;
  await page.press("已下单 2 笔，在等货 · 最近 01-01");
  assert.deepEqual(requests, ["GET reorder/placed-orders"]);
  assert.ok(page.has("01-01 下单 · 2 个商品 · App Review Demo · 01-31 还没到货就失效") && page.has("12-30 下单 · 2 个商品 · App Review Demo · 01-29 还没到货就失效"), page.texts().join(" | "));
  assert.equal(page.count("取消这笔"), 2, "已经到货的那一笔不列");
  alerts.length = requests.length = 0;
  await page.press("取消这笔");
  assert.deepEqual(
    [alerts[0].title, alerts[0].message, alerts[0].buttons.map((button) => button.text), posts()],
    ["取消这笔已下单？", "取消后，这 2 个商品不再算已订未到，会重新出现在建议里。从「别店好卖」加入的，要等下次更新才会再出现。", ["不取消", "取消这笔"], []],
  );
  await act(async () => { alerts[0].buttons[1].onPress?.(); });
  await flush();
  assert.deepEqual([posts().length, /^POST reorder\/placed-orders\/review-placed-\d+\/cancel$/.test(posts()[0]), page.snackbar()], [1, true, "已取消这笔已下单"]);
  assert.ok(page.has("已下单 1 笔，在等货 · 最近 12-30") && page.has("为什么是 18") && page.has("合计 1 个商品 · 约 $171.00"), page.texts().join(" | "));
  assert.equal(page.count("取消这笔"), 1);
  // 别人已经取消过的：说清楚，并换成最新的。
  failNextPost = { status: 409, errorCode: "REORDER_ORDER_CLOSED", message: "这笔订货已经到货、失效或取消了" };
  alerts.length = requests.length = 0;
  await page.press("取消这笔");
  await act(async () => { alerts[0].buttons[1].onPress?.(); });
  await flush();
  assert.equal(page.snackbar(), "这笔订货已经到货、失效或取消了");
  assert.ok(requests.includes("GET reorder/placed-orders") && requests.includes("GET reorder/overview"), requests.join(" | "));
  // 取消最后一笔：贺卡不再是已订够了，挪到「可以等」；蜡烛套装要订得更多；这一块收起来。
  alerts.length = 0;
  await page.press("取消这笔");
  await act(async () => { alerts[0].buttons[1].onPress?.(); });
  await flush();
  assert.deepEqual([page.count("建议订 1"), page.count("可以等 1"), page.quantity(CANDLES), page.has("在等货")], [1, 1, "30", false]);
  assert.ok(page.has("为什么是 30") && page.has("合计 1 个商品 · 约 $285.00"), page.texts().join(" | "));
  await page.press("可以等 1");
  assert.ok(page.has("库存还够卖到下次订货。想这次一起订的，自己加数量。") && page.has(CARD) && page.has("为什么是 12"), page.texts().join(" | "));
  assert.equal(page.quantity(CARD), "0", "可以等的默认不订，想订自己加");
  await page.press("为什么是 12");
  assert.ok(page.sheetTexts().includes("现在的库存还够卖到下一次订的货到，可以等下次再订。"));
  await page.press("close-sheet");
  await page.press("库存没数 0");
  assert.ok(page.has("没有库存没数的商品。"));
  await page.unmount();
  resetBackend();

  // 标「已下单」之后：下过单的数量当场归零，特意减到 0 的不回弹。就算重新取回来的还是旧的一份
  //（没取成，或者后端还没跟上），合计也是 0、「已下单」点不了，不会记成两笔。
  const staleItems = {
    storeCode: STORE,
    supplierCode: LOCAL,
    items: [
      itemOf("REV-PROD-003", { supplierCode: LOCAL, itemNumber: "REV-CANDLE-003", productName: CANDLES, minOrderQuantity: 6, suggestedQuantity: 18 }),
      itemOf("REV-PROD-006", { supplierCode: LOCAL, itemNumber: "REV-CARD-006", productName: CARD, minOrderQuantity: 12, suggestedQuantity: 24 }),
    ],
  };
  answerOf = (request) => (request === "GET reorder/items" ? staleItems : null);
  page = await mount(supplier);
  assert.deepEqual([page.quantity(CANDLES), page.quantity(CARD)], ["18", "24"]);
  assert.equal(page.texts().some((text) => text.startsWith("仓库的货提交订单后")), false, "不是仓库的货：没有那句提醒");
  for (let index = 0; index < 2; index += 1) await page.press(`${CARD} 减少`);
  alerts.length = requests.length = bodies.length = 0;
  await page.press("已下单");
  await act(async () => { alerts[0].buttons[1].onPress?.(); });
  await flush();
  assert.deepEqual(bodies, [{ storeCode: STORE, supplierCode: LOCAL, lines: [{ productCode: "REV-PROD-003", quantity: 18 }] }]);
  assert.deepEqual([page.quantity(CANDLES), page.quantity(CARD), page.isDisabled("已下单")], ["0", "0", true], "下过单的归零，特意不订的还是 0");
  assert.ok(page.has("合计 0 个商品"), page.texts().join(" | "));
  // 取消了那一笔：下单时归零的恢复成建议量，特意减到 0 的还是 0。
  await page.press("已下单 2 笔，在等货 · 最近 01-01");
  alerts.length = 0;
  await page.press("取消这笔");
  await act(async () => { alerts[0].buttons[1].onPress?.(); });
  await flush();
  assert.equal(page.snackbar(), "已取消这笔已下单");
  assert.deepEqual([page.quantity(CANDLES), page.quantity(CARD)], ["18", "0"]);
  // 没成（比如没收到回应）也重新取一次：记上了的话各行会换成新的。
  failNextPost = { status: 504, message: "网络超时" };
  alerts.length = requests.length = 0;
  await page.press("已下单");
  await act(async () => { alerts[0].buttons[1].onPress?.(); });
  await flush();
  assert.ok(requests.includes("GET reorder/items") && requests.includes("GET reorder/overview"), requests.join(" | "));
  assert.equal(page.quantity(CANDLES), "18", "没成：数量留着");
  await page.unmount();
  answerOf = () => null;
  resetBackend();

  // ───────── 供应商明细（仓库）：加进购物车，没有「已下单」─────────
  params = { storeCode: STORE, supplierCode: WAREHOUSE };
  page = await mount(supplier);
  assert.deepEqual([...requests].sort(), ["GET reorder/items", "GET reorder/opportunities", "GET reorder/overview", "GET reorder/stores", "GET store-order/cart/REV001"]);
  assert.ok(page.has("仓库") && !page.has("Demo Warehouse") && !page.has("在等货"), page.texts().join(" | "));
  assert.deepEqual([page.isChecked("建议订 1"), page.count("库存没数 1"), page.count("可以等 1"), page.count("别店好卖 0")], [true, 1, 1, 1]);
  for (const text of [TOWEL, "REV-TOWEL-002 · 最小订货量 12", "库存 ≈16 · 预计日均 1.5 · 还能卖 10 天", "预测 · 较可信", "去年同期往后 28 天卖了 55", "为什么是 36", "合计 1 个商品 · 约 $122.40"]) {
    assert.ok(page.has(text), `${text}：${page.texts().join(" | ")}`);
  }
  assert.equal(page.has("起订金额"), false);
  assert.deepEqual([page.count("加进购物车"), page.count("已下单"), page.count("复制订货清单"), page.quantity(TOWEL)], [1, 0, 0, "36"]);
  // 仓库的货提交订单后，建议量要到下次更新才减掉：常驻提醒一句，免得当天再订一遍。
  assert.ok(page.has("仓库的货提交订单后，这里的建议量要到下次更新（每天清晨）才会减掉。今天已经订过的商品不用再加。"), page.texts().join(" | "));

  // 库存是估的：说盘一次会更准，给去商品库存页的链接（第 1 批的页面）。
  await page.press("为什么是 36");
  assert.deepEqual(page.sheetTexts(), [
    "为什么建议订 36", TOWEL,
    "预计日均", "1.5", "近 28 天卖了 18，日均 0.6", "去年同期往后 28 天日均 2 × 今年同比 1.2", "两个数各占一半",
    "要覆盖的天数", "28 天", "订货周期 14 + 到货 7 + 安全 7",
    "目标库存", "42", "预计日均 × 要覆盖的天数",
    "减 当前库存", "≈16",
    "减 已订未到", "0",
    "按最小订货量 12 向上取整", "36",
    "库存是估的，盘一次会更准。",
  ]);
  await page.press("看这个商品的库存");
  assert.deepEqual([pushed.splice(0), page.sheetTexts()], [["/store-inventory/product?storeCode=REV001&productCode=REV-PROD-002"], []], "先收起弹层再跳");
  // 没有「库存管理」菜单的账号点过去会被挡住：不给链接，那句话照说。
  routeNames = ["store-reorder", "cart"];
  await page.draw();
  await page.press("为什么是 36");
  assert.deepEqual([page.sheetTexts().includes("库存是估的，盘一次会更准。"), page.count("看这个商品的库存")], [true, 0]);
  await page.press("close-sheet");
  routeNames = everything;
  await page.draw();

  // 可以等：已经在购物车里的写出来，默认 0；库存没数的不给数量、提示先盘点。
  await page.press("可以等 1");
  assert.ok(page.has(MUG) && page.has("购物车里已有 2") && page.has("库存 57 · 预计日均 2.2 · 还能卖 25 天") && page.has("实盘 12-29") && page.has("为什么是 6"), page.texts().join(" | "));
  assert.equal(page.quantity(MUG), "0");
  await page.press("库存没数 1");
  assert.ok(
    page.has("这些商品没有库存数据，算不出该订多少。先盘点，或者等下一次进货入库后再看。") && page.has("Demo Storage Box") && page.has("近 28 天卖了 7 · 预计日均 0.3"),
    page.texts().join(" | "),
  );
  assert.deepEqual([page.count("Demo Storage Box 增加"), page.texts().some((text) => text.startsWith("为什么"))], [0, false]);
  await page.press("别店好卖 0");
  assert.ok(page.has("没有别店好卖、这家店还没有的商品。"));

  // 加进购物车：一个一个加；有没加进去的，说清楚是哪几个，加进去的数量归零、没加进去的留着。
  await page.press("可以等 1");
  await page.press(`${MUG} 增加`);
  assert.ok(page.has("合计 2 个商品 · 约 $153.60"), page.texts().join(" | "));
  failNextPost = { status: 400, message: "这个商品暂时订不了" };
  alerts.length = requests.length = bodies.length = 0;
  await page.press("加进购物车");
  assert.deepEqual(bodies, [
    { storeCode: STORE, productCode: "REV-PROD-002", quantity: 36 },
    { storeCode: STORE, productCode: "REV-PROD-001", quantity: 6 },
  ]);
  assert.deepEqual(posts(), ["POST store-order/cart/add", "POST store-order/cart/add"]);
  assert.deepEqual(
    [alerts[0].title, alerts[0].message, alerts[0].buttons.map((button) => button.text)],
    ["有 1 个没加进购物车", "另外 1 个已经加进购物车。没加进去的：\nREV-TOWEL-002 Demo Cotton Towel\n这个商品暂时订不了", ["关闭"]],
  );
  assert.ok(page.has("购物车里已有 6") && page.has("合计 1 个商品 · 约 $122.40"), page.texts().join(" | "));
  assert.equal(page.quantity(MUG), "0", "加进去的不留数量：再点一次就订了两份");
  await page.press("建议订 1");
  assert.equal(page.quantity(TOWEL), "36", "没加进去的留着，方便再试");
  alerts.length = requests.length = bodies.length = 0;
  await page.press("加进购物车");
  assert.deepEqual([bodies, alerts], [[{ storeCode: STORE, productCode: "REV-PROD-002", quantity: 36 }], []]);
  assert.equal(page.snackbar(), "已加进购物车。订单提交后，下次更新（每天清晨）起算进已订未到");
  assert.ok(page.has("购物车里已有 36") && page.has("合计 0 个商品"), page.texts().join(" | "));
  assert.deepEqual([page.quantity(TOWEL), page.isDisabled("加进购物车")], ["0", true]);
  // 账号没权限：后面的也一样加不进去，不再一个个试。
  await page.press(`${TOWEL} 增加`);
  await page.press("可以等 1");
  await page.press(`${MUG} 增加`);
  failNextPost = { status: 403, message: "没有权限" };
  alerts.length = requests.length = 0;
  await page.press("加进购物车");
  assert.deepEqual([posts(), alerts[0].title], [["POST store-order/cart/add"], "有 2 个没加进购物车"]);
  assert.equal(alerts[0].message.startsWith("REV-TOWEL-002 Demo Cotton Towel\nREV-MUG-001 Demo Ceramic Mug\n"), true, alerts[0].message);
  await page.unmount();
  resetBackend();

  // ───────── 购物车接口是累加的、整家店共用：加之前先读购物车，只补差额 ─────────
  // 这一段的购物车照真后端那样累加（演示数据的假购物车是把数量改成新的，看不出有没有加重）。
  let sharedCart: Record<string, number> = { "REV-PROD-001": 2 };
  /** 加进去了，但回应没到 */
  let answerLost = false;
  /** 回应没到之后，购物车也一时读不到 */
  let cartDownAfterLoss = false;
  let cartDown = false;
  const addToSharedCart = () => {
    const { productCode, quantity } = bodies[bodies.length - 1] as { productCode: string; quantity: number };
    sharedCart[productCode] = (sharedCart[productCode] ?? 0) + quantity;
  };
  const sharedCartAnswer = (request: string) => {
    if (request === "GET store-order/cart/REV001") return { items: Object.entries(sharedCart).map(([productCode, quantity]) => ({ productCode, quantity })) };
    if (request !== "POST store-order/cart/add") return null;
    addToSharedCart();
    return { success: true };
  };
  const sharedCartFailure = (request: string): Failure | null => {
    if (request === "GET store-order/cart/REV001") return cartDown ? { status: 504, message: "网络超时" } : null;
    if (request !== "POST store-order/cart/add" || !answerLost) return null;
    addToSharedCart();
    cartDown = cartDownAfterLoss;
    return { status: 504, message: "网络超时" };
  };
  answerOf = sharedCartAnswer;
  failOf = sharedCartFailure;
  page = await mount(supplier);
  assert.equal(page.quantity(TOWEL), "36");
  // 加进去了但没收到回应，购物车一时也读不到：照没成报，数量留着。
  answerLost = cartDownAfterLoss = true;
  alerts.length = requests.length = bodies.length = 0;
  await page.press("加进购物车");
  assert.deepEqual([bodies, alerts[0]?.title], [[{ storeCode: STORE, productCode: "REV-PROD-002", quantity: 36 }], "有 1 个没加进购物车"]);
  assert.deepEqual([sharedCart["REV-PROD-002"], page.quantity(TOWEL)], [36, "36"]);
  // 再点一次：先读购物车，已经在里面了，不加第二遍。
  answerLost = cartDownAfterLoss = cartDown = false;
  alerts.length = requests.length = bodies.length = 0;
  await page.press("加进购物车");
  assert.deepEqual([posts(), alerts.length, page.snackbar()], [[], 0, "购物车里已经有这些数量了，没有再加"]);
  assert.deepEqual([sharedCart["REV-PROD-002"], page.quantity(TOWEL), page.isDisabled("加进购物车")], [36, "0", true]);
  assert.ok(page.has("购物车里已有 36"), page.texts().join(" | "));
  // 没收到回应、但购物车里看得到已经进去了：不报失败。购物车里原来有 2，这次要加 6，一共 8。
  await page.press("可以等 1");
  await page.press(`${MUG} 增加`);
  answerLost = true;
  alerts.length = requests.length = bodies.length = 0;
  await page.press("加进购物车");
  assert.deepEqual(
    [bodies, alerts.length, page.snackbar()],
    [[{ storeCode: STORE, productCode: "REV-PROD-001", quantity: 6 }], 0, "已加进购物车。订单提交后，下次更新（每天清晨）起算进已订未到"],
  );
  assert.deepEqual([sharedCart["REV-PROD-001"], page.quantity(MUG)], [8, "0"]);
  assert.ok(page.has("购物车里已有 8"), page.texts().join(" | "));
  answerLost = false;
  // 同事刚好也加了同一个商品：购物车里已经到了要的数（8 + 6），不再叠上去。
  await page.press(`${MUG} 增加`);
  sharedCart["REV-PROD-001"] = 14;
  alerts.length = requests.length = bodies.length = 0;
  await page.press("加进购物车");
  assert.deepEqual([posts(), page.snackbar(), sharedCart["REV-PROD-001"]], [[], "购物车里已经有这些数量了，没有再加", 14]);
  // 同事只加了一部分：补到要的数（14 + 6）。
  await page.press(`${MUG} 增加`);
  sharedCart["REV-PROD-001"] = 16;
  bodies.length = 0;
  await page.press("加进购物车");
  assert.deepEqual([bodies, sharedCart["REV-PROD-001"]], [[{ storeCode: STORE, productCode: "REV-PROD-001", quantity: 4 }], 20]);
  await page.unmount();
  resetBackend();

  // 仓库的别店好卖：先进购物车，进去了再标成已加入；卡片写「已加进购物车」，不给撤回。
  // 首批数量是购物车里一共要有的数：没收到回应、或者标记没做成，再点一次都不会往购物车里加第二遍。
  const teaTowel = opportunityOf("REV-PROD-031", { supplierCode: WAREHOUSE, itemNumber: "REV-TEA-031", productName: "Demo Tea Towel", minOrderQuantity: 12, firstOrderQuantity: 24, retailPrice: 6.5, purchasePrice: 2.4 });
  let marked = false;
  sharedCart = {};
  answerOf = (request) => {
    if (request === "GET reorder/opportunities") return { storeCode: STORE, supplierCode: WAREHOUSE, total: 1, items: [marked ? { ...teaTowel, status: "added", addedQuantity: 24 } : teaTowel] };
    if (request === "POST reorder/opportunities/add" || request === "POST reorder/opportunities/remove") {
      marked = request.endsWith("/add");
      return marked ? { ...teaTowel, status: "added", addedQuantity: 24 } : teaTowel;
    }
    return sharedCartAnswer(request);
  };
  page = await mount(supplier);
  await page.press("别店好卖 1");
  assert.deepEqual([page.count("把 Demo Tea Towel 加进购物车"), page.count("把 Demo Tea Towel 加入订货"), page.quantity("Demo Tea Towel")], [1, 0, "24"]);
  // 加进去了但没收到回应：报错、不标记；卡片上看得到购物车里已经有了。
  answerLost = true;
  requests.length = bodies.length = 0;
  await page.press("把 Demo Tea Towel 加进购物车");
  assert.deepEqual([posts(), sharedCart["REV-PROD-031"]], [["POST store-order/cart/add"], 24]);
  assert.ok(page.has("购物车里已有 24") && page.count("把 Demo Tea Towel 加进购物车") === 1, page.texts().join(" | "));
  answerLost = false;
  // 再点：购物车里已经够了，不再加，只补标记；标记没做成的说清楚。
  failOf = (request) => (request === "POST reorder/opportunities/add" ? { status: 409, errorCode: "INVENTORY_BUSY", message: "这家店的订货推荐正在重算，请稍后再试" } : null);
  requests.length = bodies.length = 0;
  await page.press("把 Demo Tea Towel 加进购物车");
  assert.deepEqual(posts(), ["POST reorder/opportunities/add"], "购物车里已经有了：不再加，只标记");
  assert.equal(page.snackbar(), "已加进购物车，但没能标成已加入，列表里还会看到它。");
  failOf = sharedCartFailure;
  requests.length = bodies.length = 0;
  await page.press("把 Demo Tea Towel 加进购物车");
  assert.deepEqual([posts(), bodies, sharedCart["REV-PROD-031"]], [["POST reorder/opportunities/add"], [{ storeCode: STORE, productCode: "REV-PROD-031", quantity: 24 }], 24]);
  assert.equal(page.snackbar(), "已加进购物车。订单提交后，下次更新（每天清晨）起算进已订未到");
  assert.ok(page.has("已加进购物车 × 24") && page.has("别店好卖已加进购物车 1 个"), page.texts().join(" | "));
  assert.deepEqual([page.count("撤回"), page.count("把 Demo Tea Towel 加进购物车")], [0, 0]);
  // 仓库的别店好卖不进底下的合计：它已经在购物车里了。
  assert.ok(page.has("合计 1 个商品 · 约 $122.40"), page.texts().join(" | "));
  // 后来有人把它从购物车里拿掉了：不能还写「已加进购物车」，给撤回；撤回后可以重新加，或者点「不要」。
  delete sharedCart["REV-PROD-031"];
  await page.pull();
  assert.ok(page.has("购物车里现在没有") && !page.has("已加进购物车 × ") && !page.has("别店好卖已加进购物车"), page.texts().join(" | "));
  requests.length = bodies.length = 0;
  await page.press("撤回");
  assert.deepEqual([posts(), bodies, page.snackbar()], [["POST reorder/opportunities/remove"], [{ storeCode: STORE, productCode: "REV-PROD-031" }], "已撤回"]);
  assert.deepEqual([page.count("把 Demo Tea Towel 加进购物车"), page.count("不要 Demo Tea Towel")], [1, 1]);
  await page.unmount();
  marked = false;
  failOf = () => null;

  // 用不了订货购物车的账号：不取购物车，只给复制清单；别店好卖不给「加进购物车」，「不要」照常。
  routeNames = ["workbench", "store-inventory", "store-reorder"];
  page = await mount(supplier);
  assert.equal(requests.some((request) => request.includes("store-order/cart")), false);
  assert.ok(page.has("你的账号用不了订货购物车。把清单复制给负责订货的同事。"), page.texts().join(" | "));
  assert.deepEqual([page.count("加进购物车"), page.count("已下单"), page.isDisabled("复制订货清单"), page.quantity(TOWEL)], [0, 0, false, "36"]);
  await page.press("复制订货清单");
  assert.deepEqual(copied.splice(0), ["仓库\nDemo Brisbane · 2027-01-01\nREV-TOWEL-002 Demo Cotton Towel × 36"]);
  await page.press("别店好卖 1");
  assert.ok(page.has("你的账号用不了订货购物车，请让负责订货的同事来加。"), page.texts().join(" | "));
  assert.deepEqual([page.count("把 Demo Tea Towel 加进购物车"), page.count("不要 Demo Tea Towel"), page.count("Demo Tea Towel 增加")], [0, 1, 0]);
  await page.unmount();
  answerOf = () => null;
  // 菜单里有购物车、但这家店的购物车不给这个账号用：和没有购物车一样。
  routeNames = everything;
  failOf = (request) => (request === "GET store-order/cart/REV001" ? { status: 403, message: "没有权限" } : null);
  page = await mount(supplier);
  assert.ok(page.has("你的账号用不了订货购物车。把清单复制给负责订货的同事。") && page.has(TOWEL), page.texts().join(" | "));
  assert.deepEqual([page.count("加进购物车"), page.count("复制订货清单")], [0, 1]);
  await page.unmount();
  failOf = () => null;

  // ───────── 看不到进货价的账号（打卡上班的店员）：哪里都不出现金额，不显示 $0，也不留空位 ─────────
  hideCost = true;
  page = await mount(home);
  assert.deepEqual(page.cardTexts("Demo Local Supplier"), [
    "Demo Local Supplier", "建议订 1 个商品", "最紧的还能卖 6 天", "别店好卖 3", "已下单 1 笔，在等货 · 最近 12-30", "上次进货 01-01",
  ]);
  assert.deepEqual(page.texts().filter((text) => text.includes("$")), []);
  await page.unmount();
  params = { storeCode: STORE, supplierCode: LOCAL };
  page = await mount(supplier);
  assert.ok(page.has("合计 1 个商品") && page.has("为什么是 18"), page.texts().join(" | "));
  assert.deepEqual(page.texts().filter((text) => /\$|约|起订金额|进货价/.test(text)), []);
  await page.press(`${CANDLES} 增加`);
  await page.press("为什么是 18");
  assert.deepEqual(page.texts().filter((text) => /\$|约|起订金额|进货价/.test(text)), []);
  await page.press("close-sheet");
  await page.press("复制订货清单");
  assert.deepEqual(copied.splice(0), ["Demo Local Supplier\nDemo Brisbane · 2027-01-01\nREV-CANDLE-003 Demo Scented Candle Set × 24"]);
  // 别店好卖：标价照写，进货价不写。
  await page.press("别店好卖 3");
  assert.ok(page.has("标价 $4.99 · 最小订货量 12"), page.texts().join(" | "));
  await page.press(`把 ${COASTER} 加入订货`);
  assert.ok(page.has("合计 2 个商品") && page.has("含别店好卖 1 个"), page.texts().join(" | "));
  assert.deepEqual(page.texts().filter((text) => /约|起订金额|进货价/.test(text)), []);
  await page.unmount();
  hideCost = false;
  resetBackend();

  // ───────── 换了供应商：新的还没取到之前，不把上一家的商品、改过的数量当成这一家的 ─────────
  params = { storeCode: STORE, supplierCode: LOCAL };
  page = await mount(supplier);
  await page.press(`${CANDLES} 增加`);
  assert.equal(page.quantity(CANDLES), "24");
  params = { storeCode: STORE, supplierCode: WAREHOUSE };
  release = holdRequests();
  await page.draw();
  assert.deepEqual([page.has(CANDLES), page.has("合计"), page.isLoading(), page.has("仓库")], [false, false, true, true]);
  await release();
  assert.ok(page.has(TOWEL) && !page.has(CANDLES), page.texts().join(" | "));
  params = { storeCode: STORE, supplierCode: LOCAL };
  await page.draw();
  assert.equal(page.quantity(CANDLES), "18", "回到上一家：之前改的数量不留");
  // 这家供应商已经不在总览里了（比如最后一个商品刚处理完）：说清楚。
  params = { storeCode: STORE, supplierCode: "REV-SUP-404" };
  await page.draw();
  assert.ok(page.has("这家供应商现在没有订货推荐。") && !page.has(CANDLES), page.texts().join(" | "));
  // 离开页面以后不再去取。
  focused = false;
  params = { storeCode: STORE, supplierCode: LOCAL };
  await page.draw();
  requests.length = 0;
  await act(async () => { await refreshReorder(client); });
  await flush();
  assert.deepEqual(requests.filter((request) => request !== "GET reorder/stores"), [], "不在前台的页面不重新取");
  focused = true;
  await page.unmount();

  // ───────── 别店好卖还有更多：先列 30 个，点了按总数再取；多取的时候已经列出来的先留着 ─────────
  const many = Array.from({ length: 47 }, (_, index) => opportunityOf(`N${index + 1}`, { productName: `Demo Item ${index + 1}`, supplierCode: LOCAL }));
  answerOf = (request, query) => (request === "GET reorder/opportunities"
    ? { storeCode: STORE, supplierCode: LOCAL, total: many.length, items: many.slice(0, Number(query.limit)) }
    : null);
  page = await mount(supplier);
  assert.equal(page.count("别店好卖 47"), 1, "页签上是一共几个，不是已经列出来几个");
  await page.press("别店好卖 47");
  assert.deepEqual([page.has("Demo Item 30"), page.has("Demo Item 31"), page.count("还有 17 个")], [true, false, 1]);
  await page.press("Demo Item 2 增加");
  assert.equal(page.quantity("Demo Item 2"), "72");
  // 没取成：已经列出来的、改过的数量都还在，说明原因，再点一次就是重试。
  failOf = (request) => (request === "GET reorder/opportunities" ? { status: 409, errorCode: "INVENTORY_BUSY", message: "这家店的订货推荐正在重算，请稍后再试" } : null);
  await page.press("还有 17 个");
  assert.equal(page.snackbar(), "这家店的订货推荐正在重算，请稍后再试");
  assert.deepEqual(
    [page.has("Demo Item 30"), page.has("Demo Item 31"), page.isDisabled("还有 17 个"), page.quantity("Demo Item 2")],
    [true, false, false, "72"],
  );
  failOf = () => null;
  queries.length = 0;
  release = holdRequests();
  await page.press("还有 17 个");
  assert.deepEqual([page.has("Demo Item 30"), page.isDisabled("还有 17 个")], [true, true], "多取的时候已经列出来的不动，按钮转圈");
  await release();
  assert.deepEqual(queries, [{ request: "GET reorder/opportunities", storeCode: STORE, supplierCode: LOCAL, limit: 47 }]);
  assert.deepEqual([page.has("Demo Item 47"), page.count("还有 17 个"), page.quantity("Demo Item 2")], [true, 0, "72"]);
  // 之后重新取数按多要之后的个数取，列表不会缩回 30 个。
  queries.length = 0;
  await page.pull();
  assert.deepEqual(queries.filter((query) => query.request === "GET reorder/opportunities"), [{ request: "GET reorder/opportunities", storeCode: STORE, supplierCode: LOCAL, limit: 47 }]);
  assert.deepEqual([page.has("Demo Item 47"), page.count("还有 17 个")], [true, 0]);
  await page.unmount();
  answerOf = () => null;

  client.clear();
  console.log("screens-render.test.ts: ok");
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
