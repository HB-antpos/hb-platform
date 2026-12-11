import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Text, View } from "react-native";

import {
  describeBleScannerIndicator,
  isBleScannerReconnectable,
} from "./ble-scanner-indicator";
import { PERIPHERAL_CONNECTION_ICON } from "./peripheral-connection";
import {
  usePosShellStore,
  type AppUpdateIndicatorSnapshot,
} from "./pos-shell-store";
import {
  PosThemeQuickPanel,
  type PosThemeQuickPanelAnchor,
} from "./pos-theme-quick-panel";
import type { RestartReminderSnapshot } from "./restart-reminder";
import { PosStatusClock, POS_TOP_BAR_CLOCK_WIDTH } from "./status-clock";

import {
  usePosLinkState,
  type PosLinkState,
} from "@/core/runtime/pos-link-state";
import { useCashierLoginStore } from "@/features/cashier-login/cashier-login-store";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { createPosStyles, posColors, usePosThemeVersion } from "@/ui/theme";

type IndicatorTone = "good" | "warning" | "neutral" | "danger";
type StatusIconName = keyof typeof MaterialCommunityIcons.glyphMap;

type StatusIndicatorProps = {
  icon: StatusIconName;
  label: string;
  value: string;
  tone: IndicatorTone;
  /** 连接方式图标（USB / 蓝牙 / 键盘模式 / 相机），紧跟在设备图标后面；不传则只有设备图标。 */
  via?: StatusIconName | null;
};

type PosStatusStripProps = Readonly<{
  language?: string;
  onSwitchLanguage?: () => void;
  showTerminalIdentity?: boolean;
  /** 顶栏最右侧的小字版本号；不传则不显示。 */
  appVersionLabel?: string | null;
  /** 在最左侧显示品牌名「HB POS」。 */
  showBrand?: boolean;
  /** 在语言键左边显示主题键，点开主题面板（常驻外壳与页面外壳的默认顶栏都打开）。 */
  showThemeSwitch?: boolean;
}>;

type ReconnectableIndicatorProps = StatusIndicatorProps &
  Readonly<{
    accessibilityHint: string;
    accessibilityLabel: string;
    onPress: () => void;
    testID: string;
    /** 末尾提示图标：重连用「↻」，打开配对面板用「›」。 */
    trailingIcon?: StatusIconName;
  }>;

type StaticIdentityProps = Readonly<{
  icon: StatusIconName;
  label: string;
  testID: string;
  truncate?: boolean;
  value: string | null | undefined;
  /** 跟在值后面的附加内容（分店名后的当前日期时间）；给了就为它预留宽度。 */
  trailing?: ReactNode;
}>;

/** 顶栏高度：页面布局与弹窗定位按它留位。 */
export const POS_TOP_BAR_HEIGHT = 52;

/** 顶栏右端版本号的最大宽度：超过就折成两行，避免长版本串挤掉状态胶囊。 */
export const POS_TOP_BAR_VERSION_MAX_WIDTH = 96;

/** 分店名再窄也保留的宽度（图标 + 一两个字）；更窄时由状态胶囊省略让位。 */
export const POS_TOP_BAR_STORE_MIN_WIDTH = 44;

/**
 * 收银员名字的最大宽度。名字叠在设备代码下面，连同图标和间距与一个设备代码差不多宽，
 * 长昵称省略号收尾，不会为它挤窄右侧的状态胶囊。
 */
export const POS_TOP_BAR_CASHIER_NAME_MAX_WIDTH = 96;

/**
 * 状态图标 + 右上角色点。色点叠在图标角上而不是单独占一格，
 * 每个胶囊省出约 13pt；顶栏一行要放下 7 个胶囊，英文文案又长，宽度很紧。
 *
 * 外设胶囊可再带一个连接方式图标（白色、小一号），紧跟设备图标：
 * 灰色设备图标说「是什么」，白色小图标说「怎么连的」，色点挪到它的右上角说「连没连上」。
 */
