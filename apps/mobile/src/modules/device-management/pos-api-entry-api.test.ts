import assert from "node:assert/strict";
import { normalizePosApiEntryStores } from "./api";
import {
  buildMainApiEntryUsageParams,
  buildPosApiEntryUpdateBody,
  buildPosApiEntryUsageParams,
  normalizeMainApiClientKind,
  normalizeMainApiEntryUsage,
  normalizePosApiEntryUpdateResult,
  normalizePosApiEntryUsage,
  normalizePosApiEntryUsageEntry,
} from "./pos-api-entry-api";
import { buildPreferredModeMap, getPreferredMode } from "./runtime-presentation";

// ───────── 分店列表：与后端 PosApiEntryStoreDto 的字段一一对应 ─────────

const stores = normalizePosApiEntryStores({
  success: true,
  data: [
    {
      storeGuid: "guid-1012",
      storeCode: "1012",
      storeName: "Glendale",
      mode: null,
      effectiveMode: "edge",
      updatedAt: null,
      updatedBy: null,
      devices: { total: 4, online: 3, byEntry: { edge: 2, aws: 1, direct: 0, unknown: 0 }, fallbackCount: 1, unsupportedCount: 1 },
    },
    {
      StoreGuid: "guid-1028",
      StoreCode: "1028",
      StoreName: "Kotara",
      Mode: " AWS ",
      EffectiveMode: "aws",
      UpdatedAt: "2026-12-05T01:50:00",
      UpdatedBy: "sean",
      Devices: { Total: "2", Online: 2, ByEntry: { Aws: 2 }, FallbackCount: -3 },
    },
    // 旧后端只给对照字段：仍可用于设备卡片，但没有 storeGuid（「收银入口」视图会排除它）
    { storeCode: "1042", effectiveMode: "direct" },
    { storeGuid: "guid-x", storeCode: "", effectiveMode: "aws" },
    { storeGuid: "guid-y", storeCode: "1099", effectiveMode: "cdn" },
  ],
});
assert.equal(stores.length, 3, "缺分店代码或生效首选非法的行丢掉");
assert.deepEqual(
  stores[0],
  {
    storeCode: "1012",
    effectiveMode: "edge",
    storeGuid: "guid-1012",
    storeName: "Glendale",
    mode: null,
    updatedAt: null,
    updatedBy: null,
    devices: { total: 4, online: 3, byEntry: { edge: 2, aws: 1, direct: 0, unknown: 0 }, fallbackCount: 1, unsupportedCount: 1 },
  },
  "完整读出首选、最近修改与设备统计；mode 为 null 表示从未设置",
);
assert.equal(stores[1].storeGuid, "guid-1028", "兼容 Pascal 字段名");
assert.equal(stores[1].mode, "aws", "首选入口归一化（去空白、转小写）");
assert.equal(stores[1].updatedAt, "2026-12-05T01:50:00", "保留最近修改时间原文，由展示层按 UTC 解析");
assert.equal(stores[1].updatedBy, "sean", "保留修改人");
assert.deepEqual(
  stores[1].devices,
  { total: 2, online: 2, byEntry: { edge: 0, aws: 2, direct: 0, unknown: 0 }, fallbackCount: 0, unsupportedCount: 0 },
  "台数：字符串数字可读，缺失 / 负数按 0",
);
assert.equal(stores[2].storeGuid, "", "没有 storeGuid 时保留为空串");
assert.deepEqual(stores[2].devices.byEntry, { edge: 0, aws: 0, direct: 0, unknown: 0 }, "没有设备统计时全部为 0");
// 设备卡片的对照表仍然只依赖 storeCode / effectiveMode
const lookup = buildPreferredModeMap(stores);
assert.equal(getPreferredMode(lookup, "1028"), "aws", "完整行可以直接用来建首选对照表");
assert.equal(getPreferredMode(lookup, "1042"), "direct", "没有 storeGuid 的行也参与对照");

// ───────── 修改首选：请求体与后端 PosApiEntryUpdateRequestDto 一致 ─────────

const guids = ["guid-1012", "guid-1028"];
const body = buildPosApiEntryUpdateBody(guids, "aws");
assert.deepEqual(body, { storeGuids: ["guid-1012", "guid-1028"], mode: "aws" }, "请求体只有 storeGuids 与 mode 两个字段");
assert.notEqual(body.storeGuids, guids, "请求体拷贝一份分店列表，不受界面勾选状态后续变化影响");
assert.deepEqual(normalizePosApiEntryUpdateResult({ success: true, data: { updated: 2, skipped: 1 } }), { updated: 2, skipped: 1 }, "读出更新 / 跳过家数");
assert.deepEqual(normalizePosApiEntryUpdateResult({ updated: 3 }), { updated: 3, skipped: 0 }, "兼容未包一层的响应，缺失按 0");
assert.deepEqual(normalizePosApiEntryUpdateResult(null), { updated: 0, skipped: 0 }, "空响应不报错");

// ───────── 线路用量 ─────────

assert.equal(normalizePosApiEntryUsageEntry("AWS"), "aws", "线路代号归一化");
assert.equal(normalizePosApiEntryUsageEntry("cdn"), "unknown", "未知线路并入 unknown");
assert.equal(normalizePosApiEntryUsageEntry(null), "unknown", "空值并入 unknown");

