// 策略改动会影响哪些平板：覆盖台数、套用进度、影响大的改动（核对保存时单独成卡、逐条确认）。纯逻辑，能在 Node 下测试。
// 台数都按受管平板列表算，已吊销的不算；门店号不分大小写（与主后台一致）。
import { DEVICE_AGENT_CASHIER_PACKAGE, findDeviceAgentApp } from "./logic";
import { diffPolicyStoreCodes, getPolicyScopeExpansion, normalizePolicyStoreCode, type DeviceAgentPolicyChange } from "./policy-logic";
import { DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS } from "./policy-model";
import type {
  DeviceAgentCashierPolicy,
  DeviceAgentKioskPolicy,
  DeviceAgentPolicyDocument,
  DeviceAgentRestriction,
  DeviceAgentStoreScope,
  DeviceAgentSwitchedScope,
} from "./policy-types";
import type { DeviceAgentDevice } from "./types";

export function getActivePolicyDevices(devices: readonly DeviceAgentDevice[]): DeviceAgentDevice[] {
  return devices.filter((device) => !device.revokedAtUtc);
}

function isStoreInScope(scope: DeviceAgentStoreScope, storeCode: string): boolean {
  const normalized = normalizePolicyStoreCode(storeCode);
  return scope.allStores || scope.storeCodes.some((code) => normalizePolicyStoreCode(code) === normalized);
}

const isEnabledInScope = (scope: DeviceAgentSwitchedScope, device: DeviceAgentDevice) =>
  scope.enabled && isStoreInScope(scope, device.storeCode);

function countStores(devices: readonly DeviceAgentDevice[]): number {
  return new Set(devices.map((device) => normalizePolicyStoreCode(device.storeCode)).filter(Boolean)).size;
}

// ───────────────────────── 覆盖范围 ─────────────────────────

export interface DeviceAgentScopeCoverage {
  stores: number;
  tablets: number;
}

/** 「覆盖 N 家门店 · N 台受管平板」。指定门店时按选了几家算（不管店里有没有平板）；全部时按有受管平板的门店算。 */
export function getPolicyScopeCoverage(scope: DeviceAgentStoreScope, devices: readonly DeviceAgentDevice[]): DeviceAgentScopeCoverage {
  const covered = getActivePolicyDevices(devices).filter((device) => isStoreInScope(scope, device.storeCode));
  return {
    stores: scope.allStores ? countStores(covered) : new Set(scope.storeCodes.map(normalizePolicyStoreCode).filter(Boolean)).size,
    tablets: covered.length,
  };
}

