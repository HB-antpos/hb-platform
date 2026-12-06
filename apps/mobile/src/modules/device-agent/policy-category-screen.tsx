// 策略的一个分类：顶部列出这一类要先处理的问题，中间是各行，底部是全局的保存栏。
// 弹层统一在这里打开：改完点「完成」写进草稿，不直接保存。
import { useRef, useState } from "react";
import { ScrollView, type ScrollViewInstance } from "react-native";
import { Redirect, useRouter, type Href } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { PolicyCategoryForm, usePolicyPatch, type DeviceAgentPolicySheet, type DeviceAgentPolicyStoresTarget } from "./policy-category-forms";
import {
  PolicyPhotoGuideSheet,
  PolicyReadOnlySheet,
  PolicySettingsAccessSheet,
  PolicyStoresSheet,
  PolicySystemUiSheet,
  PolicyVersionSheet,
} from "./policy-choice-sheets";
import { useDeviceAgentPolicyEditor } from "./policy-draft";
import { formatPolicyIssue, formatPolicyItemLabel } from "./policy-presentation";
import type { DeviceAgentPolicyCategory, DeviceAgentPolicyDocument } from "./policy-types";
import { PolicySaveBar, PolicyTopNotices } from "./policy-ui";
import {
  PolicyNumberSheet,
  PolicyLostPhoneSheet,
  PolicyLostTextSheet,
  PolicyStartUrlSheet,
  PolicySystemUpdateSheet,
  PolicyThresholdSheet,
  PolicyUpgradeWindowSheet,
} from "./policy-value-sheets";
import { DEVICE_AGENT_ROUTES } from "./routes";
import { DeviceAgentBanner, DeviceAgentHeader, DeviceAgentLoading, DeviceAgentMessage, deviceAgentStyles } from "./ui";

export function DeviceAgentPolicyCategoryScreen({ category }: { category: DeviceAgentPolicyCategory | null }) {
  const router = useRouter();
  const { t } = useAppTranslation("deviceAgentPolicy");
  const { canView, draft, changes, issues, loadFailed, refresh } = useDeviceAgentPolicyEditor();
  const [sheet, setSheet] = useState<DeviceAgentPolicySheet | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);

  // 没有权限、分类名不认识：回总览，由总览说明。
  if (!category || !canView) return <Redirect href={DEVICE_AGENT_ROUTES.policy as Href} />;

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(DEVICE_AGENT_ROUTES.policy as Href);
  };
  const changeCount = changes.filter((change) => change.category === category).length;
  const categoryIssues = issues.filter((issue) => issue.category === category);
  const version = draft?.base.policyVersion;

  return (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right"]}>
      <DeviceAgentHeader
        title={t(`categories.${category}`)}
        subtitle={version === undefined ? null : changeCount > 0 ? t("categoryChanged", { version, count: changeCount }) : t("version", { version })}
        onBack={goBack}
      />
      {!draft ? (
        loadFailed
          ? <DeviceAgentMessage text={t("states.loadFailed")} actionLabel={t("common:actions.refresh")} onAction={refresh} />
          : <DeviceAgentLoading />
      ) : (
        <>
          <ScrollView ref={scrollRef} contentContainerStyle={deviceAgentStyles.scrollContent}>
            <PolicyTopNotices />
            {categoryIssues.length > 0 ? (
              <DeviceAgentBanner
                tone="danger"
                title={t("issues.title", { count: categoryIssues.length })}
                lines={categoryIssues.map((issue) =>
                  t("review.labelled", { label: formatPolicyItemLabel({ key: issue.itemKey }, t), value: formatPolicyIssue(issue, t) }))}
              />
            ) : null}
            <PolicyCategoryForm
              category={category}
              document={draft.document}
              base={draft.base.document}
              latest={draft.latest}
              openSheet={setSheet}
            />
          </ScrollView>
          <PolicySaveBar category={category} onScrollTop={() => scrollRef.current?.scrollTo({ y: 0, animated: true })} />
          {sheet ? (
            <PolicySheetHost
              sheet={sheet}
              category={category}
              document={draft.document}
              base={draft.base.document}
              onClose={() => setSheet(null)}
            />
          ) : null}
        </>
      )}
    </SafeAreaView>
  );
}

const STORE_TARGETS: Record<DeviceAgentPolicyStoresTarget, { itemKey: string; read: (document: DeviceAgentPolicyDocument) => string[] }> = {
  cashierPilot: { itemKey: "cashier.pilotStoreCodes", read: (document) => document.cashier.pilotStoreCodes },
  rustdeskPilot: { itemKey: "rustdesk.pilotStoreCodes", read: (document) => document.rustdesk.pilotStoreCodes },
  agent: { itemKey: "agent.scope", read: (document) => document.agent.storeCodes },
  kiosk: { itemKey: "kiosk.scope", read: (document) => document.kiosk.storeCodes },
  findDevice: { itemKey: "findDevice.scope", read: (document) => document.findDevice.storeCodes },
};

