// 策略 7 个分类各自有哪些行。开关直接改草稿；要选、要填的交给页面打开弹层（openSheet）。
// 手机上不给改的（权限名、包名、网站名单、拍照范围）只读显示，保存时原样带回。
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { Icon, Text } from "react-native-paper";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import {
  DEVICE_AGENT_LOST_NOTICE_FIELDS,
  DEVICE_AGENT_LOST_NOTICE_KINDS,
  type DeviceAgentLostNoticeKind,
} from "./lost-notice";
import { useDeviceAgentPolicyEditor } from "./policy-draft";
import { getPolicyKioskOverrideCounts } from "./policy-impact";
import { getPolicyItemValue, getRequiredKioskRestrictions } from "./policy-logic";
import {
  DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS,
  DEVICE_AGENT_BATTERY_THRESHOLD_SPECS,
  DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS,
  DEVICE_AGENT_KIOSK_REQUIRED_RESTRICTIONS,
  DEVICE_AGENT_OTHER_RESTRICTIONS,
  DEVICE_AGENT_RESTRICTIONS,
  type DeviceAgentBatteryThresholdGroupKey,
} from "./policy-model";
import { formatPolicyNumber, formatPolicyTimeRange, formatPolicyValue, formatPolicyWindowHint, joinPolicyTexts } from "./policy-presentation";
import type {
  DeviceAgentPolicy,
  DeviceAgentPolicyCategory,
  DeviceAgentPolicyDocument,
  DeviceAgentRestriction,
} from "./policy-types";
import {
  PolicyCard,
  PolicyInfoRow,
  PolicyScopeCard,
  PolicySectionTitle,
  PolicySwitchRow,
  PolicyTextButton,
  PolicyValueRow,
  usePolicyFormat,
} from "./policy-ui";
import type { DeviceAgentPolicyNumberField } from "./policy-value-sheets";
import { buildDeviceAgentPolicyCategoryHref } from "./routes";
import { DeviceAgentBanner, HintText } from "./ui";

/** 哪几份名单能在手机上改门店。 */
export type DeviceAgentPolicyStoresTarget = "cashierPilot" | "rustdeskPilot" | "agent" | "kiosk" | "findDevice";

export type DeviceAgentPolicySheet =
  | { kind: "stores"; target: DeviceAgentPolicyStoresTarget }
  | { kind: "version"; field: "targetVersionCode" | "pilotVersionCode" }
  | { kind: "window"; category: "cashier" | "rustdesk" }
  | { kind: "number"; field: DeviceAgentPolicyNumberField }
  | { kind: "thresholds"; group: DeviceAgentBatteryThresholdGroupKey }
  | { kind: "readOnly"; title: string; sections: { label: string | null; items: string[] }[] }
  | { kind: "lostText"; notice: DeviceAgentLostNoticeKind }
  | { kind: "settingsAccess" | "systemUi" | "startUrl" | "systemUpdate" | "photoGuide" | "lostPhone" };

interface FormProps {
  document: DeviceAgentPolicyDocument;
  /** 底稿（草稿是在它上面改的）：标「新增」、判断拍照原来开没开。 */
  base: DeviceAgentPolicyDocument;
  /** 最近读到的一版：服务器上有没有安装包看它。 */
  latest: DeviceAgentPolicy;
  openSheet: (sheet: DeviceAgentPolicySheet) => void;
}

type PolicySection = Exclude<keyof DeviceAgentPolicyDocument, "restrictions">;

/** 改一节里的几个字段。 */
export function usePolicyPatch() {
  const { update } = useDeviceAgentPolicyEditor();
  return <K extends PolicySection>(section: K, values: Partial<DeviceAgentPolicyDocument[K]>) =>
    update((document) => ({ ...document, [section]: { ...document[section], ...values } }));
}

/** 某个改动项当前的值写成一行字。 */
function useValueText(document: DeviceAgentPolicyDocument) {
  const format = usePolicyFormat();
  return (key: string) => {
    const value = getPolicyItemValue(document, key);
    return value ? formatPolicyValue(value, key, format) : "";
  };
}