/**
 * 顶栏网络状态的文案：离线时再分「服务器断开」和「没有网络」，
 * 收银员一眼能看出刷卡机还能不能用。三态还没算出来时沿用笼统的「离线」。
 */
export function networkStatusCopyKey(
  connectivity: "checking" | "online" | "offline",
  linkState: PosLinkState,
): string {
  if (connectivity !== "offline") return `status.network.${connectivity}`;
  if (linkState === "server-unreachable") return "status.network.serverUnreachable";
  if (linkState === "no-network") return "status.network.noNetwork";
  return "status.network.offline";
}

function StatusGlyph({
  icon,
  tone,
  via = null,
}: Readonly<{ icon: StatusIconName; tone: IndicatorTone; via?: StatusIconName | null }>) {
  return (
    <View style={via ? styles.glyphWithVia : styles.glyph}>
      <MaterialCommunityIcons
        accessible={false}
        color={posColors.chromeMuted}
        name={icon}
        size={16}
      />
      {via ? (
        <MaterialCommunityIcons
          accessible={false}
          color={posColors.chromeInk}
          name={via}
          size={15}
          testID={`status-strip-via-${via}`}
        />
      ) : null}
      <View
        style={[styles.dot, toneStyles[tone]]}
        testID={`status-strip-dot-${tone}`}
      />
    </View>
  );
}

function StatusIndicator({ icon, label, tone, value, via = null }: StatusIndicatorProps) {
  return (
    <View
      accessibilityLabel={`${label}: ${value}`}
      style={styles.indicator}
    >
      <StatusGlyph icon={icon} tone={tone} via={via} />
      <Text numberOfLines={1} style={styles.value}>
        {value}
      </Text>
    </View>
  );
}

/**
 * 可点按的状态胶囊：外观与 StatusIndicator 一致，末尾多一个「↻」提示可点。
 * 目前只用于蓝牙扫码枪休眠 / 断开 / 重连中时的「点一下重连」。
 */
function ReconnectableIndicator({
  accessibilityHint,
  accessibilityLabel,
  icon,
  onPress,
  testID,
  tone,
  trailingIcon = "refresh",
  value,
  via = null,
}: ReconnectableIndicatorProps) {
  return (
    <PosPressable
      accessibilityHint={accessibilityHint}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      hitSlop={6}
      onPress={onPress}
      style={({ pressed }) => [
        styles.indicator,
        styles.indicatorPressable,
        pressed && styles.indicatorPressed,
      ]}
      testID={testID}
    >
      <StatusGlyph icon={icon} tone={tone} via={via} />
      <Text numberOfLines={1} style={styles.value}>
        {value}
      </Text>
      <MaterialCommunityIcons
        accessible={false}
        color={posColors.chromeInk}
        name={trailingIcon}
        size={15}
      />
    </PosPressable>
  );
}

/**
 * 顶栏「更新」胶囊（只有安卓平板会出现）。
 * - 下载中：不可点，文字带百分比，胶囊底部一条细进度条（进度未知时只显示文字）；
 * - 新版已就绪 / 更新失败：强调色、可点，分别打开提示卡 / 重新下载。
 * 不压缩：它是要店员注意的状态，宽度让给左边的普通胶囊去收缩。
 */
