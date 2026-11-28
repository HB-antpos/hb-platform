import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";

import { settingsText, type SettingsCopyKey, type SettingsLocale } from "./settings-copy";

import { displayServerHost } from "@/features/remote-assist/remote-assist-contract";
import type {
  RemoteAssistService,
  RemoteAssistView,
} from "@/features/remote-assist/remote-assist-service";
import { PosButton } from "@/ui/controls/pos-button";
import { PosPill, type PosPillTone } from "@/ui/controls/pos-pill";
import { createPosStyles, posColors, posRadius, usePosThemeVersion } from "@/ui/theme";

type Translate = (key: SettingsCopyKey, values?: Readonly<Record<string, string | number>>) => string;

/** 卡片底部的一行反馈：下载进度、刚做完的动作结果或错误。 */
type Feedback =
  | Readonly<{ kind: "downloading"; percent: number }>
  | Readonly<{ kind: "message"; key: SettingsCopyKey; tone: "info" | "danger"; values?: Readonly<Record<string, string>> }>
  | null;

/**
 * 设置 → 设备注册「远程协助」卡片（只在安卓平板显示）。
 *
 * 中文注释：一期是「有人在场的协助」——Android 每次被控都要店员当场同意屏幕录制，做不到无人值守，
 * 所以这里只负责装好 / 更新 / 打开公司版 RustDesk；ID 与一次性密码由店员读给总部。
 * 从系统安装器或授权设置页回来时（AppState 变 active）自动刷新状态。
 */
export function RemoteAssistCard({
  locale,
  service,
}: Readonly<{ locale: SettingsLocale; service: RemoteAssistService }>) {
  usePosThemeVersion();
  const t: Translate = (key, values) => settingsText(locale, key, values);
  const [view, setView] = useState<RemoteAssistView | null>(null);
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
    } catch {
      if (mounted.current) setView({ kind: "loaded", ...unreachableFallback() });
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
      if (!mounted.current) return;
      setFeedback({
        kind: "message",
        key: outcome === "installer-opened" ? "remoteAssist.installerOpened" : "remoteAssist.permissionOpened",
        tone: "info",
      });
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
  feedback: { color: colors.mutedInk, fontSize: 13, fontWeight: "700", lineHeight: 19 },
  feedbackDanger: { color: colors.red },
}));
