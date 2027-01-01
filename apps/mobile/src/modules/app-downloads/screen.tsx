import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ActivityIndicator, Linking, StyleSheet, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { IconButton, Portal, Snackbar, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { apiClient } from "@/shared/api/client";
import { BUSINESS_UI } from "@/components/ui/business-ui";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { WpfReleaseView } from "@/modules/wpf-versions/screen";
import { AndroidPadNativeChannel } from "./android-native";
import {
  buildAndroidNativePolicyPayload,
  resolveAndroidNativeSaveError,
  supportsAndroidTargeting,
} from "./android-native-logic";
import { appDownloadsApi } from "./api";
import { useLocalCopy, type SaveResult } from "./copy";
import {
  buildNativePolicyPayload,
  buildOtaPolicyPayload,
  isPolicyConflict,
  resolveAppDownloadsSection,
  type AppDownloadsApp,
  type AppDownloadsChannel,
} from "./logic";
import { NativeChannel } from "./native-channel";
import { resolvePosOtaPlatformError } from "./ota-assignments-logic";
import { OtaChannel } from "./ota-channel";
import { ReleaseOverviewView } from "./overview/overview-view";
import {
  RELEASE_OVERVIEW_QUERY_KEY,
  useReleaseOverview,
} from "./overview/use-release-overview";
import {
  parseReleaseCenterView,
  parseWpfChannel,
  type ReleaseCenterTarget,
  type ReleaseCenterTerminal,
  type ReleaseLaneStatus,
  type WpfChannel,
} from "./release-center-nav";
import {
  OTA_ASSIGNMENTS_QUERY_ROOT,
  loadSectionData,
  sectionQueryKey,
  type SectionData,
} from "./section-data";
import type {
  AndroidNativePolicyForm,
  AppDownloadEnvironment,
  AppDownloadPlatform,
  AppUpdateApp,
  HandheldPolicy,
  NativePolicyForm,
  OtaPolicyForm,
} from "./types";
import {
  Panel,
  ScreenFrame,
  TerminalNav,
  TextLink,
  UnderlineTabs,
  ui,
  type Tone,
} from "./ui";

/** Web 版本发布中心地址；终端视图带上 ?view=，与 Web 的终端取值一致。 */
function resolveWebReleaseCenterUrl(terminal: ReleaseCenterTerminal) {
  const baseUrl = apiClient.defaults.baseURL;
  try {
    const url = new URL("/system/app-downloads", baseUrl);
    if (terminal !== "overview") url.searchParams.set("view", terminal);
    return url.toString();
  } catch {
    return null;
  }
}

function isAppTerminal(
  terminal: ReleaseCenterTerminal,
): terminal is AppDownloadsApp {
  return (
    terminal === "mobile" ||
    terminal === "ipad" ||
    terminal === "android-pad" ||
    terminal === "handheld"
  );
}

function laneTone(status: ReleaseLaneStatus | null | undefined): Tone | null {
  switch (status) {
    case "active":
      return "success";
    case "pending":
      return "warning";
    case "error":
      return "danger";
    case "inactive":
      return "neutral";
    default:
      return null;
  }
}

/**
 * 版本发布中心（原「App 下载」与「WPF 版本管理」合并）：
 * 投放总览 + 员工端 / iPad POS / 安卓 Pad POS / 手持 POS / WPF 收银端五个终端，信息架构对齐 Web 版本发布中心。
 */
export default function AppDownloadsScreen() {
  const copy = useLocalCopy();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ view?: string; channel?: string }>();
  const [terminal, setTerminal] = useState<ReleaseCenterTerminal>(() =>
    parseReleaseCenterView(params.view),
  );
  const [wpfChannel, setWpfChannel] = useState<WpfChannel>(() =>
    parseWpfChannel(params.channel),
  );
  // 本页已打开时再从旧 WPF 入口或深链跳来：按新参数切一次终端。
  useEffect(() => {
    if (params.view) setTerminal(parseReleaseCenterView(params.view));
    if (params.channel) setWpfChannel(parseWpfChannel(params.channel));
  }, [params.view, params.channel]);
  const appTerminal = isAppTerminal(terminal) ? terminal : null;
  const [channel, setChannel] = useState<AppDownloadsChannel>("native");
  const [profile, setProfile] = useState<AppDownloadEnvironment>("production");
  const [platform, setPlatform] = useState<AppDownloadPlatform>("ios");
  const [saving, setSaving] = useState(false);
  const [wpfBusy, setWpfBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [snack, setSnack] = useState("");
  const saveInFlightRef = useRef(false);
  const busy = saving || wpfBusy;
  const app: AppDownloadsApp = appTerminal ?? "mobile";
  const section = resolveAppDownloadsSection(app, channel);
  const query = useQuery<SectionData>({
    queryKey: sectionQueryKey(section, profile, platform),
    queryFn: () => loadSectionData(section, profile, platform),
    retry: 1,
    // 总览与 WPF 终端不读 App 分区数据。
    enabled: appTerminal !== null,
  });
  // 终端切换上的状态点与 WPF 通道页签的状态点；与总览视图共用同一份查询缓存。
  const overview = useReleaseOverview();
  const data = query.data;
  const apiBaseUrl = apiClient.defaults.baseURL;
  const webReleaseCenterUrl = resolveWebReleaseCenterUrl(terminal);

  const invalidateOverview = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: RELEASE_OVERVIEW_QUERY_KEY,
    });
  }, [queryClient]);

  const readBack = async () => {
    try {
      const result = await query.refetch({ throwOnError: true });
      if (!result.data) throw new Error(copy.readbackFailed);
    } catch (error) {
      if (error instanceof Error && error.message === copy.readbackFailed)
        throw error;
      const wrapped = new Error(copy.readbackFailed);
      Object.assign(wrapped, { cause: error });
      throw wrapped;
    }
  };

  /**
   * 所有策略写入的统一出口：同一时刻只允许一个写入；
   * 版本冲突时重新读取权威状态，编辑弹层据此重置表单并提示管理员复核。
   */
  const runSave = async (
    execute: () => Promise<void>,
    successMessage = copy.saved,
    // 把后端业务错误码翻译成具体提示；返回 null 走通用失败文案。
    describeError?: (error: unknown) => string | null,
  ): Promise<SaveResult> => {
    if (saveInFlightRef.current) return { ok: false, message: "" };
    saveInFlightRef.current = true;
    setSaving(true);
    try {
      await execute();
      // 写入成功即让总览缓存失效：回到总览时看到的是新策略。
      invalidateOverview();
      await readBack();
      setSnack(successMessage);
      return { ok: true, message: successMessage };
    } catch (error) {
      if (isPolicyConflict(error)) {
        try {
          await readBack();
          return { ok: false, message: copy.conflict };
        } catch {
          return {
            ok: false,
            message: `${copy.conflict} · ${copy.readbackFailed}`,
          };
        }
      }
      // 写入已成功、只是读回失败：关闭弹层，避免重复提交
      if (error instanceof Error && error.message === copy.readbackFailed) {
        setSnack(copy.readbackFailed);
        return { ok: true, message: copy.readbackFailed };
      }
      return {
        ok: false,
        message: describeError?.(error) ?? `${copy.error}: ${String(error)}`,
      };
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const register = (
    target: AppUpdateApp,
    value: { appStoreId: string; buildNumber: string; storefront: string },
  ) =>
    runSave(async () => {
      await appDownloadsApi.registerIosRelease({
        app: target,
        appStoreId: value.appStoreId.trim(),
        buildNumber: value.buildNumber.trim(),
        storefront: value.storefront.trim().toLowerCase(),
      });
    }, copy.registered);

  const saveNative = (form: NativePolicyForm) =>
    runSave(async () => {
      if (data?.kind !== "native") throw new Error(copy.error);
      await appDownloadsApi.saveNativePolicy(
        data.app,
        buildNativePolicyPayload(
          form,
          data.policy.policyVersion,
          data.app === "pos-ipad",
        ),
      );
    });

  const saveMobileOta = (form: OtaPolicyForm) =>
    runSave(async () => {
      if (data?.kind !== "mobile-ota") throw new Error(copy.error);
      await appDownloadsApi.saveMobileOtaPolicy(
        data.policy.environment,
        data.policy.platform,
        buildOtaPolicyPayload(form, data.policy.policyVersion),
      );
    });

  /** 安卓原生最低构建号策略：员工端页保存 mobile-android，安卓平板页保存 pos-ipad-android。 */
  const saveAndroidNative = (form: AndroidNativePolicyForm) =>
    runSave(
      async () => {
        const target =
          data?.kind === "android-native"
            ? { app: data.app, policy: data.policy }
            : data?.kind === "native" && data.androidPolicy
              ? { app: "mobile-android" as const, policy: data.androidPolicy }
              : null;
        if (!target) throw new Error(copy.error);
        await appDownloadsApi.saveAndroidNativePolicy(
          target.app,
          buildAndroidNativePolicyPayload(
            form,
            target.policy.policyVersion,
            supportsAndroidTargeting(target.app),
          ),
        );
      },
      copy.saved,
      (error) => {
        const code = resolveAndroidNativeSaveError(error);
        return code ? copy.androidNative.errors[code] : null;
      },
    );

  const saveIpadOta = (form: OtaPolicyForm) =>
    runSave(
      async () => {
        if (data?.kind !== "ipad-ota") throw new Error(copy.error);
        const stores = form.enabled && form.targetScope === "stores";
        // 平台取自已加载的数据（iPad=ios / 安卓平板=android），保证读到哪个平台就写回哪个平台。
        await appDownloadsApi.saveIpadOtaRollout(data.platform, {
          expectedPolicyVersion: data.rollout.policyVersion,
          enabled: form.enabled,
          releaseId: form.enabled ? form.targetReleaseId || null : null,
          forceUpdate: form.enabled && form.required,
          targetScope: stores ? "stores" : "all",
          targetStoreGuids: stores ? (form.targetStoreGuids ?? []) : [],
          releaseMessage: form.enabled
            ? form.releaseMessage.trim() || null
            : null,
        });
      },
      copy.saved,
      (error) => {
        const kind = resolvePosOtaPlatformError(error);
        return kind ? copy.ota[kind] : null;
      },
    );

  const saveHandheld = (policy: HandheldPolicy, form: NativePolicyForm) =>
    runSave(async () => {
      const native = policy.lane.endsWith("native");
      await appDownloadsApi.saveHandheldPolicy(policy.lane, {
        expectedPolicyVersion: policy.policyVersion,
        enabled: form.enabled,
        required: form.enabled && form.required === true,
        candidateId: form.enabled ? form.releaseId.trim() || null : null,
        minimumSupportedVersion:
          form.enabled && native
            ? form.minimumSupportedVersion.trim() || null
            : null,
        minimumSupportedBuildNumber:
          form.enabled && native && form.minimumSupportedBuildNumber.trim()
            ? Number(form.minimumSupportedBuildNumber)
            : null,
        releaseMessage: form.enabled
          ? form.releaseMessage.trim() || null
          : null,
      });
    });

  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        appTerminal ? query.refetch() : Promise.resolve(),
        overview.refetch(),
        queryClient.invalidateQueries({
          queryKey: ["app-downloads-build-latest"],
        }),
        queryClient.invalidateQueries({
          queryKey: [OTA_ASSIGNMENTS_QUERY_ROOT],
        }),
      ]);
    } finally {
      setRefreshing(false);
    }
  };
  const onRefresh = () => void refresh();

  // 从总览点进某条线路：切到对应终端，并把渠道 / 平台 / WPF 通道对准该线路。
  const openLane = (target: ReleaseCenterTarget) => {
    if (target.terminal === "wpf") {
      setWpfChannel(target.wpfChannel);
      setTerminal("wpf");
      return;
    }
    setChannel(target.channel);
    // 安卓平板的线路 platform 恒为 android，但它不是「平台筛选」的含义：
    // 不能带偏员工端 / 手持 OTA 页上的平台选择。
    if (target.platform && target.terminal !== "android-pad")
      setPlatform(target.platform);
    setTerminal(target.terminal);
  };

  const wpfLaneTone = (wpf: WpfChannel) =>
    laneTone(
      overview.lanes.find(
        (lane) =>
          !lane.loading &&
          lane.navTarget.terminal === "wpf" &&
          lane.navTarget.wpfChannel === wpf,
      )?.status,
    );

  const header = (
    <View style={styles.header}>
      <View style={styles.titleRow}>
        <View style={ui.flexText}>
          <Text accessibilityRole="header" style={styles.title}>
            {copy.title}
          </Text>
          <Text style={styles.subtitle}>{copy.subtitle}</Text>
        </View>
        {webReleaseCenterUrl ? (
          <IconButton
            icon="web"
            mode="outlined"
            accessibilityLabel={copy.openWeb}
            iconColor={HB_COLORS.action}
            size={20}
            style={styles.webButton}
            onPress={() =>
              void Linking.openURL(webReleaseCenterUrl).catch(() =>
                setSnack(copy.error),
              )
            }
          />
        ) : null}
      </View>
      <TerminalNav
        accessibilityLabel={copy.terminalNav}
        options={[
          { value: "overview", label: copy.terminals.overview },
          {
            value: "mobile",
            label: copy.terminals.mobile,
            tone: laneTone(overview.terminalStatus.mobile),
          },
          {
            value: "ipad",
            label: copy.terminals.ipad,
            tone: laneTone(overview.terminalStatus.ipad),
          },
          {
            value: "android-pad",
            label: copy.terminals["android-pad"],
            tone: laneTone(overview.terminalStatus["android-pad"]),
          },
          {
            value: "handheld",
            label: copy.terminals.handheld,
            tone: laneTone(overview.terminalStatus.handheld),
          },
          {
            value: "wpf",
            label: copy.terminals.wpf,
            tone: laneTone(overview.terminalStatus.wpf),
          },
        ]}
        value={terminal}
        onChange={setTerminal}
        disabled={busy}
      />
      {appTerminal ? (
        <UnderlineTabs
          options={[
            { value: "native", label: copy.channels.native },
            { value: "ota", label: copy.channels.ota },
          ]}
          value={channel}
          onChange={setChannel}
          disabled={busy}
        />
      ) : terminal === "wpf" ? (
        // WPF 只有一种安装包：生产 / 预览两个通道就是它的两条线路。
        <UnderlineTabs
          options={[
            {
              value: "production",
              label: copy.wpfChannels.production,
              tone: wpfLaneTone("production"),
            },
            {
              value: "preview",
              label: copy.wpfChannels.preview,
              tone: wpfLaneTone("preview"),
            },
          ]}
          value={wpfChannel}
          onChange={setWpfChannel}
          disabled={busy}
        />
      ) : null}
    </View>
  );

  let content: ReactNode;
  if (terminal === "overview") {
    content = (
      <ReleaseOverviewView
        header={header}
        refreshing={refreshing}
        onRefresh={onRefresh}
        onOpenLane={openLane}
      />
    );
  } else if (terminal === "wpf") {
    content = (
      <WpfReleaseView
        header={header}
        channel={wpfChannel}
        onBusyChange={setWpfBusy}
        onChanged={invalidateOverview}
        webUrl={webReleaseCenterUrl}
      />
    );
  } else if (query.isLoading || !data) {
    content = (
      <ScreenFrame header={header} refreshing={false} onRefresh={onRefresh}>
        {query.error ? (
          <Panel>
            <View style={ui.cardBody}>
              <Text style={ui.error}>
                {copy.loadFailed}: {String(query.error)}
              </Text>
              <TextLink
                icon="refresh"
                label={copy.actions.retry}
                onPress={() => void query.refetch()}
              />
            </View>
          </Panel>
        ) : (
          <ActivityIndicator color={HB_COLORS.action} style={styles.loading} />
        )}
      </ScreenFrame>
    );
  } else if (
    channel === "native" &&
    (data.kind === "native" || data.kind === "handheld")
  ) {
    content = (
      <NativeChannel
        header={header}
        app={app}
        data={data}
        profile={profile}
        onProfileChange={setProfile}
        apiBaseUrl={apiBaseUrl}
        copy={copy}
        notify={setSnack}
        saving={saving}
        refreshing={refreshing}
        onRefresh={onRefresh}
        onSaveNative={saveNative}
        onSaveAndroidNative={saveAndroidNative}
        onSaveHandheld={saveHandheld}
        onRegister={register}
      />
    );
  } else if (channel === "native" && data.kind === "android-native") {
    content = (
      <AndroidPadNativeChannel
        header={header}
        data={data}
        profile={profile}
        onProfileChange={setProfile}
        apiBaseUrl={apiBaseUrl}
        copy={copy}
        notify={setSnack}
        saving={saving}
        refreshing={refreshing}
        onRefresh={onRefresh}
        onSave={saveAndroidNative}
      />
    );
  } else if (
    channel === "ota" &&
    data.kind !== "native" &&
    data.kind !== "android-native"
  ) {
    content = (
      <OtaChannel
        header={header}
        app={app}
        data={data}
        profile={profile}
        onProfileChange={setProfile}
        platform={platform}
        onPlatformChange={setPlatform}
        copy={copy}
        notify={setSnack}
        saving={saving}
        refreshing={refreshing}
        onRefresh={onRefresh}
        onSaveMobile={saveMobileOta}
        onSaveIpad={saveIpadOta}
        onSaveHandheld={saveHandheld}
      />
    );
  } else {
    content = (
      <ScreenFrame header={header} refreshing={false} onRefresh={onRefresh}>
        <ActivityIndicator color={HB_COLORS.action} style={styles.loading} />
      </ScreenFrame>
    );
  }

  return (
    // 顶部避开状态栏与灵动岛；底部由标签栏处理
    <SafeAreaView style={styles.container} edges={["top", "left", "right"]}>
      {content}
      <Portal>
        <Snackbar visible={Boolean(snack)} onDismiss={() => setSnack("")}>
          {snack}
        </Snackbar>
      </Portal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { ...BUSINESS_UI.screen },
  header: {
    paddingHorizontal: HB_SPACING.md,
    paddingTop: HB_SPACING.xs,
    gap: HB_SPACING.sm,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.sm,
  },
  title: {
    fontSize: 22,
    lineHeight: 30,
    fontWeight: "700",
    color: HB_COLORS.textPrimary,
  },
  subtitle: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  webButton: {
    margin: 0,
    width: 44,
    height: 44,
    borderRadius: HB_RADIUS.control,
    borderColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.white,
  },
  loading: { marginVertical: HB_SPACING.xl },
});
