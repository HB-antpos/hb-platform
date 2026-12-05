import assert from "node:assert/strict";
import {
  buildPreferredModeMap,
  compareDottedVersion,
  getAvailableStatusActions,
  getDeviceRouteState,
  getPreferredMode,
  getUptimeParts,
  isAndroidTabletSystem,
  isDeviceRuntimeOnline,
  isEnabledLegacyIosPos,
  isEntrySettingUnsupported,
  isHandheldLikeSystem,
  isInPosQuietHours,
  isRustDeskVersionOutdated,
  normalizePosApiEntryMode,
  shouldWarnLongUptime,
  supportsTransactionGate,
  withCurrentOption,
} from "./runtime-presentation";

// ---------- 设备系统 / 交易开关 ----------
assert.equal(isAndroidTabletSystem("AndroidTablet"), true);
assert.equal(isAndroidTabletSystem(" androidtablet "), true);
assert.equal(isAndroidTabletSystem("Android"), false);
assert.equal(isHandheldLikeSystem("AndroidTablet"), true);
assert.equal(isHandheldLikeSystem("iPadOS"), true);
assert.equal(isHandheldLikeSystem("Windows"), false);
assert.equal(isHandheldLikeSystem(undefined), false);

// 安卓平板 POS 必须支持交易开关；判断不分大小写；非 POS 类型一律不支持。
assert.equal(supportsTransactionGate("AndroidTablet", "POS"), true);
assert.equal(supportsTransactionGate("ipados", "pos"), true);
assert.equal(supportsTransactionGate("iOS", "POS"), true);
assert.equal(supportsTransactionGate("Android", "POS"), true);
assert.equal(supportsTransactionGate("Windows", "POS"), false);
assert.equal(supportsTransactionGate("Android", "PDA"), false);
assert.equal(supportsTransactionGate(null, null), false);

assert.equal(isEnabledLegacyIosPos(1, "ios", "pos"), true);
assert.equal(isEnabledLegacyIosPos(1, "iOS", "POS"), true);
assert.equal(isEnabledLegacyIosPos(-1, "iOS", "POS"), false);
assert.equal(isEnabledLegacyIosPos(1, "iPadOS", "POS"), false);

// 历史类型并入候选；已有的（不分大小写）不重复加。
assert.deepEqual(withCurrentOption(["Mobile", "PDA", "POS", "Admin"], "StorePDA"), ["Mobile", "PDA", "POS", "Admin", "StorePDA"]);
assert.deepEqual(withCurrentOption(["Mobile", "PDA"], "pda"), ["Mobile", "PDA"]);
assert.deepEqual(withCurrentOption(["Mobile"], "  "), ["Mobile"]);

// ---------- 在线判定 ----------
// 2026-12-05T01:00:00Z = 悉尼 12:00（夏令时 UTC+11），白天；2026-12-05T13:00:00Z = 悉尼 00:00，夜间。
const dayHeartbeat = Date.parse("2026-12-05T01:00:00Z");
const nightHeartbeat = Date.parse("2026-12-05T13:00:00Z");
assert.equal(isInPosQuietHours(dayHeartbeat), false);
assert.equal(isInPosQuietHours(nightHeartbeat), true);
// 窗口边界：悉尼 21:00 起算夜间，07:00 起不算。
assert.equal(isInPosQuietHours(Date.parse("2026-12-05T10:00:00Z")), true); // 21:00
assert.equal(isInPosQuietHours(Date.parse("2026-12-05T09:59:00Z")), false); // 20:59
assert.equal(isInPosQuietHours(Date.parse("2026-12-05T19:59:00Z")), true); // 06:59
assert.equal(isInPosQuietHours(Date.parse("2026-12-05T20:00:00Z")), false); // 07:00

const online = (isOnline: boolean, lastHeartbeatAt: string | null, now: number) =>
  isDeviceRuntimeOnline({ isOnline, lastHeartbeatAt }, now);
// 白天：45 秒内在线，超过即离线（库里的 isOnline 仍是 true 也不算）。
assert.equal(online(true, "2026-12-05T01:00:00Z", dayHeartbeat + 45_000), true);
assert.equal(online(true, "2026-12-05T01:00:00Z", dayHeartbeat + 45_001), false);
// 夜间：放宽到 12 分钟。
assert.equal(online(true, "2026-12-05T13:00:00Z", nightHeartbeat + 12 * 60_000), true);
assert.equal(online(true, "2026-12-05T13:00:00Z", nightHeartbeat + 12 * 60_000 + 1), false);
// 库里标离线、没有心跳、心跳无法解析：一律离线。
assert.equal(online(false, "2026-12-05T01:00:00Z", dayHeartbeat), false);
assert.equal(online(true, null, dayHeartbeat), false);
assert.equal(online(true, "not-a-date", dayHeartbeat), false);
// 不带时区后缀的时间按 UTC 解析，不能被当成本地时间。
assert.equal(online(true, "2026-12-05T01:00:00", dayHeartbeat + 10_000), true);

// ---------- 开机时长 ----------
assert.deepEqual(getUptimeParts(0), { unit: "minutes", count: 0 });
assert.deepEqual(getUptimeParts(59 * 60), { unit: "minutes", count: 59 });
assert.deepEqual(getUptimeParts(3600), { unit: "hours", count: 1 });
assert.deepEqual(getUptimeParts(8 * 86400 + 5), { unit: "days", count: 8 });
assert.equal(getUptimeParts(null), null);
assert.equal(getUptimeParts(-1), null);
assert.equal(getUptimeParts(Number.NaN), null);
assert.equal(shouldWarnLongUptime(1, 7 * 86400), true);
assert.equal(shouldWarnLongUptime(1, 7 * 86400 - 1), false);
// 停用 / 改绑后的旧注册留的是最后一次上报值，不提示。
assert.equal(shouldWarnLongUptime(0, 30 * 86400), false);
assert.equal(shouldWarnLongUptime(1, null), false);

