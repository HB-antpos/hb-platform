// 策略编辑的展示规则（纯函数，不依赖 React Native）：值怎么写、分类摘要、问题与影响大的改动怎么说。
// 文案键都在 deviceAgentPolicy 命名空间下，t 由页面用 useAppTranslation("deviceAgentPolicy") 取得后传进来。
import { formatDeviceAgentMinutes } from "./logic";
import type { DeviceAgentPolicyRisk } from "./policy-impact";
import {
  getPolicyWindowLength,
  type DeviceAgentPolicyChange,
  type DeviceAgentPolicyIssue,
  type DeviceAgentPolicyValue,
} from "./policy-logic";
import { DEVICE_AGENT_RESTRICTIONS, type DeviceAgentBatteryThresholdUnit } from "./policy-model";
import type {
  DeviceAgentCashierBuild,
  DeviceAgentPolicyCategory,
  DeviceAgentPolicyDocument,
  DeviceAgentStoreScope,
} from "./policy-types";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export interface DeviceAgentPolicyFormat {
  t: Translate;
  storeLabel: (code: string) => string;
  builds: readonly DeviceAgentCashierBuild[];
}

export const DEVICE_AGENT_POLICY_CATEGORY_ICONS: Record<DeviceAgentPolicyCategory, string> = {
  cashier: "cash-register",
  rustdesk: "remote-desktop",
  agent: "cloud-sync-outline",
  kiosk: "lock-outline",
  system: "tablet-dashboard",
  findDevice: "crosshairs-gps",
  battery: "battery-heart-variant",
};

/** 名单里最多逐个写几家门店，多了只写「N 家门店」（核对弹层的新增 / 去掉始终逐个写全）。 */
const MAX_LISTED_STORES = 3;

export function joinPolicyTexts(items: readonly string[], t: Translate): string {
  return items.join(t("separator"));
}

export function formatPolicyCategories(categories: readonly DeviceAgentPolicyCategory[], t: Translate): string {
  return joinPolicyTexts(categories.map((category) => t(`categories.${category}`)), t);
}

/** 「22（0.2.2）」；版本发布中心里没有这个包时只写版本号。 */
export function formatPolicyVersionCode(code: number, builds: readonly DeviceAgentCashierBuild[], t: Translate): string {
  const name = builds.find((build) => build.versionCode === code)?.appVersion;
  return name ? t("values.version", { code, name }) : String(code);
}

export function formatPolicyNumber(value: number, unit: DeviceAgentBatteryThresholdUnit, t: Translate): string {
  return unit === "percent" ? `${value}%` : t("values.withUnit", { value, unit: t(`units.${unit}`) });
}

/** 时长：「3 小时」「1 小时 30 分钟」「45 分钟」。 */
export function formatPolicyLength(minutes: number, t: Translate): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return t("windowSheet.minutes", { minutes: rest });
  return rest === 0 ? t("windowSheet.hours", { hours }) : t("windowSheet.hoursMinutes", { hours, minutes: rest });
}

/** 「05:00–08:00」；哪头没设写「—」。 */
export function formatPolicyTimeRange(startMinutes: number | null, endMinutes: number | null): string {
  const time = (value: number | null) => (value === null ? "—" : formatDeviceAgentMinutes(value));
  return `${time(startMinutes)}–${time(endMinutes)}`;
}

export function formatPolicyWindowHint(startMinutes: number | null, endMinutes: number | null, t: Translate): string | null {
  if (startMinutes === null || endMinutes === null) return null;
  return t("hints.windowLength", { length: formatPolicyLength(getPolicyWindowLength(startMinutes, endMinutes), t) });
}

function formatStores(codes: readonly string[], { t, storeLabel }: DeviceAgentPolicyFormat): string {
  return codes.length <= MAX_LISTED_STORES
    ? joinPolicyTexts(codes.map(storeLabel), t)
    : t("summary.stores", { count: codes.length });
}

/** 空着有特别含义的文字项；其余写「空」。 */
const EMPTY_TEXT_KEYS: Record<string, string> = {
  "kiosk.browser.startUrl": "values.browserItself",
  "findDevice.lostNotice.contactPhone": "values.none",
};

