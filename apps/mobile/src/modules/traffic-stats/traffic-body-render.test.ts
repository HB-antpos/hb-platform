// 日视图对照日文案的真实渲染测试：挂载真实 TrafficBody（react-native / paper / 图表换成宿主桩），
// 用真实中英文语言包，钉住「涨跌说明、图例、明细表列名、曲线提示、空数据提示说的是同一个对照日」。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import type { AppLanguage } from "@/shared/i18n/types";
import { counts, dayOverview, weekOverview, withDailySales, withDaySales } from "./fixtures";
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
    const chart = () => container.queryAll((node) => node.type === "LineChart")[0];
    return { texts, tooltip: (chart().props.tooltipFor(0) as { lines: string[] }).lines, chart };
  };
  /** 点曲线上方的数据切换（人次 / 营业额 / 客单数）。 */
  const pressMetric = async (label: string) => {
    const chip = container.queryAll((node) => node.type === "Pressable" && node.props.accessibilityRole === "radio" && textOf(node) === label)[0];
    assert.ok(chip, `找不到切换「${label}」`);
    await act(async () => chip.props.onPress());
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

  // ── 有营业额权限：汇总卡、曲线切换、提示框、明细表、数据口径 ──
  {
    const overview = withDaySales(today);
    const zh = await render(overview, "zh");
    // 汇总卡：今天至今合计；涨跌只比 0–13 点；旁边是上周六全天
    assert.ok(zh.texts.includes("$8,760"));
    assert.ok(zh.texts.includes("-22%"));
    assert.equal(zh.texts.filter((text) => text === "较上周六同时段").length, 2, "营业额、客单数两栏都写对照日");
    assert.ok(zh.texts.includes("上周六全天 $19,500"));
    assert.ok(zh.texts.includes("上周六全天 818"));
    assert.ok(zh.texts.includes("每 100 人次成交 204 单（上周六同时段 205 单）"));
    assert.ok(zh.texts.includes("客单价 $18.36（上周六同时段 $24.04）"));
    // 明细表：三项并排，右上角说明上下两行
    assert.ok(zh.texts.includes("上行今天 · 下行上周六"));
    assert.ok(zh.texts.includes("分时走势"));
    assert.ok(zh.texts.includes("营业额、客单数来自收银统计，每半小时更新一次，最近 14:02。"));

    // 提示框：同一小时三项一起列；进行中的小时营业额还没统计显示「—」
    const grid = (index: number) => (zh.chart().props.tooltipFor(index) as { grid: string[][] }).grid;
    assert.deepEqual(grid(3), [
      ["11:00–12:00", "今天", "上周六"],
      ["人次", "55", "49"],
      ["营业额", "$1,400", "$3,700"],
      ["客单数", "80", "120"],
      ["独立访客（估算）", "0", ""],
    ]);
    assert.deepEqual(grid(6)[0], ["14:00–15:00（进行中）", "今天", "上周六"]);
    assert.deepEqual(grid(6)[2], ["营业额", "—", "$2,300"]);

    // 切到营业额：曲线换成金额（画到 13 点）、刻度用 $k、说明写统计到几点
    assert.equal(zh.chart().props.formatTick, undefined);
    await pressMetric("营业额");
    const chart = zh.chart();
    assert.deepEqual(chart.props.series[1].values.slice(0, 7), [60, 1300, 2200, 1400, 1400, 2400, null]);
    assert.equal(chart.props.formatTick(2500), "$2.5k");
    assert.deepEqual(chart.props.peak, { index: 5, label: "$2,400" });
    const afterSwitch = container.queryAll((node) => node.type === "Text").map(textOf);
    assert.ok(afterSwitch.includes("按住曲线可查看每小时明细；营业额统计到 14:00"));

    const en = await render(overview, "en");
    assert.ok(en.texts.includes("Txns per 100 visits 204 (last Sat, same hours: 205)"));
    assert.ok(en.texts.includes("Top: Today · Bottom: Last Sat"));
  }

  // 本周：上行本周、下行上周；对照值是上周全周
  {
    const zh = await render(withDailySales(weekOverview()), "zh");
    assert.ok(zh.texts.includes("上行本周 · 下行上周"));
    assert.ok(zh.texts.includes("上周全周 $19,540"));
    assert.ok(zh.texts.includes("较上周同期"));
    assert.ok(zh.texts.includes("每日走势"));
  }

  // 没有营业额权限：页面不出现任何营业额字样，标题与明细表保持原样
  {
    const zh = await render(today, "zh");
    assert.equal(zh.texts.some((text) => /营业额|客单|\$/.test(text)), false);
    assert.ok(zh.texts.includes("分时进店人次"));
    assert.equal(container.queryAll((node) => node.props.accessibilityRole === "radio").length, 0, "没有数据切换");
  }

  console.log("traffic-stats body render tests passed");
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