export function PolicyCategoryForm({ category, ...props }: FormProps & { category: DeviceAgentPolicyCategory }) {
  switch (category) {
    case "cashier":
      return <CashierForm {...props} />;
    case "rustdesk":
      return <RustdeskForm {...props} />;
    case "agent":
      return <AgentForm {...props} />;
    case "kiosk":
      return <KioskForm {...props} />;
    case "system":
      return <SystemForm {...props} />;
    case "findDevice":
      return <FindDeviceForm {...props} />;
    case "battery":
      return <BatteryForm {...props} />;
  }
}

// ───────────────────────── 收银 App / 远程协助 ─────────────────────────

/**
 * 「只在指定时间段升级」开关 + 时间段（收银与远程协助共用）。
 * 从关到开直接打开时间弹层：点了「完成」才算打开，取消就还是关着，不会留下一个没填时间的开关。
 */
function useUpgradeWindowRows(category: "cashier" | "rustdesk", { document, openSheet }: FormProps): ReactNode[] {
  const { t } = usePolicyFormat();
  const patch = usePolicyPatch();
  const window = document[category].upgradeWindow;
  const itemKeys = [`${category}.upgradeWindow`];
  const openWindow = () => openSheet({ kind: "window", category });
  return [
    <PolicySwitchRow
      key="switch"
      itemKeys={itemKeys}
      value={window.enabled}
      onChange={(enabled) => {
        if (enabled) openWindow();
        else patch(category, { upgradeWindow: { enabled: false, startMinutes: null, endMinutes: null } });
      }}
    />,
    window.enabled ? (
      <PolicyValueRow
        key="window"
        itemKeys={itemKeys}
        before={null}
        label={t("windowSheet.title")}
        hint={formatPolicyWindowHint(window.startMinutes, window.endMinutes, t)}
        value={formatPolicyTimeRange(window.startMinutes, window.endMinutes)}
        onPress={openWindow}
      />
    ) : null,
  ];
}

function CashierForm(props: FormProps) {
  const { document, openSheet } = props;
  const { t } = usePolicyFormat();
  const patch = usePolicyPatch();
  const valueText = useValueText(document);
  const windowRows = useUpgradeWindowRows("cashier", props);
  const { cashier } = document;
  return (
    <>
      <PolicyCard>
        <PolicySwitchRow itemKeys={["cashier.enabled"]} value={cashier.enabled} onChange={(enabled) => patch("cashier", { enabled })} />
      </PolicyCard>
      <PolicySectionTitle title={t("sections.versions")} />
      <PolicyCard>
        <PolicyValueRow
          itemKeys={["cashier.targetVersionCode"]}
          value={valueText("cashier.targetVersionCode")}
          onPress={() => openSheet({ kind: "version", field: "targetVersionCode" })}
        />
        <PolicyValueRow
          itemKeys={["cashier.pilotVersionCode"]}
          hint={t("hints.pilotVersion")}
          value={valueText("cashier.pilotVersionCode")}
          onPress={() => openSheet({ kind: "version", field: "pilotVersionCode" })}
        />
        <PolicyValueRow
          itemKeys={["cashier.pilotStoreCodes"]}
          value={valueText("cashier.pilotStoreCodes")}
          onPress={() => openSheet({ kind: "stores", target: "cashierPilot" })}
        />
      </PolicyCard>
      <PolicySectionTitle title={t("sections.install")} />
      <PolicyCard>
        {windowRows}
        <PolicySwitchRow
          itemKeys={["cashier.blockUninstall"]}
          value={cashier.blockUninstall}
          onChange={(blockUninstall) => patch("cashier", { blockUninstall })}
        />
        <PolicyInfoRow
          label={t("items.cashier.runtimePermissions")}
          hint={t("row.webOnlyValue", { value: valueText("cashier.runtimePermissions") })}
          onPress={() => openSheet({
            kind: "readOnly",
            title: t("items.cashier.runtimePermissions"),
            sections: [{ label: null, items: cashier.runtimePermissions }],
          })}
        />
      </PolicyCard>
      <DeviceAgentBanner
        tone={cashier.upgradeWindow.enabled ? "info" : "warn"}
        title={t("hints.cashierUpgradeTitle")}
        lines={[t(cashier.upgradeWindow.enabled ? "hints.cashierWindowOn" : "hints.cashierWindowOff")]}
      />
    </>
  );
}