/** 一项的值写成一行字。itemKey 只用来处理「空 / 0 有特别含义」的几项。 */
export function formatPolicyValue(value: DeviceAgentPolicyValue, itemKey: string, format: DeviceAgentPolicyFormat): string {
  const { t } = format;
  switch (value.kind) {
    case "boolean":
      return t(value.value ? "values.on" : "values.off");
    case "version":
      return value.value === null ? t("values.none") : formatPolicyVersionCode(value.value, format.builds, t);
    case "number":
      return itemKey === "battery.sampleIntervalMinutes" && value.value === 0
        ? t("values.onSync")
        : formatPolicyNumber(value.value, value.unit, t);
    case "text":
      return value.value || t(EMPTY_TEXT_KEYS[itemKey] ?? "values.empty");
    case "option":
      return t(`${value.labelPrefix}.${value.value}`);
    case "options":
      return value.items.length === 0
        ? t("values.empty")
        : joinPolicyTexts(value.items.map((item) => t(`${value.labelPrefix}.${item}`)), t);
    case "list":
      return value.items.length === 0 ? t("values.empty") : t("values.count", { count: value.items.length });
    case "stores":
      return value.storeCodes.length === 0 ? t("values.none") : formatStores(value.storeCodes, format);
    case "scope":
      if (value.allStores) return t("summary.all");
      return value.storeCodes.length === 0 ? t("values.emptyScope") : formatStores(value.storeCodes, format);
    case "window":
      return value.enabled ? formatPolicyTimeRange(value.startMinutes, value.endMinutes) : t("values.anyTime");
    case "systemUpdate": {
      const label = t(`options.systemUpdate.${value.type}`);
      return value.type === "windowed" ? `${label} ${formatPolicyTimeRange(value.startMinutes, value.endMinutes)}` : label;
    }
  }
}

/** 改动项的名称；阈值、限制项、拍照前面带上组名，单独看也知道在说什么。 */
export function formatPolicyItemLabel(item: { key: string; groupKey?: string }, t: Translate): string {
  const label = t(`items.${item.key}`);
  return item.groupKey ? `${t(item.groupKey)} · ${label}` : label;
}

export function formatPolicyChange(change: DeviceAgentPolicyChange, format: DeviceAgentPolicyFormat): string {
  return format.t("review.change", {
    before: formatPolicyValue(change.before, change.key, format),
    after: formatPolicyValue(change.after, change.key, format),
  });
}

export function formatPolicyIssue(issue: DeviceAgentPolicyIssue, t: Translate): string {
  return t(`issues.${issue.code}`, issue.params);
}

// ───────────────────────── 总览里一行的摘要 ─────────────────────────

export interface DeviceAgentPolicyCategorySummary {
  /** 有总开关的分类给出开没开（前面画圆点）；没有总开关的为 null。 */
  enabled: boolean | null;
  text: string;
}

function formatScopeCount(scope: DeviceAgentStoreScope, t: Translate): string {
  if (scope.allStores) return t("summary.all");
  return scope.storeCodes.length === 0 ? t("values.emptyScope") : t("summary.stores", { count: scope.storeCodes.length });
}

export function getPolicyCategorySummary(
  category: DeviceAgentPolicyCategory,
  document: DeviceAgentPolicyDocument,
  t: Translate,
): DeviceAgentPolicyCategorySummary {
  const switched = (enabled: boolean, details: (string | null)[]) => ({
    enabled,
    text: enabled
      ? [t("summary.on"), ...details.filter((detail): detail is string => Boolean(detail))].join(" · ")
      : t("summary.off"),
  });
  const pilot = (codes: readonly string[]) => (codes.length > 0 ? t("summary.pilot", { count: codes.length }) : null);
  switch (category) {
    case "cashier": {
      const { enabled, targetVersionCode, pilotStoreCodes } = document.cashier;
      return switched(enabled, [
        targetVersionCode === null ? null : t("summary.target", { version: targetVersionCode }),
        pilot(pilotStoreCodes),
      ]);
    }
    case "rustdesk":
      return switched(document.rustdesk.enabled, [pilot(document.rustdesk.pilotStoreCodes)]);
    case "agent":
      return switched(document.agent.enabled, [formatScopeCount(document.agent, t)]);
    case "kiosk":
      return switched(document.kiosk.enabled, [formatScopeCount(document.kiosk, t)]);
    case "system":
      return {
        enabled: null,
        text: t("summary.system", {
          screen: [document.screen.keyguardDisabled, document.screen.stayOnWhilePluggedIn].filter(Boolean).length,
          restrictions: DEVICE_AGENT_RESTRICTIONS.filter((name) => document.restrictions.includes(name)).length,
        }),
      };
    case "findDevice":
      return switched(document.findDevice.enabled, [
        formatScopeCount(document.findDevice, t),
        t(document.findDevice.photo.enabled ? "summary.photoOn" : "summary.photoOff"),
      ]);
    case "battery": {
      const { sampleIntervalMinutes, notify } = document.battery;
      return {
        enabled: null,
        text: [
          sampleIntervalMinutes === 0 ? t("summary.sampleOnSync") : t("summary.sample", { minutes: sampleIntervalMinutes }),
          t(notify.enabled ? "summary.notifyOn" : "summary.notifyOff"),
        ].join(" · "),
      };
    }
  }
}

