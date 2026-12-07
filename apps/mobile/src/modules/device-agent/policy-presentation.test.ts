import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DeviceAgentPolicyRisk, DeviceAgentPolicyRiskKind } from "./policy-impact";
import {
  DEVICE_AGENT_POLICY_ITEM_GROUP_KEYS,
  DEVICE_AGENT_POLICY_ITEM_KEYS,
  diffPolicyDocuments,
  getPolicyItemValue,
  type DeviceAgentPolicyIssueCode,
} from "./policy-logic";
import {
  DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS,
  DEVICE_AGENT_KIOSK_SYSTEM_UI,
  DEVICE_AGENT_POLICY_CATEGORIES,
  DEVICE_AGENT_POLICY_CATEGORY_GROUPS,
  DEVICE_AGENT_SYSTEM_UPDATE_TYPES,
  normalizeDeviceAgentPolicyDocument,
} from "./policy-model";
import {
  DEVICE_AGENT_POLICY_CATEGORY_ICONS,
  describePolicyRisk,
  formatPolicyChange,
  formatPolicyItemLabel,
  formatPolicyLength,
  formatPolicyValue,
  getPolicyCategorySummary,
  type DeviceAgentPolicyFormat,
} from "./policy-presentation";
import type { DeviceAgentPolicyDocument } from "./policy-types";

const here = dirname(fileURLToPath(import.meta.url));
const LANGUAGES = ["zh", "en"] as const;
const messages = Object.fromEntries(
  LANGUAGES.map((language) => [
    language,
    JSON.parse(readFileSync(resolve(here, `../../locales/${language}/screens/deviceAgentPolicy.json`), "utf8")) as unknown,
  ]),
) as Record<(typeof LANGUAGES)[number], unknown>;

function lookup(language: (typeof LANGUAGES)[number], key: string): unknown {
  return key.split(".").reduce<unknown>((current, part) => (current as Record<string, unknown> | undefined)?.[part], messages[language]);
}

/** 严格版 t：键不存在、文案里的占位符没给值都直接报错（i18next 会悄悄显示键名或空白）。 */
function strictT(language: (typeof LANGUAGES)[number]) {
  return (key: string, options: Record<string, unknown> = {}): string => {
    const template = lookup(language, key);
    assert.ok(typeof template === "string", `${language} 缺少文案 ${key}`);
    return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
      assert.ok(options[name] !== undefined && options[name] !== null, `${language} 的 ${key} 缺少参数 ${name}`);
      return String(options[name]);
    });
  };
}

const format = (language: (typeof LANGUAGES)[number]): DeviceAgentPolicyFormat => ({
  t: strictT(language),
  storeLabel: (code) => ({ "1012": "1012 Glendale", "1028": "1028 Kotara" })[code] ?? code,
  builds: [{ versionCode: 22, appVersion: "0.2.2", completedAtUtc: null }],
});
const zh = format("zh");

const document = (patch: (draft: DeviceAgentPolicyDocument) => void = () => undefined): DeviceAgentPolicyDocument => {
  const draft = structuredClone(
    normalizeDeviceAgentPolicyDocument({
      cashier: { enabled: true, targetVersionCode: 20 },
      kiosk: { enabled: true, storeCodes: ["1042"] },
      findDevice: { enabled: true, allStores: true },
    }),
  );
  patch(draft);
  return draft;
};
const BASE = document();