function RustdeskForm(props: FormProps) {
  const { document, latest, openSheet } = props;
  const { t } = usePolicyFormat();
  const patch = usePolicyPatch();
  const valueText = useValueText(document);
  const windowRows = useUpgradeWindowRows("rustdesk", props);
  const { rustdesk } = document;
  const stable = latest.availableRustdeskVersionCode;
  return (
    <>
      <PolicyCard>
        <PolicySwitchRow
          itemKeys={["rustdesk.enabled"]}
          value={rustdesk.enabled}
          disabled={stable === null && !rustdesk.enabled}
          hint={stable === null
            ? t("hints.rustdeskMissing")
            : t("hints.rustdeskPackages", { stable, pilot: latest.availableRustdeskPilotVersionCode ?? t("hints.pilotPackageNone") })}
          onChange={(enabled) => patch("rustdesk", { enabled })}
        />
        <PolicyValueRow
          itemKeys={["rustdesk.pilotStoreCodes"]}
          hint={t("hints.rustdeskPilot")}
          value={valueText("rustdesk.pilotStoreCodes")}
          onPress={() => openSheet({ kind: "stores", target: "rustdeskPilot" })}
        />
      </PolicyCard>
      <PolicySectionTitle title={t("sections.install")} />
      <PolicyCard>
        {windowRows}
        <PolicySwitchRow
          itemKeys={["rustdesk.blockUninstall"]}
          value={rustdesk.blockUninstall}
          onChange={(blockUninstall) => patch("rustdesk", { blockUninstall })}
        />
        <PolicySwitchRow
          itemKeys={["rustdesk.reinstallIfForeignInstaller"]}
          hint={t("hints.reinstall")}
          value={rustdesk.reinstallIfForeignInstaller}
          onChange={(reinstallIfForeignInstaller) => patch("rustdesk", { reinstallIfForeignInstaller })}
        />
      </PolicyCard>
      <DeviceAgentBanner
        tone={rustdesk.upgradeWindow.enabled ? "info" : "warn"}
        title={t("hints.rustdeskUpgradeTitle")}
        lines={[t(rustdesk.upgradeWindow.enabled ? "hints.cashierWindowOn" : "hints.rustdeskWindowOff")]}
      />
    </>
  );
}

// ───────────────────────── 设备管家升级 ─────────────────────────

function AgentForm({ document, base, latest, openSheet }: FormProps) {
  const { t } = usePolicyFormat();
  const patch = usePolicyPatch();
  const { agent } = document;
  const version = latest.availableAgentVersionCode;
  return (
    <>
      <PolicyCard>
        <PolicySwitchRow
          itemKeys={["agent.enabled"]}
          value={agent.enabled}
          disabled={version === null && !agent.enabled}
          hint={t("hints.agentEnabled")}
          onChange={(enabled) => patch("agent", { enabled })}
        />
      </PolicyCard>
      <PolicyScopeCard
        itemKey="agent.scope"
        scope={agent}
        before={base.agent}
        emptyHint={t("scope.empty")}
        onChange={(scope) => patch("agent", scope)}
        onEditStores={() => openSheet({ kind: "stores", target: "agent" })}
      />
      {version === null ? (
        <DeviceAgentBanner tone="warn" title={t("hints.agentMissing")} />
      ) : (
        <DeviceAgentBanner tone="info" title={t("hints.agentPackage", { version })} lines={[t("hints.agentPackageContent")]} />
      )}
    </>
  );
}

// ───────────────────────── 锁机 ─────────────────────────