function AppUpdateIndicator({
  onPress,
  snapshot,
}: Readonly<{
  onPress: (() => void) | null;
  snapshot: AppUpdateIndicatorSnapshot;
}>) {
  const { t } = useTranslation();
  if (snapshot.state === "downloading") {
    const percent =
      snapshot.percent === null
        ? null
        : Math.min(100, Math.max(0, Math.floor(snapshot.percent)));
    const value =
      percent === null
        ? t("status.appUpdate.downloading")
        : t("status.appUpdate.downloadingPercent", { percent });
    return (
      <View
        accessibilityLabel={`${t("status.appUpdate")}: ${value}`}
        accessibilityRole="progressbar"
        accessibilityValue={
          percent === null ? undefined : { min: 0, max: 100, now: percent }
        }
        accessible
        style={[styles.indicator, styles.updateIndicator]}
        testID="status-strip-app-update"
      >
        <MaterialCommunityIcons
          accessible={false}
          color={posColors.chromeInk}
          name="download"
          size={16}
        />
        <Text numberOfLines={1} style={styles.updateValue}>
          {value}
        </Text>
        {percent === null ? null : (
          <View style={styles.updateTrack}>
            <View
              style={[styles.updateFill, { width: `${percent}%` }]}
              testID="status-strip-app-update-fill"
            />
          </View>
        )}
      </View>
    );
  }
  const ready = snapshot.state === "ready";
  const value = t(ready ? "status.appUpdate.ready" : "status.appUpdate.failed");
  const content = (
    <>
      <MaterialCommunityIcons
        accessible={false}
        color={posColors.chromeInk}
        name={ready ? "check-circle" : "alert-circle"}
        size={16}
      />
      <Text numberOfLines={1} style={styles.updateValue}>
        {value}
      </Text>
    </>
  );
  if (!onPress) {
    return (
      <View
        accessibilityLabel={`${t("status.appUpdate")}: ${value}`}
        style={[
          styles.indicator,
          ready ? styles.updateReady : styles.updateFailed,
        ]}
        testID="status-strip-app-update"
      >
        {content}
      </View>
    );
  }
  return (
    <PosPressable
      accessibilityHint={t(
        ready ? "status.appUpdate.readyHint" : "status.appUpdate.failedHint",
      )}
      accessibilityLabel={`${t("status.appUpdate")}: ${value}`}
      accessibilityRole="button"
      hitSlop={6}
      onPress={onPress}
      sound="navigate"
      style={({ pressed }) => [
        styles.indicator,
        ready ? styles.updateReady : styles.updateFailed,
        pressed && styles.indicatorPressed,
      ]}
      testID="status-strip-app-update"
    >
      {content}
    </PosPressable>
  );
}

function StaticIdentity({
  icon,
  label,
  testID,
  trailing = null,
  truncate = false,
  value,
}: StaticIdentityProps) {
  const displayValue = value?.trim() || "—";

  return (
    <View
      accessibilityLabel={`${label}: ${displayValue}`}
      style={[
        styles.staticIdentity,
        truncate
          ? styles.storeIdentity
          : styles.deviceCodeIdentity,
        trailing !== null && styles.storeIdentityWithClock,
      ]}
      testID={testID}
    >
      <MaterialCommunityIcons
        accessible={false}
        color={posColors.chromeMuted}
        name={icon}
        size={15}
      />
      <Text
        numberOfLines={1}
        style={[
          styles.identityValue,
          truncate
            ? styles.storeIdentityValue
            : styles.deviceCodeIdentityValue,
        ]}
      >
        {displayValue}
      </Text>
      {trailing}
    </View>
  );
}

/** 当前登录的收银员：只读展示，不可点。 */
function CashierIdentity({ name }: Readonly<{ name: string }>) {
  const { t } = useTranslation();
  return (
    <View
      accessibilityLabel={`${t("status.cashier")}: ${name}`}
      style={styles.cashierIdentity}
      testID="status-strip-cashier-identity"
    >
      <MaterialCommunityIcons
        accessible={false}
        color={posColors.chromeMuted}
        name="account-outline"
        size={15}
      />
      <Text
        numberOfLines={1}
        style={[styles.identityValue, styles.cashierIdentityValue]}
      >
        {name}
      </Text>
    </View>
  );
}

/**
 * 顶栏「建议重启」胶囊：设备连续运行 ≥7 天出现（强调色），≥10 天变红。
 * 点按弹出说明；不压缩宽度，与「更新」胶囊同理，是要店员注意的状态。
 */