// ───────── 代码里用到的每个文案键中英都有 ─────────
{
  const sources = readdirSync(here)
    .filter((file) => /^policy-.*\.tsx?$/.test(file) && !file.endsWith(".test.ts"))
    .map((file) => [file, readFileSync(resolve(here, file), "utf8")] as const);
  // 凡是长得像文案键（第一段是命名空间里的顶层键）的字符串字面量都查一遍，三元表达式里的也不漏。
  const topLevel = new Set(Object.keys(messages.zh as object));
  let checked = 0;
  for (const [file, source] of sources) {
    for (const [, key] of source.matchAll(/"([a-zA-Z]+(?:\.[A-Za-z0-9_]+)+)"/g)) {
      const head = key.slice(0, key.indexOf("."));
      // kiosk.scope、battery.thresholds.x 这类是改动项标识，不是文案键。
      if (!topLevel.has(head) || DEVICE_AGENT_POLICY_ITEM_KEYS.includes(key)) continue;
      for (const language of LANGUAGES) {
        // 「options.systemUi」这类前缀查到的是一组文案，也算有；组里每一条在下面逐个查。
        assert.ok(lookup(language, key) !== undefined, `${file} 用到的 ${key} 在 ${language} 里没有`);
      }
      checked += 1;
    }
  }
  assert.ok(checked > 100, `只查到 ${checked} 个文案键，正则多半失效了`);
}

// ───────── 按数据拼出来的键：每个改动项、分类、选项、阈值组、问题都有文案 ─────────
const ISSUE_PARAMS: Record<DeviceAgentPolicyIssueCode, Record<string, number>> = {
  cashierVersionRequired: {},
  pilotPairRequired: {},
  storesTooMany: { value: 200 },
  windowRequired: {},
  windowSame: {},
  upgradeWindowTooShort: { minutes: 60 },
  rustdeskPackageMissing: {},
  rustdeskPilotPackageMissing: {},
  agentPackageMissing: {},
  agentScopeRequired: {},
  kioskCashierRequired: {},
  kioskSafeBootRequired: {},
  kioskFactoryResetRequired: {},
  kioskSystemUiNeedsHome: {},
  kioskSettingsNeedsHome: {},
  kioskGraceInvalid: { value: 1440 },
  kioskStartUrlInvalid: {},
  findDeviceScopeRequired: {},
  photoNeedsFindDevice: {},
  photoOpenOnWeb: {},
  photoScopeOnWeb: {},
  lostNoticePhoneInvalid: {},
  lostNoticeTextTooLong: { value: 40 },
  batterySampleIntervalInvalid: { value: 60 },
  batteryThresholdRange: { min: 1, max: 7 },
  batteryThresholdBelowWatch: { value: 3 },
  batteryThresholdAboveWatch: { value: 20 },
};
for (const language of LANGUAGES) {
  const current = format(language);
  const { t } = current;
  for (const key of DEVICE_AGENT_POLICY_ITEM_KEYS) {
    assert.ok(formatPolicyItemLabel({ key }, t));
    const value = getPolicyItemValue(BASE, key);
    assert.ok(value && formatPolicyValue(value, key, current), `${key} 的值写不出来`);
  }
  for (const key of DEVICE_AGENT_POLICY_ITEM_GROUP_KEYS) t(key);
  for (const group of DEVICE_AGENT_POLICY_CATEGORY_GROUPS) t(`categoryGroups.${group.key}`);
  for (const category of DEVICE_AGENT_POLICY_CATEGORIES) {
    t(`categories.${category}`);
    assert.ok(DEVICE_AGENT_POLICY_CATEGORY_ICONS[category]);
    assert.ok(getPolicyCategorySummary(category, BASE, t).text);
  }
  for (const group of DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS) t(`thresholdGroups.${group.key}.note`);
  for (const item of DEVICE_AGENT_KIOSK_SYSTEM_UI) {
    t(`options.systemUi.${item}`);
    t(`options.systemUiHint.${item}`);
  }
  for (const type of DEVICE_AGENT_SYSTEM_UPDATE_TYPES) {
    t(`options.systemUpdate.${type}`);
    t(`options.systemUpdateHint.${type}`);
  }
  for (const access of ["full", "none"]) {
    t(`options.settingsAccess.${access}`);
    t(`options.settingsAccessHint.${access}`);
  }
  for (const [code, params] of Object.entries(ISSUE_PARAMS)) t(`issues.${code}`, params);
  for (const step of ["legal", "notice", "sign", "privacy"]) {
    t(`photoGuide.steps.${step}`);
    t(`photoGuide.steps.${step}Hint`);
  }
  for (const key of ["minusHour", "minusFive", "plusFive", "plusHour"]) {
    t(`windowSheet.${key}`);
    t(`windowSheet.${key}A11y`, { label: "x" });
  }
}
{
  const english = readFileSync(resolve(here, "../../locales/en/screens/deviceAgentPolicy.json"), "utf8");
  assert.equal(/[一-鿿]/.test(english), false, "英文文案里不能夹中文");
}

