import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Chip, Text } from "react-native-paper";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { sortStoresByName } from "@/shared/utils/name-sort";
import {
  androidNativeFormFrom,
  buildAndroidNativeConfirmation,
  diffAndroidNativePolicyForm,
  formatAndroidBuildLabel,
  formatAndroidTargetDeviceLabel,
  supportsAndroidTargeting,
  validateAndroidNativePolicy,
} from "./android-native-logic";
import {
  fieldLabels,
  fmt,
  formatUtcDateTime,
  type Copy,
  type SaveResult,
} from "./copy";
import {
  AndroidBuildCard,
  BuildHistorySheet,
  androidQrTarget,
  androidShareUrl,
  useLatestBuild,
} from "./download-cards";
import { PolicyEditorSheet, PolicySummaryCard } from "./policy-sheets";
import type { SectionData } from "./section-data";
import { QrShareSheet, useLinkActions, type QrTarget } from "./share-sheet";
import { TargetDeviceList, useTargetDevices } from "./target-device-picker";
import type {
  AndroidNativePolicy,
  AndroidNativePolicyApp,
  AndroidNativePolicyForm,
  AndroidNativeTargetScope,
  AppDownloadEnvironment,
  StoreOption,
} from "./types";
import {
  InfoNote,
  LabeledInput,
  Panel,
  ScreenFrame,
  SectionHeader,
  SegmentedControl,
  SwitchField,
  ui,
} from "./ui";

/** 文案里两个终端措辞不同的那几条按这个键取：员工 App 安卓 / 安卓平板。 */
function variantOf(app: AndroidNativePolicyApp) {
  return app === "pos-ipad-android" ? "pad" : "mobile";
}

function scopeLabel(
  scope: AndroidNativeTargetScope,
  storeCount: number,
  deviceCount: number,
  copy: Copy,
) {
  if (scope === "stores")
    return fmt(copy.androidNative.scopeStoresCount, { count: storeCount });
  if (scope === "devices")
    return fmt(copy.androidNative.scopeDevicesCount, { count: deviceCount });
  return copy.androidNative.scope.all;
}

function toggle<T>(values: readonly T[], value: T) {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}

/**
 * 安卓原生「最低支持构建号」策略编辑：员工 App 安卓与安卓平板共用。
 * 没有目标版本可选——目标恒为当前公开的生产安装包，只设最低构建号；
 * 仅安卓平板支持按分店 / 设备灰度。
 */
