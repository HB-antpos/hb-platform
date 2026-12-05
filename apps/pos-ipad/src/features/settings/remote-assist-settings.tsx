import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform, Text, View } from "react-native";

import { settingsText, type SettingsCopyKey, type SettingsLocale } from "./settings-copy";

import { displayServerHost, type RemoteAssistClientConfig } from "@/features/remote-assist/remote-assist-contract";
import type { RemoteAssistReadiness } from "@/features/remote-assist/remote-assist-registrar";
import type {
  RemoteAssistService,
  RemoteAssistView,
} from "@/features/remote-assist/remote-assist-service";
import {
  isClientInputLikelyRestricted,
  planRemoteAssistSetup,
  RemoteAssistSetupWizard,
  type RemoteAssistSetupPlan,
  type RemoteAssistSetupSnapshot,
  type RemoteAssistWizardOutcome,
} from "@/features/remote-assist/remote-assist-setup";
import { PosButton } from "@/ui/controls/pos-button";
import { PosPill, type PosPillTone } from "@/ui/controls/pos-pill";
import { createPosStyles, posColors, posRadius, usePosThemeVersion } from "@/ui/theme";

type Translate = (key: SettingsCopyKey, values?: Readonly<Record<string, string | number>>) => string;

/** 安装结束后的员工审计回调（REMOTE_MAINTENANCE_INSTALL）；调用方负责吞掉一切写入异常。 */
export type RemoteAssistInstallAuditHandler = (
  audit: Readonly<{
    outcome: "Succeeded" | "Failed";
    result: "installer-opened" | "failed";
    error?: unknown;
  }>,
) => Promise<void>;

/** 卡片底部的一行反馈：下载进度、刚做完的动作结果或错误。 */
type Feedback =
  | Readonly<{ kind: "downloading"; percent: number }>
  | Readonly<{ kind: "message"; key: SettingsCopyKey; tone: "info" | "danger"; values?: Readonly<Record<string, string>> }>
  | null;

/**
 * 设置 →「远程协助」页签里的卡片（只在安卓平板显示）。
 *
 * 中文注释：装好 / 更新 / 打开公司版 RustDesk，并自动登记进公司地址簿（固定密码由本机生成）。
 * 就绪清单对应总部能否直接连上：登记、录屏授权（服务启动时同意一次）、无障碍、开机自启、锁屏未设密码。
 * 从系统安装器、RustDesk 或系统设置页回来时（AppState 变 active）自动刷新状态。
 */