assert.deepEqual(
  buildPosApiEntryUsageParams({ startDate: "2026-11-06", endDate: "2026-12-05", granularity: "day" }),
  { startDate: "2026-11-06", endDate: "2026-12-05", granularity: "day" },
  "没选分店时不带 storeCode",
);
assert.deepEqual(
  buildPosApiEntryUsageParams({ startDate: "2026-11-06", endDate: "2026-12-05", granularity: "week", storeCode: "1012" }),
  { startDate: "2026-11-06", endDate: "2026-12-05", granularity: "week", storeCode: "1012" },
  "选了分店带上 storeCode",
);
assert.deepEqual(
  buildMainApiEntryUsageParams({ startDate: "2026-11-06", endDate: "2026-12-05", granularity: "month" }),
  { startDate: "2026-11-06", endDate: "2026-12-05", granularity: "month" },
  "没选客户端类别时不带 clientKind",
);
assert.equal(
  buildMainApiEntryUsageParams({ startDate: "2026-11-06", endDate: "2026-12-05", granularity: "day", clientKind: "app" }).clientKind,
  "app",
  "选了客户端类别带上 clientKind",
);

const query = { startDate: "2026-12-01", endDate: "2026-12-05", granularity: "day" as const };
const usage = normalizePosApiEntryUsage(
  {
    success: true,
    data: {
      startDate: "2026-12-01",
      endDate: "2026-12-05",
      granularity: "week",
      timeZone: "Australia/Sydney",
      storeCode: "",
      total: { requests: 100, status4xx: 4, status5xx: 1 },
      entries: [
        { entry: "edge", requests: 60, status4xx: 3, status5xx: 1, share: 0.6 },
        { entry: "aws", requests: 30, status4xx: 1, status5xx: 0, share: 0.3 },
        { entry: "cdn", requests: 6, status4xx: 0, status5xx: 0, share: 0.06 },
        { entry: "unknown", requests: 4, status4xx: 0, status5xx: 0, share: 0.04 },
      ],
      buckets: [
        { bucketStart: "2026-11-30", bucketEnd: "2026-12-06", partial: true, total: { requests: 100, status4xx: 4, status5xx: 1 }, entries: [{ entry: "edge", requests: 100 }] },
        { bucketEnd: "2026-12-13" },
        null,
      ],
      stores: [
        { storeCode: "1012", storeName: "Glendale", total: { requests: 90 }, entries: [{ entry: "aws", requests: 90 }] },
        { storeCode: "", storeName: "", total: { requests: 10 }, entries: [] },
      ],
    },
  },
  query,
);
assert.equal(usage.granularity, "week", "粒度以后端回显为准");
assert.deepEqual(usage.total, { requests: 100, status4xx: 4, status5xx: 1 }, "合计");
assert.deepEqual(usage.entries.map((item) => item.entry), ["edge", "aws", "direct", "unknown"], "线路固定四项、固定顺序");
assert.equal(usage.entries[3].requests, 10, "未知线路并入 unknown，请求数不丢");
assert.equal(usage.entries[2].requests, 0, "没有数据的线路补 0");
assert.equal(usage.entries[0].share, 0.6, "占比按规整后的数据重新计算");
assert.equal(usage.entries[3].share, 0.1, "并入后的 unknown 占比");
assert.equal(usage.buckets.length, 1, "没有起始日的桶丢掉");
assert.equal(usage.buckets[0].partial, true, "保留「不完整」标记");
assert.equal(usage.buckets[0].entries.length, 4, "桶内同样规整成四项");
assert.equal(usage.stores.length, 2, "分店明细保留未归属分店（空代码）");
assert.equal(usage.stores[1].storeCode, "", "未归属分店的代码是空串");

const usageFallback = normalizePosApiEntryUsage({}, query);
assert.equal(usageFallback.startDate, "2026-12-01", "旧后端不回显日期时用请求值");
assert.equal(usageFallback.granularity, "day", "旧后端不回显粒度时用请求值");
assert.equal(usageFallback.timeZone, "Australia/Sydney", "时区默认悉尼");
assert.equal(usageFallback.total.requests, 0, "空响应合计为 0");
assert.equal(usageFallback.entries.length, 4, "空响应仍给出四条线路");

assert.equal(normalizeMainApiClientKind(" APP "), "app", "客户端类别归一化");
assert.equal(normalizeMainApiClientKind("bot"), "other", "未知类别并入 other");
const main = normalizeMainApiEntryUsage(
  {
    data: {
      clientKind: "",
      total: { requests: 50 },
      entries: [{ entry: "direct", requests: 50 }],
      buckets: [{ bucketStart: "2026-12-01", bucketEnd: "2026-12-01", total: { requests: 50 }, entries: [] }],
      clientKinds: [
        { clientKind: "web", total: { requests: 30, status4xx: 2, status5xx: 0 }, share: 0.9, entries: [{ entry: "direct", requests: 30 }] },
        { clientKind: "bot", total: { requests: 15 }, entries: [{ entry: "edge", requests: 15 }] },
        { clientKind: "other", total: { requests: 5 }, entries: [{ entry: "edge", requests: 5 }] },
      ],
    },
  },
  query,
);
assert.deepEqual(main.clientKinds.map((item) => item.clientKind), ["web", "app", "other"], "客户端类别固定三项、固定顺序");
assert.equal(main.clientKinds[2].total.requests, 20, "未知类别并入 other");
assert.equal(main.clientKinds[2].entries[0].requests, 20, "并入后各线路请求数相加");
assert.equal(main.clientKinds[0].share, 0.6, "类别占比按规整后的总请求数重新计算");
assert.equal(main.clientKinds[1].total.requests, 0, "没有数据的类别补 0");
assert.equal(main.buckets.length, 1, "主 API 的时间桶与收银端同构");

console.log("pos-api-entry-api ok");