function AndroidNativePolicyEditor({
  visible,
  onDismiss,
  app,
  policy,
  stores,
  copy,
  onSave,
}: {
  visible: boolean;
  onDismiss: () => void;
  app: AndroidNativePolicyApp;
  policy: AndroidNativePolicy;
  stores: StoreOption[];
  copy: Copy;
  onSave: (form: AndroidNativePolicyForm) => Promise<SaveResult>;
}) {
  const targeting = supportsAndroidTargeting(app);
  const variant = variantOf(app);
  const baseline = useMemo(() => androidNativeFormFrom(policy), [policy]);
  const [form, setForm] = useState(baseline);
  // 设备注册 ID → 显示名：策略自带的已选设备 + 本次在候选里点选的设备。
  const [deviceLabels, setDeviceLabels] = useState<Record<number, string>>({});
  // 打开时或冲突后重新读取到新的权威状态时，表单回到服务端数据
  useEffect(() => {
    if (!visible) return;
    setForm(baseline);
    setDeviceLabels(
      Object.fromEntries(
        policy.targetDevices.map((device) => [
          device.deviceRegistrationId,
          formatAndroidTargetDeviceLabel(device),
        ]),
      ),
    );
  }, [visible, baseline, policy.targetDevices]);

  const pickingDevices =
    visible && targeting && form.enabled && form.targetScope === "devices";
  const devices = useTargetDevices("android", null, pickingDevices);
  const sortedStores = useMemo(() => sortStoresByName(stores), [stores]);
  // 已选但不在候选里的分店（例如已停用）也要显示出来，否则管理员取消不了。
  const missingStoreGuids = form.targetStoreGuids.filter(
    (guid) => !stores.some((store) => store.storeGuid === guid),
  );

  const latest = policy.latestBuild;
  const confirmation = buildAndroidNativeConfirmation(form, latest, targeting);
  const colon = copy.summary.colon;
  const reviewLines = [
    `${copy.summary.enabled}${colon}${confirmation.enabled ? copy.summary.enabled : copy.summary.disabled}`,
    `${copy.androidNative.minimumBuild}${colon}${confirmation.minimumSupportedBuildNumber ?? copy.summary.none}`,
    `${copy.androidNative.latestBuild}${colon}${confirmation.latestBuildLabel}`,
    ...(confirmation.target
      ? [
          `${copy.summary.scope}${colon}${scopeLabel(
            confirmation.target.targetScope,
            confirmation.target.storeCount,
            confirmation.target.deviceCount,
            copy,
          )}`,
        ]
      : []),
    `${copy.summary.notes}${colon}${confirmation.releaseMessage ?? copy.summary.none}`,
  ];
  const scoped =
    confirmation.target && confirmation.target.targetScope !== "all";
  const reviewNote = confirmation.enabled
    ? fmt(
        scoped
          ? copy.androidNative.scopedBlockWarning
          : copy.androidNative.blockWarning[variant],
        { build: confirmation.minimumSupportedBuildNumber ?? "—" },
      )
    : copy.androidNative.disableNote;

  return (
    <PolicyEditorSheet
      visible={visible}
      title={copy.androidNative.title}
      subtitle={fmt(copy.policy.version, { version: policy.policyVersion })}
      onDismiss={onDismiss}
      changes={fieldLabels(
        copy,
        diffAndroidNativePolicyForm(baseline, form, targeting),
      )}
      reviewLines={reviewLines}
      reviewNote={reviewNote}
      validate={() => {
        const error = validateAndroidNativePolicy(form, latest, targeting);
        return error ? copy.androidNative.errors[error] : null;
      }}
      onConfirm={() => onSave(form)}
      copy={copy}
    >
      <Panel style={styles.switchPanel}>
        <SwitchField
          label={copy.editor.enabled}
          hint={copy.androidNative.enabledHint}
          value={form.enabled}
          onChange={(enabled) => setForm((old) => ({ ...old, enabled }))}
          // 没有公开安装包时不能启用（已启用的仍允许关掉）。
          disabled={!latest && !form.enabled}
          warning
        />
      </Panel>
      {!latest ? (
        <InfoNote>{copy.androidNative.noLatestBuild[variant]}</InfoNote>
      ) : null}
      {form.enabled ? (
        <>
          <LabeledInput
            label={copy.androidNative.minimumBuild}
            value={form.minimumSupportedBuildNumber}
            onChangeText={(minimumSupportedBuildNumber) =>
              setForm((old) => ({ ...old, minimumSupportedBuildNumber }))
            }
            placeholder={copy.androidNative.minimumBuildPlaceholder}
            keyboardType="number-pad"
            helper={
              latest
                ? `${copy.androidNative.latestBuild}${colon}${formatAndroidBuildLabel(latest)} · ${fmt(
                    copy.androidNative.minimumBuildHelp,
                    { max: latest.appBuildVersion },
                  )}`
                : undefined
            }
          />
          {targeting ? (
            <View style={styles.group}>
              <Text style={styles.groupTitle}>{copy.editor.scope}</Text>
              <SegmentedControl
                options={[
                  { value: "all", label: copy.androidNative.scope.all },
                  { value: "stores", label: copy.androidNative.scope.stores },
                  { value: "devices", label: copy.androidNative.scope.devices },
                ]}
                value={form.targetScope}
                onChange={(targetScope) =>
                  setForm((old) => ({ ...old, targetScope }))
                }
              />
              {form.targetScope === "stores" ? (
                <View style={styles.chips}>
                  {missingStoreGuids.map((guid) => (
                    <Chip
                      key={guid}
                      selected
                      showSelectedCheck
                      onPress={() =>
                        setForm((old) => ({
                          ...old,
                          targetStoreGuids: toggle(old.targetStoreGuids, guid),
                        }))
                      }
                      style={styles.chip}
                    >
                      {guid.slice(0, 8)}
                    </Chip>
                  ))}
                  {sortedStores.map((store) => (
                    <Chip
                      key={store.storeGuid}
                      selected={form.targetStoreGuids.includes(store.storeGuid)}
                      showSelectedCheck
                      onPress={() =>
                        setForm((old) => ({
                          ...old,
                          targetStoreGuids: toggle(
                            old.targetStoreGuids,
                            store.storeGuid,
                          ),
                        }))
                      }
                      style={styles.chip}
                    >
                      {store.storeCode} · {store.storeName}
                    </Chip>
                  ))}
                </View>
              ) : null}
              {form.targetScope === "devices" ? (
                <View style={styles.group}>
                  <Text style={ui.caption}>
                    {copy.androidNative.selectedDevices}
                    {colon}
                    {form.targetDeviceRegistrationIds.length
                      ? ""
                      : copy.androidNative.noneSelected}
                  </Text>
                  {form.targetDeviceRegistrationIds.length ? (
                    <View style={styles.chips}>
                      {form.targetDeviceRegistrationIds.map((id) => (
                        <Chip
                          key={id}
                          selected
                          showSelectedCheck
                          onClose={() =>
                            setForm((old) => ({
                              ...old,
                              targetDeviceRegistrationIds:
                                old.targetDeviceRegistrationIds.filter(
                                  (item) => item !== id,
                                ),
                            }))
                          }
                          style={styles.chip}
                        >
                          {deviceLabels[id] || `#${id}`}
                        </Chip>
                      ))}
                    </View>
                  ) : null}
                  <TargetDeviceList
                    devices={devices}
                    multiple
                    isSelected={(id) =>
                      form.targetDeviceRegistrationIds.includes(id)
                    }
                    onPress={(device) => {
                      setDeviceLabels((old) => ({
                        ...old,
                        [device.deviceRegistrationId]:
                          formatAndroidTargetDeviceLabel(device),
                      }));
                      setForm((old) => ({
                        ...old,
                        targetDeviceRegistrationIds: toggle(
                          old.targetDeviceRegistrationIds,
                          device.deviceRegistrationId,
                        ),
                      }));
                    }}
                    copy={copy}
                  />
                </View>
              ) : null}
              <Text style={ui.caption}>{copy.androidNative.scopeHelp}</Text>
            </View>
          ) : null}
          <LabeledInput
            label={copy.editor.message}
            value={form.releaseMessage}
            onChangeText={(releaseMessage) =>
              setForm((old) => ({ ...old, releaseMessage }))
            }
            placeholder={copy.editor.messagePlaceholder}
            multiline
          />
        </>
      ) : baseline.enabled ? (
        <InfoNote>{copy.androidNative.disableNote}</InfoNote>
      ) : null}
    </PolicyEditorSheet>
  );
}

