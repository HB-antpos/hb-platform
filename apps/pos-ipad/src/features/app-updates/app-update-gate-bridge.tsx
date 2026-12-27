import { MaterialCommunityIcons } from "@expo/vector-icons";
import { type Href, usePathname, useRouter } from "expo-router";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from "react-native";

import type { AppUpdateRestartDecision } from "./app-update-coordinator";
import {
  describeRestartBlock,
  resolveAppUpdateCopy,
  type AppUpdateCopyKey,
} from "./app-update-copy";
import { AppUpdateDownloadProgress } from "./app-update-download-progress";
import type {
  AppUpdateBackgroundDownload,
  AppUpdateOrchestrator,
  AppUpdatePresentation,
} from "./app-update-orchestrator";
import {
  reportRestartBlock,
  type RestartBlockSource,
} from "./restart-block-diagnostics";

import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import { PosButton, type PosIconName } from "@/ui/controls/pos-button";
import {
  usePosShellStore,
  type AppUpdateIndicatorSnapshot,
} from "@/ui/shell/pos-shell-store";
import {
  createPosStyles,
  posColors,
  posRadius,
  usePosTheme,
  usePosThemeVersion,
} from "@/ui/theme";

const HIDDEN_PRESENTATION: AppUpdatePresentation = Object.freeze({
  key: "runtime-unavailable",
  kind: "none",
  requirement: null,
  phase: "hidden",
  blocking: false,
  releaseMessage: null,
  appStoreUrl: null,
});

const IDLE_BACKGROUND_DOWNLOAD: AppUpdateBackgroundDownload = Object.freeze({
  state: "idle",
});

/** 安卓：新版已下载好、等交易结束再弹提示卡，期间每隔这么久只读核验一次交易安全。 */
const APPLY_SAFETY_POLL_MS = 3_000;

/** 只是后台在同步 / 更新目录：不算「交易进行中」，提示卡照常弹，点重启时再提示稍等。 */
const SYNC_BUSY_REASONS = new Set<string>([
  "catalog-refresh-in-flight",
  "sync-audit-in-flight",
]);

type ApplySafety = "unknown" | "safe" | "sync-busy" | "transaction-busy";

function classifyApplySafety(decision: AppUpdateRestartDecision): ApplySafety {
  if (decision.canRestart) return "safe";
  return SYNC_BUSY_REASONS.has(decision.reason)
    ? "sync-busy"
    : "transaction-busy";
}

/** 安全检查本身读取失败：按「无法确认本机空闲」说明并上报。 */
const UNREADABLE_SAFETY: AppUpdateRestartDecision = Object.freeze({
  canRestart: false,
  reason: "invalid-safety-snapshot",
});

const RECOVERY_ACCESS_PATHS = new Set([
  "/registration",
  "/update-recovery",
]);

/**
 * 更新恢复页的右上角是页头的「设备注册」和导出卡的「导出诊断」，小卡片放在右上角会把它们盖住，
 * 所以在这一页把更新入口停靠到右下角（诊断信息卡下方的空白处），横向排成一条。
 * 注册页仍是右上角小卡片。
 */
const RECOVERY_DOCK_PATH = "/update-recovery";

