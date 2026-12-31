import { MaterialCommunityIcons } from "@expo/vector-icons";
import { ScrollView, Text, View } from "react-native";

import type { RemoteAssistView } from "./remote-assist-service";
import type {
  RemoteAssistSetupBlockReason,
  RemoteAssistSetupPlan,
  RemoteAssistSetupStep,
} from "./remote-assist-setup";
import {
  listRemoteAssistNotices,
  type RemoteAssistSetupController,
} from "./use-remote-assist-setup";

import {
  settingsText,
  type SettingsCopyKey,
  type SettingsLocale,
} from "@/features/settings/settings-copy";
import { PosButton, type PosIconName } from "@/ui/controls/pos-button";
import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  createPosStyles,
  posColors,
  posRadius,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

type Translate = (key: SettingsCopyKey, values?: Readonly<Record<string, string | number>>) => string;

/**
 * 清单一行的状态：ok 已办好；tap 一键配置会带店员去点；wait 要等别人（收银员登录 / 设备管家）；
 * todo 没办好但一键配置这一轮不管（例如要先更新）；blocked 被挡住；unknown 读不到（显示「—」）。
 */
export type RemoteAssistLoginRowState = "ok" | "tap" | "wait" | "todo" | "blocked" | "unknown";

export type RemoteAssistLoginRow = Readonly<{
  id: "install" | "registration" | "boot" | "input" | "screen";
  label: SettingsCopyKey;
  icon: PosIconName;
  state: RemoteAssistLoginRowState;
  value: SettingsCopyKey;
}>;

export type RemoteAssistLoginVerdict =
  | Readonly<{ kind: "loading" }>
  /** 一键配置没有剩下的步骤；listed＝已登记进总部地址簿（登录页上多半读不到，见 describeRemoteAssistLogin）。 */
  | Readonly<{ kind: "ready"; listed: boolean }>
  | Readonly<{ kind: "steps"; count: number }>
  | Readonly<{ kind: "blocked"; reason: RemoteAssistSetupBlockReason }>;

export type RemoteAssistLoginModel = Readonly<{
  verdict: RemoteAssistLoginVerdict;
  rows: readonly RemoteAssistLoginRow[];
  /** RustDesk 的 ID；读不到时为 null，卡片上改写「打开 RustDesk 查看」。 */
  remoteId: string | null;
  /** 没登记、临时密码又没被关掉时，提示总部怎么用临时密码连。 */
  showTempPasswordHint: boolean;
  canOpenClient: boolean;
}>;

/** 这几种登记结果是被挡住了，照搬设置页清单里的说法；其余（离线、等待、读不到）都按「收银员登录后自动登记」。 */
const BLOCKED_REGISTRATIONS = new Set([
  "unsupported",
  "client-outdated",
  "signer-conflict",
  "registration-disabled",
  "not-eligible",
]);

/** 结论条已经把这几句说了，说明区不再重复；「总部尚未发布安装包」在登录页上多半只是没有收银员票据，不显示。 */
const NOTICES_COVERED_BY_VERDICT = new Set<SettingsCopyKey>([
  "remoteAssist.notReady",
  "remoteAssist.conflictHint",
  "remoteAssist.managed.installPending",
  "remoteAssist.managed.updatePending",
  "remoteAssist.nativeMissing",
]);

/**
 * 登录页对话框要显示的结论、清单和远程号（纯函数，便于单测）。
 *
 * 中文注释：数据全部来自 useRemoteAssistSetup 读到的 view / readiness / plan，不另外请求。
 * 登录页没有收银员票据，POS API 的远程维护接口会拒绝：登记一行只能显示「收银员登录后自动登记」，
 * RustDesk 状态与 ID 靠本机记住的上一份服务器配置去读（见 RemoteAssistService.sync）；这台平板从没有
 * 收银员登录过、本机还没记过配置时才读不到，按「—」和「打开 RustDesk 查看」显示。
 */