/** 安卓原生策略区：摘要卡 + 编辑弹层 + 行为说明。员工端原生页与安卓平板原生页共用。 */
export function AndroidNativePolicySection({
  app,
  policy,
  stores,
  copy,
  saving,
  onSave,
}: {
  app: AndroidNativePolicyApp;
  policy: AndroidNativePolicy;
  stores: StoreOption[];
  copy: Copy;
  saving: boolean;
  onSave: (form: AndroidNativePolicyForm) => Promise<SaveResult>;
}) {
  const [editing, setEditing] = useState(false);
  const targeting = supportsAndroidTargeting(app);
  const variant = variantOf(app);
  const rows = [
    {
      label: copy.androidNative.minimumBuild,
      value:
        policy.minimumSupportedBuildNumber == null
          ? copy.policy.notSet
          : String(policy.minimumSupportedBuildNumber),
      strong: policy.minimumSupportedBuildNumber != null,
      muted: policy.minimumSupportedBuildNumber == null,
    },
    {
      label: copy.androidNative.latestBuild,
      value: formatAndroidBuildLabel(policy.latestBuild),
      muted: !policy.latestBuild,
    },
    {
      label: copy.policy.message,
      value: policy.releaseMessage ?? copy.policy.notFilled,
      muted: !policy.releaseMessage,
    },
    ...(targeting
      ? [
          {
            label: copy.policy.scope,
            value: scopeLabel(
              policy.targetScope,
              policy.targetStoreGuids.length,
              policy.targetDeviceRegistrationIds.length,
              copy,
            ),
            muted: false,
          },
        ]
      : []),
    ...(policy.updatedAt
      ? [
          {
            label: copy.policy.updated,
            value: `${policy.updatedBy ?? "—"} · ${formatUtcDateTime(policy.updatedAt)}`,
            muted: false,
          },
        ]
      : []),
  ];
  return (
    <View style={styles.section}>
      <PolicySummaryCard
        title={copy.androidNative.title}
        version={policy.policyVersion}
        enabled={policy.enabled}
        mode={copy.policy.required}
        rows={rows}
        warning={
          policy.latestBuild ? null : copy.androidNative.noLatestBuild[variant]
        }
        onEdit={() => setEditing(true)}
        copy={copy}
        disabled={saving}
      />
      <InfoNote>{copy.androidNative.boundary[variant]}</InfoNote>
      <AndroidNativePolicyEditor
        visible={editing}
        onDismiss={() => setEditing(false)}
        app={app}
        policy={policy}
        stores={stores}
        copy={copy}
        onSave={onSave}
      />
    </View>
  );
}

