import assert from "node:assert/strict";
import {
  POS_API_ENTRY_MAX_STORES_PER_UPDATE,
  POS_API_ENTRY_MODES,
  checkUpdateTargets,
  filterStores,
  getEntrySegments,
  getEntryUpdatedLabel,
  getFallbackOrder,
  getStoreAttention,
  parseEntryTimestamp,
  previewStoreNames,
  pruneStoreSelection,
  summarizeStores,
  summarizeTargets,
  toggleStoreSelection,
  type PosApiEntryStoreItem,
} from "./pos-api-entry-logic";

function store(
  overrides: Partial<Omit<PosApiEntryStoreItem, "devices">> & { devices?: Partial<PosApiEntryStoreItem["devices"]> },
): PosApiEntryStoreItem {
  const { devices, ...rest } = overrides;
  return {
    storeGuid: "g-1",
    storeCode: "1042",
    storeName: "测试店",
    mode: null,
    effectiveMode: "edge",
    updatedAt: null,
    updatedBy: null,
    ...rest,
    devices: {
      total: 0,
      online: 0,
      byEntry: { edge: 0, aws: 0, direct: 0, unknown: 0 },
      fallbackCount: 0,
      unsupportedCount: 0,
      ...devices,
    },
  };
}

const NOW = Date.parse("2026-10-24T01:00:00Z");

// 固定顺序与备用顺序（三端一致）
assert.deepEqual([...POS_API_ENTRY_MODES], ["edge", "aws", "direct"], "展示顺序固定");
assert.deepEqual(getFallbackOrder("edge"), ["aws", "direct"], "首选 EdgeOne 的备用顺序");
assert.deepEqual(getFallbackOrder("aws"), ["edge", "direct"], "首选 AWS 的备用顺序");
assert.deepEqual(getFallbackOrder("direct"), ["aws", "edge"], "首选直连的备用顺序");

// 统计汇总
const stores = [
  store({
    storeGuid: "a", mode: "aws", effectiveMode: "aws",
    devices: { total: 4, online: 4, byEntry: { edge: 0, aws: 3, direct: 0, unknown: 0 }, unsupportedCount: 1 },
  }),
  store({
    storeGuid: "b", effectiveMode: "edge",
    devices: { total: 4, online: 3, byEntry: { edge: 2, aws: 2, direct: 0, unknown: 0 }, fallbackCount: 2 },
  }),
  store({
    storeGuid: "c", mode: "direct", effectiveMode: "direct",
    devices: { total: 3, online: 3, byEntry: { edge: 0, aws: 0, direct: 3, unknown: 0 } },
  }),
];
const summary = summarizeStores(stores);
assert.equal(summary.storeCount, 3, "分店数");
assert.deepEqual(summary.preferred, { edge: 1, aws: 1, direct: 1 }, "首选分布（未设置按 EdgeOne 计入）");
assert.deepEqual(summary.actual, { edge: 2, aws: 5, direct: 3 }, "实际台数");
assert.deepEqual(summary.fallbackOn, { edge: 0, aws: 2, direct: 0 }, "各线路上回退过来的台数");
assert.equal(summary.unsupportedTotal, 1, "版本过低合计");
assert.equal(summarizeStores([]).storeCount, 0, "空列表不报错");

// 分店筛选
assert.equal(filterStores(stores, { keyword: "", onlyFallback: false }).length, 3, "无筛选");
assert.equal(filterStores(stores, { keyword: "", mode: "aws", onlyFallback: false }).length, 1, "按首选筛选");
assert.equal(filterStores(stores, { keyword: "", mode: "edge", onlyFallback: false })[0]?.storeGuid, "b", "未设置的分店按 edge 筛选");
assert.equal(filterStores(stores, { keyword: "", onlyFallback: true }).length, 1, "只看有回退的分店");
assert.equal(filterStores(stores, { keyword: " 测试 ", onlyFallback: false }).length, 3, "关键字匹配名称并忽略首尾空白");
assert.equal(filterStores(stores, { keyword: "104", onlyFallback: false }).length, 3, "关键字匹配分店编号");
assert.equal(filterStores(stores, { keyword: "9999", onlyFallback: false }).length, 0, "关键字不匹配");
assert.equal(filterStores(stores, { keyword: "测试", mode: "aws", onlyFallback: true }).length, 0, "多个条件同时生效");

// 实际线路分布条分段
assert.deepEqual(
  getEntrySegments(stores[1]),
  [{ kind: "preferred", entry: "edge", count: 2 }, { kind: "fallback", entry: "aws", count: 2 }],
  "回退分段",
);
assert.deepEqual(
  getEntrySegments(stores[0]),
  [{ kind: "preferred", entry: "aws", count: 3 }, { kind: "unsupported", count: 1 }],
  "版本过低分段",
);
assert.deepEqual(getEntrySegments(store({})), [], "没有设备时无分段");
assert.deepEqual(
  getEntrySegments(store({ devices: { total: 1, byEntry: { edge: 0, aws: 0, direct: 0, unknown: 1 } } })),
  [{ kind: "unknown", count: 1 }],
  "未上报分段",
);
assert.deepEqual(
  getEntrySegments(store({ mode: "direct", effectiveMode: "direct", devices: { byEntry: { edge: 1, aws: 1, direct: 1, unknown: 0 } } })).map((segment) => segment.entry),
  ["direct", "aws", "edge"],
  "回退分段按备用顺序排在首选之后",
);