export function describeRemoteAssistLogin(
  setup: Pick<RemoteAssistSetupController, "plan" | "readiness" | "restrictedLikely" | "view">,
): RemoteAssistLoginModel {
  const { plan, readiness, restrictedLikely, view } = setup;
  const loaded = view?.kind === "loaded" ? view : null;
  const client = readiness?.client ?? null;
  const pending: readonly RemoteAssistSetupStep[] = plan.kind === "step" ? plan.remaining : [];
  const listed = readiness?.registration === "registered";
  const installed = loaded?.installed.installed === true;

  const rows: RemoteAssistLoginRow[] = [
    { id: "install", label: "remoteAssist.login.row.install", icon: "download-outline", ...installRow(loaded, pending) },
    {
      id: "registration",
      label: "remoteAssist.login.row.registration",
      icon: "book-account-outline",
      ...(loaded === null
        ? unknownRow()
        : listed
          ? { state: "ok" as const, value: "remoteAssist.registration.registered" as const }
          : pending.includes("open-client")
            ? tapRow()
            : readiness && BLOCKED_REGISTRATIONS.has(readiness.registration)
              ? { state: "blocked" as const, value: `remoteAssist.registration.${readiness.registration}` as SettingsCopyKey }
              : { state: "wait" as const, value: "remoteAssist.login.value.registerAfterSignIn" as const }),
    },
    {
      id: "boot",
      label: "remoteAssist.login.row.boot",
      icon: "power",
      ...clientRow(client ? client.canStartOnBoot && client.startOnBoot : null, "remoteAssist.login.value.on", pending.includes("permissions")),
    },
    {
      id: "input",
      label: "remoteAssist.login.row.input",
      icon: "human",
      ...clientRow(client?.inputEnabled ?? null, "remoteAssist.login.value.on", pending.includes("accessibility")),
      // 没开且多半被系统限制：直接写明是被系统限制，与设置页清单同一说法。
      ...(client && !client.inputEnabled && restrictedLikely ? { value: "remoteAssist.check.restricted" as const } : {}),
    },
    {
      id: "screen",
      label: "remoteAssist.login.row.screen",
      icon: "monitor-share",
      ...clientRow(client?.screenCaptureReady ?? null, "remoteAssist.login.value.started", pending.includes("service")),
    },
  ];

  const verdict: RemoteAssistLoginVerdict =
    view === null || plan.kind === "loading"
      ? { kind: "loading" }
      : plan.kind === "done"
        ? { kind: "ready", listed }
        : plan.kind === "step"
          ? { kind: "steps", count: plan.remaining.length }
          : { kind: "blocked", reason: plan.reason };

  const canOpenClient = installed && loaded?.action !== "conflict";
  return {
    verdict,
    rows,
    remoteId: client?.configReady && client.id ? client.id : null,
    // 登记服务把验证方式改成「只用固定密码」后，RustDesk 不再提供临时密码，这句话就不成立了，不显示。
    showTempPasswordHint: canOpenClient && !listed && client?.verificationMethod !== "use-permanent-password",
    canOpenClient,
  };
}

/**
 * 登录页「远程协助」按钮要不要挂黄点：确定还没配好时才挂。
 * 读不到状态（client-unreadable，登录页上常见）不算，免得每台平板都挂着点；读取中也不挂。
 */
export function remoteAssistNeedsAttention(plan: RemoteAssistSetupPlan): boolean {
  if (plan.kind === "step") return true;
  if (plan.kind === "blocked") return plan.reason !== "client-unreadable" && plan.reason !== "native-missing";
  return false;
}

/** 按 RustDesk 自己的显示方式分组：纯数字从右往左每 3 位一组（1242514838 → 1 242 514 838），其他原样一组。 */
export function groupRemoteId(id: string): string[] {
  if (!/^\d+$/u.test(id) || id.length <= 3) return [id];
  const head = id.length % 3 || 3;
  const groups = [id.slice(0, head)];
  for (let index = head; index < id.length; index += 3) groups.push(id.slice(index, index + 3));
  return groups;
}

/**
 * 收银员登录页上的「远程协助」对话框（只在安卓平板显示）。
 *
 * 中文注释：内容和设置页的远程协助卡片同源（同一个 useRemoteAssistSetup），压成一个对话框：
 * 左边结论 + 五行清单，右边远程号与说明，底部「打开 RustDesk」+ 主按钮（没配好＝一键配置，配好＝关闭）。
 * 盖在登录页上的是普通 View 而不是原生 Modal：原生 Modal 会另开窗口，扫码枪按键和条码框焦点都会被它截走。
 */