// ───────────────────────── 核对保存：影响大的改动 ─────────────────────────

export interface DeviceAgentPolicyRiskText {
  title: string;
  /** 影响几台。范围变大写「+3 台」。 */
  tablets: string;
  lines: string[];
  /** 打勾那一行的话。 */
  confirm: string;
  /** 升上去退不回来的（管家升级）用红色，并写明不能撤回。 */
  irreversible: boolean;
}

/** changes 用来把「版本安排变了」拆成看得懂的几行（只改目标版本时标题已经写明，不重复）。 */
export function describePolicyRisk(
  risk: DeviceAgentPolicyRisk,
  changes: readonly DeviceAgentPolicyChange[],
  format: DeviceAgentPolicyFormat,
): DeviceAgentPolicyRiskText {
  const { t, storeLabel } = format;
  const storeNames = (codes: readonly string[]) => joinPolicyTexts(codes.map(storeLabel), t);
  const tablets = (grows: boolean) => {
    if (risk.affected === 0) return t("review.noTablets");
    return t(grows ? "review.moreTablets" : "review.tablets", { count: risk.affected });
  };
  const result = (title: string, lines: (string | null)[], grows = false): DeviceAgentPolicyRiskText => ({
    title,
    tablets: tablets(grows),
    lines: lines.filter((line): line is string => Boolean(line)),
    confirm: t(`risk.${risk.kind}.confirm`),
    irreversible: risk.kind === "agent",
  });

  if (risk.kind === "cashierVersion") {
    const { target, window, stores, notDowngraded, affected, itemKeys } = risk;
    return result(
      target ? t("risk.cashierVersion.titleTarget", target) : t("risk.cashierVersion.title"),
      [
        ...(target
          ? []
          : changes
            .filter((change) => itemKeys.includes(change.key))
            .map((change) => t("review.labelled", { label: formatPolicyItemLabel(change, t), value: formatPolicyChange(change, format) }))),
        affected > 0 ? t("risk.cashierVersion.effect", { stores }) : t("risk.cashierVersion.noEffect"),
        window
          ? t("risk.cashierVersion.window", {
            start: formatDeviceAgentMinutes(window.startMinutes),
            end: formatDeviceAgentMinutes(window.endMinutes),
          })
          : t("risk.cashierVersion.noWindow"),
        notDowngraded > 0 ? t("risk.cashierVersion.notDowngraded", { count: notDowngraded }) : null,
      ],
    );
  }

  if (risk.kind === "kiosk" || risk.kind === "findDevice" || risk.kind === "agent") {
    const scopeLines = [
      risk.allStores ? t("risk.toAll") : null,
      risk.addedStoreCodes.length > 0 ? t("risk.added", { stores: storeNames(risk.addedStoreCodes) }) : null,
      risk.removedStoreCodes.length > 0 ? t("risk.removed", { stores: storeNames(risk.removedStoreCodes) }) : null,
    ];
    if (risk.kind === "agent") {
      const title = risk.turnedOn ? "titleOn" : risk.allStores ? "titleAll" : "title";
      return result(t(`risk.agent.${title}`), [
        // 标题已经说了「改成全部受管平板」，正文不再重复一遍。
        ...(title === "titleAll" ? scopeLines.slice(1) : scopeLines),
        risk.affected > 0
          ? t("risk.agent.effect", { stores: risk.stores, count: risk.affected, version: risk.versionCode })
          : t("risk.agent.noEffect"),
        t("risk.agent.advice"),
      ]);
    }
    const title = t(`risk.${risk.kind}.${risk.turnedOn ? "titleOn" : "title"}`);
    if (risk.kind === "findDevice") return result(title, [...scopeLines, t("risk.findDevice.effect")], !risk.turnedOn);
    return result(
      title,
      [
        ...scopeLines,
        risk.affected > 0 ? t("risk.kiosk.effect") : t("risk.kiosk.noEffect"),
        risk.forcedLock > 0 ? t("risk.kiosk.forcedLock", { count: risk.forcedLock }) : null,
        risk.forcedUnlock > 0 ? t("risk.kiosk.forcedUnlock", { count: risk.forcedUnlock }) : null,
      ],
      !risk.turnedOn,
    );
  }

  return result(t(`risk.${risk.kind}.title`), [t(`risk.${risk.kind}.effect`)]);
}
