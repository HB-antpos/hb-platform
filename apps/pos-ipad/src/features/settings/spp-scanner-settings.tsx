/**
 * 「经典蓝牙扫码枪（串口模式）」卡片。只在带 hb-spp-scanner 的安卓平板原生包上渲染。
 *
 * 配对在系统蓝牙设置里完成；这里从已配对设备里选一把、断开 / 重连 / 忘记，以及测试扫码。
 * 键盘模式（HID）扫码枪不需要这张卡片。
 */
import { useEffect, useState } from "react";
import { ActivityIndicator, Linking, Modal, ScrollView, Text, View } from "react-native";

import { SetupSteps } from "./peripheral-connection-ui";
import {
  settingsText,
  type SettingsCopyKey,
  type SettingsLocale,
} from "./settings-copy";

import type { HidScannerRouter } from "@/core/peripherals/scanner";
import type {
  BleDiscoveredDevice,
  BleScannerStatus,
} from "@/core/peripherals/scanner/ble/ble-scanner-controller";
import type { BleScannerService } from "@/core/peripherals/scanner/ble/ble-scanner-service";
import { PosButton } from "@/ui/controls/pos-button";
import { PosPill, type PosPillTone } from "@/ui/controls/pos-pill";
import {
  createPosStyles,
  posColors,
  posRadius,
  usePosThemeVersion,
} from "@/ui/theme";

/** 测试面板保留的最近读码条数。 */
const TEST_ENTRY_LIMIT = 10;

type TestEntry = Readonly<{ id: number; value: string; receivedAt: number }>;