// ---------- 远程版本 ----------
assert.equal(compareDottedVersion("1.4.10", "1.4.9")! > 0, true);
assert.equal(compareDottedVersion("1.4", "1.4.0"), 0);
assert.equal(compareDottedVersion("v1.3.9", "1.4.0")! < 0, true);
assert.equal(compareDottedVersion("abc", "1.4.0"), null);
assert.equal(compareDottedVersion(null, "1.4.0"), null);
assert.equal(isRustDeskVersionOutdated("1.3.9", "1.4.0"), true);
assert.equal(isRustDeskVersionOutdated("1.4.0", "1.4.0"), false);
assert.equal(isRustDeskVersionOutdated("1.4.1", "1.4.0"), false);
// 没有下发版本或版本号无法比较时不标。
assert.equal(isRustDeskVersionOutdated("1.3.9", null), false);
assert.equal(isRustDeskVersionOutdated(null, "1.4.0"), false);

// ---------- 线路 ----------
assert.equal(normalizePosApiEntryMode(" AWS "), "aws");
assert.equal(normalizePosApiEntryMode("edge"), "edge");
assert.equal(normalizePosApiEntryMode("cdn"), null);
assert.equal(normalizePosApiEntryMode(null), null);

assert.equal(isEntrySettingUnsupported({ deviceSystem: "Windows", appVersion: "1.0.88" }), true);
assert.equal(isEntrySettingUnsupported({ deviceSystem: "windows", appVersion: "1.0.89" }), false);
assert.equal(isEntrySettingUnsupported({ deviceSystem: "Windows", appVersion: null }), true);
assert.equal(isEntrySettingUnsupported({ deviceSystem: "iPadOS", appVersion: null }), false);

const now = Date.parse("2026-12-05T02:00:00Z");
const freshAt = "2026-12-05T01:50:00Z"; // 10 分钟前
const staleAt = "2026-12-05T01:44:59Z"; // 超过 15 分钟
const wpf = { deviceSystem: "Windows", appVersion: "1.0.117" };
assert.deepEqual(getDeviceRouteState({ ...wpf, lastApiEntry: "aws", lastApiEntryAt: freshAt }, "aws", true, now), { kind: "normal", actual: "aws" });
// 在线且实际入口 ≠ 分店首选 → 回退中。
assert.deepEqual(getDeviceRouteState({ ...wpf, lastApiEntry: "edge", lastApiEntryAt: freshAt }, "aws", true, now), { kind: "fallback", actual: "edge", preferred: "aws" });
// 离线设备的最后入口不能说「正在回退」。
assert.deepEqual(getDeviceRouteState({ ...wpf, lastApiEntry: "edge", lastApiEntryAt: freshAt }, "aws", false, now), { kind: "normal", actual: "edge" });
// 查不到分店首选时只显示实际入口。
assert.deepEqual(getDeviceRouteState({ ...wpf, lastApiEntry: "edge", lastApiEntryAt: freshAt }, undefined, true, now), { kind: "normal", actual: "edge" });
// 入口记录过期 / 没有记录 → 未知。
assert.deepEqual(getDeviceRouteState({ ...wpf, lastApiEntry: "aws", lastApiEntryAt: staleAt }, "aws", true, now), { kind: "unknown" });
assert.deepEqual(getDeviceRouteState({ ...wpf, lastApiEntry: null, lastApiEntryAt: null }, "aws", true, now), { kind: "unknown" });
// 版本过低优先于回退判断；没有新鲜记录时按旧默认 EdgeOne。
assert.deepEqual(getDeviceRouteState({ deviceSystem: "Windows", appVersion: "1.0.80", lastApiEntry: "edge", lastApiEntryAt: freshAt }, "aws", true, now), { kind: "unsupported", actual: "edge" });
assert.deepEqual(getDeviceRouteState({ deviceSystem: "Windows", appVersion: "1.0.80", lastApiEntry: "aws", lastApiEntryAt: staleAt }, "aws", true, now), { kind: "unsupported", actual: "edge" });
// 不带时区后缀的写入时间按 UTC 处理。
assert.deepEqual(getDeviceRouteState({ ...wpf, lastApiEntry: "direct", lastApiEntryAt: "2026-12-05T01:50:00" }, "direct", true, now), { kind: "normal", actual: "direct" });

const preferred = buildPreferredModeMap([
  { storeCode: " 1012 ", effectiveMode: "aws" },
  { storeCode: "Bri", effectiveMode: "direct" },
  { storeCode: "", effectiveMode: "edge" },
]);
assert.equal(getPreferredMode(preferred, "1012"), "aws");
assert.equal(getPreferredMode(preferred, "BRI "), "direct");
assert.equal(getPreferredMode(preferred, "9999"), undefined);
assert.equal(getPreferredMode(preferred, null), undefined);
assert.equal(preferred.size, 2);

// ---------- 状态操作 ----------
assert.deepEqual(getAvailableStatusActions(1), ["disable", "lock"]);
assert.deepEqual(getAvailableStatusActions(0), ["activate", "lock"]);
assert.deepEqual(getAvailableStatusActions(2), ["activate", "disable"]);
// 待确认 / 未注册 / 未知状态：三种都可以。
assert.deepEqual(getAvailableStatusActions(-1), ["activate", "disable", "lock"]);
assert.deepEqual(getAvailableStatusActions(3), ["activate", "disable", "lock"]);

console.log("runtime-presentation.test.ts: ok");