export function AppUpdateGateBridge() {
  usePosThemeVersion();
  const themeId = usePosTheme().id;
  const runtime = usePosRuntime();
  const { i18n } = useTranslation();
  const pathname = usePathname();
  const router = useRouter();
  const updates = runtime.services?.appUpdates ?? null;
  const presentation = useUpdatePresentation(updates);
  const copy = useMemo(
    () =>
      resolveAppUpdateCopy(
        i18n.resolvedLanguage ?? i18n.language,
        Platform.OS === "android" ? "android" : "ios",
      ),
    [i18n.resolvedLanguage, i18n.language],
  );
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [errorKey, setErrorKey] =
    useState<AppUpdateCopyKey | null>(null);
  // ---- 安卓平板：后台下载 + 顶栏胶囊 + 交易结束后再弹卡（iPad 上 backgroundEnabled 恒为 false）----
  const backgroundEnabled = updates?.isBackgroundDownloadEnabled() === true;
  const download = useBackgroundDownload(updates);
  /** 店员点顶栏「新版已就绪」主动打开的目标：交易进行中也显示（按钮会说明要先收口）。 */
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [applySafety, setApplySafety] = useState<ApplySafety>("unknown");
  // 最近一次被拦下的具体原因：提示卡据此写明「卡在哪、去哪处理」，不再只给一句通用提示。
  const [blockDecision, setBlockDecision] =
    useState<AppUpdateRestartDecision | null>(null);
  const applicationLog = runtime.services?.applicationLog ?? null;
  const noteSafetyDecision = useCallback(
    (decision: AppUpdateRestartDecision, source: RestartBlockSource) => {
      setBlockDecision(decision.canRestart ? null : decision);
      reportRestartBlock(applicationLog, decision, source);
    },
    [applicationLog],
  );
  const refreshBlockDecision = useCallback(
    (source: RestartBlockSource) => {
      updates?.readApplySafety().then(
        (decision) => noteSafetyDecision(decision, source),
        () => noteSafetyDecision(UNREADABLE_SAFETY, source),
      );
    },
    [noteSafetyDecision, updates],
  );
  const setAppUpdateIndicator = usePosShellStore(
    (state) => state.setAppUpdate,
  );
  // 安卓：新 APK 已下载好时先装 APK（会连带换上新的内嵌 JS），可选 OTA 卡不再自动弹出，免得两张卡叠在一起。
  const apkReady = usePosShellStore(
    (state) => state.apkUpdate?.state === "ready",
  );
  // 可选更新只在交易结束后弹卡：定时后台检查随时可能落在扫码或结算中途（对齐 WPF 后台检查不打断收银）。
  // 安卓：已下载好等重启的才弹（下载中只亮顶栏胶囊）；iPad：提示安装与等待重开都按交易安全决定显隐。
  const optionalPhaseAwaitingSafe = backgroundEnabled
    ? presentation.phase === "restart-pending"
    : presentation.phase === "prompt" ||
      presentation.phase === "restart-pending";
  const awaitingOptionalApply =
    optionalPhaseAwaitingSafe &&
    presentation.requirement === "optional" &&
    (dismissedKey !== presentation.key ||
      revealedKey === presentation.key);

  useEffect(() => {
    if (!updates || !awaitingOptionalApply) {
      setApplySafety("unknown");
      return undefined;
    }
    // 只读核验，不进租约；交易一结束（购物车清空、支付恢复做完）就自动弹卡，交易开始又收起。
    // iPad 这里只是把可选卡藏到交易结束再弹，店员没有被拦住：只记原因、不上报中心日志，
    // 免得可选更新挂着的那几天每卖一单都写一条 restart-blocked（点「安装」被拦时另有上报）。
    const note = (decision: AppUpdateRestartDecision) => {
      if (backgroundEnabled) {
        noteSafetyDecision(decision, "ota-card");
      } else {
        setBlockDecision(decision.canRestart ? null : decision);
      }
    };
    let cancelled = false;
    const check = () => {
      updates.readApplySafety().then(
        (decision) => {
          if (cancelled) return;
          setApplySafety(classifyApplySafety(decision));
          note(decision);
        },
        () => {
          if (cancelled) return;
          setApplySafety("transaction-busy");
          note(UNREADABLE_SAFETY);
        },
      );
    };
    check();
    const timer = setInterval(check, APPLY_SAFETY_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    awaitingOptionalApply,
    backgroundEnabled,
    noteSafetyDecision,
    presentation.key,
    updates,
  ]);

  useEffect(() => {
    if (!updates || !backgroundEnabled) {
      // iPad 从不写入：store 本来就是空的时候不 set，避免顶栏无谓重渲染。
      clearAppUpdateIndicator();
      return;
    }
    let snapshot: AppUpdateIndicatorSnapshot | null = null;
    let press: (() => void) | null = null;
    if (download.state === "downloading") {
      snapshot = Object.freeze({
        state: "downloading",
        percent: download.percent,
      });
    } else if (
      download.state === "failed" &&
      download.key === presentation.key
    ) {
      snapshot = Object.freeze({ state: "failed" });
      press = () => updates.retryBackgroundDownload();
    } else if (presentation.phase === "restart-pending") {
      const key = presentation.key;
      snapshot = Object.freeze({ state: "ready" });
      press = () => {
        setDismissedKey(null);
        setRevealedKey(key);
      };
    }
    setAppUpdateIndicator(snapshot, press);
  }, [
    backgroundEnabled,
    download,
    presentation.key,
    presentation.phase,
    setAppUpdateIndicator,
    updates,
  ]);

  // 卸载（运行时重建 / 退出）时收起顶栏胶囊，避免留下点不动的旧状态。
  useEffect(() => clearAppUpdateIndicator, []);

  useEffect(() => {
    if (!updates || presentation.phase !== "waiting-for-safe") {
      return undefined;
    }
    const check = () => {
      void updates.refreshSafety().catch(() => {
        // 未能证明交易安全时继续保留恢复页面，下一轮再核验。
      });
    };
    const timer = setInterval(check, 1_000);
    return () => clearInterval(timer);
  }, [presentation.key, presentation.phase, updates]);

  useEffect(() => {
    setWorking(false);
    setErrorKey(null);
  }, [presentation.key]);

  // 推迟到点 / 下载失败放行结束后重新强制：目标没变，但上一轮留下的错误提示已经过时。
  useEffect(() => {
    if (presentation.requirement === "required") setErrorKey(null);
  }, [presentation.requirement]);

  const performUpdate = useCallback(async () => {
    if (!updates || working) return;
    setWorking(true);
    setErrorKey(null);
    // 强制更新装失败会先放行、改成可收起的小卡片：之前推迟过也要弹出来，让店员看到失败原因。
    setDismissedKey(null);
    try {
      const result = await updates.performSelectedUpdate();
      if (result.action === "open-app-store") {
        return;
      }
      if (result.action === "blocked") {
        setErrorKey("error.notSafe");
        refreshBlockDecision("ota-install");
        return;
      }
      if (
        result.action !== "ota" ||
        result.result.state !== "downloaded"
      ) {
        setErrorKey("error.unavailable");
      }
    } catch {
      setErrorKey("error.unavailable");
    } finally {
      setWorking(false);
    }
  }, [refreshBlockDecision, updates, working]);

  // 「立即重启」：成功时进程被替换、Promise 不返回，按钮保持「正在重启…」；
  // 被拒（有未完成交易等）或 reload 失败才恢复按钮并给出提示。
  const restartNow = useCallback(async () => {
    if (!updates || working) return;
    setWorking(true);
    setErrorKey(null);
    try {
      const result = await updates.restartToApplyDownloadedUpdate();
      const nextErrorKey: AppUpdateCopyKey =
        result.reason === "restart-unavailable" ||
          result.reason === "not-downloaded"
          ? "error.restartFailed"
          : backgroundEnabled && SYNC_BUSY_REASONS.has(result.reason)
            ? "error.busy"
            : "error.notSafe";
      setErrorKey(nextErrorKey);
      if (nextErrorKey === "error.notSafe") refreshBlockDecision("ota-restart");
    } catch {
      setErrorKey("error.restartFailed");
    }
    setWorking(false);
  }, [backgroundEnabled, refreshBlockDecision, updates, working]);

  const postpone = useCallback(() => {
    if (!updates || working || !updates.postponeRequiredUpdate()) return;
    // 推迟后与点过「稍后」的可选更新一样收起（安卓仍亮顶栏胶囊）；到点后重新强制，会再次弹出。
    setDismissedKey(presentation.key);
    setRevealedKey(null);
    setErrorKey(null);
  }, [presentation.key, updates, working]);

  if (
    presentation.phase === "hidden" ||
    presentation.phase === "unchecked" ||
    presentation.phase === "waiting-for-safe"
  ) {
    return null;
  }
  if (
    presentation.requirement === "optional" &&
    dismissedKey === presentation.key
  ) {
    return null;
  }
  const revealed = revealedKey === presentation.key;
  if (
    backgroundEnabled &&
    presentation.kind === "ota" &&
    presentation.phase === "prompt"
  ) {
    // 安卓：可选 OTA（含已推迟、下载失败先放行的强制 OTA）在后台自动下载，
    // 下载中 / 失败都只在顶栏胶囊上体现，不弹卡打断收银。
    return null;
  }
  if (
    backgroundEnabled &&
    presentation.requirement === "optional" &&
    presentation.phase === "restart-pending" &&
    !revealed &&
    (apkReady ||
      (applySafety !== "safe" && applySafety !== "sync-busy"))
  ) {
    // 安卓：已下载好，但交易还没结束（或还没核验完）：先只亮顶栏胶囊，交易结束后再弹卡。
    return null;
  }
  if (
    !backgroundEnabled &&
    presentation.requirement === "optional" &&
    !working &&
    applySafety !== "safe" &&
    applySafety !== "sync-busy"
  ) {
    // iPad：交易进行中（或还没核验完）先不弹，交易结束后自动弹出，下一单开始又收起；
    // 店员已点「安装更新」正在下载时保持显示，不因安全状态短暂变化把进行中的按钮收掉。
    return null;
  }

  const required = presentation.requirement === "required";
  // 已下载、等生效：不再给「安装」按钮。原生包带 reload 修复时给「立即重启」，
  // 旧原生包（build ≤ 22）App 内 reload 会闪退，只能提示店员上滑关闭后重开。
  const restartPending = presentation.phase === "restart-pending";
  const canRestartNow =
    restartPending && updates !== null && updates.canRestartInProcess();
  // 安卓后台下载：强制更新门上显示下载进度；失败会先放行收银，改由顶栏胶囊提示重试。
  const downloadingThis =
    backgroundEnabled &&
    !restartPending &&
    download.state === "downloading" &&
    download.key === presentation.key;
  // 店员从顶栏打开了卡片，但交易还没结束：先说明原因并禁用「立即重启」。
  const transactionBusy =
    backgroundEnabled &&
    restartPending &&
    !required &&
    applySafety === "transaction-busy";
  const visibleErrorKey: AppUpdateCopyKey | null =
    errorKey ?? (transactionBusy ? "error.notSafe" : null);
  const normalizedPath = normalizePathname(pathname);
  const preserveRecoveryAccess =
    required && RECOVERY_ACCESS_PATHS.has(normalizedPath);
  const docked =
    preserveRecoveryAccess && normalizedPath === RECOVERY_DOCK_PATH;
  const blocking = required && !preserveRecoveryAccess;
  // 只有强制 OTA 有推迟次数；App Store 强制更新为 undefined，不显示推迟。
  const postponesLeft = presentation.postponesLeft;
  const titleKey: AppUpdateCopyKey = restartPending
    ? canRestartNow
      ? "restartPending.restartTitle"
      : "restartPending.title"
    : presentation.kind === "native"
      ? required
        ? "required.nativeTitle"
        : "optional.nativeTitle"
      : required
        ? "required.otaTitle"
        : "optional.otaTitle";
  const actionKey: AppUpdateCopyKey =
    presentation.kind === "native"
      ? "action.openStore"
      : "action.installOta";
  const actionIcon: PosIconName =
    presentation.kind === "native" ? "apple" : "download";

  const message = (
    <>
      <Text style={styles.eyebrow}>
        {copy[required ? "eyebrow.required" : "eyebrow.optional"]}
      </Text>
      <Text style={[styles.title, !blocking && styles.titleCompact]}>
        {copy[titleKey]}
      </Text>
      <Text
        // 停靠条高度有限：说明最多三行，避免盖住下面的诊断信息。
        numberOfLines={docked ? 3 : undefined}
        style={[styles.body, !blocking && styles.bodyCompact]}
      >
        {restartPending
          ? copy[
              canRestartNow
                ? "restartPending.restartBody"
                : "restartPending.body"
            ]
          : presentation.releaseMessage ??
            copy[
              !required
                ? "optional.body"
                : postponesLeft
                  ? "required.postponableBody"
                  : "required.body"
            ]}
      </Text>
      {downloadingThis ? (
        <AppUpdateDownloadProgress
          label={copy["progress.downloading"]}
          percent={download.state === "downloading" ? download.percent : null}
        />
      ) : null}
      {visibleErrorKey ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {visibleErrorKey === "error.notSafe"
            ? describeRestartBlock(copy, blockDecision)
            : copy[visibleErrorKey]}
        </Text>
      ) : null}
    </>
  );

  const primaryStyle = docked
    ? styles.dockedAction
    : styles.fillAction;
  // 主按钮：这一层里唯一的主操作色按钮。执行中禁用并换成「正在更新…」/「正在重启…」。
  const primaryAction = restartPending ? (
    canRestartNow ? (
      <PosButton
        disabled={working || transactionBusy}
        icon="restart"
        label={copy[working ? "action.restarting" : "action.restartNow"]}
        onPress={restartNow}
        size={blocking || docked ? "large" : "button"}
        style={primaryStyle}
        testID="app-update-restart"
        tone="primary"
      />
    ) : null
  ) : downloadingThis ? (
    <PosButton
      disabled
      icon="download"
      label={copy["action.downloading"]}
      onPress={() => undefined}
      size={blocking || docked ? "large" : "button"}
      style={primaryStyle}
      testID="app-update-action"
      tone="primary"
    />
  ) : (
    <PosButton
      disabled={working}
      icon={actionIcon}
      label={copy[working ? "action.working" : actionKey]}
      onPress={performUpdate}
      size={blocking || docked ? "large" : "button"}
      style={primaryStyle}
      testID="app-update-action"
      tone="primary"
    />
  );

  return (
    <View
      accessibilityViewIsModal={blocking}
      pointerEvents={
        preserveRecoveryAccess
          ? "box-none"
          : required
            ? "auto"
            : "box-none"
      }
      style={
        docked
          ? styles.dockedLayer
          : preserveRecoveryAccess
            ? styles.recoveryAccessLayer
            : required
              ? styles.blockingLayer
              : styles.optionalLayer
      }
      testID={
        preserveRecoveryAccess
          ? "app-update-recovery-access"
          : required
          ? "app-update-blocking-gate"
          : "app-update-optional-prompt"
      }
    >
      {required && !docked && !preserveRecoveryAccess ? (
        // 强制更新的全屏门盖住了整页（包括顶栏），系统状态栏（时间、电量）默认是浅色字，
        // 落在浅色画布上看不见：按当前主题明暗换成深色字（暗色主题保持浅色字）。
        <StatusBar
          barStyle={themeId === "dark" ? "light-content" : "dark-content"}
        />
      ) : null}
      {docked ? (
        <View accessibilityRole="alert" style={styles.dockedCard}>
          <MaterialCommunityIcons
            accessible={false}
            color={posColors.accent}
            name="update"
            size={40}
          />
          <View style={styles.dockedCopy}>{message}</View>
          {primaryAction}
        </View>
      ) : (
        <View
          accessibilityRole="alert"
          style={[
            styles.card,
            preserveRecoveryAccess
              ? styles.recoveryAccessCard
              : required
                ? styles.requiredCard
                : styles.optionalCard,
          ]}
        >
          <View style={styles.accent} />
          {message}
          {blocking ? (
            // 强制更新：三个只读入口排成一行，推迟和主按钮在最下面一行（不能推迟时主按钮占满）。
            <View style={styles.blockingActions}>
              <View style={styles.entryRow}>
                <PosButton
                  fill
                  icon="cog-outline"
                  label={copy["action.settings"]}
                  onPress={() =>
                    router.push(
                      "/update-recovery?section=settings" as Href,
                    )
                  }
                  sound="navigate"
                  testID="app-update-settings-entry"
                />
                <PosButton
                  fill
                  icon="lifebuoy"
                  label={copy["action.support"]}
                  onPress={() =>
                    router.push(
                      "/update-recovery?section=support" as Href,
                    )
                  }
                  sound="navigate"
                  testID="app-update-support-entry"
                />
                <PosButton
                  fill
                  icon="tablet"
                  label={copy["action.registration"]}
                  onPress={() =>
                    router.push("/registration" as Href)
                  }
                  sound="navigate"
                  testID="app-update-registration-entry"
                />
              </View>
              {postponesLeft !== undefined ? (
                <Text style={styles.hint} testID="app-update-postpones">
                  {postponesLeft > 0
                    ? copy["apk.postponesLeft"].replace(
                        "{count}",
                        String(postponesLeft),
                      )
                    : copy["required.noPostponesLeft"]}
                </Text>
              ) : null}
              <View style={styles.entryRow}>
                {postponesLeft ? (
                  <PosButton
                    disabled={working}
                    label={copy["action.postpone"]}
                    onPress={postpone}
                    sound="navigate"
                    style={styles.postponeAction}
                    testID="app-update-postpone"
                    tone="quiet"
                  />
                ) : null}
                {primaryAction}
              </View>
            </View>
          ) : (
            <View style={styles.actions}>
              {!required ? (
                <PosButton
                  disabled={working && restartPending}
                  label={copy["action.later"]}
                  onPress={() => {
                    setDismissedKey(presentation.key);
                    setRevealedKey(null);
                  }}
                  sound="navigate"
                  style={styles.laterAction}
                  testID="app-update-dismiss"
                  tone="quiet"
                />
              ) : null}
              {primaryAction}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

function normalizePathname(pathname: string): string {
  const normalized = pathname.replace(/\/+$/u, "");
  return normalized || "/";
}

function clearAppUpdateIndicator(): void {
  const shell = usePosShellStore.getState();
  if (shell.appUpdate !== null || shell.appUpdatePress !== null) {
    shell.setAppUpdate(null, null);
  }
}

function useBackgroundDownload(
  updates: AppUpdateOrchestrator | null,
): AppUpdateBackgroundDownload {
  const subscribe = useCallback(
    (listener: () => void) =>
      updates?.isBackgroundDownloadEnabled() === true
        ? updates.subscribeBackgroundDownload(listener)
        : () => undefined,
    [updates],
  );
  const getSnapshot = useCallback(
    () =>
      updates?.isBackgroundDownloadEnabled() === true
        ? updates.getBackgroundDownload()
        : IDLE_BACKGROUND_DOWNLOAD,
    [updates],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function useUpdatePresentation(
  updates: AppUpdateOrchestrator | null,
): AppUpdatePresentation {
  const subscribe = useCallback(
    (listener: () => void) =>
      updates?.subscribePresentation(listener) ?? (() => undefined),
    [updates],
  );
  const getSnapshot = useCallback(
    () => updates?.getPresentation() ?? HIDDEN_PRESENTATION,
    [updates],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const styles = createPosStyles((colors) => ({
  blockingLayer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    backgroundColor: colors.canvas,
    elevation: 50,
    justifyContent: "center",
    paddingHorizontal: 48,
    zIndex: 1_000,
  },
  optionalLayer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "flex-end",
    justifyContent: "flex-start",
    paddingHorizontal: 28,
    paddingTop: 24,
    zIndex: 900,
  },
  recoveryAccessLayer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "flex-end",
    justifyContent: "flex-start",
    paddingHorizontal: 28,
    paddingTop: 24,
    zIndex: 900,
  },
  dockedLayer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "flex-end",
    justifyContent: "flex-end",
    // 底部多留一些，避开 iPad 底部的安全区，让停靠条落在诊断信息卡的空白处。
    paddingBottom: 40,
    paddingHorizontal: 24,
    zIndex: 900,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.sheet,
    borderWidth: 1,
    elevation: 12,
    maxWidth: 640,
    overflow: "hidden",
    paddingBottom: 20,
    paddingHorizontal: 24,
    paddingTop: 25,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.16,
    shadowRadius: 20,
    width: "100%",
  },
  requiredCard: {
    borderColor: colors.accent,
    borderWidth: 2,
    justifyContent: "center",
    // 加宽到 720：一行并排三个 64 高的入口按钮，英文「Device registration」也放得下。
    maxWidth: 720,
    minHeight: 320,
  },
  optionalCard: {
    maxWidth: 480,
  },
  recoveryAccessCard: {
    maxWidth: 420,
    minHeight: 0,
  },
  dockedCard: {
    alignItems: "center",
    backgroundColor: colors.accentSoft,
    borderColor: colors.accent,
    borderRadius: posRadius.large,
    borderWidth: 2,
    elevation: 12,
    flexDirection: "row",
    gap: 16,
    maxWidth: 760,
    padding: 14,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.16,
    shadowRadius: 20,
    width: "100%",
  },
  dockedCopy: { flex: 1, minWidth: 0 },
  accent: {
    backgroundColor: colors.accent,
    height: 5,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  eyebrow: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 1,
    marginBottom: 4,
  },
  title: {
    color: colors.ink,
    fontSize: 28,
    fontWeight: "900",
    lineHeight: 34,
  },
  titleCompact: { fontSize: 21, lineHeight: 27 },
  body: {
    color: colors.mutedInk,
    fontSize: 17,
    fontWeight: "600",
    lineHeight: 25,
    marginTop: 10,
  },
  bodyCompact: { fontSize: 14, lineHeight: 20, marginTop: 4 },
  error: {
    backgroundColor: colors.redSoft,
    borderRadius: posRadius.medium,
    color: colors.red,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
    marginTop: 12,
    overflow: "hidden",
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  actions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 18,
  },
  blockingActions: {
    gap: 12,
    marginTop: 24,
  },
  entryRow: {
    flexDirection: "row",
    gap: 10,
  },
  hint: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
  },
  laterAction: { minWidth: 120 },
  postponeAction: { minWidth: 180 },
  fillAction: { flex: 1 },
  dockedAction: { flexShrink: 0, width: 240 },
}));
