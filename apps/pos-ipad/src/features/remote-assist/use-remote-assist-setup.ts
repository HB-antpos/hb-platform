import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import type { RemoteAssistClientConfig } from "./remote-assist-contract";
import type { RemoteAssistReadiness } from "./remote-assist-registrar";
import type { RemoteAssistService, RemoteAssistView } from "./remote-assist-service";
import {
  isClientInputLikelyRestricted,
  planRemoteAssistSetup,
  RemoteAssistSetupWizard,
  type RemoteAssistSetupPlan,
  type RemoteAssistSetupSnapshot,
  type RemoteAssistWizardOutcome,
} from "./remote-assist-setup";

import type { SettingsCopyKey } from "@/features/settings/settings-copy";

/** 安装结束后的员工审计回调（REMOTE_MAINTENANCE_INSTALL）；调用方负责吞掉一切写入异常。 */
export type RemoteAssistInstallAuditHandler = (
  audit: Readonly<{
    outcome: "Succeeded" | "Failed";
    result: "installer-opened" | "failed";
    error?: unknown;
  }>,
) => Promise<void>;

/** 界面底部的一行反馈：下载进度、刚做完的动作结果或错误。 */
export type RemoteAssistFeedback =
  | Readonly<{ kind: "downloading"; percent: number }>
  | Readonly<{ kind: "message"; key: SettingsCopyKey; tone: "info" | "danger"; values?: Readonly<Record<string, string>> }>
  | null;

/** useRemoteAssistSetup 交给界面的状态与动作；设置页卡片和登录页对话框共用。 */
export type RemoteAssistSetupController = Readonly<{
  view: RemoteAssistView | null;
  readiness: RemoteAssistReadiness | null;
  /** 一键配置按真实状态算出的下一步（见 planRemoteAssistSetup）。 */
  plan: RemoteAssistSetupPlan;
  busy: boolean;
  feedback: RemoteAssistFeedback;
  /** 这份 RustDesk 是设备管家装的：不受「受限制的设置」限制，放行引导整段不显示。 */
  installedByDeviceAgent: boolean;
  /** RustDesk Input 无障碍多半被「受限制的设置」拦着（判定见 isClientInputLikelyRestricted）。 */
  restrictedLikely: boolean;
  /** 原生包能直接打开 RustDesk 的应用信息页；旧安卓包只给文字路径。 */
  canOpenClientAppDetails: boolean;
  install(): Promise<void>;
  open(): Promise<void>;
  openAppDetails(): Promise<void>;
  startWizard(): Promise<void>;
  /** 收起向导并清掉反馈：登录页关掉对话框时调用，免得回到前台时在背后继续拉起系统页面。 */
  stopWizard(): void;
  /** 重新读取状态；向导在待命时顺带续上下一步。 */
  refresh(): Promise<void>;
}>;

/**
 * 远程协助的状态读取与「一键配置」向导（设置页卡片、登录页对话框共用）。
 *
 * 中文注释：装好 / 更新 / 打开公司版 RustDesk，并自动登记进公司地址簿（固定密码由本机生成）。
 * 挂载时和从安装器、RustDesk 或系统设置页回来时（AppState 变 active）自动刷新状态，向导待命时顺带续上下一步。
 * service 为 null（iPad、旧安卓原生包）时什么都不做，只返回「读取中」的空状态，方便调用方无条件调用这个 hook。
 */