export function SppScannerCard({
  disabled,
  locale,
  router,
  service,
  testDisabled,
}: Readonly<{
  /** 配置类操作禁用：忙碌、确认弹窗中或没有外设配置权限。 */
  disabled: boolean;
  locale: SettingsLocale;
  router: HidScannerRouter | undefined;
  service: BleScannerService;
  testDisabled: boolean;
}>) {
  usePosThemeVersion();
  const t = (key: SettingsCopyKey) => settingsText(locale, key);
  const status = useScannerStatus(service);
  const [pickerVisible, setPickerVisible] = useState(false);
  const [testVisible, setTestVisible] = useState(false);
  const saved = status.saved;
  const linkActive =
    status.state === "ready" ||
    status.state === "connecting" ||
    status.state === "reconnecting";
  const permissionMissing =
    status.state === "unauthorized" || status.lastErrorCode === "SPP_PERMISSION_REQUIRED";

  return (
    <View style={styles.card} testID="settings-spp-scanner-card">
      <View style={styles.titleRow}>
        <Text style={styles.title}>{t("sppScanner.title")}</Text>
        <PosPill
          label={t(`bleScanner.state.${status.state}` as SettingsCopyKey)}
          testID="settings-spp-scanner-status"
          tone={statusTone(status.state)}
        />
      </View>
      <Text style={styles.hint}>{t("sppScanner.hint")}</Text>

      {saved ? (
        <View style={styles.detail}>
          <Text style={styles.detailName} testID="settings-spp-scanner-device">
            {`${saved.alias ?? (saved.name || t("bleScanner.pair.unnamed"))} · ${saved.peripheralId}`}
          </Text>
          <Text style={styles.hint} testID="settings-spp-scanner-last-scan">
            {`${t("bleScanner.field.lastScan")}: ${status.lastScanValue ?? "—"}`}
          </Text>
        </View>
      ) : null}

      {permissionMissing ? (
        <Text style={styles.warning}>{t("printer.bluetoothPermissionHint")}</Text>
      ) : status.state === "bluetooth-off" ? (
        <Text style={styles.warning}>{t("bleScanner.bluetoothHint")}</Text>
      ) : null}

      {saved ? (
        <>
          {/* 已选好扫码枪：测试是主操作；「忘记」推到行尾，和常用按钮隔开。 */}
          <View style={styles.actionRow}>
            <PosButton
              disabled={testDisabled}
              icon="barcode-scan"
              label={t("bleScanner.test")}
              onPress={() => setTestVisible(true)}
              size="medium"
              testID="settings-spp-scanner-test"
              tone="primary"
            />
            <PosButton
              disabled={disabled}
              icon="bluetooth-connect"
              label={t("sppScanner.choose")}
              onPress={() => setPickerVisible(true)}
              size="medium"
              testID="settings-spp-scanner-choose"
              tone="secondary"
            />
            <PosButton
              disabled={disabled}
              icon={linkActive ? "link-variant-off" : "bluetooth-connect"}
              label={t(linkActive ? "bleScanner.disconnect" : "bleScanner.reconnect")}
              onPress={() => void (linkActive ? service.disconnect() : service.reconnect())}
              size="medium"
              testID={`settings-spp-scanner-${linkActive ? "disconnect" : "reconnect"}`}
              tone="secondary"
            />
            <View style={styles.actionSpacer} />
            <PosButton
              disabled={disabled}
              icon="link-off"
              label={t("bleScanner.forget")}
              onPress={() => void service.forget()}
              size="medium"
              sound="danger"
              testID="settings-spp-scanner-forget"
              tone="danger"
            />
          </View>
          <View style={styles.actionRow}>
            <PosButton
              icon="open-in-new"
              label={t("action.openBluetoothSettings")}
              onPress={() => void openBluetoothSettings()}
              size="small"
              testID="settings-spp-scanner-open-bluetooth-settings"
              tone="quiet"
            />
            <Text style={[styles.hint, styles.pairingNote]}>
              {t("sppScanner.pairingNote")}
            </Text>
          </View>
        </>
      ) : (
        <>
          {/* 还没选扫码枪：按操作顺序给三步，第 2 步「先在系统蓝牙里配对」最容易漏，高亮它。 */}
          <SetupSteps
            current={1}
            steps={[
              t("sppScanner.step1"),
              t("sppScanner.step2"),
              t("sppScanner.step3"),
            ]}
            testID="settings-spp-scanner-steps"
          />
          <View style={styles.actionRow}>
            <PosButton
              icon="open-in-new"
              label={t("action.openBluetoothSettings")}
              onPress={() => void openBluetoothSettings()}
              size="medium"
              testID="settings-spp-scanner-open-bluetooth-settings"
              tone="secondary"
            />
            <PosButton
              disabled={disabled}
              icon="bluetooth-connect"
              label={t("sppScanner.choose")}
              onPress={() => setPickerVisible(true)}
              size="medium"
              testID="settings-spp-scanner-choose"
              tone="primary"
            />
          </View>
        </>
      )}

      <SppScannerPicker
        locale={locale}
        onClose={() => setPickerVisible(false)}
        service={service}
        visible={pickerVisible}
      />
      <Modal
        animationType="fade"
        onRequestClose={() => setTestVisible(false)}
        supportedOrientations={["landscape-left", "landscape-right"]}
        transparent
        visible={testVisible}
      >
        <View accessibilityViewIsModal style={styles.overlay}>
          <View style={styles.sheet}>
            {testVisible ? (
              <SppScannerTestPanel
                locale={locale}
                onClose={() => setTestVisible(false)}
                router={router}
                service={service}
              />
            ) : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}

function SppScannerPicker({
  locale,
  onClose,
  service,
  visible,
}: Readonly<{
  locale: SettingsLocale;
  onClose(): void;
  service: BleScannerService;
  visible: boolean;
}>) {
  const t = (key: SettingsCopyKey) => settingsText(locale, key);
  const [devices, setDevices] = useState<readonly BleDiscoveredDevice[] | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!visible) return undefined;
    setDevices(null);
    setConnecting(null);
    setFailed(false);
    return service.startDiscovery(setDevices);
  }, [round, service, visible]);

  const connect = async (device: BleDiscoveredDevice) => {
    setConnecting(device.id);
    setFailed(false);
    try {
      await service.pair(device);
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setConnecting(null);
    }
  };

  return (
    <Modal
      animationType="fade"
      onRequestClose={onClose}
      supportedOrientations={["landscape-left", "landscape-right"]}
      transparent
      visible={visible}
    >
      <View accessibilityViewIsModal style={styles.overlay}>
        <View style={styles.sheet} testID="settings-spp-scanner-picker">
          <Text style={styles.title}>{t("sppScanner.picker.title")}</Text>
          <Text style={styles.hint}>{t("sppScanner.picker.hint")}</Text>
          {failed ? <Text style={styles.warning}>{t("sppScanner.picker.failed")}</Text> : null}
          {devices === null ? (
            <ActivityIndicator color={posColors.blue} />
          ) : devices.length === 0 ? (
            // 一把都没配对：下一步就是去系统蓝牙设置，入口直接放在这里，不用先关掉弹窗。
            <View style={styles.emptyBody}>
              <Text style={styles.hint}>{t("sppScanner.picker.empty")}</Text>
              <PosButton
                icon="open-in-new"
                label={t("action.openBluetoothSettings")}
                onPress={() => void openBluetoothSettings()}
                size="medium"
                testID="settings-spp-scanner-picker-open-bluetooth-settings"
                tone="primary"
              />
            </View>
          ) : (
            <ScrollView style={styles.list}>
              {devices.map((device) => (
                <View key={device.id} style={styles.row}>
                  <View style={styles.rowCopy}>
                    <Text style={styles.detailName}>
                      {device.name ?? t("bleScanner.pair.unnamed")}
                    </Text>
                    <Text style={styles.hint}>{device.id}</Text>
                  </View>
                  <PosButton
                    disabled={connecting !== null}
                    icon="bluetooth-connect"
                    label={t(
                      connecting === device.id ? "sppScanner.picker.connecting" : "action.connect",
                    )}
                    onPress={() => void connect(device)}
                    size="medium"
                    testID={`settings-spp-scanner-connect-${device.id}`}
                    tone="primary"
                  />
                </View>
              ))}
            </ScrollView>
          )}
          <View style={styles.actionRow}>
            <PosButton
              label={t("action.cancel")}
              onPress={onClose}
              size="medium"
              testID="settings-spp-scanner-picker-close"
              tone="secondary"
            />
            <PosButton
              disabled={connecting !== null}
              icon="refresh"
              label={t("sppScanner.picker.refresh")}
              onPress={() => setRound((value) => value + 1)}
              size="medium"
              testID="settings-spp-scanner-picker-refresh"
              tone="secondary"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** 测试期间占住 scanner-test 场景：读到的码只在这里显示，不进购物车或任何业务页面。 */
function SppScannerTestPanel({
  locale,
  onClose,
  router,
  service,
}: Readonly<{
  locale: SettingsLocale;
  onClose(): void;
  router: HidScannerRouter | undefined;
  service: BleScannerService;
}>) {
  const t = (key: SettingsCopyKey) => settingsText(locale, key);
  const [entries, setEntries] = useState<readonly TestEntry[]>([]);

  useEffect(() => {
    let nextId = 1;
    const releaseLease = router?.acquireContext("scanner-test");
    const unsubscribe = service.subscribeTestScans((scan) => {
      const entry = { id: nextId++, value: scan.frame.value, receivedAt: scan.frame.receivedAt };
      setEntries((current) => [entry, ...current].slice(0, TEST_ENTRY_LIMIT));
    });
    return () => {
      unsubscribe();
      releaseLease?.();
    };
  }, [router, service]);

  return (
    <View style={styles.testRoot} testID="settings-spp-scanner-test-panel">
      <Text style={styles.title}>{t("bleScanner.test")}</Text>
      <Text style={styles.hint}>{t("sppScanner.testHint")}</Text>
      {entries.length === 0 ? (
        <Text style={styles.hint}>{t("sppScanner.testWaiting")}</Text>
      ) : (
        <ScrollView style={styles.list}>
          {entries.map((entry) => (
            <Text key={entry.id} style={styles.code}>
              {`${new Date(entry.receivedAt).toLocaleTimeString()}  ${entry.value}`}
            </Text>
          ))}
        </ScrollView>
      )}
      <View style={styles.actionRow}>
        <PosButton
          label={t("bleScanner.endTest")}
          onPress={onClose}
          size="medium"
          testID="settings-spp-scanner-test-close"
          tone="primary"
        />
      </View>
    </View>
  );
}

function useScannerStatus(service: BleScannerService): BleScannerStatus {
  const [status, setStatus] = useState(() => service.getStatus());
  useEffect(() => {
    setStatus(service.getStatus());
    return service.subscribeStatus(setStatus);
  }, [service]);
  return status;
}

function statusTone(state: BleScannerStatus["state"]): PosPillTone {
  if (state === "ready") return "good";
  if (state === "connecting" || state === "reconnecting") return "warning";
  if (state === "bluetooth-off" || state === "unauthorized") return "danger";
  return "neutral";
}

/** 打开系统蓝牙设置页；个别安卓 ROM 不支持该 Intent 时退回应用详情页。 */
async function openBluetoothSettings(): Promise<void> {
  try {
    await Linking.sendIntent("android.settings.BLUETOOTH_SETTINGS");
  } catch {
    await Linking.openSettings();
  }
}

const styles = createPosStyles((colors) => ({
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    gap: 10,
    minWidth: 0,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  titleRow: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 8 },
  title: { color: colors.ink, fontSize: 17, fontWeight: "900" },
  hint: { color: colors.mutedInk, fontSize: 12.5, fontWeight: "600", lineHeight: 18 },
  warning: { color: colors.red, fontSize: 13, fontWeight: "700", lineHeight: 19 },
  detail: { gap: 2 },
  detailName: { color: colors.ink, fontSize: 15, fontWeight: "800" },
  actionRow: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 8 },
  actionSpacer: { flexGrow: 1 },
  pairingNote: { flex: 1, minWidth: 180 },
  emptyBody: { alignItems: "flex-start", gap: 12 },
  overlay: {
    alignItems: "center",
    backgroundColor: colors.overlay,
    flex: 1,
    justifyContent: "center",
    padding: 24,
  },
  sheet: {
    backgroundColor: colors.surface,
    borderRadius: posRadius.large,
    gap: 12,
    maxHeight: "100%",
    maxWidth: 640,
    padding: 20,
    width: "100%",
  },
  testRoot: { gap: 12 },
  list: { flexGrow: 0, maxHeight: 320 },
  row: { alignItems: "center", flexDirection: "row", gap: 12, paddingVertical: 8 },
  rowCopy: { flex: 1, minWidth: 0 },
  code: { color: colors.ink, fontSize: 15, fontVariant: ["tabular-nums"], paddingVertical: 4 },
}));