function RestartReminderIndicator({
  onPress,
  snapshot,
}: Readonly<{
  onPress: (() => void) | null;
  snapshot: RestartReminderSnapshot;
}>) {
  const { t } = useTranslation();
  const urgent = snapshot.level === "urgent";
  const value = t(
    urgent
      ? "status.restartReminder.urgent"
      : "status.restartReminder.warn",
    { days: snapshot.days },
  );
  const content = (
    <>
      <MaterialCommunityIcons
        accessible={false}
        color={posColors.chromeInk}
        name="restart-alert"
        size={16}
      />
      <Text numberOfLines={1} style={styles.updateValue}>
        {value}
      </Text>
    </>
  );
  const toneStyle = urgent ? styles.updateFailed : styles.updateReady;
  if (!onPress) {
    return (
      <View
        accessibilityLabel={`${t("status.restartReminder")}: ${value}`}
        style={[styles.indicator, toneStyle]}
        testID="status-strip-restart-reminder"
      >
        {content}
      </View>
    );
  }
  return (
    <PosPressable
      accessibilityHint={t("status.restartReminder.hint")}
      accessibilityLabel={`${t("status.restartReminder")}: ${value}`}
      accessibilityRole="button"
      hitSlop={6}
      onPress={onPress}
      sound="navigate"
      style={({ pressed }) => [
        styles.indicator,
        toneStyle,
        pressed && styles.indicatorPressed,
      ]}
      testID="status-strip-restart-reminder"
    >
      {content}
    </PosPressable>
  );
}

/**
 * 顶栏：品牌、门店与设备身份、各项设备状态、主题与语言切换。
 * 所有页面共用同一条，状态一眼可见，不再占用单独一行。
 */
