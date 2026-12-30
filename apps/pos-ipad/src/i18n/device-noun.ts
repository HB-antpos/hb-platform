import {
  CURRENT_DEVICE_SYSTEM,
  DEVICE_SYSTEM_ANDROID_TABLET,
  type DeviceSystem,
} from "@/core/contracts/security";

export type DeviceNounLocale = "zh" | "en";

/**
 * 文案里「这台 iPad」的设备称呼。同一个大屏收银 App 同时跑在 iPad 和安卓平板上，
 * 文案统一写 `{{device}}` 占位，iPad 上仍显示「iPad」（原文一个字不变），安卓平板显示「平板 / tablet」。
 * system 参数只给单测用；Node 单测里没有 EXPO_OS，CURRENT_DEVICE_SYSTEM 按 iPad 处理。
 */
export function deviceNoun(
  locale: DeviceNounLocale,
  system: DeviceSystem = CURRENT_DEVICE_SYSTEM,
): string {
  if (system !== DEVICE_SYSTEM_ANDROID_TABLET) return "iPad";
  return locale === "zh" ? "平板" : "tablet";
}

// 汉字与全角标点（含「」、，。）。中文原文按「这台 iPad 要用」的习惯在英文词两侧留空格，
// 换成汉字称呼后要去掉这些空格，变成「这台平板要用」。
const CJK_CHAR = "[\\u3000-\\u303f\\u4e00-\\u9fff\\uff00-\\uffef]";
const CJK_PATTERN = new RegExp(CJK_CHAR, "u");
const SPACE_BEFORE_DEVICE = new RegExp(`(${CJK_CHAR}) \\{\\{device\\}\\}`, "gu");
const SPACE_AFTER_DEVICE = new RegExp(`\\{\\{device\\}\\} (${CJK_CHAR})`, "gu");

/**
 * 按指定设备系统填充文案模板：调用方没传 device 时自动补上设备称呼，调用方显式传入的同名变量优先；
 * 没有占位符的文案原样返回。拆出 system 参数便于单测分别验证 iPad 与安卓平板。
 */
export function fillCopyTemplateFor(
  template: string,
  locale: DeviceNounLocale,
  system: DeviceSystem,
  values?: Readonly<Record<string, string | number>>,
): string {
  if (!template.includes("{{")) return template;
  const noun = deviceNoun(locale, system);
  // 只有用的是自动补上的设备称呼时才整理空格；调用方自己传了 device（如考勤面板的设备编号）就保持原样。
  const usesNoun = values?.device === undefined;
  const normalized =
    usesNoun && locale === "zh" && CJK_PATTERN.test(noun)
      ? template
          .replace(SPACE_BEFORE_DEVICE, "$1{{device}}")
          .replace(SPACE_AFTER_DEVICE, "{{device}}$1")
      : template;
  const merged: Readonly<Record<string, string | number>> = {
    device: noun,
    ...values,
  };
  return normalized.replace(/\{\{(\w+)\}\}/g, (placeholder, name: string) => {
    const value = merged[name];
    return value === undefined ? placeholder : String(value);
  });
}

/** 各功能 copy 文件取文案时统一用的模板填充（按当前运行的设备系统）。 */
export function fillCopyTemplate(
  template: string,
  locale: DeviceNounLocale,
  values?: Readonly<Record<string, string | number>>,
): string {
  return fillCopyTemplateFor(template, locale, CURRENT_DEVICE_SYSTEM, values);
}

/** 把一整张「键 → 文案」表里的 {{device}} 按当前设备换好（用于写在页面文件里的模块级文案常量）。 */
export function fillCopyRecord<T extends Readonly<Record<string, string>>>(
  record: T,
  locale: DeviceNounLocale,
): T {
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, fillCopyTemplate(value, locale)]),
  ) as T;
}