// ───────── 值的写法 ─────────
{
  const value = (key: string, patch: (draft: DeviceAgentPolicyDocument) => void) =>
    formatPolicyValue(getPolicyItemValue(document(patch), key)!, key, zh);
  assert.equal(value("cashier.targetVersionCode", (d) => { d.cashier.targetVersionCode = 22; }), "22（0.2.2）");
  assert.equal(value("cashier.targetVersionCode", () => undefined), "20", "版本发布中心没有的只写版本号");
  assert.equal(value("cashier.pilotVersionCode", () => undefined), "不设");
  assert.equal(value("cashier.upgradeWindow", () => undefined), "不限时段");
  assert.equal(
    value("cashier.upgradeWindow", (d) => { d.cashier.upgradeWindow = { enabled: true, startMinutes: 300, endMinutes: 480 }; }),
    "05:00–08:00",
  );
  assert.equal(value("kiosk.scope", (d) => { d.kiosk.storeCodes = ["1042", "1012"]; }), "1042、1012 Glendale");
  assert.equal(value("kiosk.scope", (d) => { d.kiosk.storeCodes = ["1", "2", "3", "4"]; }), "4 家门店", "多了只写几家");
  assert.equal(value("kiosk.scope", (d) => { d.kiosk.storeCodes = []; }), "没选门店", "留空不能写成全部");
  assert.equal(value("findDevice.scope", () => undefined), "全部受管平板");
  assert.equal(value("kiosk.browser.startUrl", () => undefined), "浏览器本身");
  assert.equal(value("battery.sampleIntervalMinutes", (d) => { d.battery.sampleIntervalMinutes = 0; }), "只在同步时");
  assert.equal(value("kiosk.enrollGraceMinutes", (d) => { d.kiosk.enrollGraceMinutes = 0; }), "0 分钟", "0 在这里就是 0 分钟");
  assert.equal(value("battery.thresholds.overheatC", () => undefined), "50 ℃");
  assert.equal(
    value("systemUpdate", (d) => { d.systemUpdate = { type: "windowed", startMinutes: 1410, endMinutes: 90 }; }),
    "只在指定时间段安装 23:30–01:30",
  );
  assert.equal(formatPolicyLength(180, zh.t), "3 小时");
  assert.equal(formatPolicyLength(95, zh.t), "1 小时 35 分钟");
  assert.equal(formatPolicyLength(45, zh.t), "45 分钟");
}

// ───────── 总览摘要 ─────────
assert.deepEqual(getPolicyCategorySummary("cashier", BASE, zh.t), { enabled: true, text: "已启用 · 目标 20" });
assert.deepEqual(getPolicyCategorySummary("kiosk", BASE, zh.t), { enabled: true, text: "已启用 · 1 家门店" });
assert.deepEqual(getPolicyCategorySummary("findDevice", BASE, zh.t), { enabled: true, text: "已启用 · 全部受管平板 · 拍照关" });
assert.deepEqual(getPolicyCategorySummary("agent", BASE, zh.t), { enabled: false, text: "未启用" }, "没启用就不写范围");
assert.deepEqual(getPolicyCategorySummary("battery", BASE, zh.t).enabled, null, "没有总开关的分类不画圆点");