/** 每家门店有几台受管平板（键是规范化后的门店号）。选门店时有平板的排前面并标台数。 */
export function countPolicyTabletsByStore(devices: readonly DeviceAgentDevice[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const device of getActivePolicyDevices(devices)) {
    const code = normalizePolicyStoreCode(device.storeCode);
    if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return counts;
}

/** 锁机范围以外的「本机单独设置」：覆盖台数只按门店算，这里补上范围外强制锁机、范围内强制不锁的台数。 */
export function getPolicyKioskOverrideCounts(scope: DeviceAgentStoreScope, devices: readonly DeviceAgentDevice[]) {
  const active = getActivePolicyDevices(devices);
  return {
    forcedLockOutside: active.filter((device) => device.kioskOverride === "lock" && !isStoreInScope(scope, device.storeCode)).length,
    forcedUnlockInside: active.filter((device) => device.kioskOverride === "unlock" && isStoreInScope(scope, device.storeCode)).length,
  };
}

// ───────────────────────── 套用进度 ─────────────────────────

export interface DeviceAgentPolicyProgress {
  total: number;
  applied: number;
  /** 还没套用当前版本的平板（从没套用过的也算）。 */
  pending: DeviceAgentDevice[];
}

export function getPolicyProgress(policyVersion: number, devices: readonly DeviceAgentDevice[]): DeviceAgentPolicyProgress {
  const active = getActivePolicyDevices(devices);
  const pending = active.filter((device) => (device.appliedPolicyVersion ?? 0) < policyVersion);
  return { total: active.length, applied: active.length - pending.length, pending };
}

// ───────────────────────── 每台平板按策略该怎样 ─────────────────────────

/** 总部要求这台平板锁不锁（主后台 ResolveKiosk）：总开关关着一律不锁；本机强制优先；其余跟随门店范围。 */
export function isPolicyKioskLocked(kiosk: DeviceAgentKioskPolicy, device: DeviceAgentDevice): boolean {
  if (!kiosk.enabled) return false;
  if (device.kioskOverride !== "follow") return device.kioskOverride === "lock";
  return isStoreInScope(kiosk, device.storeCode);
}

/** 这家门店的收银目标版本（主后台 ResolveCashierVersion）：试点门店取试点与全部门店版本里高的那个。没有目标返回 null。 */
export function getPolicyCashierTarget(cashier: DeviceAgentCashierPolicy, storeCode: string): number | null {
  if (!cashier.enabled) return null;
  const pilot = cashier.pilotVersionCode;
  if (pilot === null || !isStoreInScope({ allStores: false, storeCodes: cashier.pilotStoreCodes }, storeCode)) {
    return cashier.targetVersionCode;
  }
  return Math.max(pilot, cashier.targetVersionCode ?? 0);
}

// ───────────────────────── 影响大的改动 ─────────────────────────

interface RiskBase {
  /** 影响几台（每种风险各自的口径，见下）。 */
  affected: number;
  /** 这张卡已经说清楚的改动项，「其他改动」里不再重复列。 */
  itemKeys: string[];
}

interface ScopeRisk extends RiskBase {
  turnedOn: boolean;
  allStores: boolean;
  addedStoreCodes: string[];
  removedStoreCodes: string[];
}

export type DeviceAgentPolicyRisk =
  /** 锁机打开或范围变大；affected = 原来不锁、保存后要锁的台数（算上本机强制锁机 / 强制不锁）。 */
  | (ScopeRisk & { kind: "kiosk"; forcedLock: number; forcedUnlock: number })
  /** 收银 App 的版本安排变了；affected = 会升级或新装的台数。升上去退不回来。 */
  | (RiskBase & {
    kind: "cashierVersion";
    stores: number;
    /** 已装了比新目标更高的版本，不会退回。 */
    notDowngraded: number;
    /** 只改了「全部门店的目标版本」时给出前后版本，标题直接写「20 → 22」。 */
    target: { from: number; to: number } | null;
    window: { startMinutes: number; endMinutes: number } | null;
  })
  /** 关掉升级时间段：拿到新版就立即升级，会打断收银 / 远程协助。 */
  | (RiskBase & { kind: "cashierAnyTime" | "rustdeskAnyTime" | "rustdeskReinstall" | "systemUpdateAutomatic" })
  /** 查找设备范围变大；affected = 新开始上报位置的台数。 */
  | (ScopeRisk & { kind: "findDevice" })
  /** 管家自升级范围变大，不能撤回；affected = 会升到新版管家的台数，保存时要输入这个数。 */
  | (ScopeRisk & { kind: "agent"; stores: number; versionCode: number | null });

export type DeviceAgentPolicyRiskKind = DeviceAgentPolicyRisk["kind"];

function describeScope(before: DeviceAgentSwitchedScope, after: DeviceAgentSwitchedScope, keyPrefix: string, changed: Set<string>) {
  const expansion = getPolicyScopeExpansion(before, after);
  const turnedOn = after.enabled && !before.enabled;
  if (!turnedOn && !expansion) return null;
  return {
    turnedOn,
    allStores: expansion?.allStores ?? false,
    addedStoreCodes: expansion?.addedStoreCodes ?? [],
    removedStoreCodes: before.enabled && !before.allStores && !after.allStores
      ? diffPolicyStoreCodes(before.storeCodes, after.storeCodes).removed
      : [],
    itemKeys: [`${keyPrefix}.enabled`, `${keyPrefix}.scope`].filter((key) => changed.has(key)),
  };
}

const CASHIER_VERSION_KEYS = ["cashier.enabled", "cashier.targetVersionCode", "cashier.pilotVersionCode", "cashier.pilotStoreCodes"];

/** 这次改动里影响大的几件事，按界面顺序。changes 是 base → next 的改动清单。 */
export function getPolicyRisks(
  base: DeviceAgentPolicyDocument,
  next: DeviceAgentPolicyDocument,
  changes: readonly DeviceAgentPolicyChange[],
  devices: readonly DeviceAgentDevice[],
  availableAgentVersionCode: number | null,
): DeviceAgentPolicyRisk[] {
  const active = getActivePolicyDevices(devices);
  const changed = new Set(changes.map((change) => change.key));
  const risks: DeviceAgentPolicyRisk[] = [];

  // 收银 App 的版本安排：按每台平板保存前后的实际目标版本算，试点门店和全部门店混在一起也不会算错。
  const versionKeys = CASHIER_VERSION_KEYS.filter((key) => changed.has(key));
  if (next.cashier.enabled && versionKeys.length > 0) {
    const retargeted = active.filter((device) =>
      getPolicyCashierTarget(next.cashier, device.storeCode) !== getPolicyCashierTarget(base.cashier, device.storeCode));
    const installed = (device: DeviceAgentDevice) => findDeviceAgentApp(device, DEVICE_AGENT_CASHIER_PACKAGE)?.installedVersionCode ?? null;
    const target = (device: DeviceAgentDevice) => getPolicyCashierTarget(next.cashier, device.storeCode);
    const upgrading = retargeted.filter((device) => (target(device) ?? 0) > (installed(device) ?? 0));
    const { targetVersionCode: from } = base.cashier;
    const { targetVersionCode: to, upgradeWindow } = next.cashier;
    risks.push({
      kind: "cashierVersion",
      affected: upgrading.length,
      stores: countStores(upgrading),
      notDowngraded: retargeted.filter((device) => {
        const wanted = target(device);
        return wanted !== null && (installed(device) ?? 0) > wanted;
      }).length,
      target: versionKeys.length === 1 && versionKeys[0] === "cashier.targetVersionCode" && from !== null && to !== null ? { from, to } : null,
      window: upgradeWindow.enabled && upgradeWindow.startMinutes !== null && upgradeWindow.endMinutes !== null
        ? { startMinutes: upgradeWindow.startMinutes, endMinutes: upgradeWindow.endMinutes }
        : null,
      itemKeys: versionKeys,
    });
  }
  if (next.cashier.enabled && base.cashier.upgradeWindow.enabled && !next.cashier.upgradeWindow.enabled) {
    risks.push({ kind: "cashierAnyTime", affected: active.length, itemKeys: ["cashier.upgradeWindow"] });
  }

  // 远程协助
  if (next.rustdesk.enabled && base.rustdesk.upgradeWindow.enabled && !next.rustdesk.upgradeWindow.enabled) {
    risks.push({ kind: "rustdeskAnyTime", affected: active.length, itemKeys: ["rustdesk.upgradeWindow"] });
  }
  const reinstalls = ({ rustdesk }: DeviceAgentPolicyDocument) => rustdesk.enabled && rustdesk.reinstallIfForeignInstaller;
  if (reinstalls(next) && !reinstalls(base)) {
    risks.push({
      kind: "rustdeskReinstall",
      affected: active.length,
      itemKeys: ["rustdesk.reinstallIfForeignInstaller"].filter((key) => changed.has(key)),
    });
  }

  // 管家自升级：安卓不允许降级，升坏了没有回退办法。
  const agentScope = describeScope(base.agent, next.agent, "agent", changed);
  if (agentScope) {
    const upgrading = active.filter((device) =>
      isEnabledInScope(next.agent, device)
      && !isEnabledInScope(base.agent, device)
      && availableAgentVersionCode !== null
      && (device.agentVersionCode ?? 0) < availableAgentVersionCode);
    risks.push({
      kind: "agent",
      ...agentScope,
      affected: upgrading.length,
      stores: countStores(upgrading),
      versionCode: availableAgentVersionCode,
    });
  }

  // 锁机：按每台平板实际会不会锁算，本机强制锁机 / 强制不锁都算进去。
  const newlyLocked = active.filter((device) => isPolicyKioskLocked(next.kiosk, device) && !isPolicyKioskLocked(base.kiosk, device));
  const kioskScope = describeScope(base.kiosk, next.kiosk, "kiosk", changed);
  if (kioskScope) {
    risks.push({
      kind: "kiosk",
      ...kioskScope,
      affected: newlyLocked.length,
      forcedLock: newlyLocked.filter((device) => device.kioskOverride === "lock").length,
      forcedUnlock: active.filter((device) =>
        device.kioskOverride === "unlock" && isEnabledInScope(next.kiosk, device) && !isEnabledInScope(base.kiosk, device)).length,
    });
  }

  if (next.systemUpdate.type === "automatic" && base.systemUpdate.type !== "automatic") {
    risks.push({ kind: "systemUpdateAutomatic", affected: active.length, itemKeys: ["systemUpdate"] });
  }

  // 查找设备：范围内的平板开始上报位置，要先在平板上贴告示。
  const findScope = describeScope(base.findDevice, next.findDevice, "findDevice", changed);
  if (findScope) {
    risks.push({
      kind: "findDevice",
      ...findScope,
      affected: active.filter((device) => isEnabledInScope(next.findDevice, device) && !isEnabledInScope(base.findDevice, device)).length,
    });
  }
  return risks;
}

/** 只有「管家自升级范围变大」要输入台数确认；没有平板会升级时没数可输，改成打勾。 */
export function isPolicyRiskCountRequired(risk: DeviceAgentPolicyRisk): boolean {
  return risk.kind === "agent" && risk.affected > 0;
}

/** 完整放行系统设置时「强烈建议」却没开的限制项。不拦保存，核对时列出来。 */
export function getMissingRecommendedRestrictions({ kiosk, restrictions }: DeviceAgentPolicyDocument): DeviceAgentRestriction[] {
  if (!kiosk.enabled || kiosk.settingsAccess !== "full") return [];
  return DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS.filter((item) => !restrictions.includes(item));
}

/**
 * 保存任何新版都会顺带重新锁上的平板：用应答码临时解除、或桌面页崩溃后自己解除了锁机，
 * 管家在策略版本变化后会结束解除。正在店里处理故障时，这一条必须让保存的人知道。
 */
export function getRelockedPolicyDevices(next: DeviceAgentPolicyDocument, devices: readonly DeviceAgentDevice[]): DeviceAgentDevice[] {
  return getActivePolicyDevices(devices).filter((device) =>
    (device.kioskState === "SUSPENDED" || device.kioskState === "SELF_RELEASED") && isPolicyKioskLocked(next.kiosk, device));
}