export function PosStatusStrip({
  appVersionLabel,
  language,
  onSwitchLanguage,
  showBrand = false,
  showTerminalIdentity = false,
  showThemeSwitch = false,
}: PosStatusStripProps = {}) {
  usePosThemeVersion();
  const { i18n, t } = useTranslation();
  const themeButtonRef = useRef<View>(null);
  const [themePanelVisible, setThemePanelVisible] = useState(false);
  const [themePanelAnchor, setThemePanelAnchor] =
    useState<PosThemeQuickPanelAnchor | null>(null);
  // 先打开面板（量不到位置时贴右边显示），再量主题键的位置把面板挪到按钮正下方；
  // 量位置是异步回调，不能等它回来才打开，否则量不到（单测、旧设备）时面板永远打不开。
  const openThemePanel = useCallback(() => {
    setThemePanelVisible(true);
    themeButtonRef.current?.measureInWindow?.((x, _y, width) => {
      if (Number.isFinite(x) && width > 0) setThemePanelAnchor({ width, x });
    });
  }, []);
  const closeThemePanel = useCallback(() => setThemePanelVisible(false), []);
  const {
    apkUpdate,
    apkUpdatePress,
    appUpdate,
    appUpdatePress,
    connectivity,
    bleScanner,
    bleScannerOpenPairing,
    bleScannerReconnect,
    deviceGate,
    display,
    pendingSync,
    printer,
    printerConnection,
    restartReminder,
    restartReminderPress,
    scanner,
    terminalPresentation,
  } = usePosShellStore();
  const linkState = usePosLinkState();
  // 没有 BLE 服务（旧原生包）或本机不支持蓝牙时为 null，不显示图标。
  const bleIndicator = bleScanner ? describeBleScannerIndicator(bleScanner) : null;
  // 已连接且读到电量时用专用文案：中文「已连接 85%」，英文只写「85%」
  // （蓝牙已连接图标 + 绿点已表达连上了，英文全拼太长会把其他胶囊挤出省略号）。
  const bleValue = bleIndicator
    ? bleIndicator.batteryLevel === null
      ? t(bleIndicator.labelKey)
      : t("status.bleScanner.readyWithBattery", {
          level: bleIndicator.batteryLevel,
        })
    : "";
  // 休眠 / 重连中 / 已断开时顶栏图标可点：点一下直接重连，不用进设置页。
  const bleReconnect =
    bleScanner && bleScannerReconnect && isBleScannerReconnectable(bleScanner)
      ? bleScannerReconnect
      : null;
  // 未配对且当前页面登记了配对面板（设备注册页、订货页）时，「未配对」可点：点一下打开配对面板。
  const blePairing =
    bleScanner && bleScannerOpenPairing && bleScanner.state === "not-paired"
      ? bleScannerOpenPairing
      : null;
  // 胶囊标签带上连接方式（无障碍朗读用），例如「打印机（USB）」「扫码（键盘模式）」。
  const withConnection = (label: string, connectionKey: string | null) =>
    connectionKey === null
      ? label
      : t("status.withConnection", { label, connection: t(connectionKey) });
  const scannerVia = scanner === "camera" ? "camera" : "hid";
  const bleLabel = bleScanner
    ? withConnection(t("status.bleScanner"), `status.connection.${bleScanner.transport}`)
    : "";
  // 锁屏、退出、换人都会清掉或替换这份摘要，顶栏直接订阅即可跟着更新。
  const activeCashier = useCashierLoginStore((state) => state.activeCashier);
  const cashierName = activeCashier
    ? (activeCashier.displayName ?? activeCashier.cashierName)
    : null;
  const currentLanguage =
    language ?? i18n.resolvedLanguage ?? i18n.language;
  const targetLanguageGlyph = currentLanguage
    .toLowerCase()
    .startsWith("zh")
    ? "EN"
    : "中";
  const deviceCodeIdentity = (
    <StaticIdentity
      icon="identifier"
      label={t("status.deviceCode")}
      testID="status-strip-device-code-identity"
      value={terminalPresentation?.deviceCode}
    />
  );

  return (
    <View style={styles.container}>
      {showBrand ? (
        <Text
          accessible={false}
          numberOfLines={1}
          style={styles.brand}
          testID="status-strip-brand"
        >
          HB POS
        </Text>
      ) : null}
      <StatusIndicator
        icon="tablet"
        label={t("status.device")}
        tone={deviceGate === "authorized" ? "good" : deviceGate === "locked" ? "danger" : "warning"}
        value={t(`status.device.${deviceGate}`)}
      />
      {showTerminalIdentity ? (
        <View
          style={styles.terminalIdentity}
          testID="status-strip-terminal-identity"
        >
          <StaticIdentity
            icon="store-outline"
            label={t("status.storeName")}
            testID="status-strip-store-identity"
            // 安卓平板收银时隐藏系统状态栏，看不到时间；iPad 系统栏自带时间，不重复显示。
            {...(Platform.OS === "android"
              ? { trailing: <PosStatusClock language={currentLanguage} /> }
              : {})}
            truncate
            value={terminalPresentation?.storeName}
          />
          {cashierName === null ? (
            deviceCodeIdentity
          ) : (
            // 上下两行叠放：设备代码在上、收银员在下，不另占一格宽度。
            <View
              style={styles.deviceCashierColumn}
              testID="status-strip-device-cashier-column"
            >
              {deviceCodeIdentity}
              <CashierIdentity name={cashierName} />
            </View>
          )}
        </View>
      ) : (
        <>
          <View style={styles.spacer} />
          {cashierName === null ? null : <CashierIdentity name={cashierName} />}
        </>
      )}
      <StatusIndicator
        icon="wifi"
        label={t("status.network")}
        tone={connectivity === "online" ? "good" : connectivity === "offline" ? "danger" : "neutral"}
        value={t(networkStatusCopyKey(connectivity, linkState))}
      />
      <StatusIndicator
        icon="sync"
        label={t("status.sync")}
        tone={
          pendingSync.kind === "ready"
            ? pendingSync.count === 0
              ? "good"
              : "warning"
            : pendingSync.kind === "unavailable"
              ? "danger"
              : "neutral"
        }
        value={
          pendingSync.kind === "ready"
            ? t("status.sync.pending", { count: pendingSync.count })
            : t(`status.sync.${pendingSync.kind}`)
        }
      />
      <StatusIndicator
        icon="printer-outline"
        label={withConnection(
          t("status.printer"),
          printerConnection ? `status.connection.${printerConnection}` : null,
        )}
        tone={printer === "ready" ? "good" : printer === "failed" ? "danger" : "neutral"}
        value={t(`status.peripheral.${printer}`)}
        via={printerConnection ? PERIPHERAL_CONNECTION_ICON[printerConnection] : null}
      />
      <StatusIndicator
        icon="barcode-scan"
        label={withConnection(t("status.scanner"), `status.connection.${scannerVia}`)}
        tone={scanner === "capturing" || scanner === "camera" ? "good" : "neutral"}
        value={t(`status.scanner.${scanner}`)}
        via={PERIPHERAL_CONNECTION_ICON[scannerVia]}
      />
      {bleIndicator && bleReconnect ? (
        <ReconnectableIndicator
          accessibilityHint={t("status.bleScanner.reconnectHint")}
          accessibilityLabel={t("status.bleScanner.reconnectLabel", { state: bleValue })}
          // 蓝牙枪：扫码图标 + 连接方式图标（BLE / 经典蓝牙），状态只看色点和文字。
          icon="barcode-scan"
          label={bleLabel}
          via={bleScanner ? PERIPHERAL_CONNECTION_ICON[bleScanner.transport] : null}
          onPress={bleReconnect}
          testID="status-strip-ble-reconnect"
          tone={bleIndicator.tone}
          value={bleValue}
        />
      ) : bleIndicator && blePairing ? (
        <ReconnectableIndicator
          accessibilityHint={t("status.bleScanner.pairHint")}
          accessibilityLabel={t("status.bleScanner.pairLabel", { state: bleValue })}
          // 蓝牙枪：扫码图标 + 连接方式图标（BLE / 经典蓝牙），状态只看色点和文字。
          icon="barcode-scan"
          label={bleLabel}
          via={bleScanner ? PERIPHERAL_CONNECTION_ICON[bleScanner.transport] : null}
          onPress={blePairing}
          testID="status-strip-ble-pair"
          tone={bleIndicator.tone}
          trailingIcon="chevron-right"
          value={bleValue}
        />
      ) : bleIndicator ? (
        <StatusIndicator
          // 蓝牙枪：扫码图标 + 连接方式图标（BLE / 经典蓝牙），状态只看色点和文字。
          icon="barcode-scan"
          label={bleLabel}
          via={bleScanner ? PERIPHERAL_CONNECTION_ICON[bleScanner.transport] : null}
          tone={bleIndicator.tone}
          value={bleValue}
        />
      ) : null}
      <StatusIndicator
        icon="monitor"
        label={t("status.display")}
        tone={display === "ready" ? "good" : display === "failed" ? "danger" : "neutral"}
        value={t(`status.peripheral.${display}`)}
      />
      {apkUpdate ? (
        // APK 与 OTA 同时有动作时只显示 APK：装新安装包会连带换上新的内嵌 JS。
        <AppUpdateIndicator onPress={apkUpdatePress} snapshot={apkUpdate} />
      ) : appUpdate ? (
        <AppUpdateIndicator onPress={appUpdatePress} snapshot={appUpdate} />
      ) : null}
      {restartReminder ? (
        <RestartReminderIndicator
          onPress={restartReminderPress}
          snapshot={restartReminder}
        />
      ) : null}
      {showThemeSwitch ? (
        <PosPressable
          accessibilityHint={t("status.themeSwitchHint")}
          accessibilityLabel={t("status.themeSwitchLabel")}
          accessibilityRole="button"
          accessibilityState={{ expanded: themePanelVisible }}
          hitSlop={4}
          onPress={openThemePanel}
          ref={themeButtonRef}
          sound="navigate"
          style={({ pressed }) => [
            styles.languageButton,
            pressed && styles.languageButtonPressed,
            themePanelVisible && styles.themeButtonOpen,
          ]}
          testID="status-strip-theme-switch"
        >
          <MaterialCommunityIcons
            accessible={false}
            color={posColors.chromeInk}
            name="palette-outline"
            size={22}
          />
          {/* 右下角小圆点 = 当前主题的主色，换主题后跟着变。 */}
          <View style={styles.themeButtonDot} testID="status-strip-theme-dot" />
        </PosPressable>
      ) : null}
      {showThemeSwitch ? (
        <PosThemeQuickPanel
          anchor={themePanelAnchor}
          language={currentLanguage}
          onClose={closeThemePanel}
          topBarHeight={POS_TOP_BAR_HEIGHT}
          visible={themePanelVisible}
        />
      ) : null}
      {onSwitchLanguage ? (
        <PosPressable
          accessibilityHint={t("status.languageSwitchHint")}
          accessibilityLabel={t("status.languageSwitchLabel")}
          accessibilityRole="button"
          hitSlop={4}
          onPress={onSwitchLanguage}
          sound="navigate"
          style={({ pressed }) => [
            styles.languageButton,
            pressed && styles.languageButtonPressed,
          ]}
          testID="status-strip-language-switch"
        >
          <Text
            accessible={false}
            style={styles.languageTargetGlyph}
            testID="status-strip-language-icon"
          >
            {targetLanguageGlyph}
          </Text>
        </PosPressable>
      ) : null}
      {appVersionLabel ? (
        <Text
          // 版本号最多两行右对齐（「v0.2.0 (23) ·」一行、「OTA xxxxxxxx」一行），
          // 限宽后不再独占约 260pt，把宽度让给左边的状态胶囊。
          numberOfLines={2}
          selectable={false}
          style={styles.version}
          testID="status-strip-app-version"
        >
          {appVersionLabel}
        </Text>
      ) : null}
    </View>
  );
}