// ───────── 影响大的改动：每一种两种语言都写得出来；关键的话不能漏 ─────────
{
  const scope = { turnedOn: false, allStores: false, addedStoreCodes: ["1012", "1028"], removedStoreCodes: ["1042"], itemKeys: ["kiosk.scope"] };
  const samples: Record<DeviceAgentPolicyRiskKind, DeviceAgentPolicyRisk[]> = {
    kiosk: [
      { kind: "kiosk", affected: 3, forcedLock: 1, forcedUnlock: 1, ...scope },
      { kind: "kiosk", affected: 0, forcedLock: 0, forcedUnlock: 0, ...scope, turnedOn: true, allStores: true, addedStoreCodes: [], removedStoreCodes: [] },
    ],
    findDevice: [{ kind: "findDevice", affected: 2, ...scope }],
    agent: [
      { kind: "agent", affected: 4, stores: 3, versionCode: 5, ...scope },
      { kind: "agent", affected: 0, stores: 0, versionCode: 5, ...scope, allStores: true },
      { kind: "agent", affected: 1, stores: 1, versionCode: 5, ...scope, turnedOn: true },
    ],
    cashierVersion: [
      { kind: "cashierVersion", affected: 6, stores: 4, notDowngraded: 1, target: { from: 20, to: 22 }, window: { startMinutes: 300, endMinutes: 480 }, itemKeys: ["cashier.targetVersionCode"] },
      { kind: "cashierVersion", affected: 0, stores: 0, notDowngraded: 0, target: null, window: null, itemKeys: ["cashier.pilotVersionCode", "cashier.pilotStoreCodes"] },
    ],
    cashierAnyTime: [{ kind: "cashierAnyTime", affected: 6, itemKeys: ["cashier.upgradeWindow"] }],
    rustdeskAnyTime: [{ kind: "rustdeskAnyTime", affected: 6, itemKeys: ["rustdesk.upgradeWindow"] }],
    rustdeskReinstall: [{ kind: "rustdeskReinstall", affected: 6, itemKeys: ["rustdesk.reinstallIfForeignInstaller"] }],
    systemUpdateAutomatic: [{ kind: "systemUpdateAutomatic", affected: 6, itemKeys: ["systemUpdate"] }],
  };
  const changes = diffPolicyDocuments(BASE, document((draft) => {
    draft.cashier.pilotVersionCode = 22;
    draft.cashier.pilotStoreCodes = ["1012"];
  }));
  for (const language of LANGUAGES) {
    for (const risk of Object.values(samples).flat()) {
      const text = describePolicyRisk(risk, changes, format(language));
      assert.ok(text.title && text.tablets && text.confirm && text.lines.length > 0, `${language} ${risk.kind}`);
      assert.equal(text.irreversible, risk.kind === "agent", "只有管家升级标不能撤回");
    }
  }
  const kiosk = describePolicyRisk(samples.kiosk[0], [], zh);
  assert.equal(kiosk.tablets, "+3 台");
  assert.ok(kiosk.lines.includes("新加：1012 Glendale、1028 Kotara。"));
  assert.ok(kiosk.lines.includes("同时去掉：1042。"), "去掉的门店也要写出来，它不再出现在「其他改动」里");
  const cashier = describePolicyRisk(samples.cashierVersion[0], [], zh);
  assert.equal(cashier.title, "收银 App 目标版本 20 → 22");
  assert.ok(cashier.lines.some((line) => line.includes("退不回")), "升上去退不回必须写明");
  const pilot = describePolicyRisk(samples.cashierVersion[1], changes, zh);
  assert.ok(pilot.lines.includes("试点版本：不设 → 22（0.2.2）"), "不是单纯改目标版本时，逐项写清原来和改后");
  assert.ok(pilot.lines.includes("试点门店：不设 → 1012 Glendale"));
  assert.equal(formatPolicyChange(changes[0], zh), "不设 → 22（0.2.2）");
}

console.log("policy-presentation: passed");