type PadSheet =
  { kind: "qr"; targets?: QrTarget[] } | { kind: "history" } | null;

/**
 * 安卓平板原生渠道：没有 App Store 登记，只有 APK 构建（appKey=pos-ipad）+ 最低构建号策略。
 * 下载卡与历史构建弹层直接复用员工端 / 手持那一套。
 */
export function AndroidPadNativeChannel({
  header,
  data,
  profile,
  onProfileChange,
  apiBaseUrl,
  copy,
  notify,
  saving,
  refreshing,
  onRefresh,
  onSave,
}: {
  header: ReactNode;
  data: Extract<SectionData, { kind: "android-native" }>;
  profile: AppDownloadEnvironment;
  onProfileChange: (profile: AppDownloadEnvironment) => void;
  apiBaseUrl: string | undefined;
  copy: Copy;
  notify: (message: string) => void;
  saving: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onSave: (form: AndroidNativePolicyForm) => Promise<SaveResult>;
}) {
  const [sheet, setSheet] = useState<PadSheet>(null);
  const switchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (switchTimer.current) clearTimeout(switchTimer.current);
    },
    [],
  );
  const links = useLinkActions(copy, notify);
  const latest = useLatestBuild("pos-ipad", profile);
  const environmentLabel = copy.environments[profile];
  const shareUrl = androidShareUrl(
    latest.data,
    "pos-ipad",
    profile,
    apiBaseUrl,
  );
  const target =
    latest.data && shareUrl
      ? androidQrTarget(latest.data, shareUrl, environmentLabel, copy)
      : null;
  return (
    <>
      <ScreenFrame
        header={header}
        refreshing={refreshing}
        onRefresh={onRefresh}
      >
        <View style={styles.section}>
          <SectionHeader
            title={copy.download.title}
            meta={copy.download.hint}
          />
          <AndroidBuildCard
            latest={latest}
            shareUrl={shareUrl}
            profile={profile}
            onProfileChange={onProfileChange}
            copy={copy}
            links={links}
            onQr={() => setSheet({ kind: "qr" })}
            onHistory={() => setSheet({ kind: "history" })}
            disabled={saving}
          />
        </View>
        <AndroidNativePolicySection
          app={data.app}
          policy={data.policy}
          stores={data.stores}
          copy={copy}
          saving={saving}
          onSave={onSave}
        />
      </ScreenFrame>
      <QrShareSheet
        visible={sheet?.kind === "qr"}
        onDismiss={() => setSheet(null)}
        subtitle={copy.appNames["android-pad"]}
        targets={
          sheet?.kind === "qr" && sheet.targets
            ? sheet.targets
            : target
              ? [target]
              : []
        }
        copy={copy}
      />
      <BuildHistorySheet
        visible={sheet?.kind === "history"}
        onDismiss={() => setSheet(null)}
        appKey="pos-ipad"
        profile={profile}
        environmentLabel={environmentLabel}
        copy={copy}
        onQr={(qrTarget) => {
          // iOS 不能在一个原生弹层关闭的同一帧弹出另一个，稍等关闭完成再打开扫码弹层
          setSheet(null);
          switchTimer.current = setTimeout(
            () => setSheet({ kind: "qr", targets: [qrTarget] }),
            350,
          );
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  section: { gap: HB_SPACING.sm },
  group: { gap: HB_SPACING.xs },
  groupTitle: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
    color: HB_COLORS.textPrimary,
  },
  switchPanel: { paddingHorizontal: HB_SPACING.md },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  chip: { backgroundColor: HB_COLORS.white },
});