const toneStyles = createPosStyles((colors) => ({
  danger: {
    backgroundColor: colors.red,
  },
  good: {
    backgroundColor: colors.green,
  },
  neutral: {
    backgroundColor: colors.chromeMuted,
  },
  warning: {
    backgroundColor: colors.yellow,
  },
}));

const styles = createPosStyles((colors) => ({
  brand: {
    color: colors.chromeInk,
    flexShrink: 0,
    fontSize: 17,
    fontWeight: "900",
    letterSpacing: 0.3,
    marginRight: 6,
  },
  cashierIdentity: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 0,
    gap: 4,
    marginLeft: 6,
  },
  cashierIdentityValue: {
    // 靠最大宽度截断（而不是靠外层收缩），长昵称显示省略号。
    maxWidth: POS_TOP_BAR_CASHIER_NAME_MAX_WIDTH,
  },
  container: {
    alignItems: "center",
    backgroundColor: colors.chrome,
    flexDirection: "row",
    gap: 6,
    minHeight: POS_TOP_BAR_HEIGHT,
    paddingHorizontal: 16,
  },
  deviceCashierColumn: {
    flexShrink: 0,
  },
  deviceCodeIdentity: {
    // 设备代码短且定长，始终完整显示；与分店名之间共留 12pt（行间距 6 + 这里 6）。
    flexShrink: 0,
    marginLeft: 6,
  },
  deviceCodeIdentityValue: {
    flexShrink: 0,
  },
  dot: {
    borderColor: colors.chromeChip,
    borderRadius: 5,
    borderWidth: 1.5,
    height: 9,
    position: "absolute",
    right: -3,
    top: -2,
    width: 9,
  },
  glyph: {
    flexShrink: 0,
    height: 16,
    width: 16,
  },
  glyphWithVia: {
    // 设备图标 + 连接方式图标并排，色点仍按 dot 的绝对定位落在整组右上角（连接方式图标上）。
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 0,
    gap: 2,
    height: 16,
  },
  identityValue: {
    color: colors.chromeInk,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
  indicator: {
    alignItems: "center",
    backgroundColor: colors.chromeChip,
    borderRadius: 16,
    flexDirection: "row",
    flexShrink: 1,
    gap: 5,
    minHeight: 32,
    minWidth: 0,
    paddingHorizontal: 8,
  },
  indicatorPressable: {
    borderColor: colors.chromeBorder,
    borderWidth: 1,
  },
  indicatorPressed: {
    opacity: 0.6,
  },
  languageButton: {
    alignItems: "center",
    borderColor: colors.chromeBorder,
    borderRadius: 8,
    borderWidth: 1.5,
    flexShrink: 0,
    justifyContent: "center",
    marginLeft: 6,
    minHeight: 44,
    minWidth: 52,
  },
  languageButtonPressed: {
    backgroundColor: colors.chromeChip,
  },
  languageTargetGlyph: {
    color: colors.chromeInk,
    fontSize: 14,
    fontWeight: "900",
    lineHeight: 17,
  },
  spacer: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  staticIdentity: {
    alignItems: "center",
    flexDirection: "row",
    gap: 4,
    minWidth: 0,
  },
  storeIdentity: {
    // 分店名不按内容定宽，只拿这一行其余各项排完后剩下的宽度（同时顶替弹性空白，把状态胶囊推到右侧），
    // 放不下就省略号收尾；剩余为负时由状态胶囊收缩。
    // 不能写成「按内容定宽 + flexShrink」：外层被压窄时 Yoga 不会回头压缩里面的文字，
    // 设备代码会溢出、盖住右侧的状态胶囊（英文界面实测）。
    flexBasis: 0,
    flexGrow: 1,
    flexShrink: 0,
    marginLeft: 8,
    minWidth: POS_TOP_BAR_STORE_MIN_WIDTH,
    overflow: "hidden",
  },
  // 分店名后面带时钟时，这一格至少要放得下分店名下限 + 时钟，更窄时由状态胶囊让位。
  storeIdentityWithClock: {
    minWidth: POS_TOP_BAR_STORE_MIN_WIDTH + POS_TOP_BAR_CLOCK_WIDTH,
  },
  storeIdentityValue: {
    flexShrink: 1,
    minWidth: 0,
  },
  terminalIdentity: {
    // 外框只用来分组（测试 / 无障碍定位），本身不参与布局：
    // 分店名、设备代码直接作为顶栏这一行的弹性子项分配宽度，避免嵌套收缩失效。
    display: "contents",
  },
  themeButtonDot: {
    backgroundColor: colors.accent,
    borderColor: colors.chrome,
    borderRadius: 6,
    borderWidth: 2,
    bottom: 8,
    height: 11,
    position: "absolute",
    right: 10,
    width: 11,
  },
  // 面板打开时按钮底色变亮、描边变白，和面板上的小三角对上。
  themeButtonOpen: {
    backgroundColor: colors.chromeChip,
    borderColor: colors.chromeInk,
  },
  updateIndicator: {
    // 下载中：普通胶囊底 + 强调色描边，比普通胶囊醒目，但不像「已就绪」那样实心。
    backgroundColor: colors.chromeChip,
    borderColor: colors.accent,
    borderWidth: 1,
    flexShrink: 0,
    overflow: "hidden",
  },
  updateReady: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
    borderWidth: 1,
    flexShrink: 0,
  },
  updateFailed: {
    backgroundColor: colors.red,
    borderColor: colors.red,
    borderWidth: 1,
    flexShrink: 0,
  },
  updateTrack: {
    // 进度条贴在胶囊底边内侧，不额外占高度。
    backgroundColor: colors.chromeChip,
    bottom: 3,
    height: 3,
    left: 12,
    overflow: "hidden",
    position: "absolute",
    right: 12,
    borderRadius: 2,
  },
  updateFill: {
    backgroundColor: colors.accent,
    borderRadius: 2,
    height: "100%",
  },
  updateValue: {
    color: colors.chromeInk,
    flexShrink: 0,
    fontSize: 12.5,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  value: {
    color: colors.chromeInk,
    // 胶囊被压窄时文字跟着收缩并以省略号结尾；不设的话 Text 保持原宽，
    // 会溢出胶囊、压到相邻胶囊上（英文界面尤其明显）。
    flexShrink: 1,
    fontSize: 12.5,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    minWidth: 0,
  },
  version: {
    color: colors.chromeMuted,
    flexShrink: 0,
    fontSize: 10.5,
    fontVariant: ["tabular-nums"],
    lineHeight: 13,
    marginLeft: 6,
    maxWidth: POS_TOP_BAR_VERSION_MAX_WIDTH,
    textAlign: "right",
  },
}));
