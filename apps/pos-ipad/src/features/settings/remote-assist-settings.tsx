import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Text, View } from "react-native";

import { settingsText, type SettingsCopyKey, type SettingsLocale } from "./settings-copy";

import { displayServerHost } from "@/features/remote-assist/remote-assist-contract";
import type { RemoteAssistReadiness } from "@/features/remote-assist/remote-assist-registrar";
import type {
  RemoteAssistService,
  RemoteAssistView,
} from "@/features/remote-assist/remote-assist-service";
import type { RemoteAssistSetupPlan } from "@/features/remote-assist/remote-assist-setup";
import {
  currentAndroidApiLevel,
  listRemoteAssistNotices,
  useRemoteAssistSetup,
  type RemoteAssistInstallAuditHandler,
} from "@/features/remote-assist/use-remote-assist-setup";
import { PosButton } from "@/ui/controls/pos-button";
import { PosPill, type PosPillTone } from "@/ui/controls/pos-pill";
import { createPosStyles, posColors, posRadius, usePosThemeVersion } from "@/ui/theme";

// 状态与向导逻辑已抽到 useRemoteAssistSetup（登录页对话框共用）；类型从这里继续导出，设置页的引用不用改。
export type { RemoteAssistInstallAuditHandler };

type Translate = (key: SettingsCopyKey, values?: Readonly<Record<string, string | number>>) => string;

/**
 * 设置 →「远程协助」页签里的卡片（只在安卓平板显示）。
 *
 * 中文注释：装好 / 更新 / 打开公司版 RustDesk，并自动登记进公司地址簿（固定密码由本机生成）。
 * 就绪清单对应总部能否直接连上：登记、录屏授权（服务启动时同意一次）、无障碍、开机自启、锁屏未设密码。
 * 从系统安装器、RustDesk 或系统设置页回来时（AppState 变 active）自动刷新状态（见 useRemoteAssistSetup）。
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
  const {
    busy,
    feedback,
    install,
    installedByDeviceAgent,
    open,
    openAppDetails,
    plan,
    readiness,
    refresh: refreshAndResume,
    restrictedLikely,
    startWizard,
    view,
  } = useRemoteAssistSetup({ androidApiLevel, onInstallAudit, service });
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
  // 显示哪几句与登录页对话框同一口径，见 listRemoteAssistNotices。
  const notices = listRemoteAssistNotices(view, plan);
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