/** 当前打开的那个字段弹层。每个弹层都只在打开时挂载，从草稿里的当前值开始。 */
function PolicySheetHost({
  sheet,
  category,
  document,
  base,
  onClose,
}: {
  sheet: DeviceAgentPolicySheet;
  category: DeviceAgentPolicyCategory;
  document: DeviceAgentPolicyDocument;
  base: DeviceAgentPolicyDocument;
  onClose: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const patch = usePolicyPatch();
  const { kiosk, findDevice: { lostNotice } } = document;

  switch (sheet.kind) {
    case "stores": {
      const target = STORE_TARGETS[sheet.target];
      return (
        <PolicyStoresSheet
          title={t(`items.${target.itemKey}`)}
          category={category}
          value={target.read(document)}
          before={target.read(base)}
          onDone={(storeCodes) => {
            if (sheet.target === "cashierPilot") patch("cashier", { pilotStoreCodes: storeCodes });
            else if (sheet.target === "rustdeskPilot") patch("rustdesk", { pilotStoreCodes: storeCodes });
            else patch(sheet.target, { storeCodes });
            onClose();
          }}
          onDismiss={onClose}
        />
      );
    }
    case "version":
      return (
        <PolicyVersionSheet
          field={sheet.field}
          value={document.cashier[sheet.field]}
          before={base.cashier[sheet.field]}
          onDone={(versionCode) => {
            patch("cashier", { [sheet.field]: versionCode });
            onClose();
          }}
          onDismiss={onClose}
        />
      );
    case "window":
      return (
        <PolicyUpgradeWindowSheet
          category={sheet.category}
          value={document[sheet.category].upgradeWindow}
          before={base[sheet.category].upgradeWindow}
          onDone={(upgradeWindow) => {
            patch(sheet.category, { upgradeWindow });
            onClose();
          }}
          onDismiss={onClose}
        />
      );
    case "number":
      return (
        <PolicyNumberSheet
          field={sheet.field}
          value={sheet.field === "kiosk.enrollGraceMinutes" ? kiosk.enrollGraceMinutes : document.battery.sampleIntervalMinutes}
          onDone={(value) => {
            if (sheet.field === "kiosk.enrollGraceMinutes") patch("kiosk", { enrollGraceMinutes: value });
            else patch("battery", { sampleIntervalMinutes: value });
            onClose();
          }}
          onDismiss={onClose}
        />
      );
    case "thresholds":
      return (
        <PolicyThresholdSheet
          group={sheet.group}
          value={document.battery.thresholds}
          onDone={(values) => {
            patch("battery", { thresholds: { ...document.battery.thresholds, ...values } });
            onClose();
          }}
          onDismiss={onClose}
        />
      );
    case "settingsAccess":
      return (
        <PolicySettingsAccessSheet
          value={kiosk.settingsAccess}
          before={base.kiosk.settingsAccess}
          onDone={(settingsAccess) => {
            patch("kiosk", { settingsAccess });
            onClose();
          }}
          onDismiss={onClose}
        />
      );
    case "systemUi":
      return (
        <PolicySystemUiSheet
          value={kiosk.systemUi}
          settingsAccess={kiosk.settingsAccess}
          onDone={(systemUi) => {
            patch("kiosk", { systemUi });
            onClose();
          }}
          onDismiss={onClose}
        />
      );
    case "startUrl":
      return (
        <PolicyStartUrlSheet
          value={kiosk.browser.startUrl}
          onDone={(startUrl) => {
            patch("kiosk", { browser: { ...kiosk.browser, startUrl } });
            onClose();
          }}
          onDismiss={onClose}
        />
      );
    case "lostPhone":
      return (
        <PolicyLostPhoneSheet
          value={lostNotice.contactPhone}
          onDone={(contactPhone) => {
            patch("findDevice", { lostNotice: { ...lostNotice, contactPhone } });
            onClose();
          }}
          onDismiss={onClose}
        />
      );
    case "lostText":
      return (
        <PolicyLostTextSheet
          kind={sheet.notice}
          value={lostNotice[sheet.notice]}
          onDone={(text) => {
            patch("findDevice", { lostNotice: { ...lostNotice, [sheet.notice]: text } });
            onClose();
          }}
          onDismiss={onClose}
        />
      );
    case "systemUpdate":
      return (
        <PolicySystemUpdateSheet
          value={document.systemUpdate}
          before={base.systemUpdate}
          onDone={(systemUpdate) => {
            patch("systemUpdate", systemUpdate);
            onClose();
          }}
          onDismiss={onClose}
        />
      );
    case "readOnly":
      return <PolicyReadOnlySheet title={sheet.title} sections={sheet.sections} onDismiss={onClose} />;
    case "photoGuide":
      return <PolicyPhotoGuideSheet onDismiss={onClose} />;
  }
}