export function RemoteAssistLoginDialog({
  deviceCode = null,
  locale,
  onClose,
  setup,
  storeCode = null,
}: Readonly<{
  deviceCode?: string | null;
  locale: SettingsLocale;
  onClose(): void;
  setup: RemoteAssistSetupController;
  storeCode?: string | null;
}>) {
  usePosThemeVersion();
  const t: Translate = (key, values) => settingsText(locale, key, values);
  const model = describeRemoteAssistLogin(setup);
  const { busy, feedback, plan, readiness, view } = setup;
  const loaded = view?.kind === "loaded" ? view : null;
  const notices = listRemoteAssistNotices(view, plan).filter((key) => !NOTICES_COVERED_BY_VERDICT.has(key));
  const deviceLine = storeCode && deviceCode
    ? t("remoteAssist.login.id.device", { store: storeCode, device: deviceCode })
    : (deviceCode ?? null);
  const showRestricted = plan.kind === "step" && plan.step === "accessibility" && !setup.installedByDeviceAgent;
  // 可选更新（一键配置这一轮不含安装时）与「重试」沿用设置页卡片的按钮，别丢功能。
  const showUpdate = loaded?.action === "update" && !(plan.kind === "step" && plan.remaining.includes("install"));
  const showRetry = loaded !== null && (loaded.server.status === "unreachable" || loaded.action === "conflict");

  return (
    <View accessibilityViewIsModal style={styles.overlay} testID="login-remote-assist-dialog">
      <PosPressable
        accessible={false}
        onPress={onClose}
        sound="navigate"
        style={styles.backdrop}
        testID="login-remote-assist-backdrop"
      />
      <View style={styles.sheet}>
        <View style={styles.header}>
          <MaterialCommunityIcons accessible={false} color={posColors.blue} name="headset" size={30} />
          <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>
            {t("remoteAssist.login.title")}
          </Text>
          <PosPressable
            accessibilityLabel={t("remoteAssist.login.close")}
            accessibilityRole="button"
            onPress={onClose}
            sound="navigate"
            style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
            testID="login-remote-assist-close"
          >
            <MaterialCommunityIcons accessible={false} color={posColors.ink} name="close" size={26} />
          </PosPressable>
        </View>
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          style={styles.bodyScroll}
        >
          <View style={styles.left}>
            {renderVerdict(model.verdict, loaded, t)}
            <View style={styles.rows} testID="login-remote-assist-checklist">
              {model.rows.map((row, index) => renderRow(row, index === model.rows.length - 1, t))}
            </View>
          </View>
          <View style={styles.right}>
            {renderRemoteId(model.remoteId, deviceLine, t)}
            {model.showTempPasswordHint ? (
              <Text style={styles.fine} testID="login-remote-assist-temp-password">
                {t("remoteAssist.login.tempPasswordHint")}
              </Text>
            ) : null}
            {notices.length > 0 || readiness?.deviceSecure ? (
              <View style={styles.notice} testID="login-remote-assist-notice">
                {notices.map((key) => (
                  <Text key={key} style={styles.noticeText}>
                    {t(key)}
                  </Text>
                ))}
                {readiness?.deviceSecure ? (
                  <Text style={[styles.noticeText, styles.danger]}>{t("remoteAssist.lockHint")}</Text>
                ) : null}
              </View>
            ) : null}
            {showRestricted ? (
              <View style={styles.restricted} testID="login-remote-assist-restricted">
                <Text style={[styles.fine, setup.restrictedLikely && styles.danger]}>
                  {t(setup.restrictedLikely ? "remoteAssist.restricted.likely" : "remoteAssist.restricted.fallback")}
                </Text>
                {/* 旧安卓原生包没有这个入口：只留文字里的手动路径。 */}
                {setup.canOpenClientAppDetails ? (
                  <PosButton
                    disabled={busy}
                    icon="shield-lock-open-outline"
                    label={t("remoteAssist.restricted.openAppDetails")}
                    onPress={() => void setup.openAppDetails()}
                    size="medium"
                    testID="login-remote-assist-app-details"
                    tone="secondary"
                  />
                ) : null}
              </View>
            ) : null}
            {showUpdate || showRetry ? (
              <View style={styles.extraActions}>
                {showUpdate ? (
                  <PosButton
                    disabled={busy}
                    icon="download"
                    label={t("remoteAssist.action.update")}
                    onPress={() => void setup.install()}
                    size="medium"
                    testID="login-remote-assist-update"
                    tone="secondary"
                  />
                ) : null}
                {showRetry ? (
                  <PosButton
                    disabled={busy}
                    icon="refresh"
                    label={t("remoteAssist.action.retry")}
                    onPress={() => void setup.refresh()}
                    size="medium"
                    testID="login-remote-assist-retry"
                    tone="secondary"
                  />
                ) : null}
              </View>
            ) : null}
            {feedback ? (
              <Text
                style={[styles.feedback, feedback.kind === "message" && feedback.tone === "danger" && styles.danger]}
                testID="login-remote-assist-feedback"
              >
                {feedback.kind === "downloading"
                  ? t("remoteAssist.downloading", { percent: feedback.percent })
                  : t(feedback.key, feedback.values)}
              </Text>
            ) : null}
            <View style={styles.spacer} />
            <View style={styles.actions}>
              {model.canOpenClient ? (
                <PosButton
                  disabled={busy}
                  fill
                  icon="open-in-new"
                  label={t("remoteAssist.action.open")}
                  onPress={() => void setup.open()}
                  // 底部按钮文案都短：限定一行，免得 iOS 把单行字按两行高度顶到上半截、和图标错开。
                  numberOfLines={1}
                  size="large"
                  testID="login-remote-assist-open"
                  tone="secondary"
                />
              ) : null}
              {plan.kind === "step" ? (
                <PosButton
                  disabled={busy}
                  fill
                  icon="auto-fix"
                  label={t("remoteAssist.wizard.start")}
                  loading={busy}
                  onPress={() => void setup.startWizard()}
                  numberOfLines={1}
                  size="large"
                  testID="login-remote-assist-setup"
                  tone="primary"
                />
              ) : (
                <PosButton
                  fill
                  label={t("remoteAssist.login.close")}
                  onPress={onClose}
                  numberOfLines={1}
                  size="large"
                  testID="login-remote-assist-done"
                  tone="primary"
                />
              )}
            </View>
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

function installRow(
  loaded: Extract<RemoteAssistView, { kind: "loaded" }> | null,
  pending: readonly RemoteAssistSetupStep[],
): Pick<RemoteAssistLoginRow, "state" | "value"> {
  if (loaded === null) return unknownRow();
  if (loaded.action === "conflict") return { state: "blocked", value: "remoteAssist.status.conflict" };
  // 要装 / 要先更新：一键配置第一步就是它，店员在系统安装器里点一下「安装」。
  if (pending.includes("install")) return tapRow();
  if (loaded.installed.installed) return { state: "ok", value: "remoteAssist.login.value.installed" };
  if (loaded.installed.managedByDeviceAgent === true) return { state: "wait", value: "remoteAssist.login.value.agentInstalls" };
  return { state: "wait", value: "remoteAssist.login.value.installAfterSignIn" };
}

/** RustDesk 回报的一项开关：读不到＝「—」，开了＝okValue，没开时看一键配置这一轮管不管它。 */
function clientRow(
  ok: boolean | null,
  okValue: SettingsCopyKey,
  inWizard: boolean,
): Pick<RemoteAssistLoginRow, "state" | "value"> {
  if (ok === null) return unknownRow();
  if (ok) return { state: "ok", value: okValue };
  return inWizard ? tapRow() : { state: "todo", value: "remoteAssist.check.todo" };
}

function tapRow(): Pick<RemoteAssistLoginRow, "state" | "value"> {
  return { state: "tap", value: "remoteAssist.login.value.tap" };
}

function unknownRow(): Pick<RemoteAssistLoginRow, "state" | "value"> {
  return { state: "unknown", value: "remoteAssist.check.unknown" };
}

function renderVerdict(
  verdict: RemoteAssistLoginVerdict,
  loaded: Extract<RemoteAssistView, { kind: "loaded" }> | null,
  t: Translate,
) {
  const content = verdictContent(verdict, loaded, t);
  return (
    <View
      style={[styles.verdict, VERDICT_TONE_STYLE[content.tone]]}
      testID="login-remote-assist-verdict"
    >
      <View style={[styles.verdictIcon, VERDICT_ICON_STYLE[content.tone]]}>
        <MaterialCommunityIcons accessible={false} color={posColors.surface} name={content.icon} size={30} />
      </View>
      <View style={styles.verdictCopy}>
        <Text style={[styles.verdictTitle, VERDICT_TITLE_STYLE[content.tone]]} testID="login-remote-assist-verdict-title">
          {content.title}
        </Text>
        {content.body ? (
          <Text style={styles.verdictBody} testID="login-remote-assist-verdict-body">
            {content.body}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

type VerdictTone = "good" | "warning" | "danger" | "neutral";

function verdictContent(
  verdict: RemoteAssistLoginVerdict,
  loaded: Extract<RemoteAssistView, { kind: "loaded" }> | null,
  t: Translate,
): Readonly<{ tone: VerdictTone; icon: PosIconName; title: string; body: string | null }> {
  switch (verdict.kind) {
    case "loading":
      return { tone: "neutral", icon: "headset", title: t("remoteAssist.loading"), body: null };
    case "ready":
      return {
        tone: "good",
        icon: "check-bold",
        title: t("remoteAssist.login.ready.title"),
        body: t(verdict.listed ? "remoteAssist.login.ready.listed" : "remoteAssist.login.ready.unlisted"),
      };
    case "steps":
      return {
        tone: "warning",
        icon: "headset",
        title: t("remoteAssist.login.steps.title", { count: verdict.count }),
        body: t("remoteAssist.login.steps.body", { count: verdict.count }),
      };
    case "blocked":
      return {
        tone: verdict.reason === "conflict" ? "danger" : "warning",
        icon: verdict.reason === "conflict" ? "alert-circle-outline" : "headset",
        title: t(`remoteAssist.login.blocked.${verdict.reason}.title`),
        body: t(blockedBody(verdict.reason, loaded)),
      };
  }
}

function blockedBody(
  reason: RemoteAssistSetupBlockReason,
  loaded: Extract<RemoteAssistView, { kind: "loaded" }> | null,
): SettingsCopyKey {
  switch (reason) {
    case "native-missing":
    case "native-outdated":
      return "remoteAssist.nativeMissing";
    case "conflict":
      return "remoteAssist.conflictHint";
    case "managed-pending":
      return loaded?.installed.installed ? "remoteAssist.managed.updatePending" : "remoteAssist.managed.installPending";
    case "server-unavailable":
    case "client-outdated":
    case "client-unreadable":
      return `remoteAssist.login.blocked.${reason}.body`;
  }
}

const ROW_MARK: Record<RemoteAssistLoginRowState, PosIconName> = {
  ok: "check-bold",
  tap: "gesture-tap",
  wait: "clock-outline",
  todo: "alert-circle-outline",
  blocked: "alert-circle-outline",
  unknown: "minus",
};

function renderRow(row: RemoteAssistLoginRow, last: boolean, t: Translate) {
  return (
    <View
      key={row.id}
      style={[styles.row, last && styles.rowLast]}
      testID={`login-remote-assist-row-${row.id}`}
    >
      <MaterialCommunityIcons accessible={false} color={posColors.mutedInk} name={row.icon} size={24} />
      <Text style={styles.rowLabel}>{t(row.label)}</Text>
      <Text
        numberOfLines={2}
        style={[styles.rowValue, ROW_VALUE_STYLE[row.state]]}
        testID={`login-remote-assist-row-${row.id}-value`}
      >
        {t(row.value)}
      </Text>
      <View style={[styles.rowMark, ROW_MARK_STYLE[row.state]]}>
        <MaterialCommunityIcons
          accessible={false}
          color={ROW_MARK_COLOR[row.state]()}
          name={ROW_MARK[row.state]}
          size={18}
        />
      </View>
    </View>
  );
}

function renderRemoteId(remoteId: string | null, deviceLine: string | null, t: Translate) {
  const groups = remoteId ? groupRemoteId(remoteId) : null;
  return (
    <View style={styles.ticket} testID="login-remote-assist-ticket">
      <View style={styles.ticketHeading}>
        <MaterialCommunityIcons accessible={false} color={posColors.mutedInk} name="phone-outline" size={22} />
        <Text style={styles.ticketHeadingText}>{t("remoteAssist.login.id.heading")}</Text>
      </View>
      {groups ? (
        <View
          accessibilityLabel={`${t("remoteAssist.login.id.label")} ${groups.join(" ")}`}
          accessible
          style={styles.idGroups}
          testID="login-remote-assist-id"
        >
          {groups.map((group, index) => (
            // 按位数分宽度：「1 242 514 838」里只有一位的那组窄一些，四组也能并排放下。
            <View key={`${index}-${group}`} style={[styles.idGroup, { flexGrow: Math.max(group.length, 1) }]}>
              <Text adjustsFontSizeToFit minimumFontScale={0.5} numberOfLines={1} style={styles.idDigits}>
                {group}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <View style={styles.idMissing} testID="login-remote-assist-id-missing">
          <Text style={styles.idMissingText}>{t("remoteAssist.login.id.missing")}</Text>
        </View>
      )}
      <View style={styles.ticketFooter}>
        <Text style={styles.ticketFooterText}>{t("remoteAssist.login.id.label")}</Text>
        {deviceLine ? (
          <Text numberOfLines={1} style={[styles.ticketFooterText, styles.ticketDevice]} testID="login-remote-assist-device">
            {deviceLine}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  // 铺满整个登录路由、盖在登录屏幕之上（与登录页蓝牙扫码枪面板同一做法）。
  overlay: {
    alignItems: "center",
    backgroundColor: colors.overlay,
    bottom: 0,
    justifyContent: "center",
    left: 0,
    padding: 24,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 20,
  },
  backdrop: { bottom: 0, left: 0, position: "absolute", right: 0, top: 0 },
  sheet: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.sheet + 4,
    borderWidth: 1,
    maxHeight: "94%",
    maxWidth: 1080,
    overflow: "hidden",
    shadowColor: colors.shadow,
    shadowOffset: { height: 10, width: 0 },
    shadowOpacity: 0.22,
    shadowRadius: 24,
    width: "92%",
  },
  header: {
    alignItems: "center",
    borderBottomColor: colors.surfaceSunken,
    borderBottomWidth: 1.5,
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: 24,
    paddingVertical: 14,
  },
  title: { color: colors.ink, flex: 1, fontSize: 24, fontWeight: "900", minWidth: 0 },
  closeButton: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1.5,
    height: posTouch.medium,
    justifyContent: "center",
    width: posTouch.medium,
  },
  pressed: { opacity: 0.72 },
  bodyScroll: { flexShrink: 1 },
  body: { flexDirection: "row", gap: 20, padding: 20, paddingBottom: 22 },
  left: { flex: 1.15, gap: 12, minWidth: 0 },
  right: { flex: 1, gap: 12, minWidth: 0 },
  verdict: {
    alignItems: "center",
    borderRadius: 14,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 16,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  verdictGood: { backgroundColor: colors.greenSoft, borderColor: colors.greenBorder },
  verdictWarning: { backgroundColor: colors.yellowSoft, borderColor: colors.yellowBorder },
  verdictDanger: { backgroundColor: colors.redSoft, borderColor: colors.redBorder },
  verdictNeutral: { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
  verdictIcon: {
    alignItems: "center",
    borderRadius: 28,
    height: 56,
    justifyContent: "center",
    width: 56,
  },
  verdictIconGood: { backgroundColor: colors.green },
  verdictIconWarning: { backgroundColor: colors.yellow },
  verdictIconDanger: { backgroundColor: colors.red },
  verdictIconNeutral: { backgroundColor: colors.mutedInk },
  verdictCopy: { flex: 1, gap: 4, minWidth: 0 },
  verdictTitle: { fontSize: 26, fontWeight: "900", letterSpacing: -0.3 },
  verdictTitleGood: { color: colors.green },
  verdictTitleWarning: { color: colors.yellowInk },
  verdictTitleDanger: { color: colors.red },
  verdictTitleNeutral: { color: colors.ink },
  verdictBody: { color: colors.ink, fontSize: 15, fontWeight: "600", lineHeight: 21 },
  rows: {
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1.5,
    paddingHorizontal: 16,
  },
  row: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 58,
    paddingVertical: 8,
  },
  rowLast: { borderBottomWidth: 0 },
  rowLabel: { color: colors.ink, flex: 1, fontSize: 16, fontWeight: "700", minWidth: 0 },
  rowValue: { flexShrink: 1, fontSize: 15, fontWeight: "800", maxWidth: "45%", textAlign: "right" },
  rowValueOk: { color: colors.ink },
  rowValueTap: { color: colors.yellowInk },
  rowValueWait: { color: colors.mutedInk },
  rowValueBlocked: { color: colors.red },
  rowMark: {
    alignItems: "center",
    borderRadius: 15,
    height: 30,
    justifyContent: "center",
    width: 30,
  },
  rowMarkOk: { backgroundColor: colors.greenSoft },
  rowMarkTap: { backgroundColor: colors.yellowSoft },
  rowMarkWait: { backgroundColor: colors.surfaceAlt },
  rowMarkBlocked: { backgroundColor: colors.redSoft },
  ticket: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1.5,
    paddingHorizontal: 20,
    paddingVertical: 16,
    shadowColor: colors.shadow,
    shadowOffset: { height: 2, width: 0 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
  },
  ticketHeading: { alignItems: "center", flexDirection: "row", gap: 10 },
  ticketHeadingText: { color: colors.ink, flex: 1, fontSize: 17, fontWeight: "800", minWidth: 0 },
  idGroups: { flexDirection: "row", gap: 10, marginBottom: 14, marginTop: 14 },
  idGroup: {
    alignItems: "center",
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1.5,
    flexBasis: 0,
    minWidth: 0,
    paddingHorizontal: 6,
    paddingVertical: 10,
  },
  idDigits: {
    color: colors.ink,
    fontSize: 48,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    letterSpacing: 1,
  },
  idMissing: {
    alignItems: "center",
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: 12,
    borderStyle: "dashed",
    borderWidth: 1.5,
    justifyContent: "center",
    marginBottom: 14,
    marginTop: 14,
    minHeight: 76,
    paddingHorizontal: 12,
  },
  idMissingText: { color: colors.mutedInk, fontSize: 18, fontWeight: "800", textAlign: "center" },
  ticketFooter: {
    alignItems: "center",
    borderTopColor: colors.border,
    borderStyle: "dashed",
    borderTopWidth: 1.5,
    flexDirection: "row",
    gap: 12,
    paddingTop: 10,
  },
  ticketFooterText: { color: colors.mutedInk, fontSize: 14, fontWeight: "700" },
  ticketDevice: { flex: 1, minWidth: 0, textAlign: "right" },
  fine: { color: colors.mutedInk, fontSize: 13.5, fontWeight: "600", lineHeight: 20 },
  notice: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: posRadius.medium,
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  noticeText: { color: colors.ink, fontSize: 13, fontWeight: "600", lineHeight: 19 },
  restricted: { alignItems: "flex-start", gap: 8 },
  extraActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  feedback: { color: colors.mutedInk, fontSize: 13.5, fontWeight: "700", lineHeight: 20 },
  danger: { color: colors.red },
  spacer: { flexGrow: 1 },
  actions: { flexDirection: "row", gap: 12 },
}));

const VERDICT_TONE_STYLE = {
  good: styles.verdictGood,
  warning: styles.verdictWarning,
  danger: styles.verdictDanger,
  neutral: styles.verdictNeutral,
} as const;

const VERDICT_ICON_STYLE = {
  good: styles.verdictIconGood,
  warning: styles.verdictIconWarning,
  danger: styles.verdictIconDanger,
  neutral: styles.verdictIconNeutral,
} as const;

const VERDICT_TITLE_STYLE = {
  good: styles.verdictTitleGood,
  warning: styles.verdictTitleWarning,
  danger: styles.verdictTitleDanger,
  neutral: styles.verdictTitleNeutral,
} as const;

const ROW_VALUE_STYLE = {
  ok: styles.rowValueOk,
  tap: styles.rowValueTap,
  wait: styles.rowValueWait,
  todo: styles.rowValueTap,
  blocked: styles.rowValueBlocked,
  unknown: styles.rowValueWait,
} as const;

const ROW_MARK_STYLE = {
  ok: styles.rowMarkOk,
  tap: styles.rowMarkTap,
  wait: styles.rowMarkWait,
  todo: styles.rowMarkTap,
  blocked: styles.rowMarkBlocked,
  unknown: styles.rowMarkWait,
} as const;

// 颜色取渲染时的主题色（换主题后 posColors 跟着变），所以存函数而不是值。
const ROW_MARK_COLOR: Record<RemoteAssistLoginRowState, () => string> = {
  ok: () => posColors.green,
  tap: () => posColors.yellowInk,
  wait: () => posColors.mutedInk,
  todo: () => posColors.yellowInk,
  blocked: () => posColors.red,
  unknown: () => posColors.mutedInk,
};