export function RemoteAssistCard({
  androidApiLevel = currentAndroidApiLevel(),
  locale,
  onInstallAudit,
  service,
}: Readonly<{
  /** 安卓 API 级别，判断「受限制的设置」用；默认取本机，非安卓为 null。测试可注入。 */
  androidApiLevel?: number | null;
  locale: SettingsLocale;
  /** 可选：安装器 / 授权页已打开或安装失败时记一条员工审计。 */
  onInstallAudit?: RemoteAssistInstallAuditHandler | undefined;
  service: RemoteAssistService;
}>) {
  usePosThemeVersion();
  const t: Translate = (key, values) => settingsText(locale, key, values);
  const [view, setView] = useState<RemoteAssistView | null>(null);
  const [readiness, setReadiness] = useState<RemoteAssistReadiness | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const mounted = useRef(true);

  // 最近一次读到的状态；一键设置的各步（含安装）从这里取最新配置，不依赖渲染时的闭包。
  const snapshotRef = useRef<RemoteAssistSetupSnapshot>({ view: null, readiness: null });

  /** 读取并刷新界面，同时把最新状态返回给调用方（一键设置据此判断上一步办成没有）。 */
  const refresh = useCallback(async (): Promise<RemoteAssistSetupSnapshot | null> => {
    let loaded: RemoteAssistView;
    try {
      loaded = await service.load();
      if (!mounted.current) return null;
      setView(loaded);
      // 已是最新版就清掉缓存里的安装包，省几十 MB 空间。
      if (loaded.kind === "loaded" && loaded.action === "open" && loaded.server.status === "ready") {
        void service.cleanupDownloadedPackage();
      }
      if (loaded.kind !== "loaded" || !loaded.installed.installed) {
        setReadiness(null);
        snapshotRef.current = { view: loaded, readiness: null };
        return snapshotRef.current;
      }
    } catch {
      if (!mounted.current) return null;
      const fallback: RemoteAssistView = { kind: "loaded", ...unreachableFallback() };
      setView(fallback);
      snapshotRef.current = { view: fallback, readiness: null };
      return snapshotRef.current;
    }
    // 打开卡片或从 RustDesk / 系统设置回来时立即登记并刷新清单，不用等下一个心跳周期。
    try {
      const next = await service.sync();
      if (!mounted.current) return null;
      setReadiness(next);
      snapshotRef.current = { view: loaded, readiness: next };
    } catch {
      if (!mounted.current) return null;
      setReadiness(null);
      snapshotRef.current = { view: loaded, readiness: null };
    }
    return snapshotRef.current;
  }, [service]);

  /** 下载并交给系统安装器；手动点「下载并安装」与一键设置的安装步共用，进度与结果都显示在卡片底部。 */
  const installWith = useCallback(
    async (config: RemoteAssistClientConfig): Promise<"installer-opened" | "permission-settings-opened" | null> => {
      setBusy(true);
      setFeedback({ kind: "downloading", percent: 0 });
      try {
        const outcome = await service.install(config, ({ bytesWritten, totalBytes }) => {
          if (!mounted.current || totalBytes <= 0) return;
          setFeedback({ kind: "downloading", percent: Math.floor((bytesWritten / totalBytes) * 100) });
        });
        // 安装会在本机开放远程控制：卸载页面后也要留痕，所以在 mounted 判断之前记。
        // 只打开「允许安装应用」授权页时还没有安装任何东西，不记。
        if (outcome === "installer-opened") {
          reportInstallAudit(onInstallAudit, { outcome: "Succeeded", result: "installer-opened" });
        }
        if (!mounted.current) return null;
        setFeedback({
          kind: "message",
          key: outcome === "installer-opened" ? "remoteAssist.installerOpened" : "remoteAssist.permissionOpened",
          tone: "info",
        });
        return outcome;
      } catch (error) {
        reportInstallAudit(onInstallAudit, { outcome: "Failed", result: "failed", error });
        if (mounted.current) setFeedback(errorFeedback(error));
        return null;
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [onInstallAudit, service],
  );

  // 一键设置：按真实状态算下一步并执行；店员从系统页面回来（AppState 变 active → refresh）后自动续上。
  const wizard = useMemo(
    () =>
      new RemoteAssistSetupWizard({
        execute: async (step) => {
          if (step === "install") {
            const current = snapshotRef.current.view;
            if (current?.kind !== "loaded" || current.server.status !== "ready") return;
            const outcome = await installWith(current.server.config);
            // 刚打开了「安装未知应用」授权页：店员打开开关回来后，还是这一步，要再执行一次而不是判为没办成。
            return outcome === "permission-settings-opened" ? "run-again" : undefined;
          }
          await service.runSetupStep(step);
          if (mounted.current) {
            setFeedback({ kind: "message", key: `remoteAssist.wizard.guide.${step}`, tone: "info" });
          }
          return undefined;
        },
        reload: async () => (await refresh()) ?? snapshotRef.current,
        wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
      }),
    [installWith, refresh, service],
  );
  const resuming = useRef(false);

  const showWizardOutcome = (outcome: RemoteAssistWizardOutcome) => {
    if (!mounted.current) return;
    if (outcome.kind === "done") setFeedback({ kind: "message", key: "remoteAssist.wizard.done", tone: "info" });
    if (outcome.kind === "stalled") setFeedback({ kind: "message", key: "remoteAssist.wizard.stalled", tone: "info" });
  };

  const resumeWizard = useCallback(
    async (snapshot: RemoteAssistSetupSnapshot) => {
      // 回到前台、打开卡片等几个入口可能紧挨着触发，同一时刻只续一轮，免得重复执行同一步。
      if (!wizard.active || resuming.current) return;
      resuming.current = true;
      try {
        showWizardOutcome(await wizard.resume(snapshot));
      } catch (error) {
        if (mounted.current) setFeedback(errorFeedback(error));
      } finally {
        resuming.current = false;
      }
    },
    [wizard],
  );

  const refreshAndResume = useCallback(async () => {
    const snapshot = await refresh();
    if (snapshot) await resumeWizard(snapshot);
  }, [refresh, resumeWizard]);

  useEffect(() => {
    mounted.current = true;
    void refreshAndResume();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refreshAndResume();
    });
    return () => {
      mounted.current = false;
      subscription.remove();
    };
  }, [refreshAndResume]);

  const install = async () => {
    if (view?.kind !== "loaded" || view.server.status !== "ready") return;
    await installWith(view.server.config);
  };

  const startWizard = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      showWizardOutcome(await wizard.start(snapshotRef.current));
    } catch (error) {
      if (mounted.current) setFeedback(errorFeedback(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const open = async () => {
    setBusy(true);
    try {
      await service.open();
      setFeedback(null);
    } catch (error) {
      if (mounted.current) setFeedback(errorFeedback(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  // 「受限制的设置」放行入口：打开 RustDesk 的应用信息页，店员点右上角 ⋮ →「允许受限制的设置」。
  // 一键设置向导保持待命，店员放行后回来再点「一键设置」即可继续开无障碍。
  const openAppDetails = async () => {
    setBusy(true);
    try {
      await service.openClientAppDetails();
      if (mounted.current) setFeedback({ kind: "message", key: "remoteAssist.restricted.opened", tone: "info" });
    } catch (error) {
      if (mounted.current) setFeedback(errorFeedback(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const plan = useMemo(() => planRemoteAssistSetup({ view, readiness }), [view, readiness]);
  // 无障碍多半被「受限制的设置」拦着（判定见 isClientInputLikelyRestricted）：引导写得更明确、清单写明被系统限制。
  // 设备管家装的 RustDesk 不受限（见 isClientInputLikelyRestricted），放行引导整段不显示。
  const installedByDeviceAgent = view?.kind === "loaded" && view.installed.installedByDeviceAgent === true;
  const restrictedLikely =
    view?.kind === "loaded" &&
    view.installed.installed &&
    isClientInputLikelyRestricted(
      view.installed.installedFromUntrustedSource,
      androidApiLevel,
      view.installed.installedByDeviceAgent,
    );
  const status = describeStatus(view, t);
  const server = view?.kind === "loaded" && view.server.status === "ready"
    ? displayServerHost(view.server.config.idServer)
    : null;

  return (
    <View style={styles.card} testID="settings-remote-assist-card">
      <View style={styles.cardHeader}>
        <View style={styles.cardHeaderCopy}>
          <View style={styles.cardTitleRow}>
            <MaterialCommunityIcons accessible={false} color={posColors.ink} name="remote-desktop" size={20} />
            <Text style={styles.cardTitle}>{t("remoteAssist.title")}</Text>
            <PosPill label={status.label} testID="settings-remote-assist-status" tone={status.tone} />
          </View>
          <Text style={styles.cardHint}>{t("remoteAssist.hint")}</Text>
          {server ? (
            <Text style={styles.cardHint} testID="settings-remote-assist-server">
              {t("remoteAssist.server", { server })}
            </Text>
          ) : null}
        </View>
      </View>
      {renderNotice(view, plan, t)}
      {readiness ? renderChecklist(readiness, t, restrictedLikely) : null}
      {plan.kind === "step" ? (
        <View style={styles.wizard} testID="settings-remote-assist-wizard">
          <Text style={styles.wizardNext} testID="settings-remote-assist-wizard-next">
            {t("remoteAssist.wizard.next", { action: t(`remoteAssist.wizard.action.${plan.step}`) })}
          </Text>
          <PosButton
            disabled={busy}
            icon="auto-fix"
            label={t("remoteAssist.wizard.start")}
            loading={busy}
            onPress={() => void startWizard()}
            size="medium"
            testID="settings-remote-assist-wizard-start"
            tone="primary"
          />
          {plan.step === "accessibility" && !installedByDeviceAgent ? (
            <View style={styles.restricted} testID="settings-remote-assist-restricted">
              <Text
                style={restrictedLikely ? styles.feedbackDanger : styles.cardHint}
                testID="settings-remote-assist-restricted-hint"
              >
                {t(restrictedLikely ? "remoteAssist.restricted.likely" : "remoteAssist.restricted.fallback")}
              </Text>
              {/* 旧安卓原生包没有这个入口：只留文字里的手动路径，这段引导照样能随 OTA 生效。 */}
              {service.canOpenClientAppDetails ? (
                <PosButton
                  disabled={busy}
                  icon="shield-lock-open-outline"
                  label={t("remoteAssist.restricted.openAppDetails")}
                  onPress={() => void openAppDetails()}
                  size="medium"
                  testID="settings-remote-assist-app-details"
                  tone="secondary"
                />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
      <View style={styles.actionRow}>{renderActions(view, busy, t, install, open, refreshAndResume)}</View>
      {feedback ? (
        <Text
          style={[styles.feedback, feedback.kind === "message" && feedback.tone === "danger" ? styles.feedbackDanger : null]}
          testID="settings-remote-assist-feedback"
        >
          {feedback.kind === "downloading"
            ? t("remoteAssist.downloading", { percent: feedback.percent })
            : t(feedback.key, feedback.values)}
        </Text>
      ) : null}
    </View>
  );
}

function unreachableFallback(): Omit<Extract<RemoteAssistView, { kind: "loaded" }>, "kind"> {
  return {
    installed: {
      installed: false,
      versionCode: null,
      versionName: null,
      signingCertificateSha256: null,
      officialClientInstalled: false,
    },
    server: { status: "unreachable" },
    action: "none",
  };
}

function describeStatus(view: RemoteAssistView | null, t: Translate): Readonly<{ label: string; tone: PosPillTone }> {
  if (view === null) return { label: t("remoteAssist.loading"), tone: "neutral" };
  if (view.kind === "native-missing") return { label: t("remoteAssist.status.notInstalled"), tone: "neutral" };
  const version = view.installed.versionName ?? "";
  switch (view.action) {
    case "conflict":
      return { label: t("remoteAssist.status.conflict"), tone: "danger" };
    case "update":
      return view.server.status === "ready"
        ? { label: t("remoteAssist.status.updateAvailable", { version: view.server.config.artifact.version }), tone: "warning" }
        : { label: t("remoteAssist.status.installed", { version }), tone: "good" };
    case "open":
      return { label: t("remoteAssist.status.installed", { version }), tone: "good" };
    default:
      return { label: t("remoteAssist.status.notInstalled"), tone: "neutral" };
  }
}

function renderNotice(view: RemoteAssistView | null, plan: RemoteAssistSetupPlan, t: Translate) {
  if (view === null) return null;
  const notices: SettingsCopyKey[] = [];
  if (view.kind === "native-missing") {
    notices.push("remoteAssist.nativeMissing");
  } else {
    // 受管平板：安装 / 更新归设备管家，这里没有按钮可点，所以要写明「谁在管、现在等什么」，
    // 不再提示「总部没发布安装包 / 连不上服务器」那两句——它们说的是收银 App 自己下载的那条路。
    const managed = view.installed.managedByDeviceAgent === true;
    if (managed) notices.push("remoteAssist.managed.hint");
    if (plan.kind === "blocked" && plan.reason === "managed-pending") {
      notices.push(view.installed.installed ? "remoteAssist.managed.updatePending" : "remoteAssist.managed.installPending");
    }
    if (view.action === "conflict") notices.push("remoteAssist.conflictHint");
    if (!managed && view.server.status === "not-ready" && !view.installed.installed) notices.push("remoteAssist.notReady");
    if (!managed && view.server.status === "unreachable" && !view.installed.installed) notices.push("remoteAssist.unreachable");
    if (view.installed.officialClientInstalled) notices.push("remoteAssist.officialHint");
  }
  if (notices.length === 0) return null;
  return (
    <View style={styles.notice} testID="settings-remote-assist-notice">
      {notices.map((key) => (
        <Text key={key} style={styles.noticeText}>
          {t(key)}
        </Text>
      ))}
    </View>
  );
}

/** 本机安卓 API 级别；非安卓或读不出时为 null。 */
function currentAndroidApiLevel(): number | null {
  if (Platform.OS !== "android") return null;
  const level = typeof Platform.Version === "number" ? Platform.Version : Number(Platform.Version);
  return Number.isFinite(level) ? level : null;
}

/** 就绪清单：总部能否从地址簿直接连上本机，一眼看出缺哪一项。 */
function renderChecklist(readiness: RemoteAssistReadiness, t: Translate, restrictedLikely: boolean) {
  const client = readiness.client;
  const rows: Readonly<{ id: string; label: SettingsCopyKey; ok: boolean | null; detail?: SettingsCopyKey }>[] = [
    {
      id: "registration",
      label: "remoteAssist.check.registration",
      ok: readiness.registration === "registered",
      detail: `remoteAssist.registration.${readiness.registration}`,
    },
    { id: "screen", label: "remoteAssist.check.screen", ok: client?.screenCaptureReady ?? null },
    {
      id: "input",
      label: "remoteAssist.check.input",
      ok: client?.inputEnabled ?? null,
      // 没开且多半被系统限制：直接写明是被系统限制，而不是笼统的「需处理」。
      ...(client && !client.inputEnabled && restrictedLikely ? { detail: "remoteAssist.check.restricted" as const } : {}),
    },
    { id: "boot", label: "remoteAssist.check.boot", ok: client ? client.startOnBoot && client.canStartOnBoot : null },
    {
      id: "lock",
      label: "remoteAssist.check.lock",
      ok: readiness.deviceSecure === null ? null : !readiness.deviceSecure,
    },
  ];
  // 旧原生包读不到本机各项状态，只留一行提示更新安装包。
  const visibleRows = readiness.registration === "unsupported" ? rows.slice(0, 1) : rows;
  return (
    <View style={styles.checklist} testID="settings-remote-assist-checklist">
      {visibleRows.map((row) => (
        <View key={row.id} style={styles.checkRow} testID={`settings-remote-assist-check-${row.id}`}>
          <MaterialCommunityIcons
            accessible={false}
            color={row.ok === true ? posColors.green : row.ok === false ? posColors.red : posColors.mutedInk}
            name={row.ok === true ? "check-circle" : row.ok === false ? "alert-circle" : "minus-circle-outline"}
            size={18}
          />
          <Text style={styles.checkLabel}>{t(row.label)}</Text>
          <Text style={styles.checkValue}>
            {t(row.detail ?? (row.ok === true ? "remoteAssist.check.ok" : row.ok === false ? "remoteAssist.check.todo" : "remoteAssist.check.unknown"))}
          </Text>
        </View>
      ))}
      {readiness.deviceSecure ? (
        <Text style={styles.feedbackDanger} testID="settings-remote-assist-lock-hint">
          {t("remoteAssist.lockHint")}
        </Text>
      ) : null}
    </View>
  );
}

function renderActions(
  view: RemoteAssistView | null,
  busy: boolean,
  t: Translate,
  install: () => Promise<void>,
  open: () => Promise<void>,
  refresh: () => Promise<void>,
) {
  if (view === null || view.kind === "native-missing") return null;
  const buttons = [];
  if (view.action === "install" || view.action === "update") {
    buttons.push(
      <PosButton
        disabled={busy}
        icon="download"
        key="install"
        label={t(view.action === "install" ? "remoteAssist.action.install" : "remoteAssist.action.update")}
        loading={busy}
        onPress={() => void install()}
        size="medium"
        testID="settings-remote-assist-install"
        tone={view.action === "install" ? "primary" : "secondary"}
      />,
    );
  }
  if (view.installed.installed && view.action !== "conflict") {
    buttons.push(
      <PosButton
        disabled={busy}
        icon="open-in-new"
        key="open"
        label={t("remoteAssist.action.open")}
        onPress={() => void open()}
        size="medium"
        testID="settings-remote-assist-open"
        tone="primary"
      />,
    );
  }
  if (view.server.status === "unreachable" || view.action === "conflict") {
    buttons.push(
      <PosButton
        disabled={busy}
        icon="refresh"
        key="retry"
        label={t("remoteAssist.action.retry")}
        onPress={() => void refresh()}
        size="medium"
        testID="settings-remote-assist-retry"
        tone="secondary"
      />,
    );
  }
  return buttons;
}

function errorFeedback(error: unknown): Feedback {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : "UNKNOWN";
  if (code === "REMOTE_ASSIST_SHA256_MISMATCH" || code === "REMOTE_ASSIST_DOWNLOAD_INVALID" || code === "REMOTE_ASSIST_ARCHIVE_INVALID") {
    return { kind: "message", key: "remoteAssist.error.corrupt", tone: "danger" };
  }
  if (code === "REMOTE_ASSIST_INSTALLED_SIGNER_CONFLICT") {
    return { kind: "message", key: "remoteAssist.conflictHint", tone: "danger" };
  }
  // 一键设置：HB POS 安装包太旧（没有对应原生函数）/ 已装的 RustDesk 太旧（没有一键设置页）。
  if (code === "REMOTE_ASSIST_NATIVE_OUTDATED") {
    return { kind: "message", key: "remoteAssist.nativeMissing", tone: "danger" };
  }
  if (code === "REMOTE_ASSIST_SETUP_UNAVAILABLE") {
    return { kind: "message", key: "remoteAssist.error.clientOutdated", tone: "danger" };
  }
  return { kind: "message", key: "remoteAssist.error.generic", tone: "danger", values: { code } };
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
  cardHeader: { alignItems: "center", flexDirection: "row", gap: 12 },
  cardHeaderCopy: { flex: 1, gap: 4, minWidth: 0 },
  cardTitleRow: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 8 },
  cardTitle: { color: colors.ink, fontSize: 17, fontWeight: "900" },
  cardHint: { color: colors.mutedInk, fontSize: 12.5, fontWeight: "600", lineHeight: 18 },
  notice: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: posRadius.medium,
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  noticeText: { color: colors.ink, fontSize: 13, fontWeight: "600", lineHeight: 19 },
  actionRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  wizard: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 10 },
  wizardNext: { color: colors.ink, flex: 1, fontSize: 13, fontWeight: "800", minWidth: 0 },
  // 「受限制的设置」引导：在向导行里独占一整行（width 100% 让 flexWrap 换行），按钮靠左。
  restricted: { alignItems: "flex-start", gap: 8, width: "100%" },
  checklist: { gap: 6 },
  checkRow: { alignItems: "center", flexDirection: "row", gap: 8 },
  checkLabel: { color: colors.ink, flex: 1, fontSize: 13, fontWeight: "700", minWidth: 0 },
  checkValue: { color: colors.mutedInk, fontSize: 12.5, fontWeight: "700" },
  feedback: { color: colors.mutedInk, fontSize: 13, fontWeight: "700", lineHeight: 19 },
  feedbackDanger: { color: colors.red },
}));

/** 旁路尽力记审计：不等待、不抛错，绝不影响安装流程与卡片状态。 */
function reportInstallAudit(
  handler: RemoteAssistInstallAuditHandler | undefined,
  audit: Parameters<RemoteAssistInstallAuditHandler>[0],
): void {
  if (!handler) return;
  try {
    void handler(audit).catch(() => undefined);
  } catch {
    // 回调同步抛错同样忽略。
  }
}