// 需要关注
assert.deepEqual(getStoreAttention(store({}), NOW), [], "无事项");
assert.deepEqual(getStoreAttention(stores[1], NOW), [{ kind: "fallback", count: 2 }, { kind: "offline", count: 1 }], "回退 + 离线");
assert.deepEqual(getStoreAttention(stores[0], NOW), [{ kind: "unsupported", count: 1 }], "版本过低");
assert.deepEqual(getStoreAttention(store({ updatedAt: "2026-10-24T00:59:00" }), NOW), [{ kind: "pending" }], "1 分钟前修改（无时区后缀按 UTC）→ 等待生效");
assert.deepEqual(getStoreAttention(store({ updatedAt: "2026-10-24T00:50:00Z" }), NOW), [], "10 分钟前修改不再等待生效");
assert.deepEqual(getStoreAttention(store({ updatedAt: "2026-10-24T01:30:00Z" }), NOW), [], "时钟偏差导致的未来时间不显示等待生效");

assert.equal(parseEntryTimestamp("2026-10-24T01:00:00"), NOW, "无时区后缀按 UTC");
assert.equal(parseEntryTimestamp("2026-10-24T11:00:00+10:00"), NOW, "带偏移的时间按偏移解析");
assert.equal(parseEntryTimestamp("not-a-date"), null, "无效时间");
assert.equal(parseEntryTimestamp(null), null, "空时间");

// 确认弹层合计
const targets = summarizeTargets([stores[0], stores[1]]);
assert.deepEqual(targets, { total: 8, unsupported: 1, supported: 7 }, "弹层设备合计 / 版本过低 / 支持");
assert.deepEqual(
  previewStoreNames([store({ storeName: "A" }), store({ storeName: "B" }), store({ storeName: "", storeCode: "C3" }), store({ storeName: "D" })]),
  { names: ["A", "B", "C3"], rest: 1 },
  "最多列 3 家，其余折叠；无名称用编号",
);

// 最近修改时间：按本机时区显示，同一天只写时间。用本地时间构造，测试不依赖运行机器的时区。
const pad = (n: number) => String(n).padStart(2, "0");
const localNow = new Date(2026, 9, 24, 15, 30, 0);
const sameDay = new Date(2026, 9, 24, 9, 5, 0);
const otherDay = new Date(2026, 9, 23, 16, 5, 0);
assert.deepEqual(getEntryUpdatedLabel(sameDay.toISOString(), localNow.getTime()), { kind: "today", time: "09:05" }, "今天修改的只显示时间");
assert.deepEqual(
  getEntryUpdatedLabel(otherDay.toISOString(), localNow.getTime()),
  { kind: "date", text: `${pad(otherDay.getMonth() + 1)}-${pad(otherDay.getDate())} 16:05` },
  "不是今天的显示月-日 时:分",
);
assert.equal(getEntryUpdatedLabel(null, localNow.getTime()), null, "从未修改过没有标签");
assert.equal(getEntryUpdatedLabel("bad", localNow.getTime()), null, "无效时间没有标签");

// 勾选
assert.deepEqual(toggleStoreSelection([], "a"), ["a"], "勾选");
assert.deepEqual(toggleStoreSelection(["a", "b"], "a"), ["b"], "再点一次取消");
const selected = ["a", "c"];
assert.equal(pruneStoreSelection(selected, stores), selected, "勾选都还在：返回原数组，不触发多余渲染");
assert.deepEqual(pruneStoreSelection(["a", "gone"], stores), ["a"], "刷新后不存在的分店从勾选里剔除");
const none: string[] = [];
assert.equal(pruneStoreSelection(none, stores), none, "没有勾选时原样返回");

// 提交前校验：上限与后端 PosApiEntryService.MaxStoresPerRequest、Web 面板一致
assert.equal(POS_API_ENTRY_MAX_STORES_PER_UPDATE, 200, "单次上限与后端 / Web 面板同为 200");
assert.equal(checkUpdateTargets([]), "empty", "没选分店不提交");
assert.equal(checkUpdateTargets(["a"]), null, "一家可以提交");
const atLimit = Array.from({ length: POS_API_ENTRY_MAX_STORES_PER_UPDATE }, (_value, index) => `g-${index}`);
assert.equal(checkUpdateTargets(atLimit), null, "正好到上限允许");
assert.equal(checkUpdateTargets([...atLimit, "extra"]), "tooMany", "超过上限要求分批");

console.log("pos-api-entry-logic ok");
