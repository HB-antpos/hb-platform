import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";

// 供应商筛选的真实渲染测试：吸顶条的入口（未选是按钮、选中变 chip、× 清除）与选择弹层
// （草稿 → 确认、搜索、取消已选、加载 / 失败 / 空 / 无匹配）。文案取自真实语言包，键缺失会直接失败。
const zh = JSON.parse(readFileSync(resolve(__dirname, "../../locales/zh/common.json"), "utf8")) as Record<string, unknown>;

function lookup(key: string, options?: Record<string, unknown>): string {
  const value = key
    .split(".")
    .reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), zh);
  if (typeof value !== "string") throw new Error(`中文语言包缺少键：${key}`);
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ""));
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
    const Stub = (props: Record<string, unknown>) => React.createElement(type, props, props.children as React.ReactNode);
    Stub.displayName = type;
    return Stub;
  };
  // FlatList 桩：表头 + 全部行，或空态，足够验证传给它的内容。
  const FlatListStub = (props: Record<string, any>) => React.createElement(
    "FlatList",
    null,
    props.ListHeaderComponent,
    props.data.length === 0
      ? props.ListEmptyComponent
      : props.data.map((item: unknown, index: number) =>
          React.createElement(React.Fragment, { key: props.keyExtractor(item) }, props.renderItem({ item, index }))),
  );
  mockModule("react-native", {
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    View: host("View"),
    Pressable: host("Pressable"),
    FlatList: FlatListStub,
    useWindowDimensions: () => ({ width: 393, height: 852 }),
  });
  mockModule("react-native-paper", {
    Text: host("Text"),
    Button: host("Button"),
    Icon: host("Icon"),
    ActivityIndicator: host("Spinner"),
  });
  mockModule(require.resolve("../../shared/i18n/use-app-translation"), { useAppTranslation: () => ({ t: lookup, language: "zh" }) });
  mockModule(require.resolve("../identity-admin/ui"), { SearchField: (props: object) => React.createElement("SearchField", props) });
  mockModule(require.resolve("../identity-admin/admin-bottom-sheet"), {
    AdminBottomSheet: (props: Record<string, any>) => React.createElement(
      "Sheet",
      { title: props.title, subtitle: props.subtitle, fullHeight: props.fullHeight, scroll: props.scroll },
      props.header, props.children, props.footer,
    ),
  });

  const { createRoot } = await import("test-renderer");
  const { LinkedFilterBar } = await import("./linked-filter-bar");
  const { SupplierPickerSheet } = await import("./supplier-picker-sheet");

  const root = createRoot();
  const container = root.container as unknown as { queryAll: (predicate: (node: Node) => boolean) => Node[] };
  const all = (type: string) => container.queryAll((node) => node.type === type);
  const texts = () => all("Text").map(textOf);
  const render = (element: React.ReactElement) => act(() => root.render(element));
  const button = (label: string) => all("Button").find((node) => textOf(node) === label);
  const byLabel = (label: string) => all("Pressable").find((node) => node.props.accessibilityLabel === label);
  const press = (node: Node | undefined) => {
    assert.ok(node, "要点的控件不存在");
    return act(() => node.props.onPress());
  };

  try {
    // ───────────── 吸顶筛选条 ─────────────
    const barEvents: string[] = [];
    const renderBar = (branchName: string | null, supplierName: string | null, supplierPickerDisabled = false) => render(
      React.createElement(LinkedFilterBar, {
        branchName,
        supplierName,
        hint: "hint-text",
        branchPickerDisabled: false,
        supplierPickerDisabled,
        anchors: [{ key: "suppliers", count: 2, updating: false }],
        onOpenBranchPicker: () => barEvents.push("open-branch"),
        onClearBranch: () => barEvents.push("clear-branch"),
        onOpenSupplierPicker: () => barEvents.push("open-supplier"),
        onClearSupplier: () => barEvents.push("clear-supplier"),
        onClearAll: () => barEvents.push("clear-all"),
        onPressAnchor: (key: string) => barEvents.push(`anchor:${key}`),
      }),
    );

    await renderBar(null, null);
    assert.ok(button("全部分店") && texts().includes("hint-text"), "未选时保留分店入口与操作提示");
    await press(button("全部供应商"));
    assert.deepEqual(barEvents.splice(0), ["open-supplier"], "未选时「全部供应商」按钮打开选择弹层");

    await renderBar(null, "Aster Gifts");
    assert.equal(button("全部供应商"), undefined, "选中后按钮换成 chip");
    assert.ok(button("全部分店"), "只选供应商时分店入口仍在");
    await press(byLabel("供应商筛选：Aster Gifts，点按更换供应商"));
    await press(byLabel("移除供应商筛选"));
    await press(byLabel("跳到供应商，2 行"));
    assert.deepEqual(barEvents.splice(0), ["open-supplier", "clear-supplier", "anchor:suppliers"], "chip 重开弹层、× 清除、跳转由锚点负责");

    await renderBar("Bankstown", null);
    assert.ok(button("全部供应商"), "只选分店时供应商入口仍在");
    assert.ok(texts().includes("分店"), "只选一项时保留文字标签");
    await renderBar("Bankstown", "2 家");
    assert.ok(!texts().includes("分店") && texts().includes("2 家"), "两项都选时文字标签让位给名称");
    assert.deepEqual(
      all("Icon").map((node) => node.props.source).filter((source) => source !== "close"),
      ["store-outline", "truck-outline"],
      "改用与未选按钮相同的图标区分分店和供应商",
    );
    await press(byLabel("清除全部联动筛选"));
    assert.deepEqual(barEvents.splice(0), ["clear-all"]);
    await renderBar(null, null, true);
    assert.equal(button("全部供应商")!.props.disabled, true);

    // ───────────── 选择弹层 ─────────────
    const options = [
      { code: "S03", name: "Cobalt Toys", revenue: 300 },
      { code: "S99", name: "Zinnia Trading", revenue: null },
      { code: "S01", name: "Aster Gifts", revenue: 200 },
      { code: "HB196", name: "HB196", revenue: 100 },
    ];
    const sheetEvents: unknown[] = [];
    let openCount = 0;
    const openSheet = (props: Partial<React.ComponentProps<typeof SupplierPickerSheet>> = {}) => render(
      React.createElement(SupplierPickerSheet, {
        // 调用方用条件渲染控制显示，每次打开都是新实例。
        key: String((openCount += 1)),
        state: "ready",
        options,
        selectedCodes: ["S03", "S99"],
        scopeLabel: "2026-12-01 ~ 2026-12-16 · 全部分店",
        onRetry: () => sheetEvents.push("retry"),
        onDismiss: () => sheetEvents.push("dismiss"),
        onApply: (codes: string[]) => sheetEvents.push(codes),
        ...props,
      }),
    );
    const rows = () => all("Pressable").filter((node) => node.props.accessibilityRole === "checkbox");
    const row = (label: string) => rows().find((node) => textOf(node).startsWith(label));
    const checked = () => rows().filter((node) => node.props.accessibilityState.checked).map((node) => node.props.accessibilityLabel);
    const search = (keyword: string) => act(() => all("SearchField")[0].props.onChange(keyword));

    await openSheet();
    const sheet = all("Sheet")[0];
    assert.equal(sheet.props.title, "选择供应商");
    assert.equal(sheet.props.subtitle, "2026-12-01 ~ 2026-12-16 · 全部分店", "写明列表的日期与分店范围");
    assert.deepEqual([sheet.props.fullHeight, sheet.props.scroll], [true, false], "固定高度 + 自带虚拟列表");
    assert.deepEqual(
      rows().map((node) => node.props.accessibilityLabel),
      ["全部供应商", "Cobalt Toys S03 $300", "Zinnia Trading S99 本期无销售", "Aster Gifts S01 $200", "HB196 $100"],
      "每行是名称、代码、本期金额；没有名称时代码只出现一次；已选但无销售的也能看到",
    );
    assert.deepEqual(checked(), ["Cobalt Toys S03 $300", "Zinnia Trading S99 本期无销售"], "打开时带上已选值");
    assert.ok(texts().includes("已选 2 家供应商"));

    // 点选只改草稿；取消不回传，确认一次性回传。
    await press(row("Zinnia Trading"));
    await press(row("Aster Gifts"));
    assert.deepEqual(sheetEvents, [], "点选不立即生效");
    await press(button("确认"));
    assert.deepEqual(sheetEvents.splice(0), [["S03", "S01"]], "确认后回传增减后的整组选择");
    await openSheet();
    await press(row("Aster Gifts"));
    await press(button("取消"));
    assert.deepEqual(sheetEvents.splice(0), ["dismiss"], "取消不改变原选择");

    // 搜索：名称或代码；搜索结果里勾选会和搜索前的选择合并。
    await openSheet();
    await search("aster");
    assert.deepEqual(rows().map((node) => node.props.accessibilityLabel), ["Aster Gifts S01 $200"], "搜索时只列匹配项");
    await press(row("Aster Gifts"));
    await search("hb1");
    assert.deepEqual(rows().map((node) => node.props.accessibilityLabel), ["HB196 $100"], "按代码也能搜到");
    await search("nothing");
    assert.equal(rows().length, 0);
    assert.ok(texts().includes("没有匹配的供应商"));
    await search("");
    assert.equal(checked().length, 3, "清空搜索后之前勾选的都还在");

    // 「全部供应商」清空选择。
    await press(row("全部供应商"));
    assert.deepEqual(checked(), ["全部供应商"]);
    await press(button("确认"));
    assert.deepEqual(sheetEvents.splice(0), [[]], "空数组代表全部供应商");

    // 加载中 / 失败 / 范围内没有供应商。
    await openSheet({ state: "loading", options: [] });
    assert.ok(all("Spinner").length === 1 && texts().includes("加载中..."));
    await openSheet({ state: "error", options: [] });
    assert.ok(texts().includes("加载失败，请稍后重试"));
    await press(button("重试"));
    assert.deepEqual(sheetEvents.splice(0), ["retry"]);
    await openSheet({ options: [], selectedCodes: [] });
    assert.ok(texts().includes("当前日期和分店范围内没有供应商销售"));
    assert.equal(rows().length, 0, "没有可选项时不显示「全部供应商」行");
  } finally {
    await act(() => root.render(React.createElement(React.Fragment)));
  }
}

run().then(
  () => console.log("supplier-filter-render.test.ts: ok"),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
