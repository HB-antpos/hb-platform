import assert from "node:assert/strict";
import test from "node:test";

import { deviceNoun, fillCopyTemplate, fillCopyTemplateFor } from "./device-noun";

import {
  DEVICE_SYSTEM_ANDROID_TABLET,
  DEVICE_SYSTEM_IPAD,
} from "@/core/contracts/security";
import { networkCheckText } from "@/features/network-check/network-check-copy";
import { orderingText } from "@/features/ordering/ordering-copy";
import {
  zellerSettingsChineseCopy,
  zellerSettingsEnglishCopy,
  zellerSettingsText,
} from "@/features/zeller-terminal/zeller-settings-copy";
import en from "@/i18n/locales/en.json";
import zh from "@/i18n/locales/zh.json";

test("设备称呼：iPad 仍叫 iPad，安卓平板中文叫平板、英文叫 tablet", () => {
  assert.equal(deviceNoun("zh", DEVICE_SYSTEM_IPAD), "iPad");
  assert.equal(deviceNoun("en", DEVICE_SYSTEM_IPAD), "iPad");
  assert.equal(deviceNoun("zh", DEVICE_SYSTEM_ANDROID_TABLET), "平板");
  assert.equal(deviceNoun("en", DEVICE_SYSTEM_ANDROID_TABLET), "tablet");
});

test("iPad 上原文一字不变，含中文两侧空格", () => {
  assert.equal(
    fillCopyTemplateFor("这台 {{device}} 要用来做什么？", "zh", DEVICE_SYSTEM_IPAD),
    "这台 iPad 要用来做什么？",
  );
  assert.equal(
    fillCopyTemplateFor("请在 {{device}}「设置」里允许", "zh", DEVICE_SYSTEM_IPAD),
    "请在 iPad「设置」里允许",
  );
});

test("安卓平板中文：去掉汉字与称呼之间的空格，英文标点旁的空格保留", () => {
  const android = DEVICE_SYSTEM_ANDROID_TABLET;
  assert.equal(
    fillCopyTemplateFor("这台 {{device}} 要用来做什么？", "zh", android),
    "这台平板要用来做什么？",
  );
  assert.equal(
    fillCopyTemplateFor("{{device}} 已连上网络", "zh", android),
    "平板已连上网络",
  );
  assert.equal(
    fillCopyTemplateFor("或已被别的 {{device}} / 手机连着", "zh", android),
    "或已被别的平板 / 手机连着",
  );
  assert.equal(
    fillCopyTemplateFor("请在 {{device}}「设置 → 蓝牙」中配对", "zh", android),
    "请在平板「设置 → 蓝牙」中配对",
  );
  assert.equal(
    fillCopyTemplateFor("What will this {{device}} be used for?", "en", android),
    "What will this tablet be used for?",
  );
});

test("调用方显式传入的同名变量优先，其它占位符照常替换或原样保留", () => {
  // 考勤面板的 panel.device 用 {{device}} 表示设备编号，调用方总会显式传值。
  assert.equal(
    fillCopyTemplateFor("POS 设备 {{device}}", "zh", DEVICE_SYSTEM_ANDROID_TABLET, {
      device: "POS_1012_0556",
    }),
    "POS 设备 POS_1012_0556",
  );
  assert.equal(
    fillCopyTemplateFor("{{type}} · {{device}} IP {{ip}}", "en", DEVICE_SYSTEM_IPAD, {
      type: "Wi-Fi",
    }),
    "Wi-Fi · iPad IP {{ip}}",
  );
  assert.equal(fillCopyTemplate("没有占位符", "zh"), "没有占位符");
});

test("Node 单测按 iPad 运行：各 copy 文件取出的文案与改造前一致", () => {
  assert.equal(orderingText("zh", "entry.title.unregistered"), "这台 iPad 要用来做什么？");
  assert.equal(
    orderingText("en", "entry.title.unregistered"),
    "What will this iPad be used for?",
  );
  assert.equal(
    networkCheckText("zh", "verdict.clockSkew.advice"),
    "请在 iPad「设置 > 通用 > 日期与时间」里打开「自动设置」。",
  );
});

test("Zeller 设置面板：iPad 上原文不变，其它占位符照常填；没给值的占位符原样保留", () => {
  assert.equal(
    zellerSettingsText("zh", "card.intro"),
    "由这台 iPad 直连 Zeller 刷卡机，配对信息只保存在这台 iPad 上。",
  );
  assert.equal(
    zellerSettingsText("en", "enable.readyTitle"),
    "Switch this iPad's card payments to Zeller",
  );
  assert.equal(
    zellerSettingsText("zh", "copy.paired", { provider: "Linkly" }),
    "已和 Zeller 刷卡机配对。还没有启用，刷卡仍走 Linkly。",
  );
  assert.equal(
    zellerSettingsText("zh", "copy.loadFailed"),
    "Zeller 组件加载失败：{{reason}}",
  );
});

test("Zeller 设置面板：安卓平板上不再出现 iPad，中文去掉称呼两侧空格", () => {
  const android = DEVICE_SYSTEM_ANDROID_TABLET;
  for (const [locale, copy] of [
    ["zh", zellerSettingsChineseCopy],
    ["en", zellerSettingsEnglishCopy],
  ] as const) {
    for (const [key, template] of Object.entries(copy)) {
      const text = fillCopyTemplateFor(template, locale, android);
      assert.doesNotMatch(text, /iPad/, `${locale}:${key}`);
    }
  }
  assert.equal(
    fillCopyTemplateFor(zellerSettingsChineseCopy["card.intro"], "zh", android),
    "由这台平板直连 Zeller 刷卡机，配对信息只保存在这台平板上。",
  );
  // 「收款时不弹窗」说明与英文一样只说「屏幕」，不带设备称呼（两种语言插值参数须一致）。
  assert.match(
    fillCopyTemplateFor(zellerSettingsChineseCopy["hideUi.hint"], "zh", android),
    /^刷卡扣款时屏幕上不再盖一层 Zeller 窗口/,
  );
  assert.equal(
    fillCopyTemplateFor(zellerSettingsEnglishCopy["enable.readyTitle"], "en", android),
    "Switch this tablet's card payments to Zeller",
  );
});

test("启动页底部：iPad 仍写 iPadOS 17+，安卓平板另取一条不提 iPad 的文案", () => {
  assert.equal(zh["bootstrap.footer"], "iPadOS 17+ · 横屏 · Development Build");
  assert.equal(en["bootstrap.footer"], "iPadOS 17+ · Landscape · Development Build");
  // 中文写「安卓」：操作员界面不允许中英同屏，Android 不在允许的品牌缩写里。
  assert.equal(zh["bootstrap.footerAndroidTablet"], "安卓 10+ · 横屏 · Development Build");
  assert.equal(en["bootstrap.footerAndroidTablet"], "Android 10+ · Landscape · Development Build");
});
