import assert from "node:assert/strict";
import { classifyPolicySaveError } from "./policy-api";
import {
  createPolicyDraft,
  discardPolicyDraft,
  getPolicyDraftMerge,
  isPolicyDraftAlreadySaved,
  isPolicyDraftDirty,
  isPolicyDraftStale,
  rebasePolicyDraft,
  receivePolicy,
  updatePolicyDraft,
} from "./policy-draft-state";
import {
  getMissingRecommendedRestrictions,
  getPolicyCashierTarget,
  getPolicyKioskOverrideCounts,
  getPolicyProgress,
  getPolicyRisks,
  getPolicyScopeCoverage,
  getRelockedPolicyDevices,
  isPolicyRiskCountRequired,
  type DeviceAgentPolicyRisk,
  type DeviceAgentPolicyRiskKind,
} from "./policy-impact";
import {
  buildPolicyPayload,
  carryPolicyChanges,
  comparePolicyWithLatest,
  diffPolicyDocuments,
  getPolicyWindowProblem,
  isValidPolicyStartUrl,
  validatePolicyDocument,
} from "./policy-logic";
import {
  DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS,
  DEVICE_AGENT_BATTERY_THRESHOLD_KEYS,
  DEVICE_AGENT_RESTRICTIONS,
  normalizeDeviceAgentPolicy,
  normalizeDeviceAgentPolicyDocument,
  parseDeviceAgentPolicyCategory,
} from "./policy-model";
import type { DeviceAgentPolicy, DeviceAgentPolicyDocument, JsonRecord } from "./policy-types";
import type { DeviceAgentDevice } from "./types";

