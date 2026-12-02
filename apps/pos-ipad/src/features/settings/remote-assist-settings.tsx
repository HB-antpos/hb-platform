import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";

import { settingsText, type SettingsCopyKey, type SettingsLocale } from "./settings-copy";

import { displayServerHost } from "@/features/remote-assist/remote-assist-contract";
import type { RemoteAssistReadiness } from "@/features/remote-assist/remote-assist-registrar";
import type {
  RemoteAssistService,
  RemoteAssistView,
} from "@/features/remote-assist/remote-assist-service";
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
  locale,
  onInstallAudit,
  service,
}: Readonly<{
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

  const refresh = useCallback(async () => {
    try {
      const next = await service.load();
      if (!mounted.current) return;
      setView(next);
      // 已是最新版就清掉缓存里的安装包，省几十 MB 空间。
      if (next.kind === "loaded" && next.action === "open" && next.server.status === "ready") {
        void service.cleanupDownloadedPackage();
      }
      if (next.kind !== "loaded" || !next.installed.installed) {
        setReadiness(null);
        return;
      }
    } catch {
      if (mounted.current) setView({ kind: "loaded", ...unreachableFallback() });
      return;
    }
    // 打开卡片或从 RustDesk / 系统设置回来时立即登记并刷新清单，不用等下一个心跳周期。
    try {
      const next = await service.sync();
      if (mounted.current) setReadiness(next);
    } catch {
      if (mounted.current) setReadiness(null);
    }
  }, [service]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => {
      mounted.current = false;
      subscription.remove();
    };
  }, [refresh]);

  const install = async () => {
    if (view?.kind !== "loaded" || view.server.status !== "ready") return;
    const config = view.server.config;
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
        reportInstallAudit(onInstallAudit, {
          outcome: "Succeeded",
          result: "installer-opened",
        });
      }
      if (!mounted.current) return;
      setFeedback({
        kind: "message",
        key: outcome === "installer-opened" ? "remoteAssist.installerOpened" : "remoteAssist.permissionOpened",
        tone: "info",
      });
    } catch (error) {
      reportInstallAudit(onInstallAudit, { outcome: "Failed", result: "failed", error });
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
      {renderNotice(view, t)}
      {readiness ? renderChecklist(readiness, t) : null}
      <View style={styles.actionRow}>{renderActions(view, busy, t, install, open, refresh)}</View>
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

function renderNotice(view: RemoteAssistView | null, t: Translate) {
  if (view === null) return null;
  const notices: SettingsCopyKey[] = [];
  if (view.kind === "native-missing") {
    notices.push("remoteAssist.nativeMissing");
  } else {
    if (view.action === "conflict") notices.push("remoteAssist.conflictHint");
    if (view.server.status === "not-ready" && !view.installed.installed) notices.push("remoteAssist.notReady");
    if (view.server.status === "unreachable" && !view.installed.installed) notices.push("remoteAssist.unreachable");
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

/** 就绪清单：总部能否从地址簿直接连上本机，一眼看出缺哪一项。 */
function renderChecklist(readiness: RemoteAssistReadiness, t: Translate) {
  const client = readiness.client;
  const rows: Readonly<{ id: string; label: SettingsCopyKey; ok: boolean | null; detail?: SettingsCopyKey }>[] = [
    {
      id: "registration",
      label: "remoteAssist.check.registration",
      ok: readiness.registration === "registered",
      detail: `remoteAssist.registration.${readiness.registration}`,
    },
    { id: "screen", label: "remoteAssist.check.screen", ok: client?.screenCaptureReady ?? null },
    { id: "input", label: "remoteAssist.check.input", ok: client?.inputEnabled ?? null },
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