export function useRemoteAssistSetup({
  androidApiLevel = currentAndroidApiLevel(),
  onInstallAudit,
  service,
}: Readonly<{
  /** 安卓 API 级别，判断「受限制的设置」用；默认取本机，非安卓为 null。测试可注入。 */
  androidApiLevel?: number | null;
  /** 可选：安装器 / 授权页已打开或安装失败时记一条员工审计。 */
  onInstallAudit?: RemoteAssistInstallAuditHandler | undefined;
  service: RemoteAssistService | null;
}>): RemoteAssistSetupController {
  const [view, setView] = useState<RemoteAssistView | null>(null);
  const [readiness, setReadiness] = useState<RemoteAssistReadiness | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<RemoteAssistFeedback>(null);
  const mounted = useRef(true);

  // 最近一次读到的状态；一键配置的各步（含安装）从这里取最新配置，不依赖渲染时的闭包。
  const snapshotRef = useRef<RemoteAssistSetupSnapshot>({ view: null, readiness: null });

  /** 读取并刷新界面，同时把最新状态返回给调用方（一键配置据此判断上一步办成没有）。 */
  const refresh = useCallback(async (): Promise<RemoteAssistSetupSnapshot | null> => {
    if (!service) return null;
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

  /** 下载并交给系统安装器；手动点「下载并安装」与一键配置的安装步共用，进度与结果都显示在反馈行。 */
  const installWith = useCallback(
    async (config: RemoteAssistClientConfig): Promise<"installer-opened" | "permission-settings-opened" | null> => {
      if (!service) return null;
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
        if (mounted.current) setFeedback(remoteAssistErrorFeedback(error));
        return null;
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [onInstallAudit, service],
  );

  // 一键配置：按真实状态算下一步并执行；店员从系统页面回来（AppState 变 active → refresh）后自动续上。
  const wizard = useMemo(
    () =>
      new RemoteAssistSetupWizard({
        execute: async (step) => {
          if (!service) return undefined;
          if (step === "install") {
            const current = snapshotRef.current.view;
            if (current?.kind !== "loaded" || current.server.status !== "ready") return undefined;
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

  const showWizardOutcome = useCallback((outcome: RemoteAssistWizardOutcome) => {
    if (!mounted.current) return;
    if (outcome.kind === "done") setFeedback({ kind: "message", key: "remoteAssist.wizard.done", tone: "info" });
    if (outcome.kind === "stalled") setFeedback({ kind: "message", key: "remoteAssist.wizard.stalled", tone: "info" });
  }, []);

  const resumeWizard = useCallback(
    async (snapshot: RemoteAssistSetupSnapshot) => {
      // 回到前台、打开卡片等几个入口可能紧挨着触发，同一时刻只续一轮，免得重复执行同一步。
      if (!wizard.active || resuming.current) return;
      resuming.current = true;
      try {
        showWizardOutcome(await wizard.resume(snapshot));
      } catch (error) {
        if (mounted.current) setFeedback(remoteAssistErrorFeedback(error));
      } finally {
        resuming.current = false;
      }
    },
    [showWizardOutcome, wizard],
  );

  const refreshAndResume = useCallback(async () => {
    const snapshot = await refresh();
    if (snapshot) await resumeWizard(snapshot);
  }, [refresh, resumeWizard]);

  useEffect(() => {
    mounted.current = true;
    if (!service) {
      // 没有服务（或运行时重建后没了）：清掉上一份服务留下的状态，免得界面继续显示旧结论。
      setView(null);
      setReadiness(null);
      snapshotRef.current = { view: null, readiness: null };
      return () => {
        mounted.current = false;
      };
    }
    void refreshAndResume();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refreshAndResume();
    });
    return () => {
      mounted.current = false;
      subscription.remove();
    };
  }, [refreshAndResume, service]);

  const install = useCallback(async () => {
    if (view?.kind !== "loaded" || view.server.status !== "ready") return;
    await installWith(view.server.config);
  }, [installWith, view]);

  const startWizard = useCallback(async () => {
    setBusy(true);
    setFeedback(null);
    try {
      showWizardOutcome(await wizard.start(snapshotRef.current));
    } catch (error) {
      if (mounted.current) setFeedback(remoteAssistErrorFeedback(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [showWizardOutcome, wizard]);

  const stopWizard = useCallback(() => {
    wizard.stop();
    setFeedback(null);
  }, [wizard]);

  const open = useCallback(async () => {
    if (!service) return;
    setBusy(true);
    try {
      await service.open();
      setFeedback(null);
    } catch (error) {
      if (mounted.current) setFeedback(remoteAssistErrorFeedback(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [service]);

  // 「受限制的设置」放行入口：打开 RustDesk 的应用信息页，店员点右上角 ⋮ →「允许受限制的设置」。
  // 一键配置向导保持待命，店员放行后回来再点「一键配置」即可继续开无障碍。
  const openAppDetails = useCallback(async () => {
    if (!service) return;
    setBusy(true);
    try {
      await service.openClientAppDetails();
      if (mounted.current) setFeedback({ kind: "message", key: "remoteAssist.restricted.opened", tone: "info" });
    } catch (error) {
      if (mounted.current) setFeedback(remoteAssistErrorFeedback(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [service]);

  const plan = useMemo(() => planRemoteAssistSetup({ view, readiness }), [view, readiness]);
  // 无障碍多半被「受限制的设置」拦着：引导写得更明确、清单写明被系统限制。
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

  return {
    view,
    readiness,
    plan,
    busy,
    feedback,
    installedByDeviceAgent,
    restrictedLikely,
    canOpenClientAppDetails: service?.canOpenClientAppDetails === true,
    install,
    open,
    openAppDetails,
    startWizard,
    stopWizard,
    refresh: refreshAndResume,
  };
}

/**
 * 卡片 / 对话框上方的说明条要显示哪几句（只算文案键，不管怎么排版）。
 *
 * 中文注释：受管平板上安装 / 更新归设备管家，这里没有按钮可点，所以要写明「谁在管、现在等什么」，
 * 不再提示「总部没发布安装包 / 连不上服务器」那两句——它们说的是收银 App 自己下载的那条路。
 */
export function listRemoteAssistNotices(view: RemoteAssistView | null, plan: RemoteAssistSetupPlan): SettingsCopyKey[] {
  if (view === null) return [];
  if (view.kind === "native-missing") return ["remoteAssist.nativeMissing"];
  const notices: SettingsCopyKey[] = [];
  const managed = view.installed.managedByDeviceAgent === true;
  if (managed) notices.push("remoteAssist.managed.hint");
  if (plan.kind === "blocked" && plan.reason === "managed-pending") {
    notices.push(view.installed.installed ? "remoteAssist.managed.updatePending" : "remoteAssist.managed.installPending");
  }
  if (view.action === "conflict") notices.push("remoteAssist.conflictHint");
  if (!managed && view.server.status === "not-ready" && !view.installed.installed) notices.push("remoteAssist.notReady");
  if (!managed && view.server.status === "unreachable" && !view.installed.installed) notices.push("remoteAssist.unreachable");
  if (view.installed.officialClientInstalled) notices.push("remoteAssist.officialHint");
  return notices;
}

/** 本机安卓 API 级别；非安卓或读不出时为 null。 */
export function currentAndroidApiLevel(): number | null {
  if (Platform.OS !== "android") return null;
  const level = typeof Platform.Version === "number" ? Platform.Version : Number(Platform.Version);
  return Number.isFinite(level) ? level : null;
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

/** 把安装 / 一键配置抛出的错误码翻成店员能看懂的一句话。 */
export function remoteAssistErrorFeedback(error: unknown): RemoteAssistFeedback {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : "UNKNOWN";
  if (code === "REMOTE_ASSIST_SHA256_MISMATCH" || code === "REMOTE_ASSIST_DOWNLOAD_INVALID" || code === "REMOTE_ASSIST_ARCHIVE_INVALID") {
    return { kind: "message", key: "remoteAssist.error.corrupt", tone: "danger" };
  }
  if (code === "REMOTE_ASSIST_INSTALLED_SIGNER_CONFLICT") {
    return { kind: "message", key: "remoteAssist.conflictHint", tone: "danger" };
  }
  // 一键配置：HB POS 安装包太旧（没有对应原生函数）/ 已装的 RustDesk 太旧（没有一键设置页）。
  if (code === "REMOTE_ASSIST_NATIVE_OUTDATED") {
    return { kind: "message", key: "remoteAssist.nativeMissing", tone: "danger" };
  }
  if (code === "REMOTE_ASSIST_SETUP_UNAVAILABLE") {
    return { kind: "message", key: "remoteAssist.error.clientOutdated", tone: "danger" };
  }
  return { kind: "message", key: "remoteAssist.error.generic", tone: "danger", values: { code } };
}

/** 旁路尽力记审计：不等待、不抛错，绝不影响安装流程与界面状态。 */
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
