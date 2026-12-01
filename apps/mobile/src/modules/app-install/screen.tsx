import { useState } from "react";
import {
  Linking,
  Platform,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { ActivityIndicator, Button, Portal, Snackbar, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { formatDateTime } from "@/modules/app-downloads/copy";
import {
  Panel,
  PrimaryButton,
  SecondaryButton,
  SegmentedControl,
  ui,
} from "@/modules/app-downloads/ui";
import { apiClient } from "@/shared/api/client";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { useAuthStore } from "@/store/auth-store";
import { canViewAppInstall } from "./access";
import { getAppInstallLinks } from "./api";
import {
  DeviceTargetPicker,
  InstallSteps,
  QrInstallPanel,
  WpfInstallPanel,
  type TargetOption,
} from "./install-parts";
import {
  defaultInstallPlatform,
  formatArtifactSize,
  resolveAndroidInstallUrl,
  resolveAndroidTabletInstallUrl,
  resolveWpfInstallLink,
  type AppInstallAndroid,
  type AppInstallLinks,
  type AppInstallPlatform,
  type AppInstallTarget,
} from "./logic";

type Translate = (key: string, values?: Record<string, string>) => string;

interface InstallTarget {
  url: string;
  version: string;
  build: string | null;
  source: string;
  meta: string[];
  hint: string;
}

/** 安卓 APK 的构建时间与包大小说明（员工 App / 安卓平板 POS 共用）。 */
function androidMeta(android: AppInstallAndroid, t: Translate) {
  const size = formatArtifactSize(android.artifactSize);
  return [
    ...(android.completedAt
      ? [t("labels.builtAt", { time: formatDateTime(android.completedAt) })]
      : []),
    ...(size ? [t("labels.size", { size })] : []),
  ];
}

/** 员工 App：按 iOS / Android 页签取对应安装地址。 */
function resolveMobileTarget(
  data: AppInstallLinks | undefined,
  platform: AppInstallPlatform,
  t: Translate,
): InstallTarget | null {
  if (platform === "ios") {
    const ios = data?.ios;
    if (!ios) return null;
    return {
      url: ios.appStoreUrl,
      version: ios.version,
      build: ios.buildNumber || null,
      source: t("labels.iosSource"),
      meta: ios.verifiedAt
        ? [t("labels.verifiedAt", { time: formatDateTime(ios.verifiedAt) })]
        : [],
      hint: t("hints.ios"),
    };
  }
  const android = data?.android;
  if (!android) return null;
  return {
    url: resolveAndroidInstallUrl(android, apiClient.defaults.baseURL),
    version: android.appVersion ?? "—",
    build: android.appBuildVersion,
    source: t("labels.androidSource"),
    meta: androidMeta(android, t),
    hint: t("hints.android"),
  };
}

export function AppInstallScreen() {
  const { t } = useAppTranslation("appInstall");
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const hasPermission = useAuthStore((state) => state.access.hasPermission);
  const isReview = useAuthStore((state) => state.iosReviewOfflineGuardActive);
  const allowed = canViewAppInstall(isAuthenticated, hasPermission, isReview);
  // 默认「员工 App」：从手机打开时看到的和改版前一样。
  const [target, setTarget] = useState<AppInstallTarget>("mobile");
  const [platform, setPlatform] = useState<AppInstallPlatform>(() =>
    defaultInstallPlatform(Platform.OS),
  );
  const [snack, setSnack] = useState("");
  const query = useQuery({
    queryKey: ["app-install-links"],
    queryFn: getAppInstallLinks,
    enabled: allowed,
  });
  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/(shell)/workbench");
  // 二维码尽量大，方便隔着柜台让别人扫；窄屏按宽度收缩。
  const qrSize = Math.min(240, Math.max(168, width - 150));
  const fail = () => setSnack(t("messages.actionFailed"));
  const copyLink = (url: string) =>
    void Clipboard.setStringAsync(url)
      .then(() => setSnack(t("messages.copied")))
      .catch(fail);
  const shareLink = (url: string) => void Share.share({ message: url }).catch(fail);

  const targetOptions: TargetOption[] = [
    {
      value: "mobile",
      icon: "cellphone",
      name: t("targets.mobile.name"),
      device: t("targets.mobile.device"),
    },
    {
      value: "androidTablet",
      icon: "tablet",
      name: t("targets.androidTablet.name"),
      device: t("targets.androidTablet.device"),
    },
    {
      value: "wpf",
      icon: "monitor",
      name: t("targets.wpf.name"),
      device: t("targets.wpf.device"),
    },
  ];

  const empty = (message: string) => (
    <Panel dashed>
      <View style={[ui.cardBody, styles.emptyBody]}>
        <MaterialCommunityIcons
          name="package-variant"
          size={32}
          color={HB_COLORS.textSecondary}
        />
        <Text style={ui.muted}>{message}</Text>
      </View>
    </Panel>
  );
  const copyShareRow = (url: string) => (
    <View style={styles.actionRow}>
      <SecondaryButton
        icon="content-copy"
        label={t("actions.copy")}
        style={styles.action}
        onPress={() => copyLink(url)}
      />
      <SecondaryButton
        icon="share-variant"
        label={t("actions.share")}
        style={styles.action}
        onPress={() => shareLink(url)}
      />
    </View>
  );

  const renderMobile = () => {
    const mobile = resolveMobileTarget(query.data, platform, t);
    if (!mobile) {
      return empty(platform === "ios" ? t("states.iosEmpty") : t("states.androidEmpty"));
    }
    return (
      <QrInstallPanel
        icon={platform === "ios" ? "apple" : "android"}
        source={mobile.source}
        url={mobile.url}
        qrSize={qrSize}
        version={t("labels.version", { version: mobile.version })}
        build={mobile.build ? t("labels.build", { build: mobile.build }) : null}
        meta={mobile.meta}
        hint={mobile.hint}
      >
        <PrimaryButton
          icon="open-in-new"
          label={t("actions.openHere")}
          onPress={() => void Linking.openURL(mobile.url).catch(fail)}
        />
        {copyShareRow(mobile.url)}
      </QrInstallPanel>
    );
  };

  // 安卓平板 POS：APK 是给门店平板的，手机上「在本机打开」没有意义，只留复制 / 分享。
  const renderTablet = () => {
    const tablet = query.data?.androidTablet;
    if (!tablet) return empty(t("states.tabletEmpty"));
    const url = resolveAndroidTabletInstallUrl(tablet, apiClient.defaults.baseURL);
    return (
      <QrInstallPanel
        icon="android"
        source={t("labels.tabletSource")}
        badge={t("targets.androidTablet.device")}
        url={url}
        qrSize={qrSize}
        version={t("labels.version", { version: tablet.appVersion ?? "—" })}
        build={tablet.appBuildVersion ? t("labels.build", { build: tablet.appBuildVersion }) : null}
        meta={androidMeta(tablet, t)}
        hint={t("hints.androidTablet")}
      >
        <InstallSteps
          title={t("labels.afterInstall")}
          items={[t("steps.tabletRegister"), t("steps.tabletUpdates")]}
        />
        {copyShareRow(url)}
      </QrInstallPanel>
    );
  };

  // WPF 收银端：电脑不能扫码，主角是短地址 + 「发送到电脑」（系统分享到微信 / 邮件）。
  const renderWpf = () => {
    const wpf = query.data?.wpf;
    if (!wpf) return empty(t("states.wpfEmpty"));
    const link = resolveWpfInstallLink(wpf, apiClient.defaults.baseURL);
    const size = formatArtifactSize(wpf.fileSize);
    return (
      <WpfInstallPanel
        source={t("labels.wpfSource")}
        badge={t("targets.wpf.device")}
        shortLabel={link.shortLabel}
        typeInBrowser={t("labels.typeInBrowser")}
        autoDownload={t("labels.autoDownload")}
        copyLabel={t("actions.copy")}
        onCopy={() => copyLink(link.url)}
        version={t("labels.version", { version: wpf.version })}
        versionNote={t("labels.wpfTarget")}
        rows={[
          ...(wpf.publishedAt
            ? [{ label: t("labels.publishedAt"), value: formatDateTime(wpf.publishedAt) }]
            : []),
          ...(size ? [{ label: t("labels.fileSize"), value: size }] : []),
          { label: t("labels.requirements"), value: t("labels.windowsRequirement") },
        ]}
        warning={t("hints.wpfUnsigned")}
      >
        <InstallSteps
          title={t("labels.afterInstall")}
          items={[t("steps.wpfRegister"), t("steps.wpfUpdates")]}
        />
        <View style={styles.actionRow}>
          <SecondaryButton
            icon="content-copy"
            label={t("actions.copy")}
            style={styles.action}
            onPress={() => copyLink(link.url)}
          />
          <PrimaryButton
            icon="send"
            label={t("actions.sendToComputer")}
            style={styles.action}
            onPress={() => shareLink(link.url)}
          />
        </View>
      </WpfInstallPanel>
    );
  };

  let body;
  if (!allowed) {
    body = <Text style={styles.centerText}>{t("messages.notAllowed")}</Text>;
  } else if (query.isLoading) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={HB_COLORS.action} />
        <Text style={ui.muted}>{t("states.loading")}</Text>
      </View>
    );
  } else if (query.isError) {
    body = (
      <View style={styles.center}>
        <Text style={ui.error}>{t("states.loadFailed")}</Text>
        <Button onPress={() => void query.refetch()}>{t("actions.retry")}</Button>
      </View>
    );
  } else if (target === "androidTablet") {
    body = renderTablet();
  } else if (target === "wpf") {
    body = renderWpf();
  } else {
    body = renderMobile();
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Button
          compact
          onPress={goBack}
          icon="chevron-left"
          labelStyle={styles.backLabel}
        >
          {t("actions.back")}
        </Button>
        <Text accessibilityRole="header" style={styles.title}>
          {t("title")}
        </Text>
        <View style={styles.headerSpacer} />
      </View>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          allowed ? (
            <RefreshControl
              refreshing={query.isRefetching}
              onRefresh={() => void query.refetch()}
            />
          ) : undefined
        }
      >
        {allowed ? (
          <>
            <Text style={ui.muted}>{t("subtitle")}</Text>
            <DeviceTargetPicker
              label={t("targetPicker")}
              options={targetOptions}
              value={target}
              onChange={setTarget}
            />
            {/* 只有员工 App 还分 iOS / Android，降为浅色次级页签。 */}
            {target === "mobile" ? (
              <SegmentedControl
                tone="soft"
                options={[
                  { value: "ios", label: t("platforms.ios") },
                  { value: "android", label: t("platforms.android") },
                ]}
                value={platform}
                onChange={setPlatform}
              />
            ) : null}
          </>
        ) : null}
        {body}
      </ScrollView>
      <Portal>
        <Snackbar visible={Boolean(snack)} onDismiss={() => setSnack("")} duration={2000}>
          {snack}
        </Snackbar>
      </Portal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: HB_COLORS.background },
  header: {
    minHeight: 56,
    backgroundColor: HB_COLORS.white,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
  backLabel: { color: HB_COLORS.action, fontSize: 16 },
  title: { fontSize: 18, lineHeight: 26, fontWeight: "700", color: HB_COLORS.textPrimary },
  headerSpacer: { width: 80 },
  content: { padding: HB_SPACING.md, gap: HB_SPACING.md },
  center: { alignItems: "center", justifyContent: "center", padding: 48, gap: 12 },
  centerText: { textAlign: "center", padding: 48, color: HB_COLORS.textSecondary },
  emptyBody: { alignItems: "center", paddingVertical: HB_SPACING.xl },
  actionRow: { flexDirection: "row", gap: HB_SPACING.sm },
  action: { flex: 1 },
});