/** 启用锁机的前提：收银由管家安装、必选的限制项开着。缺哪条写哪条，点一下去对应的分类。 */
function KioskPrerequisites({ document }: { document: DeviceAgentPolicyDocument }) {
  const router = useRouter();
  const { t } = usePolicyFormat();
  // 锁机还没开时也按「开了会怎样」算，先把缺的补齐再打开。
  const required = getRequiredKioskRestrictions({ ...document, kiosk: { ...document.kiosk, enabled: true } });
  const missing: { label: string; category: DeviceAgentPolicyCategory }[] = [
    ...(document.cashier.enabled ? [] : [{ label: t("prereq.cashier"), category: "cashier" as const }]),
    ...required
      .filter((name) => !document.restrictions.includes(name))
      .map((name) => ({ label: t(`items.restrictions.${name}`), category: "system" as const })),
  ];
  if (missing.length === 0) {
    return (
      <View style={[styles.prereq, styles.prereqOk]} accessible>
        <Icon source="check-circle" size={18} color={HB_COLORS.success} />
        <View style={styles.flex}>
          <Text style={[styles.prereqTitle, { color: HB_COLORS.success }]}>{t("prereq.ok")}</Text>
          <Text style={styles.prereqText}>
            {t("prereq.okLine", { restrictions: joinPolicyTexts(required.map((name) => t(`items.restrictions.${name}`)), t) })}
          </Text>
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.prereq, styles.prereqMissing]}>
      <Icon source="alert-outline" size={18} color={HB_COLORS.warning} />
      <View style={styles.flex}>
        <Text style={[styles.prereqTitle, { color: HB_COLORS.warning }]}>{t("prereq.missing", { count: missing.length })}</Text>
        {missing.map((item) => (
          <Pressable
            key={item.label}
            accessibilityRole="button"
            accessibilityLabel={`${item.label}，${t(`categories.${item.category}`)}`}
            hitSlop={4}
            onPress={() => router.push(buildDeviceAgentPolicyCategoryHref(item.category) as Href)}
            style={({ pressed }) => [styles.prereqLink, pressed && styles.pressed]}
          >
            <Text style={[styles.prereqText, styles.flex]}>{item.label}</Text>
            <Icon source="chevron-right" size={18} color={HB_COLORS.textSecondary} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function KioskForm({ document, base, openSheet }: FormProps) {
  const { devices } = useDeviceAgentPolicyEditor();
  const { t } = usePolicyFormat();
  const patch = usePolicyPatch();
  const valueText = useValueText(document);
  const { kiosk } = document;
  // 覆盖台数只按门店算；平板详情里单独设过「强制锁机 / 强制不锁」的在这里补一句。
  const overrides = getPolicyKioskOverrideCounts(kiosk, devices ?? []);
  const advanced = [
    { label: t("items.kiosk.browser.allowedUrls"), items: kiosk.browser.allowedUrls },
    { label: t("items.kiosk.browser.packageName"), items: kiosk.browser.packageName ? [kiosk.browser.packageName] : [] },
    { label: t("items.kiosk.extraPackages"), items: kiosk.extraPackages },
    { label: t("items.kiosk.maintenancePackages"), items: kiosk.maintenancePackages },
  ];
  return (
    <>
      <PolicyCard>
        <PolicySwitchRow
          itemKeys={["kiosk.enabled"]}
          hint={t("hints.kioskEnabled")}
          value={kiosk.enabled}
          onChange={(enabled) => patch("kiosk", { enabled })}
        />
        <KioskPrerequisites document={document} />
      </PolicyCard>
      <PolicyScopeCard
        itemKey="kiosk.scope"
        scope={kiosk}
        before={base.kiosk}
        emptyHint={t("hints.kioskEmptyScope")}
        notes={[
          overrides.forcedLockOutside > 0 ? t("hints.kioskForcedLockOutside", { count: overrides.forcedLockOutside }) : null,
          overrides.forcedUnlockInside > 0 ? t("hints.kioskForcedUnlockInside", { count: overrides.forcedUnlockInside }) : null,
        ]}
        onChange={(scope) => patch("kiosk", scope)}
        onEditStores={() => openSheet({ kind: "stores", target: "kiosk" })}
      />
      <PolicySectionTitle title={t("sections.staffAccess")} />
      <PolicyCard>
        <PolicyValueRow
          itemKeys={["kiosk.settingsAccess"]}
          value={valueText("kiosk.settingsAccess")}
          onPress={() => openSheet({ kind: "settingsAccess" })}
        />
        <PolicyValueRow
          itemKeys={["kiosk.systemUi"]}
          value={t("values.count", { count: kiosk.systemUi.length })}
          onPress={() => openSheet({ kind: "systemUi" })}
        />
        <PolicySwitchRow
          itemKeys={["kiosk.autoLaunchCashier"]}
          value={kiosk.autoLaunchCashier}
          onChange={(autoLaunchCashier) => patch("kiosk", { autoLaunchCashier })}
        />
        <PolicyValueRow
          itemKeys={["kiosk.enrollGraceMinutes"]}
          value={valueText("kiosk.enrollGraceMinutes")}
          onPress={() => openSheet({ kind: "number", field: "kiosk.enrollGraceMinutes" })}
        />
      </PolicyCard>
      <PolicySectionTitle title={t("sections.browserAndDebugging")} />
      <PolicyCard>
        <PolicySwitchRow
          itemKeys={["kiosk.browser.enabled"]}
          value={kiosk.browser.enabled}
          onChange={(enabled) => patch("kiosk", { browser: { ...kiosk.browser, enabled } })}
        />
        <PolicyValueRow
          itemKeys={["kiosk.browser.startUrl"]}
          value={valueText("kiosk.browser.startUrl")}
          onPress={() => openSheet({ kind: "startUrl" })}
        />
        <PolicySwitchRow
          itemKeys={["kiosk.blockDebugging"]}
          hint={t("hints.blockDebugging")}
          value={kiosk.blockDebugging}
          onChange={(blockDebugging) => patch("kiosk", { blockDebugging })}
        />
        <PolicyInfoRow
          label={t("sections.readOnlyItems")}
          hint={t("row.webOnlyValue", { value: t("values.count", { count: advanced.length }) })}
          onPress={() => openSheet({ kind: "readOnly", title: t("sections.readOnlyItems"), sections: advanced })}
        />
      </PolicyCard>
    </>
  );
}

// ───────────────────────── 屏幕与系统 ─────────────────────────

function SystemForm({ document, openSheet }: FormProps) {
  const { canEdit, update } = useDeviceAgentPolicyEditor();
  const { t } = usePolicyFormat();
  const patch = usePolicyPatch();
  const valueText = useValueText(document);
  const { screen, restrictions } = document;
  const required = getRequiredKioskRestrictions(document);

  const setRestrictions = (names: readonly DeviceAgentRestriction[], on: boolean) =>
    update((current) => ({
      ...current,
      restrictions: on
        ? [...current.restrictions, ...names.filter((name) => !current.restrictions.includes(name))]
        : current.restrictions.filter((name) => !names.includes(name)),
    }));
  // 锁机开着时必选的两条关不掉；没开着时（或刚被改成必选、还没打开）都能打开。
  const restrictionRow = (name: DeviceAgentRestriction, tag?: string) => {
    const on = restrictions.includes(name);
    return (
      <PolicySwitchRow
        key={name}
        itemKeys={[`restrictions.${name}`]}
        tag={tag ? { tone: "danger", label: tag } : null}
        value={on}
        disabled={on && required.includes(name)}
        onChange={(value) => setRestrictions([name], value)}
      />
    );
  };

  return (
    <>
      <PolicySectionTitle title={t("sections.screen")} />
      <PolicyCard>
        <PolicySwitchRow
          itemKeys={["screen.keyguardDisabled"]}
          hint={t("hints.keyguard")}
          value={screen.keyguardDisabled}
          onChange={(keyguardDisabled) => patch("screen", { keyguardDisabled })}
        />
        <PolicySwitchRow
          itemKeys={["screen.stayOnWhilePluggedIn"]}
          value={screen.stayOnWhilePluggedIn}
          onChange={(stayOnWhilePluggedIn) => patch("screen", { stayOnWhilePluggedIn })}
        />
      </PolicyCard>
      <PolicySectionTitle title={t("sections.systemUpdate")} />
      <PolicyCard>
        <PolicyValueRow
          itemKeys={["systemUpdate"]}
          label={t("sections.systemUpdateMode")}
          value={valueText("systemUpdate")}
          onPress={() => openSheet({ kind: "systemUpdate" })}
        />
      </PolicyCard>
      <PolicySectionTitle
        title={t("sections.restrictions")}
        right={t("sections.restrictionsOn", {
          on: DEVICE_AGENT_RESTRICTIONS.filter((name) => restrictions.includes(name)).length,
          total: DEVICE_AGENT_RESTRICTIONS.length,
        })}
      />
      <PolicyCard>
        {DEVICE_AGENT_KIOSK_REQUIRED_RESTRICTIONS.map((name) =>
          restrictionRow(name, t(name === "no_safe_boot" ? "tags.required" : "tags.requiredFullSettings")))}
      </PolicyCard>
      <View style={styles.cardNote}>
        <HintText>{t("hints.requiredRestrictions")}</HintText>
      </View>
      <PolicySectionTitle
        title={t("sections.recommended")}
        right={canEdit && DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS.some((name) => !restrictions.includes(name)) ? (
          <PolicyTextButton label={t("sections.openAll")} onPress={() => setRestrictions(DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS, true)} />
        ) : null}
      />
      <PolicyCard>{DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS.map((name) => restrictionRow(name))}</PolicyCard>
      <PolicySectionTitle title={t("sections.others")} />
      <PolicyCard>{DEVICE_AGENT_OTHER_RESTRICTIONS.map((name) => restrictionRow(name))}</PolicyCard>
    </>
  );
}

// ───────────────────────── 查找设备 ─────────────────────────

function FindDeviceForm({ document, base, openSheet }: FormProps) {
  const { storeLabel } = useDeviceAgentPolicyEditor();
  const { t } = usePolicyFormat();
  const patch = usePolicyPatch();
  const valueText = useValueText(document);
  const { findDevice } = document;
  const { photo } = findDevice;
  // 远程拍照：只有已保存的版本本来就开着，才能在这里关掉（保存前还能拨回去）；原来关着就动不了。
  const photoWasOn = base.findDevice.photo.enabled;
  const openPhotoDetails = () => openSheet({
    kind: "readOnly",
    title: t("sections.photo"),
    sections: [
      { label: t("items.findDevice.photo.scope"), items: photo.allStores ? [t("scope.all")] : photo.storeCodes.map(storeLabel) },
      { label: t("items.findDevice.photo.noticeAfterCapture"), items: [valueText("findDevice.photo.noticeAfterCapture"), t("hints.photoNotice")] },
    ],
  });
  return (
    <>
      <PolicyCard>
        <PolicySwitchRow
          itemKeys={["findDevice.enabled"]}
          hint={t("hints.findDevice")}
          value={findDevice.enabled}
          onChange={(enabled) => patch("findDevice", { enabled })}
        />
      </PolicyCard>
      <PolicyScopeCard
        itemKey="findDevice.scope"
        scope={findDevice}
        before={base.findDevice}
        emptyHint={t("scope.empty")}
        onChange={(scope) => patch("findDevice", scope)}
        onEditStores={() => openSheet({ kind: "stores", target: "findDevice" })}
      />
      <DeviceAgentBanner tone="info" title={t("hints.findNotice")} lines={[t("hints.findNoticeContent")]} />
      <PolicySectionTitle title={t("sections.photo")} />
      <PolicyCard>
        <PolicySwitchRow
          itemKeys={["findDevice.photo.enabled"]}
          hint={t(photoWasOn ? "hints.photoOnOnPhone" : "hints.photoOffOnPhone")}
          value={photo.enabled}
          disabled={!photoWasOn && !photo.enabled}
          onChange={(enabled) => patch("findDevice", { photo: { ...photo, enabled } })}
        />
        <PolicyInfoRow locked={false} label={t("hints.photoGuide")} hint={t("hints.photoGuideHint")} onPress={() => openSheet({ kind: "photoGuide" })} />
        <PolicyInfoRow
          label={t("items.findDevice.photo.scope")}
          hint={t("row.webOnlyValue", { value: valueText("findDevice.photo.scope") })}
          onPress={openPhotoDetails}
        />
        <PolicyInfoRow
          label={t("items.findDevice.photo.noticeAfterCapture")}
          hint={t("row.webOnlyValue", { value: valueText("findDevice.photo.noticeAfterCapture") })}
          onPress={openPhotoDetails}
        />
      </PolicyCard>
      <PolicySectionTitle title={t("groups.lostNotice.title")} />
      <PolicyCard>
        <PolicyValueRow
          itemKeys={["findDevice.lostNotice.contactPhone"]}
          value={valueText("findDevice.lostNotice.contactPhone")}
          onPress={() => openSheet({ kind: "lostPhone" })}
        />
        {/* 一套文字一行：右边写中文标题，三项里改了哪项都算这一行改了。 */}
        {DEVICE_AGENT_LOST_NOTICE_KINDS.map((kind) => (
          <PolicyValueRow
            key={kind}
            itemKeys={DEVICE_AGENT_LOST_NOTICE_FIELDS.map((field) => `findDevice.lostNotice.${kind}.${field}`)}
            label={t(`groups.lostNotice.${kind}`)}
            hint={t(`hints.lostNotice.${kind}`)}
            before={base.findDevice.lostNotice[kind].titleZh}
            value={findDevice.lostNotice[kind].titleZh}
            onPress={() => openSheet({ kind: "lostText", notice: kind })}
          />
        ))}
      </PolicyCard>
      <HintText>{t("hints.lostNotice.note")}</HintText>
    </>
  );
}

// ───────────────────────── 电池 ─────────────────────────

function BatteryForm({ document, base, openSheet }: FormProps) {
  const { t } = usePolicyFormat();
  const patch = usePolicyPatch();
  const valueText = useValueText(document);
  const { battery } = document;
  const groupText = (source: DeviceAgentPolicyDocument, fields: (typeof DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS)[number]["fields"]) =>
    fields.map((field) => formatPolicyNumber(source.battery.thresholds[field], DEVICE_AGENT_BATTERY_THRESHOLD_SPECS[field].unit, t)).join(" / ");
  return (
    <>
      <PolicySectionTitle title={t("sections.sampleAndNotify")} />
      <PolicyCard>
        <PolicyValueRow
          itemKeys={["battery.sampleIntervalMinutes"]}
          hint={t("hints.sample")}
          value={valueText("battery.sampleIntervalMinutes")}
          onPress={() => openSheet({ kind: "number", field: "battery.sampleIntervalMinutes" })}
        />
        <PolicySwitchRow
          itemKeys={["battery.notify.enabled"]}
          hint={t("hints.notify")}
          value={battery.notify.enabled}
          onChange={(enabled) => patch("battery", { notify: { enabled } })}
        />
      </PolicyCard>
      <PolicySectionTitle title={t("sections.thresholds")} />
      <PolicyCard>
        {DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS.map((group) => (
          <PolicyValueRow
            key={group.key}
            itemKeys={group.fields.map((field) => `battery.thresholds.${field}`)}
            label={t(`thresholdGroups.${group.key}.title`)}
            before={groupText(base, group.fields)}
            value={groupText(document, group.fields)}
            onPress={() => openSheet({ kind: "thresholds", group: group.key })}
          />
        ))}
      </PolicyCard>
      <View style={styles.cardNote}>
        <HintText>{t("hints.thresholds")}</HintText>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  flex: { flex: 1, minWidth: 0 },
  prereq: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.xs, paddingHorizontal: 14, paddingVertical: 10 },
  prereqOk: { backgroundColor: "#F3FBF6" },
  prereqMissing: { backgroundColor: "#FFFAEB" },
  prereqTitle: { fontSize: 13, lineHeight: 19, fontWeight: "700" },
  prereqText: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textPrimary },
  prereqLink: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xxs, minHeight: 36 },
  // 卡片下面的小字贴近它说明的卡片。
  cardNote: { marginTop: -HB_SPACING.xxs, paddingHorizontal: HB_SPACING.xxs },
});