let passed = 0;
function test(name: string, run: () => void) {
  try {
    run();
    passed += 1;
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
}

// 与线上策略同形的一份正文，另外塞进 App 不认识的字段（顶层一节、节内一项、一条限制、一种系统界面）：保存时都要原样带回去。
const RAW_DOCUMENT: JsonRecord = {
  cashier: {
    enabled: true,
    targetVersionCode: 20,
    pilotVersionCode: null,
    pilotStoreCodes: [],
    blockUninstall: true,
    runtimePermissions: ["android.permission.CAMERA"],
    upgradeWindow: { enabled: false, startMinutes: null, endMinutes: null },
    futureFlag: "keep",
  },
  rustdesk: {
    enabled: true,
    blockUninstall: true,
    reinstallIfForeignInstaller: false,
    pilotStoreCodes: [],
    upgradeWindow: { enabled: true, startMinutes: 300, endMinutes: 480 },
  },
  agent: { enabled: true, allStores: false, storeCodes: ["1042"] },
  systemUpdate: { type: "none", startMinutes: null, endMinutes: null },
  restrictions: ["no_safe_boot", "no_future_thing", "no_factory_reset"],
  screen: { keyguardDisabled: true, stayOnWhilePluggedIn: true },
  kiosk: {
    enabled: true,
    allStores: false,
    storeCodes: ["1042"],
    settingsAccess: "full",
    systemUi: ["systemInfo", "home", "overview", "powerMenu", "futureUi"],
    autoLaunchCashier: true,
    enrollGraceMinutes: 0,
    blockDebugging: false,
    browser: { enabled: true, packageName: "com.android.chrome", startUrl: "", allowedUrls: [] },
    extraPackages: ["com.android.systemui"],
    maintenancePackages: [],
  },
  findDevice: {
    enabled: true,
    allStores: false,
    storeCodes: ["1042"],
    photo: { enabled: false, allStores: false, storeCodes: [], noticeAfterCapture: true },
  },
  battery: { sampleIntervalMinutes: 5, notify: { enabled: true }, thresholds: { overheatC: 50 } },
  lostMode: { enabled: true, note: "以后新增的一节" },
};

const PACKAGES = { availableAgentVersionCode: 5, availableRustdeskVersionCode: 60, availableRustdeskPilotVersionCode: null };

function policy(version: number, patch: (raw: JsonRecord) => JsonRecord = (raw) => raw): DeviceAgentPolicy {
  return normalizeDeviceAgentPolicy({
    policyVersion: version,
    document: patch(structuredClone(RAW_DOCUMENT)),
    updatedAtUtc: "2026-12-06T10:19:00Z",
    updatedBy: "admin",
    problems: [],
    ...PACKAGES,
    availableCashierBuilds: [
      { versionCode: 20, appVersion: "0.2.0", completedAtUtc: "2026-12-02T00:00:00Z" },
      { versionCode: 22, appVersion: "0.2.2", completedAtUtc: "2026-12-05T00:00:00Z" },
    ],
  });
}

const BASE = policy(15);

type Edit = (document: DeviceAgentPolicyDocument) => void;
function edit(document: DeviceAgentPolicyDocument, change: Edit): DeviceAgentPolicyDocument {
  const copy = structuredClone(document);
  change(copy);
  return copy;
}

function device(storeCode: string, patch: Partial<DeviceAgentDevice> = {}, cashierVersion: number | null = 20): DeviceAgentDevice {
  return {
    deviceId: `${storeCode}-${Math.random()}`,
    storeCode,
    revokedAtUtc: null,
    appliedPolicyVersion: 15,
    agentVersionCode: 4,
    kioskOverride: "follow",
    kioskState: "LOCKED",
    lastHeartbeat: {
      apps: [{ packageName: "com.hbweb.posipad", installedVersionCode: cashierVersion, targetVersionCode: 20 }],
    },
    ...patch,
  } as DeviceAgentDevice;
}

const keysOf = (items: { key: string }[]) => items.map((item) => item.key);
const codesOf = (change: Edit, base = BASE.document) =>
  validatePolicyDocument(edit(base, change), base, PACKAGES).map((issue) => `${issue.itemKey}:${issue.code}`);

// ───────────── 规范化 ─────────────

test("版本号或正文读不到时抛错，绝不拿默认策略当底稿", () => {
  assert.throws(() => normalizeDeviceAgentPolicy(null));
  assert.throws(() => normalizeDeviceAgentPolicy({ policyVersion: 15 }));
  assert.throws(() => normalizeDeviceAgentPolicy({ policyVersion: "15", document: {} }));
  assert.throws(() => normalizeDeviceAgentPolicy({ policyVersion: 15, document: [] }));
});

test("空正文按网页端同一套默认值显示", () => {
  const document = normalizeDeviceAgentPolicyDocument({});
  assert.equal(document.kiosk.enabled, false);
  assert.deepEqual(document.kiosk.systemUi, ["systemInfo", "home", "overview", "powerMenu"]);
  assert.equal(document.kiosk.enrollGraceMinutes, 120);
  assert.equal(document.findDevice.photo.enabled, false);
  assert.equal(document.findDevice.photo.noticeAfterCapture, true);
  assert.equal(document.battery.sampleIntervalMinutes, 5);
  assert.equal(document.battery.thresholds.cycleCountAlert, 1000);
  // 默认正文除了「还没做任何事」以外没有自相矛盾的地方。
  assert.deepEqual(validatePolicyDocument(document, document, PACKAGES), []);
});

test("收银版本从新到旧；分类参数只认 7 个", () => {
  assert.deepEqual(BASE.availableCashierBuilds.map((build) => build.versionCode), [22, 20]);
  assert.equal(parseDeviceAgentPolicyCategory("kiosk"), "kiosk");
  assert.equal(parseDeviceAgentPolicyCategory("photo"), null);
  assert.equal(parseDeviceAgentPolicyCategory(undefined), null);
});

test("14 条限制不重复；每个电池阈值恰好在一组里", () => {
  assert.equal(new Set(DEVICE_AGENT_RESTRICTIONS).size, 14);
  assert.deepEqual(
    DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS.flatMap((group) => group.fields).sort(),
    [...DEVICE_AGENT_BATTERY_THRESHOLD_KEYS].sort(),
  );
});

// ───────────── 改动对比与提交正文 ─────────────

test("没改动：没有改动项，提交正文与原始正文逐字相同", () => {
  assert.deepEqual(diffPolicyDocuments(BASE.document, structuredClone(BASE.document)), []);
  assert.deepEqual(buildPolicyPayload(BASE, BASE.document), RAW_DOCUMENT);
});

test("提交正文只覆盖改过的路径，不认识的字段原样保留", () => {
  const next = edit(BASE.document, (d) => {
    d.cashier.targetVersionCode = 22;
    d.cashier.upgradeWindow = { enabled: true, startMinutes: 300, endMinutes: 480 };
    d.kiosk.storeCodes = ["1042", "1012"];
    d.kiosk.systemUi = ["home", "notifications"];
    d.restrictions = d.restrictions.filter((item) => item !== "no_safe_boot").concat("no_airplane_mode");
    d.battery.thresholds.overheatC = 48;
  });
  const expected = structuredClone(RAW_DOCUMENT) as Record<string, any>;
  expected.cashier.targetVersionCode = 22;
  expected.cashier.upgradeWindow = { enabled: true, startMinutes: 300, endMinutes: 480 };
  expected.kiosk.storeCodes = ["1042", "1012"];
  expected.kiosk.systemUi = ["home", "notifications", "futureUi"];
  expected.restrictions = ["no_future_thing", "no_factory_reset", "no_airplane_mode"];
  expected.battery.thresholds.overheatC = 48;
  assert.deepEqual(buildPolicyPayload(BASE, next), expected);
  // 底稿本身不能被改动（冲突时还要拿它来比）。
  assert.deepEqual(BASE.rawDocument, RAW_DOCUMENT);
});

test("丢失提示：只改一项就只提交那一项；查找设备关着也能改", () => {
  const base = policy(15, (raw) => ({
    ...raw,
    findDevice: {
      enabled: false,
      lostNotice: {
        contactPhone: "1300 123 456",
        lost: { titleEn: "Lost tablet", titleZh: "丢失的平板", message: "Call us", futureLine: "keep" },
        notReturned: { titleEn: "Please call us", titleZh: "请联系我们", message: "Bring it back" },
      },
    },
  }));
  const next = edit(base.document, (d) => { d.findDevice.lostNotice.lost.titleZh = "捡到请来电"; });
  assert.deepEqual(keysOf(diffPolicyDocuments(base.document, next)), ["findDevice.lostNotice.lost.titleZh"]);
  const expected = structuredClone(base.rawDocument) as Record<string, any>;
  expected.findDevice.lostNotice.lost.titleZh = "捡到请来电";
  assert.deepEqual(buildPolicyPayload(base, next), expected);
  assert.deepEqual(validatePolicyDocument(next, base.document, PACKAGES), []);
});

test("每个改动项写回再读出来都是同一个值（改动项表的读写成对）", () => {
  const target = normalizeDeviceAgentPolicyDocument({});
  const changes = diffPolicyDocuments(target, BASE.document);
  assert.ok(changes.length > 10);
  const carried = carryPolicyChanges(BASE.document, target, keysOf(changes));
  assert.deepEqual(diffPolicyDocuments(carried, BASE.document), []);
});

test("门店名单不看顺序和大小写；「全部」时不比较藏起来的名单", () => {
  const before = edit(BASE.document, (d) => { d.kiosk.storeCodes = ["ho01", "1042"]; });
  assert.deepEqual(diffPolicyDocuments(before, edit(before, (d) => { d.kiosk.storeCodes = ["1042", "HO01"]; })), []);
  const all = edit(BASE.document, (d) => { d.kiosk.allStores = true; });
  assert.deepEqual(diffPolicyDocuments(all, edit(all, (d) => { d.kiosk.storeCodes = []; })), []);
  assert.deepEqual(keysOf(diffPolicyDocuments(BASE.document, all)), ["kiosk.scope"]);
});

// ───────────── 提交前检查 ─────────────

test("收银：启用要有版本；试点成对；升级时间段要够长", () => {
  assert.deepEqual(codesOf((d) => { d.cashier.targetVersionCode = null; }), ["cashier.targetVersionCode:cashierVersionRequired"]);
  assert.deepEqual(codesOf((d) => { d.cashier.pilotVersionCode = 22; }), ["cashier.pilotStoreCodes:pilotPairRequired"]);
  assert.deepEqual(codesOf((d) => { d.cashier.pilotStoreCodes = ["1042"]; }), ["cashier.pilotVersionCode:pilotPairRequired"]);
  assert.deepEqual(codesOf((d) => { d.cashier.upgradeWindow = { enabled: true, startMinutes: 300, endMinutes: 330 }; }), [
    "cashier.upgradeWindow:upgradeWindowTooShort",
  ]);
});

test("时间段：允许跨午夜，起止相同不行，系统更新不限长度", () => {
  assert.equal(getPolicyWindowProblem(23 * 60, 60, 60), null);
  assert.equal(getPolicyWindowProblem(300, 300, 60), "windowSame");
  assert.equal(getPolicyWindowProblem(null, 300, 60), "windowRequired");
  assert.equal(getPolicyWindowProblem(300, 305, 0), null);
});

test("没有安装包就不能启用；管家升级和查找设备的范围不能留空，锁机可以", () => {
  const noPackages = { availableAgentVersionCode: null, availableRustdeskVersionCode: null, availableRustdeskPilotVersionCode: null };
  assert.deepEqual(validatePolicyDocument(BASE.document, BASE.document, noPackages).map((issue) => issue.code), [
    "rustdeskPackageMissing",
    "agentPackageMissing",
  ]);
  assert.deepEqual(codesOf((d) => { d.rustdesk.pilotStoreCodes = ["1042"]; }), ["rustdesk.pilotStoreCodes:rustdeskPilotPackageMissing"]);
  assert.deepEqual(codesOf((d) => { d.agent.storeCodes = []; }), ["agent.scope:agentScopeRequired"]);
  assert.deepEqual(codesOf((d) => { d.findDevice.storeCodes = []; }), ["findDevice.scope:findDeviceScopeRequired"]);
  assert.deepEqual(codesOf((d) => { d.kiosk.storeCodes = []; }), []);
});

test("锁机：要先启用收银管理和必选限制；主屏键的依赖", () => {
  assert.deepEqual(codesOf((d) => { d.cashier.enabled = false; }), ["kiosk.enabled:kioskCashierRequired"]);
  assert.deepEqual(codesOf((d) => { d.restrictions = []; }), [
    "restrictions.no_safe_boot:kioskSafeBootRequired",
    "restrictions.no_factory_reset:kioskFactoryResetRequired",
  ]);
  assert.deepEqual(codesOf((d) => { d.restrictions = []; d.kiosk.settingsAccess = "none"; }), [
    "restrictions.no_safe_boot:kioskSafeBootRequired",
  ]);
  assert.deepEqual(codesOf((d) => { d.restrictions = []; d.kiosk.enabled = false; }), []);
  assert.deepEqual(codesOf((d) => { d.kiosk.systemUi = ["overview"]; }), ["kiosk.systemUi:kioskSystemUiNeedsHome"]);
  assert.deepEqual(codesOf((d) => { d.kiosk.systemUi = ["powerMenu"]; }), ["kiosk.systemUi:kioskSettingsNeedsHome"]);
  assert.deepEqual(codesOf((d) => { d.kiosk.enrollGraceMinutes = 1441; }), ["kiosk.enrollGraceMinutes:kioskGraceInvalid"]);
});

test("起始网址：空或完整的 http(s) 网址", () => {
  for (const url of ["https://hotbargain.vip", "http://192.168.1.5:8080/a?b=1#c", "HTTPS://x.au/"]) assert.ok(isValidPolicyStartUrl(url), url);
  for (const url of ["hotbargain.vip", "https://", "ftp://x.au", "https://a b.au", `https://x.au/${"a".repeat(2048)}`]) {
    assert.ok(!isValidPolicyStartUrl(url), url);
  }
  assert.deepEqual(codesOf((d) => { d.kiosk.browser.startUrl = "hotbargain.vip"; }), ["kiosk.browser.startUrl:kioskStartUrlInvalid"]);
});

test("电池阈值：越界、告警与关注的大小关系，相等允许", () => {
  assert.deepEqual(codesOf((d) => { d.battery.thresholds.overheatC = 71; }), ["battery.thresholds.overheatC:batteryThresholdRange"]);
  assert.deepEqual(codesOf((d) => { d.battery.thresholds.chronicHeatAlertDays = 2; }), [
    "battery.thresholds.chronicHeatAlertDays:batteryThresholdBelowWatch",
  ]);
  assert.deepEqual(codesOf((d) => { d.battery.thresholds.lowBatteryAlertLevel = 21; }), [
    "battery.thresholds.lowBatteryAlertLevel:batteryThresholdAboveWatch",
  ]);
  assert.deepEqual(codesOf((d) => { d.battery.thresholds.chronicHeatAlertDays = 3; }), []);
  assert.deepEqual(codesOf((d) => { d.battery.sampleIntervalMinutes = 61; }), ["battery.sampleIntervalMinutes:batterySampleIntervalInvalid"]);
});

test("远程拍照：手机上不能打开，能拍的范围也不能间接变大，关掉可以", () => {
  assert.deepEqual(codesOf((d) => { d.findDevice.photo.enabled = true; d.findDevice.photo.storeCodes = ["1042"]; }), [
    "findDevice.photo.enabled:photoOpenOnWeb",
  ]);
  // 已保存的策略里拍照开着（对查找设备范围内全部平板）：查找设备多加一家店，那家店就变得能拍，要拦下。
  const photoOn = edit(BASE.document, (d) => { d.findDevice.photo.enabled = true; d.findDevice.photo.allStores = true; });
  assert.deepEqual(codesOf((d) => { d.findDevice.storeCodes = ["1042", "1012"]; }, photoOn), ["findDevice.scope:photoScopeOnWeb"]);
  assert.deepEqual(codesOf((d) => { d.findDevice.allStores = true; }, photoOn), ["findDevice.scope:photoScopeOnWeb"]);
  assert.deepEqual(codesOf((d) => { d.findDevice.photo.enabled = false; d.findDevice.allStores = true; }, photoOn), []);
  assert.deepEqual(codesOf((d) => { d.findDevice.enabled = false; }, photoOn), ["findDevice.photo.enabled:photoNeedsFindDevice"]);
  // 拍照只点名了 1042：查找设备扩大不会让别的店变得能拍。
  const photo1042 = edit(BASE.document, (d) => { d.findDevice.photo.enabled = true; d.findDevice.photo.storeCodes = ["1042"]; });
  assert.deepEqual(codesOf((d) => { d.findDevice.allStores = true; }, photo1042), []);
});

test("丢失提示：默认电话可以空着，填了就要是澳洲号码；文字不能超长", () => {
  assert.deepEqual(codesOf((d) => { d.findDevice.lostNotice.contactPhone = "1300 123 456"; }), []);
  assert.deepEqual(codesOf((d) => { d.findDevice.lostNotice.contactPhone = "12345"; }), ["findDevice.lostNotice.contactPhone:lostNoticePhoneInvalid"]);
  assert.deepEqual(codesOf((d) => { d.findDevice.lostNotice.notReturned.titleZh = "长".repeat(21); d.findDevice.lostNotice.lost.titleEn = "a".repeat(40); }), [
    "findDevice.lostNotice.notReturned.titleZh:lostNoticeTextTooLong",
  ]);
});

// ───────────── 覆盖与影响 ─────────────

const DEVICES = [
  device("1042"),
  device("1042", { kioskState: "SUSPENDED" }),
  device("1012"),
  device("1012", { kioskOverride: "unlock" }),
  device("1028", { appliedPolicyVersion: 14, agentVersionCode: 5 }),
  device("1013", { kioskOverride: "lock", appliedPolicyVersion: null }, 23),
  device("1099", { revokedAtUtc: "2026-12-01T00:00:00Z" }),
];

test("覆盖台数：已吊销不算，门店号不分大小写", () => {
  assert.deepEqual(getPolicyScopeCoverage({ allStores: false, storeCodes: ["1042", "1012", "1099"] }, DEVICES), { stores: 3, tablets: 4 });
  assert.deepEqual(getPolicyScopeCoverage({ allStores: true, storeCodes: [] }, DEVICES), { stores: 4, tablets: 6 });
  assert.deepEqual(getPolicyScopeCoverage({ allStores: false, storeCodes: ["ho1"] }, [device("HO1 ")]), { stores: 1, tablets: 1 });
  assert.deepEqual(getPolicyKioskOverrideCounts({ allStores: false, storeCodes: ["1012"] }, DEVICES), {
    forcedLockOutside: 1,
    forcedUnlockInside: 1,
  });
});

test("套用进度：落后的和从没套用过的都算没套用", () => {
  const progress = getPolicyProgress(15, DEVICES);
  assert.deepEqual([progress.total, progress.applied, progress.pending.map((item) => item.storeCode)], [6, 4, ["1028", "1013"]]);
});

test("试点门店的目标版本取试点与全部门店版本里高的那个", () => {
  const cashier = { ...BASE.document.cashier, targetVersionCode: 22, pilotVersionCode: 21, pilotStoreCodes: ["1042"] };
  assert.equal(getPolicyCashierTarget(cashier, "1042"), 22);
  assert.equal(getPolicyCashierTarget({ ...cashier, pilotVersionCode: 23 }, "1042"), 23);
  assert.equal(getPolicyCashierTarget({ ...cashier, pilotVersionCode: 23 }, "1012"), 22);
  assert.equal(getPolicyCashierTarget({ ...cashier, enabled: false }, "1042"), null);
});

function risksOf(change: Edit, base = BASE.document): DeviceAgentPolicyRisk[] {
  const next = edit(base, change);
  return getPolicyRisks(base, next, diffPolicyDocuments(base, next), DEVICES, 5);
}
function riskOf<K extends DeviceAgentPolicyRiskKind>(kind: K, change: Edit, base = BASE.document) {
  const risks = risksOf(change, base);
  assert.deepEqual(risks.map((risk) => risk.kind), [kind]);
  return risks[0] as Extract<DeviceAgentPolicyRisk, { kind: K }>;
}

test("锁机范围变大：按每台实际会不会锁算，强制不锁的不算", () => {
  const risk = riskOf("kiosk", (d) => { d.kiosk.storeCodes = ["1012", "1028"]; });
  assert.deepEqual(
    [risk.affected, risk.addedStoreCodes, risk.removedStoreCodes, risk.forcedLock, risk.forcedUnlock, risk.itemKeys],
    [2, ["1012", "1028"], ["1042"], 0, 1, ["kiosk.scope"]],
  );
  const off = edit(BASE.document, (d) => { d.kiosk.enabled = false; });
  const turnedOn = riskOf("kiosk", (d) => { d.kiosk.enabled = true; }, off);
  // 1042 两台 + 1013 一台本机强制锁机。
  assert.deepEqual([turnedOn.turnedOn, turnedOn.affected, turnedOn.forcedLock, turnedOn.itemKeys], [true, 3, 1, ["kiosk.enabled"]]);
  assert.deepEqual(risksOf((d) => { d.kiosk.storeCodes = []; }), []);
});

test("收银目标版本：只数真的会升的，装了更高版本的单独说明", () => {
  const risk = riskOf("cashierVersion", (d) => { d.cashier.targetVersionCode = 22; });
  assert.deepEqual([risk.affected, risk.stores, risk.notDowngraded, risk.target, risk.window], [5, 3, 1, { from: 20, to: 22 }, null]);
  const pilot = riskOf("cashierVersion", (d) => { d.cashier.pilotVersionCode = 22; d.cashier.pilotStoreCodes = ["1042"]; });
  assert.deepEqual([pilot.affected, pilot.target, pilot.itemKeys], [2, null, ["cashier.pilotVersionCode", "cashier.pilotStoreCodes"]]);
  const lower = riskOf("cashierVersion", (d) => { d.cashier.targetVersionCode = 15; });
  assert.deepEqual([lower.affected, lower.notDowngraded], [0, 6]);
});

test("管家自升级：只数版本低于安装包的新增平板，要输入台数；没有要升的就改成打勾", () => {
  const all = riskOf("agent", (d) => { d.agent.allStores = true; });
  assert.deepEqual([all.affected, all.stores, all.versionCode, isPolicyRiskCountRequired(all)], [3, 2, 5, true]);
  const none = riskOf("agent", (d) => { d.agent.storeCodes = ["1042", "1028"]; });
  assert.deepEqual([none.affected, isPolicyRiskCountRequired(none)], [0, false]);
});

test("其余影响大的改动", () => {
  riskOf("rustdeskAnyTime", (d) => { d.rustdesk.upgradeWindow = { enabled: false, startMinutes: null, endMinutes: null }; });
  riskOf("rustdeskReinstall", (d) => { d.rustdesk.reinstallIfForeignInstaller = true; });
  riskOf("systemUpdateAutomatic", (d) => { d.systemUpdate.type = "automatic"; });
  const find = riskOf("findDevice", (d) => { d.findDevice.allStores = true; });
  assert.deepEqual([find.affected, find.allStores], [4, true]);
  const windowed = edit(BASE.document, (d) => { d.cashier.upgradeWindow = { enabled: true, startMinutes: 300, endMinutes: 480 }; });
  riskOf("cashierAnyTime", (d) => { d.cashier.upgradeWindow = { enabled: false, startMinutes: null, endMinutes: null }; }, windowed);
  // 普通改动不出风险卡。
  assert.deepEqual(risksOf((d) => { d.battery.thresholds.overheatC = 48; d.screen.keyguardDisabled = false; d.cashier.blockUninstall = false; }), []);
});

test("核对时的提醒：没开的强烈建议限制；临时解除锁机的平板会重新锁上", () => {
  assert.equal(getMissingRecommendedRestrictions(BASE.document).length, 6);
  assert.deepEqual(getMissingRecommendedRestrictions(edit(BASE.document, (d) => { d.kiosk.settingsAccess = "none"; })), []);
  assert.equal(getRelockedPolicyDevices(BASE.document, DEVICES).length, 1);
  assert.equal(getRelockedPolicyDevices(edit(BASE.document, (d) => { d.kiosk.enabled = false; }), DEVICES).length, 0);
});

// ───────────── 草稿与冲突 ─────────────

const LATEST = policy(16, (raw) => {
  const next = raw as Record<string, any>;
  next.kiosk.storeCodes = ["1042", "1013"];
  next.findDevice.allStores = true;
  next.restrictions = [...next.restrictions, "no_add_user"];
  return next;
});

const mine = updatePolicyDraft(createPolicyDraft(BASE), (document) =>
  edit(document, (d) => {
    d.kiosk.storeCodes = ["1042", "1012"];
    d.cashier.targetVersionCode = 22;
    d.restrictions = [...d.restrictions, "no_airplane_mode"];
  }));

test("没改动时跟到新版；有改动时底稿和草稿都不动，只记下新版", () => {
  const clean = receivePolicy(createPolicyDraft(BASE), LATEST);
  assert.equal(clean.base.policyVersion, 16);
  assert.equal(isPolicyDraftDirty(clean), false);
  const dirty = receivePolicy(mine, LATEST);
  assert.equal(dirty.base, BASE);
  assert.equal(dirty.document, mine.document);
  assert.equal(isPolicyDraftStale(dirty), true);
  // 慢了一拍的旧响应不能把内容退回去。
  assert.equal(receivePolicy(clean, BASE), clean);
  assert.equal(receivePolicy(dirty, BASE), dirty);
});

test("冲突：只有我改的、两边都改的分开；限制项逐条合并不算冲突", () => {
  const merge = getPolicyDraftMerge(receivePolicy(mine, LATEST));
  assert.deepEqual(merge.theirCategories, ["kiosk", "system", "findDevice"]);
  assert.deepEqual(keysOf(merge.both), ["kiosk.scope"]);
  assert.deepEqual(keysOf(merge.mineOnly), ["cashier.targetVersionCode", "restrictions.no_airplane_mode"]);
  // 两边改成一样的不再列出来。
  const same = comparePolicyWithLatest(BASE.document, LATEST.document, LATEST.document);
  assert.deepEqual([same.both, same.mineOnly], [[], []]);
});

test("带到新版：选中的用我的，其余用新版的，仍是没保存的草稿；提交正文基于新版原文", () => {
  const rebased = rebasePolicyDraft(receivePolicy(mine, LATEST), ["cashier.targetVersionCode", "restrictions.no_airplane_mode"]);
  assert.equal(rebased.base.policyVersion, 16);
  assert.equal(isPolicyDraftStale(rebased), false);
  assert.deepEqual(keysOf(diffPolicyDocuments(rebased.base.document, rebased.document)), [
    "cashier.targetVersionCode",
    "restrictions.no_airplane_mode",
  ]);
  assert.deepEqual(rebased.document.kiosk.storeCodes, ["1042", "1013"]);
  const payload = buildPolicyPayload(rebased.base, rebased.document) as Record<string, any>;
  assert.equal(payload.findDevice.allStores, true);
  assert.deepEqual(payload.restrictions, ["no_safe_boot", "no_future_thing", "no_factory_reset", "no_add_user", "no_airplane_mode"]);
  assert.deepEqual(payload.lostMode, RAW_DOCUMENT.lostMode);
  assert.equal(isPolicyDraftDirty(rebasePolicyDraft(receivePolicy(mine, LATEST), [])), false);
  assert.equal(discardPolicyDraft(receivePolicy(mine, LATEST)).base.policyVersion, 16);
});

test("请求到了、回应丢了：重读到的新版已含我的改动就当已保存", () => {
  const landed = normalizeDeviceAgentPolicy({ policyVersion: 16, document: buildPolicyPayload(BASE, mine.document), ...PACKAGES });
  assert.equal(isPolicyDraftAlreadySaved(receivePolicy(mine, landed)), true);
  assert.equal(isPolicyDraftAlreadySaved(receivePolicy(mine, LATEST)), false);
  assert.equal(isPolicyDraftAlreadySaved(mine), false);
});

test("保存失败的分类：冲突 / 校验不过 / 明确拒绝 / 结果不明", () => {
  const response = (status: number, data: unknown) => ({ response: { status, data } });
  assert.deepEqual(classifyPolicySaveError(response(409, { errorCode: "DEVICE_AGENT_POLICY_VERSION_CONFLICT" })), { kind: "conflict" });
  assert.deepEqual(
    classifyPolicySaveError(response(400, { errorCode: "DEVICE_AGENT_POLICY_INVALID", message: ` 没有门店 1999${"x".repeat(400)}` })),
    { kind: "invalid", reason: `没有门店 1999${"x".repeat(291)}` },
  );
  assert.deepEqual(classifyPolicySaveError(response(500, { errorCode: "DEVICE_AGENT_POLICY_SAVE_FAILED" })), { kind: "rejected" });
  assert.deepEqual(classifyPolicySaveError(response(403, {})), { kind: "rejected" });
  assert.deepEqual(classifyPolicySaveError(response(502, "<html>")), { kind: "unknown" });
  assert.deepEqual(classifyPolicySaveError(new Error("Network Error")), { kind: "unknown" });
});

console.log(`policy-logic: ${passed} passed`);
