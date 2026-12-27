import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";

// 真实渲染：店长的授权弹层（授予 / 改期限 / 收回 / 报错）、店员工作台卡片、只读价格卡。
// react-native / paper 换成同名宿主桩，接口换成内存假服务端，文案用真实中文语言包。
const readLocale = (name: string) =>
  JSON.parse(readFileSync(resolve(__dirname, `../../locales/zh/screens/${name}.json`), "utf8")) as Record<string, unknown>;
const locales: Record<string, Record<string, unknown>> = {
  temporaryAccess: readLocale("temporaryAccess"),
  workbench: readLocale("workbench"),
  productQuery: readLocale("productQuery"),
};

function translator(namespaces: string | string[]) {
  const defaultNamespace = Array.isArray(namespaces) ? namespaces[0] : namespaces;
  return (key: string, options?: Record<string, unknown>) => {
    const [namespace, path] = key.includes(":") ? key.split(":") : [defaultNamespace, key];
    if (namespace === "common") return key;
    const value = path.split(".").reduce<unknown>(
      (node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined),
      locales[namespace],
    );
    if (typeof value !== "string") throw new Error(`中文语言包缺少键：${key}`);
    return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ""));
  };
}

type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));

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

  const host = (type: string) => {
    const Stub = (props: Record<string, unknown>) => React.createElement(type, props);
    Stub.displayName = type;
    return Stub;
  };
  mockModule("react-native", {
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    Platform: { OS: "ios", select: (options: Record<string, unknown>) => options.ios },
    View: host("View"),
    Pressable: host("Pressable"),
    ScrollView: host("ScrollView"),
  });
  mockModule("react-native-paper", {
    Text: host("Text"),
    Icon: host("Icon"),
    Button: host("Button"),
    Card: host("Card"),
    Surface: host("Surface"),
    IconButton: host("IconButton"),
    Switch: host("Switch"),
    ActivityIndicator: host("ActivityIndicator"),
  });
  mockModule("react-native-safe-area-context", { SafeAreaView: host("SafeAreaView") });
  mockModule("@expo/vector-icons", { MaterialCommunityIcons: Object.assign(host("VectorIcon"), { glyphMap: {} }) });
  // 头像照片要登录信息和接口，这里只看字母头像那一层。
  mockModule(require.resolve("../employee-avatar/avatar-photo"), { AvatarPhoto: () => null });
  mockModule(require.resolve("../../shared/i18n/use-app-translation"), {
    useAppTranslation: (namespaces: string | string[]) => ({ t: translator(namespaces), language: "zh" }),
  });
  // 弹层外壳和开关行只换壳：内容、回调与禁用条件仍来自真实的 manage-sheet。
  mockModule(require.resolve("../people/detail/people-sheet"), { PeopleSheet: host("PeopleSheet") });
  mockModule(require.resolve("../people/form/form-ui"), { SwitchRow: host("SwitchRow") });
  mockModule(require.resolve("../../components/attendance/MonthDatePicker"), { MonthDatePicker: host("MonthDatePicker") });

  // 内存假服务端。
  const calls: string[] = [];
  let failNext: Error | null = null;
  const grants: Record<string, object | null> = {};
  const snapshot = (storeCode: string) => ({
    enabled: true,
    storeCode,
    storeToday: "2026-12-07",
    maxExpiresOn: "2027-12-07",
    features: (["product-query", "price-updates", "packing"] as const).map((featureKey) => ({
      featureKey,
      hasPermanentAccess: featureKey === "price-updates",
      canGrant: featureKey !== "packing",
      grant: grants[featureKey] ?? null,
    })),
  });
  mockModule(require.resolve("./api"), {
    fetchStoreUserTemporaryAccess: async (_user: string, storeCode: string) => snapshot(storeCode),
    grantStoreUserTemporaryAccess: async (input: { storeCode: string; featureKey: string; expiresOn: string | null }) => {
      calls.push(`grant ${input.storeCode} ${input.featureKey} ${input.expiresOn ?? "today"}`);
      if (failNext) {
        const error = failNext;
        failNext = null;
        throw error;
      }
      grants[input.featureKey] = {
        status: "waitingClockIn",
        expiresOn: input.expiresOn ?? "2026-12-07",
        expiresToday: input.expiresOn == null,
        grantedByName: "Amy",
        grantedAtUtc: "2026-12-07T01:00:00Z",
      };
      return snapshot(input.storeCode);
    },
    revokeStoreUserTemporaryAccess: async (input: { storeCode: string; featureKey: string }) => {
      calls.push(`revoke ${input.storeCode} ${input.featureKey}`);
      grants[input.featureKey] = null;
      return snapshot(input.storeCode);
    },
  });

  const { createRoot } = await import("test-renderer");
  // 用 require 取与组件相同的那一份（动态 import 会拿到另一个 ESM 实例，Provider 对不上）。
  const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
  const { TemporaryAccessEntry } = await import("./manage-sheet");
  const { TemporaryAccessCard } = await import("./workbench-card");
  const { StorePriceStrategyCard } = await import("../../components/product-maintenance/StorePriceStrategyCard");

  const root = createRoot();
  const container = root.container as unknown as { queryAll: (predicate: (node: Node) => boolean) => Node[] };
  const all = (type: string) => container.queryAll((node) => node.type === type);
  const texts = () => all("Text").map(textOf);
  const pressableWithText = (text: string) => {
    const node = all("Pressable").find((item) => textOf(item).includes(text));
    assert.ok(node, `找不到可点的「${text}」，当前文字：${texts().join(" | ")}`);
    return node;
  };
  const row = (featureKey: string) => all("SwitchRow").find((node) => node.props.testID === `temporary-access-${featureKey}`)!;
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  const perform = async (action: () => void) => {
    await act(async () => action());
    await settle();
  };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } });

  try {
    // ───────────── 店长授权 ─────────────
    await act(async () =>
      root.render(
        React.createElement(
          QueryClientProvider,
          { client },
          React.createElement(TemporaryAccessEntry, {
            userGuid: "u1",
            staffName: "Tom",
            stores: [{ storeCode: "1002", storeName: "Glendale" }],
          }),
        ),
      ),
    );
    await settle();
    assert.ok(texts().includes("未授予"), "没有授权时行上显示未授予");
    await perform(() => pressableWithText("临时权限").props.onPress());

    assert.equal(all("PeopleSheet")[0].props.subtitle, "Tom · Glendale");
    assert.equal(row("product-query").props.disabled, false);
    assert.equal(row("price-updates").props.disabled, true, "员工本来就有的功能不能授");
    assert.equal(row("packing").props.disabled, true, "店长自己没有的功能不能授");
    assert.equal(row("packing").props.description, "你没有这个功能，不能授予别人");

    // 打开开关 = 仅今天；日期由服务端决定，不传手机日期。
    await perform(() => row("product-query").props.onValueChange(true));
    assert.deepEqual(calls.splice(0), ["grant 1002 product-query today"]);
    assert.equal(row("product-query").props.value, true);
    assert.ok(texts().includes("等待打卡"));
    assert.ok(texts().includes("已授予 1 项"), "行上的摘要跟着更新");
    assert.deepEqual(pressableWithText("仅今天").props.accessibilityState, { selected: true });
    assert.equal(all("MonthDatePicker").length, 0);

    // 再点「仅今天」不重复提交；「设置到期日期」只展开日历，选了日子才提交。
    await perform(() => pressableWithText("仅今天").props.onPress());
    await perform(() => pressableWithText("设置到期日期").props.onPress());
    assert.deepEqual(calls.splice(0), []);
    const calendar = all("MonthDatePicker")[0];
    assert.deepEqual(
      [calendar.props.value, calendar.props.minDate, calendar.props.maxDate],
      ["2026-12-07", "2026-12-07", "2027-12-07"],
      "高亮已保存的到期日（仅今天 = 今天），不预先高亮还没保存的日期",
    );
    await perform(() => calendar.props.onChange("2026-12-20"));
    assert.deepEqual(calls.splice(0), ["grant 1002 product-query 2026-12-20"]);
    assert.equal(all("MonthDatePicker").length, 0, "选完日期收起日历");
    assert.deepEqual(pressableWithText("到 12月20日").props.accessibilityState, { selected: true });

    // 改回仅今天时失败：就地说明原因，状态保持服务端原样。
    const consoleError = console.error;
    console.error = () => undefined;
    failNext = Object.assign(new Error("not owned"), { code: "TEMPORARY_ACCESS_FEATURE_NOT_OWNED" });
    await perform(() => pressableWithText("仅今天").props.onPress());
    console.error = consoleError;
    assert.deepEqual(calls.splice(0), ["grant 1002 product-query today"]);
    assert.ok(texts().some((text) => text.includes("只能授予你自己有的功能")));
    assert.deepEqual(pressableWithText("到 12月20日").props.accessibilityState, { selected: true });

    // 关掉开关 = 收回。
    await perform(() => row("product-query").props.onValueChange(false));
    assert.deepEqual(calls.splice(0), ["revoke 1002 product-query"]);
    assert.equal(row("product-query").props.value, false);
    assert.ok(texts().includes("未授予"));

    // ───────────── 店员工作台卡片 ─────────────
    const item = (featureKey: "product-query" | "packing", status: "active" | "waitingClockIn", storeName: string) => ({
      featureKey,
      routeName: featureKey,
      storeCode: storeName,
      storeName,
      status,
      expiresOn: "2026-12-07",
      expiresToday: true,
    });
    let clockIns = 0;
    const renderCard = (items: ReturnType<typeof item>[], onClockIn?: () => void) =>
      act(async () => root.render(React.createElement(TemporaryAccessCard, { items, onClockIn })));
    await renderCard([item("product-query", "active", "Glendale"), item("packing", "waitingClockIn", "Kotara")], () => { clockIns += 1; });
    assert.ok(texts().includes("Glendale · 打卡下班或门店日结后收回"));
    assert.ok(texts().includes("Kotara · 用 App 打卡上班后可用"));
    assert.equal(all("Pressable").length, 1, "只有等打卡的那行给「去打卡」");
    await act(async () => pressableWithText("去打卡").props.onPress());
    assert.equal(clockIns, 1);
    await renderCard([item("packing", "waitingClockIn", "Kotara")]);
    assert.equal(all("Pressable").length, 0, "账号没有考勤入口时不给按钮");
    await renderCard([]);
    assert.equal(all("Surface").length, 0, "没有授权时整张卡不显示");

    // ───────────── 只读价格卡 ─────────────
    const noop = () => undefined;
    const renderPrice = (hideCost: boolean, readOnly: boolean) =>
      act(async () =>
        root.render(
          React.createElement(StorePriceStrategyCard, {
            storeName: "Glendale",
            purchasePrice: "1.50",
            retailPrice: "4.50",
            retailGp: "66.7%",
            discountPercent: "20%",
            discountedRetailPrice: "$3.60",
            discountedRetailGp: "58.3%",
            autoPricing: true,
            isSpecialProduct: false,
            rate: "3.00",
            strategySourceLabel: "默认全局",
            strategyRuleLabel: "0 - 5",
            onEditPurchasePrice: noop,
            onEditRetailPrice: noop,
            onEditDiscountPercent: noop,
            onEditDiscountedRetailPrice: noop,
            onToggleAutoPricing: noop,
            onToggleSpecial: noop,
            readOnly,
            hideCost,
          }),
        ),
      );
    const COSTS = ["1.50", "66.7%", "58.3%", "3.00", "默认全局 0 - 5"];
    await renderPrice(true, true);
    for (const cost of COSTS) {
      assert.ok(!texts().some((text) => text.includes(cost)), `只读账号不能看到 ${cost}`);
    }
    assert.ok(!all("Pressable").some((node) => String(node.props.accessibilityLabel).includes("1.50")), "读屏标签也不能带进货价");
    for (const visible of ["4.50", "20%", "$3.60"]) assert.ok(texts().includes(visible), `零售价和折扣照常显示：${visible}`);
    const retail = all("Pressable").find((node) => String(node.props.accessibilityLabel).includes("4.50"))!;
    assert.equal(retail.props.onPress, undefined, "只读时不能点开改价");

    await renderPrice(false, false);
    for (const cost of COSTS) assert.ok(texts().some((text) => text.includes(cost)), `正式权限照常显示 ${cost}`);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
  console.log("temporary-access-render.test.ts: ok");
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
