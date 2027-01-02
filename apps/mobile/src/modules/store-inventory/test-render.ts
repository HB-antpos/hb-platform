// 页面级测试共用的壳：真页面 + 真取数（TanStack Query）+ 真文案，只把 react-native / paper 换成空壳、把接口客户端换成审核模式的假后端。
// mount 单独画一页；open 带着导航栈走，点进去、返回、带参数都和真机一样。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import adjustZh from "../../locales/zh/screens/storeStockAdjust.json";
import inventoryZh from "../../locales/zh/screens/storeInventory.json";
import stocktakeZh from "../../locales/zh/screens/storeStocktake.json";

type Node = { type: string; props: Record<string, any>; children: (Node | string)[]; queryAll: (predicate: (node: Node) => boolean) => Node[] };
type Params = Record<string, string>;
type Guard = { prevent: boolean; intercept: (event: object) => void };
type AlertButton = { text: string; onPress?: () => void };

export const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));

export const INVENTORY_API = "/react/v1/store-inventory/";
/** 假后端里布里斯班是 2027-01-01 14:30。REV001（Demo Brisbane）启用了库存，REV002 没有。 */
const NOW = new Date("2027-01-01T04:30:00Z");

export async function createRenderKit() {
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

  /** 测试里随时能改的开关。 */
  const defaults = {
    /** mount 出来的那一页的路由参数、是不是正看着它 */
    params: {} as Params,
    isFocused: true,
    /** 菜单里有哪些入口 */
    routeNames: ["product-query", "store-inventory", "packing"],
    userGuid: "user-1",
    /** 接口全都连不上 */
    isOffline: false,
    /** 让返回晚一点到 */
    hold: null as Promise<void> | null,
    /** 让下一个写请求失败 */
    failNextPost: null as { status: number; errorCode: string; message: string } | null,
    /** 换掉某个请求的返回（演示数据里没有的情况） */
    answerOf: (() => null) as (request: string) => object | null,
    /** 相机、相册下一次给几张；null = 没有权限 */
    photos: 1 as number | null,
  };
  const kit = { ...defaults };

  // ───────── 空壳 ─────────
  const alerts: { title: string; message?: string; buttons: AlertButton[] }[] = [];
  const appListeners = new Set<(status: string) => void>();
  mockModule("react-native", {
    ...hosts("View", "Pressable", "ScrollView", "ActivityIndicator", "TextInput", "RefreshControl", "KeyboardAvoidingView", "Image"),
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1, absoluteFill: {} },
    Platform: { OS: "ios", select: (values: Record<string, unknown>) => values.ios ?? values.default },
    Keyboard: { dismiss: () => undefined },
    Alert: { alert: (title: string, message: string | undefined, buttons: AlertButton[]) => alerts.push({ title, message, buttons }) },
    AppState: {
      addEventListener: (_: string, listener: (status: string) => void) => {
        appListeners.add(listener);
        return { remove: () => appListeners.delete(listener) };
      },
    },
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
  const Menu = ({ visible, anchor, children }: { visible: boolean; anchor: React.ReactNode; children?: React.ReactNode }) =>
    h("Menu", null, anchor, visible ? children : null);
  Menu.Item = ({ title, ...props }: { title: string }) => h("Pressable", props, h("Text", null, title));
  mockModule("react-native-paper", {
    ...hosts("Text", "ActivityIndicator"),
    Button: ({ children, ...props }: { children?: React.ReactNode }) => h("Pressable", props, children),
    IconButton: host("Pressable"),
    Menu,
    Searchbar: host("TextInput"),
    Snackbar: ({ visible, children }: { visible: boolean; children?: React.ReactNode }) => (visible ? h("Snackbar", null, children) : null),
  });
  mockModule("@expo/vector-icons", { MaterialCommunityIcons: host("Icon") });
  mockModule("react-native-safe-area-context", { SafeAreaView: host("SafeAreaView") });
  mockModule("expo-crypto", { randomUUID });

  /** 手机上的照片：拍一张多一个，删掉就少一个。 */
  const files = new Set<string>();
  const joined = (...parts: (string | { uri: string })[]) => parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
  class FakeFile {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) { this.uri = joined(...parts); }
    async arrayBuffer() {
      assert.ok(files.has(this.uri), `照片不在了：${this.uri}`);
      return new TextEncoder().encode(this.uri).buffer;
    }
    delete() { assert.ok(files.delete(this.uri), `照片早就不在了：${this.uri}`); }
    async move(target: FakeFile) {
      this.delete();
      files.add(target.uri);
      this.uri = target.uri;
    }
  }
  class FakeDirectory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) { this.uri = joined(...parts); }
    create() { /* 一直在 */ }
  }
  mockModule("expo-file-system", { File: FakeFile, Directory: FakeDirectory, Paths: { cache: { uri: "file:///cache" }, document: { uri: "file:///document" } } });
  // 拍照、选照片、压缩是原生的，整个换掉；只管张数、权限和删没删。
  let photoNumber = 0;
  mockModule(require.resolve("./photos"), {
    pickPhotos: async (source: string, limit: number) => {
      if (kit.photos === null) return { uris: [], problem: `${source}-permission` };
      const uris = Array.from({ length: Math.min(kit.photos, limit) }, () => `file:///cache/${(photoNumber += 1)}.jpg`);
      uris.forEach((uri) => files.add(uri));
      return { uris, problem: null };
    },
    readPhoto: (uri: string) => new FakeFile(uri).arrayBuffer(),
    deletePhoto: (uri: string) => files.delete(uri),
  });

  // ───────── 导航 ─────────
  const pushed: string[] = [];
  const dispatched: unknown[] = [];
  interface Screen { key: number; path: string; params: Params }
  const ScreenContext = React.createContext<{ key: number; params: Params; isFocused: boolean } | null>(null);
  let stack: Screen[] = [];
  let screenKey = 0;
  let redraw = (): void => undefined;
  const setStack = (next: Screen[]) => {
    stack = next;
    redraw();
  };
  const screenOf = (href: string): Screen => {
    const [path, query] = href.split("?");
    return { key: (screenKey += 1), path, params: Object.fromEntries(new URLSearchParams(query)) };
  };
  // 没有页面登记守卫时的样子；mount 出来的那一页记在 0 上。
  const noGuard: Guard = { prevent: false, intercept: () => undefined };
  const guards = new Map<number, Guard>();
  /** 和真的一样：凡是会收掉页面的动作都归守卫管，不只是返回；有一页拦着，整个动作就不生效。 */
  const removeTo = (next: Screen[], action: object) => {
    const left = new Set(next.map((screen) => screen.key));
    const guard = stack.filter((screen) => !left.has(screen.key)).map((screen) => guards.get(screen.key)).find((item) => item?.prevent);
    if (guard) guard.intercept({ data: { action } });
    else setStack(next);
  };
  const router = {
    push: (href: string) => {
      pushed.push(href);
      if (stack.length > 0) setStack([...stack, screenOf(href)]);
    },
    replace: (href: string) => {
      pushed.push(`replace ${href}`);
      if (stack.length > 0) removeTo([...stack.slice(0, -1), screenOf(href)], { type: "REPLACE" });
    },
    /** 栈里有就弹回那一页，参数整份换成新给的；没有就把当前页换成它。 */
    dismissTo: (href: string) => {
      pushed.push(`dismissTo ${href}`);
      if (stack.length === 0) return;
      const next = screenOf(href);
      const at = stack.map((screen) => screen.path).lastIndexOf(next.path);
      removeTo(at < 0 ? [...stack.slice(0, -1), next] : [...stack.slice(0, at), { ...stack[at], params: next.params }], { type: "POP_TO" });
    },
    back: () => {
      const action = { type: "GO_BACK" };
      if (stack.length > 0) removeTo(stack.slice(0, -1), action);
      else if (guards.get(0)?.prevent) guards.get(0)?.intercept({ data: { action } });
    },
    canGoBack: () => true,
    setParams: (patch: Record<string, string | undefined>) => {
      const change = (params: Params) => Object.fromEntries(Object.entries({ ...params, ...patch }).filter(([, value]) => value !== undefined)) as Params;
      if (stack.length === 0) kit.params = change(kit.params);
      else setStack(stack.map((screen, index) => (index === stack.length - 1 ? { ...screen, params: change(screen.params) } : screen)));
    },
  };
  mockModule("expo-router", {
    useRouter: () => router,
    useLocalSearchParams: () => React.useContext(ScreenContext)?.params ?? kit.params,
    useIsFocused: () => React.useContext(ScreenContext)?.isFocused ?? kit.isFocused,
    useNavigation: () => ({
      dispatch: (action: { type: string }) => {
        dispatched.push(action);
        if (action.type === "GO_BACK" && stack.length > 0) removeTo(stack.slice(0, -1), action);
      },
    }),
  });
  mockModule("expo-router/react-navigation", {
    // 和真的一样：布局阶段登记，页面卸载时解除；手动解除之后，要等 prevent 变过才会再拦。
    usePreventRemove: (prevent: boolean, intercept: (event: object) => void) => {
      const key = React.useContext(ScreenContext)?.key ?? 0;
      const interceptRef = React.useRef(intercept);
      interceptRef.current = intercept;
      React.useLayoutEffect(() => {
        guards.set(key, { prevent, intercept: (event) => interceptRef.current(event) });
        return () => { guards.delete(key); };
      }, [key, prevent]);
      return () => { guards.delete(key); };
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
  interface Scanner { enabled: boolean; paused: boolean; onScan: (code: string) => Promise<void> | void }
  const scanners = new Set<{ current: Scanner }>();
  components("../scanner/use-hid-barcode-scanner", {
    useHidBarcodeScanner: (options: Scanner) => {
      const ref = React.useRef(options);
      ref.current = options;
      React.useEffect(() => {
        scanners.add(ref);
        return () => { scanners.delete(ref); };
      }, []);
      return { pauseHiddenInputFocus: () => undefined, resumeHiddenInputFocus: () => undefined, textInputProps: null };
    },
  });
  /** 扣一下扫码枪：只有开着的那一页收得到；暂停交付时整码丢掉，和真的一样。 */
  const scan = async (code: string) => {
    const scanner = [...scanners].find((item) => item.current.enabled);
    assert.ok(scanner, "没有一页开着扫码枪");
    if (!scanner.current.paused) await scanner.current.onScan(code);
  };
  components("../navigation/access-context", { useAppNavigationAccess: () => ({ orderedVisibleRouteNames: kit.routeNames }) });
  components("../../store/cart-store", { useCartStore: (select: (state: object) => unknown) => select({ selectedStore: { storeCode: "REV001" } }) });
  const authState = () => ({
    isAuthenticated: true,
    user: { userGUID: kit.userGuid },
    access: { hasPermission: () => false },
    iosReviewOfflineGuardActive: true,
  });
  components("../../store/auth-store", {
    useAuthStore: Object.assign((select: (state: object) => unknown) => select(authState()), { getState: authState }),
  });
  /** 手机存储：换一页、重开一次 App 都还在。 */
  const storage = new Map<string, string>();
  components("../../shared/storage/async-storage", {
    AppAsyncStorage: {
      getString: async (key: string) => storage.get(key) ?? null,
      setString: async (key: string, value: string) => { storage.set(key, value); },
      removeItem: async (key: string) => { storage.delete(key); },
      getObject: async (key: string) => JSON.parse(storage.get(key) ?? "null") as unknown,
      setObject: async (key: string, value: unknown) => { storage.set(key, JSON.stringify(value)); },
    },
  });
  const i18n = createInstance();
  await i18n.init({
    lng: "zh",
    resources: { zh: { storeInventory: inventoryZh, storeStocktake: stocktakeZh, storeStockAdjust: adjustZh, common: commonZh } },
    ns: ["storeInventory", "storeStocktake", "storeStockAdjust", "common"],
    interpolation: { escapeValue: false },
  });
  // 每个命名空间只做一个 t：真的 useTranslation 在两次渲染之间也是同一个。
  const translators = new Map<string, unknown>();
  components("../../shared/i18n/use-app-translation", {
    useAppTranslation: (namespace: string | string[]) => {
      const key = String(namespace);
      if (!translators.has(key)) translators.set(key, i18n.getFixedT("zh", namespace));
      return { t: translators.get(key), language: "zh" };
    },
  });

  // ───────── 假后端：记下每个请求 ─────────
  const requests: string[] = [];
  const bodies: Record<string, any>[] = [];
  const dataStore = createIosReviewDataStore(NOW);
  const backend = createIosReviewAxiosAdapter(createIosReviewTransport(dataStore));
  const apiClient = axios.create({
    adapter: async (config: InternalAxiosRequestConfig) => {
      const method = (config.method ?? "get").toUpperCase();
      const request = `${method} ${config.url?.replace(INVENTORY_API, "")}`;
      requests.push(request);
      if (kit.hold) await kit.hold;
      if (kit.isOffline) throw new AxiosError("Network Error", "ERR_NETWORK", config);
      if (method !== "GET" && typeof config.data === "string") bodies.push(JSON.parse(config.data));
      if (method !== "GET" && kit.failNextPost) {
        const { status, ...data } = kit.failNextPost;
        kit.failNextPost = null;
        throw new AxiosError("Request failed", "ERR_BAD_REQUEST", config, undefined, { status, data: { success: false, ...data } } as AxiosResponse);
      }
      const answer = kit.answerOf(request);
      return answer ? ({ data: answer, status: 200, statusText: "OK", headers: {}, config } as AxiosResponse) : backend(config);
    },
  });
  apiClient.interceptors.response.use((response) => ({ ...response, data: unwrapApiEnvelope(response.data) }));
  components("../../shared/api/client", { apiClient });

  // ───────── 画出来、点、填 ─────────
  const { createRoot } = await import("test-renderer");
  const flush = async () => {
    for (let index = 0; index < 8; index += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const clearLogs = () => {
    requests.length = bodies.length = pushed.length = alerts.length = sounds.length = dispatched.length = 0;
  };

  /** 还没收掉的页面：用例中途失败时也要收，不然页面里的定时器会让测试进程一直不退出。 */
  const mounted = new Set<() => Promise<void>>();

  const mount = async (render: () => React.ReactElement) => {
    clearLogs();
    client.clear();
    const root = createRoot();
    const unmount = async () => {
      mounted.delete(unmount);
      await act(async () => root.unmount());
      stack = [];
    };
    mounted.add(unmount);
    const draw = async () => {
      await act(async () => root.render(h(QueryClientProvider, { client }, render())));
      await flush();
    };
    await draw();
    const container = root.container as unknown as Node;
    // 带导航栈时，压在下面的页面也画着，只看最上面那一页。
    const top = () => {
      const screens = container.queryAll((node) => node.type === "Screen");
      return screens.length > 0 ? screens[screens.length - 1] : container;
    };
    const all = (type: string) => top().queryAll((node) => node.type === type);
    const labelOf = (node: Node) => (node.props.accessibilityLabel as string | undefined) ?? textOf(node);
    const matches = (node: Node, label: string | RegExp) =>
      (typeof label === "string" ? node.props.accessibilityLabel === label || textOf(node) === label : label.test(labelOf(node)) || label.test(textOf(node)));
    const buttons = (label: string | RegExp) => all("Pressable").filter((node) => matches(node, label));
    const inputs = (label: string) => all("TextInput").filter((node) => String(node.props.accessibilityLabel).startsWith(label));
    return {
      draw,
      texts: () => all("Text").map(textOf),
      has: (text: string) => all("Text").some((node) => textOf(node).includes(text)),
      isEmpty: () => container.queryAll(() => true).length === 0,
      snackbar: () => all("Snackbar").map(textOf).join(),
      isDisabled: (label: string | RegExp) => Boolean(buttons(label)[0]?.props.disabled),
      count: (label: string | RegExp) => buttons(label).length,
      /** 现在在哪一页；只有 open 出来的才有 */
      path: () => stack[stack.length - 1]?.path.replace("/store-inventory", "") ?? "",
      /** 输入框里现在的字；label 写开头就行。 */
      valueOf: (label: string) => inputs(label)[0]?.props.value as string | undefined,
      /** 弹层画在页面后面；页面和弹层有同名按钮时，最后一个才是弹层里的。 */
      press: async (label: string | RegExp, where: "first" | "last" = "first") => {
        const found = buttons(label);
        const node = where === "first" ? found[0] : found[found.length - 1];
        assert.ok(node, `找不到「${label}」，现有：${all("Pressable").map(labelOf).join(" | ")}`);
        assert.ok(!node.props.disabled && node.props.onPress, `「${label}」点不了`);
        await act(async () => { node.props.onPress(); });
        await flush();
      },
      type: async (label: string, value: string) => {
        const [node] = inputs(label);
        assert.ok(node, `找不到输入框「${label}」，现有：${all("TextInput").map((item) => item.props.accessibilityLabel).join(" | ")}`);
        await act(async () => { node.props.onChangeText(value); });
      },
      /** 扫一个码，等页面稳下来 */
      scan: async (code: string) => {
        await act(async () => { await scan(code); });
        await flush();
      },
      /** 系统弹窗里点哪个 */
      answer: async (text: string) => {
        const alert = alerts[alerts.length - 1];
        const button = alert?.buttons.find((item) => item.text === text);
        assert.ok(button, `弹窗里没有「${text}」：${alert?.title} ${alert?.buttons.map((item) => item.text).join(" | ")}`);
        await act(async () => { button.onPress?.(); });
        await flush();
      },
      back: async () => {
        await act(async () => { router.back(); });
        await flush();
      },
      unmount,
    };
  };

  /** 从某个地址打开，后面点到哪一页都接着走。 */
  const open = async (href: string) => {
    const { STORE_INVENTORY_ROUTES: routes } = await import("./routes");
    const screens: Record<string, React.ComponentType> = {
      [routes.home]: (await import("./home-screen")).InventoryHomeScreen,
      [routes.stocks]: (await import("./stocks-screen")).StocksScreen,
      [routes.product]: (await import("./product-screen")).ProductStockScreen,
      [routes.movements]: (await import("./movements-screen")).MovementsScreen,
      [routes.receipts]: (await import("./receipts-screen")).ReceiptsScreen,
      [routes.receipt]: (await import("./receipt-screen")).ReceiptScreen,
      [routes.stocktake]: (await import("./stocktake/areas-screen")).AreasScreen,
      [routes.count]: (await import("./stocktake/count-screen")).CountScreen,
      [routes.countReview]: (await import("./stocktake/review-screen")).ReviewScreen,
      [routes.countRecords]: (await import("./stocktake/records-screen")).RecordsScreen,
      [routes.countRecord]: (await import("./stocktake/record-screen")).RecordScreen,
      [routes.adjust]: (await import("./adjustments/adjust-screen")).AdjustScreen,
    };
    const App = () => {
      const [, draw] = React.useReducer((count: number) => count + 1, 0);
      redraw = draw;
      return stack.map(({ key, path, params }, index) => {
        const isFocused = index === stack.length - 1;
        assert.ok(screens[path], `没有这一页：${path}`);
        return h(ScreenContext.Provider, { key, value: { key, params, isFocused } }, h("Screen", null, h(screens[path])));
      });
    };
    stack = [screenOf(href)];
    return mount(() => h(App));
  };

  return Object.assign(kit, {
    requests, bodies, pushed, dispatched, alerts, sounds, files, storage, client, apiClient, scan, flush, mount, open,
    /** 从头开始：假后端的数据复原，换一个没在这台手机上盘过的人 */
    reset: () => {
      resetIosReviewAppRouteState(dataStore);
      storage.clear();
      files.clear();
      Object.assign(kit, defaults, { userGuid: randomUUID() });
    },
    unmountAll: async () => {
      for (const unmount of mounted) await unmount();
    },
    /** mount 出来的那一页登记的离开守卫 */
    guard: () => guards.get(0) ?? noGuard,
    /** 从后台切回来 */
    wake: async () => {
      await act(async () => { appListeners.forEach((listener) => listener("active")); });
      await flush();
    },
  });
}
