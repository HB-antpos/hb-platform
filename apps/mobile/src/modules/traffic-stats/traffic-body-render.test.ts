// 日视图对照日文案的真实渲染测试：挂载真实 TrafficBody（react-native / paper / 图表换成宿主桩），
// 用真实中英文语言包，钉住「涨跌说明、图例、明细表列名、曲线提示、空数据提示说的是同一个对照日」。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import type { AppLanguage } from "@/shared/i18n/types";
import { counts, dayOverview } from "./fixtures";
import type { TrafficOverview } from "./types";

type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };

function textOf(node: Node | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}

function translator(language: AppLanguage) {
  const bundle = JSON.parse(readFileSync(resolve(__dirname, `../../locales/${language}/screens/trafficStats.json`), "utf8")) as unknown;
  return (key: string, options?: Record<string, unknown>): string => {
    const value = key
      .split(".")
      .reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), bundle);
    if (typeof value !== "string") throw new Error(`${language} 语言包缺少键：${key}`);
    return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
      if (options?.[name] === undefined) throw new Error(`${key} 缺少插值 ${name}`);
      return String(options[name]);
    });
  };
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

  const host = (type: string) => {
    const Stub = (props: Record<string, unknown>) => React.createElement(type, props);
    Stub.displayName = type;
    return Stub;
  };
  mockModule("react-native", {
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    View: host("View"),
    Pressable: host("Pressable"),
    Platform: { OS: "ios", select: (options: Record<string, unknown>) => options.ios ?? options.default },
  });
  mockModule("react-native-paper", { Text: host("Text") });
  mockModule("@expo/vector-icons", { MaterialCommunityIcons: host("Icon") });
  mockModule(require.resolve("../face-match/ui"), { Notice: host("Notice"), MONO: {} });
  mockModule(require.resolve("../reports/report-card-parts"), { REPORT_UI: {} });
  mockModule(require.resolve("./TrafficLineChart"), { TRAFFIC_CHART_COLORS: {}, TrafficLineChart: host("LineChart") });
  mockModule(require.resolve("./TrafficBarChart"), { TrafficBarChart: host("BarChart") });

  const { createRoot } = await import("test-renderer");
  const { TrafficBody } = await import("./TrafficBody");
  const root = createRoot();
  const container = root.container as unknown as { queryAll: (predicate: (node: Node) => boolean) => Node[] };

  const render = async (overview: TrafficOverview, language: AppLanguage) => {
    await act(async () =>
      root.render(
        React.createElement(TrafficBody, {
          overview,
          language,
          t: translator(language),
          storeLabel: "Demo",
          selectedIndex: null,
          onSelect: () => {},
          tableExpanded: false,
          onToggleTable: () => {},
        }),
      ),
    );
    const texts = container.queryAll((node) => node.type === "Text").map(textOf);
    const chart = container.queryAll((node) => node.type === "LineChart")[0];
    return { texts, tooltip: (chart.props.tooltipFor(0) as { lines: string[] }).lines };
  };
  /** 图例 + 明细表列名各出现一次。 */
  const assertLabelTwice = (texts: string[], label: string) =>
    assert.equal(texts.filter((text) => text === label).length, 2, `图例与列名都应为「${label}」`);

  // 样例今天是 2026-10-24 周六，14:32；上周同一天是 10-17 周六。
  const today = dayOverview({ prevFrom: "2026-10-17", prevTo: "2026-10-17" });
  {
    const zh = await render(today, "zh");
    assert.ok(zh.texts.includes("较上周六同时段（截至 14:00）"));
    assertLabelTwice(zh.texts, "上周六");
    assert.equal(zh.tooltip[1], "上周六 8 人次");
    assert.equal(zh.texts.some((text) => text.includes("昨")), false, "对照上周时页面不应再出现「昨天 / 昨日」");

    const en = await render(today, "en");
    assert.ok(en.texts.includes("vs last Sat, same hours (to 14:00)"));
    assertLabelTwice(en.texts, "Last Sat");
    assert.equal(en.texts.some((text) => /yesterday/i.test(text)), false);
  }

  // 今天还没有数据：提示里的灰色虚线也要说对是哪一天。
  {
    const empty = { ...today, current: { ...today.current, total: counts(0) } };
    assert.ok((await render(empty, "zh")).texts.some((text) => text.includes("灰色虚线为上周六，作对照")));
    assert.ok((await render(empty, "en")).texts.some((text) => text.includes("The grey dashed line (Last Sat) is for reference")));
  }

  // 翻看历史日：对照日不在「上周」，不能写「上周三」，改说前一周同日并给出日期。
  {
    const past = dayOverview({ from: "2026-10-14", to: "2026-10-14", prevFrom: "2026-10-07", prevTo: "2026-10-07", isCurrent: false });
    const zh = await render(past, "zh");
    assert.ok(zh.texts.includes("较前一周同日（10月7日）"));
    assertLabelTwice(zh.texts, "前一周同日");
    const en = await render(past, "en");
    assert.ok(en.texts.includes("vs same day a week earlier (7 Oct)"));
    assertLabelTwice(en.texts, "Week before");
  }

  // 后端还不认识 compare，返回的是前一天：文案跟着数据退回「昨天 / 前一天」。
  {
    const zh = await render(dayOverview(), "zh");
    assert.ok(zh.texts.includes("较昨日同时段（截至 14:00）"));
    assertLabelTwice(zh.texts, "昨天");
    const past = await render(dayOverview({ from: "2026-10-14", to: "2026-10-14", prevFrom: "2026-10-13", prevTo: "2026-10-13", isCurrent: false }), "zh");
    assert.ok(past.texts.includes("较前一天"));
    assertLabelTwice(past.texts, "前一天");
  }

  console.log("traffic-stats body render tests passed");
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
