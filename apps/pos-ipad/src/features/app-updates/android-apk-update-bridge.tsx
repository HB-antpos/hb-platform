import { usePathname } from "expo-router";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { StatusBar, StyleSheet, Text, View } from "react-native";

import type {
  AndroidApkEnforcement,
  AndroidApkRequirement,
  AndroidApkUpdateService,
  AndroidApkUpdateState,
} from "./android-apk-update-service";
import type { AppUpdateRestartDecision } from "./app-update-coordinator";
import {
  describeRestartBlock,
  resolveAppUpdateCopy,
  type AppUpdateCopyKey,
} from "./app-update-copy";
import {
  reportRestartBlock,
  type RestartBlockSource,
} from "./restart-block-diagnostics";

import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import { PosButton } from "@/ui/controls/pos-button";
import {
  usePosShellStore,
  type AppUpdateIndicatorSnapshot,
} from "@/ui/shell/pos-shell-store";
import {
  createPosStyles,
  posRadius,
  usePosTheme,
  usePosThemeVersion,
} from "@/ui/theme";

const IDLE_STATE: AndroidApkUpdateState = Object.freeze({ state: "idle" });
const NOT_ENFORCED: AndroidApkEnforcement = Object.freeze({ state: "none" });
const NO_REQUIREMENT: AndroidApkRequirement = Object.freeze({ state: "none" });

/**
 * 强制安装时这两页不整页阻断（与 OTA 强制更新一致）：设备注册与更新恢复页要留给现场排障，
 * 卡片改为右上角小卡片，安装按钮照常可用。
 */
const RECOVERY_ACCESS_PATHS = new Set(["/registration", "/update-recovery"]);

/** 安装包已下载好、等交易结束再弹提示卡，期间每隔这么久只读核验一次交易安全（与 OTA 一致）。 */
const APPLY_SAFETY_POLL_MS = 3_000;

/** 安全检查本身读取失败：按「无法确认本机空闲」说明并上报。 */
const UNREADABLE_SAFETY: AppUpdateRestartDecision = Object.freeze({
  canRestart: false,
  reason: "invalid-safety-snapshot",
});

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

/**
 * 安卓平板 APK（原生包）更新的界面桥：
 * - 后台下载中 / 失败：只在顶栏「更新」胶囊显示进度或「更新失败 · 重试」，不弹卡；
 * - 已下载好：交易进行中只亮胶囊，交易结束后自动弹「安装 / 稍后」，交易再开始又收起；
 *   店员点胶囊可随时打开（交易中会说明要先收口并禁用「安装」）。
 * - 强制安装（后台最低支持构建号高于本机、新包已就绪）：新交易门禁已关，当前交易收完后整页弹出
 *   「安装 / 30 分钟后再提醒」，推迟次数用完只剩「安装」；推迟期内与普通可选更新一样只亮胶囊。
 * iPad、开发包与旧安卓原生包上 runtime.services.apkUpdates 为 null，本组件什么都不渲染、不写 store。
 */
export function AndroidApkUpdateBridge() {
  usePosThemeVersion();
  const themeId = usePosTheme().id;
  const runtime = usePosRuntime();
  const { i18n } = useTranslation();
  const pathname = usePathname();
  const service = runtime.services?.apkUpdates ?? null;
  const orchestrator = runtime.services?.appUpdates ?? null;
  const update = useApkUpdateState(service);
  const enforcement = useApkEnforcement(service);
  const requirement = useApkRequirement(service);
  const copy = useMemo(
    () =>
      resolveAppUpdateCopy(i18n.resolvedLanguage ?? i18n.language, "android"),
    [i18n.resolvedLanguage, i18n.language],
  );
  const setApkIndicator = usePosShellStore((state) => state.setApkUpdate);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [applySafety, setApplySafety] = useState<ApplySafety>("unknown");
  const [working, setWorking] = useState(false);
  const [errorKey, setErrorKey] = useState<AppUpdateCopyKey | null>(null);
  // 最近一次被拦下的具体原因：卡片写明「卡在哪、去哪处理」，并上报中心日志。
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

  const readyKey = update.state === "ready" ? update.target.key : null;
  // 强制安装生效时忽略「稍后」：交易一结束就必须弹出。
  const required = readyKey !== null && enforcement.state === "enforced";
  const awaitingInstall =
    readyKey !== null &&
    orchestrator !== null &&
    (required || dismissedKey !== readyKey || revealedKey === readyKey);

  useEffect(() => {
    setErrorKey(null);
    setWorking(false);
  }, [readyKey]);

  useEffect(() => {
    if (!orchestrator || !awaitingInstall) {
      setApplySafety("unknown");
      return undefined;
    }
    // 只读核验，不进租约：交易一结束就自动弹卡，交易开始又收起，不挡购物车。
    let cancelled = false;
    const check = () => {
      orchestrator.readApplySafety().then(
        (decision) => {
          if (cancelled) return;
          setApplySafety(classifyApplySafety(decision));
          noteSafetyDecision(decision, "apk-card");
        },
        () => {
          if (cancelled) return;
          setApplySafety("transaction-busy");
          noteSafetyDecision(UNREADABLE_SAFETY, "apk-card");
        },
      );
    };
    check();
    const timer = setInterval(check, APPLY_SAFETY_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [awaitingInstall, noteSafetyDecision, orchestrator, readyKey]);

  useEffect(() => {
    if (!service) {
      clearApkIndicator();
      return;
    }
    let snapshot: AppUpdateIndicatorSnapshot | null = null;
    let press: (() => void) | null = null;
    if (update.state === "downloading") {
      snapshot = Object.freeze({
        state: "downloading",
        percent:
          update.bytesWritten === null
            ? null
            : Math.floor((update.bytesWritten * 100) / update.target.sizeBytes),
      });
    } else if (update.state === "failed") {
      snapshot = Object.freeze({ state: "failed" });
      press = () => {
        service.retry().catch(() => undefined);
      };
    } else if (update.state === "ready") {
      const key = update.target.key;
      snapshot = Object.freeze({ state: "ready" });
      press = () => {
        setDismissedKey(null);
        setRevealedKey(key);
      };
    }
    setApkIndicator(snapshot, press);
  }, [service, setApkIndicator, update]);

  useEffect(() => clearApkIndicator, []);

  const install = useCallback(async () => {
    if (!service || working) return;
    setWorking(true);
    setErrorKey(null);
    try {
      const result = await service.install();
      if (result.action === "blocked") {
        const busy = SYNC_BUSY_REASONS.has(result.reason);
        setErrorKey(busy ? "error.busy" : "error.notSafe");
        if (!busy) {
          orchestrator?.readApplySafety().then(
            (decision) => noteSafetyDecision(decision, "apk-install"),
            () => noteSafetyDecision(UNREADABLE_SAFETY, "apk-install"),
          );
        }
      } else if (result.action === "permission-required") {
        setErrorKey("error.installPermission");
      } else if (result.action === "failed") {
        setErrorKey("error.installFailed");
      } else if (result.action === "unavailable") {
        setErrorKey("error.unavailable");
      }
      // launched：系统安装器已在前台，店员确认后本进程会被替换；取消则回到这里可再点。
    } catch {
      setErrorKey("error.unavailable");
    } finally {
      setWorking(false);
    }
  }, [noteSafetyDecision, orchestrator, service, working]);

  const postpone = useCallback(() => {
    if (!service || update.state !== "ready" || working) return;
    const key = update.target.key;
    if (!service.postpone()) return;
    // 推迟后与普通可选更新一样收起，只亮顶栏胶囊；到点后服务重新强制，卡片会再次弹出。
    setDismissedKey(key);
    setRevealedKey(null);
    setErrorKey(null);
  }, [service, update, working]);

  if (!service || update.state !== "ready") return null;
  const target = update.target;
  const revealed = revealedKey === target.key;
  if (!revealed) {
    if (!required && dismissedKey === target.key) return null;
    if (applySafety !== "safe" && applySafety !== "sync-busy") return null;
  }
  const transactionBusy = applySafety === "transaction-busy";
  const visibleErrorKey: AppUpdateCopyKey | null =
    errorKey ?? (transactionBusy ? "error.notSafe" : null);
  const sizeMb = (target.sizeBytes / (1024 * 1024)).toFixed(0);

  if (required && enforcement.state === "enforced") {
    const blocking = !RECOVERY_ACCESS_PATHS.has(normalizePathname(pathname));
    const postponesLeft = enforcement.postponesLeft;
    return (
      <View
        accessibilityViewIsModal={blocking}
        pointerEvents={blocking ? "auto" : "box-none"}
        style={blocking ? styles.blockingLayer : styles.layer}
        testID="apk-update-required"
      >
        {blocking ? (
          // 整页卡片盖住了顶栏：系统状态栏的字按主题明暗换色，免得浅色画布上看不见时间和电量。
          <StatusBar
            barStyle={themeId === "dark" ? "light-content" : "dark-content"}
          />
        ) : null}
        <View
          accessibilityRole="alert"
          style={[styles.card, blocking && styles.requiredCard]}
        >
          <View style={styles.accent} />
          <Text style={styles.eyebrow}>{copy["eyebrow.required"]}</Text>
          <Text style={[styles.title, blocking && styles.requiredTitle]}>
            {copy["apk.requiredTitle"]}
          </Text>
          <Text style={[styles.body, blocking && styles.requiredBody]}>
            {requirement.state === "required" && requirement.releaseMessage
              ? requirement.releaseMessage
              : copy["apk.requiredBody"]}
          </Text>
          <View style={styles.metaRow}>
            <Text style={styles.meta} testID="apk-update-version">
              {`${target.versionName} (${target.versionCode})`}
            </Text>
            <Text style={styles.meta}>{`${sizeMb} MB`}</Text>
          </View>
          <Text style={styles.hint} testID="apk-update-postpones">
            {postponesLeft > 0
              ? copy["apk.postponesLeft"].replace("{count}", String(postponesLeft))
              : copy["apk.noPostponesLeft"]}
          </Text>
          {visibleErrorKey ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {visibleErrorKey === "error.notSafe"
                ? describeRestartBlock(copy, blockDecision)
                : copy[visibleErrorKey]}
            </Text>
          ) : null}
          <View style={styles.actions}>
            {postponesLeft > 0 ? (
              <PosButton
                disabled={working}
                label={copy["action.postpone"]}
                onPress={postpone}
                sound="navigate"
                style={styles.postponeAction}
                testID="apk-update-postpone"
                tone="quiet"
              />
            ) : null}
            <PosButton
              disabled={working || transactionBusy}
              icon="download"
              label={copy[working ? "action.installing" : "action.install"]}
              onPress={install}
              size={blocking ? "large" : "button"}
              style={styles.fillAction}
              testID="apk-update-install"
              tone="primary"
            />
          </View>
        </View>
      </View>
    );
  }

  return (
    <View pointerEvents="box-none" style={styles.layer} testID="apk-update-prompt">
      <View accessibilityRole="alert" style={styles.card}>
        <View style={styles.accent} />
        <Text style={styles.eyebrow}>{copy["eyebrow.optional"]}</Text>
        <Text style={styles.title}>{copy["apk.title"]}</Text>
        <Text style={styles.body}>{copy["apk.body"]}</Text>
        <View style={styles.metaRow}>
          <Text style={styles.meta} testID="apk-update-version">
            {`${target.versionName} (${target.versionCode})`}
          </Text>
          <Text style={styles.meta}>{`${sizeMb} MB`}</Text>
        </View>
        {visibleErrorKey ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {visibleErrorKey === "error.notSafe"
              ? describeRestartBlock(copy, blockDecision)
              : copy[visibleErrorKey]}
          </Text>
        ) : null}
        <View style={styles.actions}>
          <PosButton
            disabled={working}
            label={copy["action.later"]}
            onPress={() => {
              setDismissedKey(target.key);
              setRevealedKey(null);
            }}
            sound="navigate"
            style={styles.laterAction}
            testID="apk-update-dismiss"
            tone="quiet"
          />
          <PosButton
            disabled={working || transactionBusy}
            icon="download"
            label={copy[working ? "action.installing" : "action.install"]}
            onPress={install}
            size="button"
            style={styles.fillAction}
            testID="apk-update-install"
            tone="primary"
          />
        </View>
      </View>
    </View>
  );
}

function normalizePathname(pathname: string): string {
  const normalized = pathname.replace(/\/+$/u, "");
  return normalized || "/";
}

function clearApkIndicator(): void {
  const shell = usePosShellStore.getState();
  if (shell.apkUpdate !== null || shell.apkUpdatePress !== null) {
    shell.setApkUpdate(null, null);
  }
}

function useApkUpdateState(
  service: AndroidApkUpdateService | null,
): AndroidApkUpdateState {
  const subscribe = useCallback(
    (listener: () => void) => service?.subscribe(listener) ?? (() => undefined),
    [service],
  );
  const getSnapshot = useCallback(
    () => service?.getState() ?? IDLE_STATE,
    [service],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function useApkEnforcement(
  service: AndroidApkUpdateService | null,
): AndroidApkEnforcement {
  const subscribe = useCallback(
    (listener: () => void) => service?.subscribe(listener) ?? (() => undefined),
    [service],
  );
  const getSnapshot = useCallback(
    () => service?.getEnforcement() ?? NOT_ENFORCED,
    [service],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function useApkRequirement(
  service: AndroidApkUpdateService | null,
): AndroidApkRequirement {
  const subscribe = useCallback(
    (listener: () => void) => service?.subscribe(listener) ?? (() => undefined),
    [service],
  );
  const getSnapshot = useCallback(
    () => service?.getRequirement() ?? NO_REQUIREMENT,
    [service],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const styles = createPosStyles((colors) => ({
  // 强制安装：整页盖住收银页（层级高于 OTA 强制更新门，装 APK 会连带换上新的内嵌 JS）。
  blockingLayer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    backgroundColor: colors.canvas,
    elevation: 50,
    justifyContent: "center",
    paddingHorizontal: 48,
    zIndex: 1_100,
  },
  requiredCard: {
    borderColor: colors.accent,
    borderWidth: 2,
    maxWidth: 720,
  },
  requiredTitle: { fontSize: 28, lineHeight: 34 },
  requiredBody: { fontSize: 17, lineHeight: 25, marginTop: 10 },
  hint: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
    marginTop: 12,
  },
  postponeAction: { minWidth: 180 },
  // 与 OTA 可选提示卡同一位置与尺寸（右上角、480 宽），两者不会同时出现。
  layer: {
    alignItems: "flex-end",
    bottom: 0,
    justifyContent: "flex-start",
    left: 0,
    paddingHorizontal: 28,
    paddingTop: 24,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 900,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.sheet,
    borderWidth: 1,
    elevation: 12,
    maxWidth: 480,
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
    fontSize: 21,
    fontWeight: "900",
    lineHeight: 27,
  },
  body: {
    color: colors.mutedInk,
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 20,
    marginTop: 4,
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 12,
  },
  meta: {
    backgroundColor: colors.canvas,
    borderRadius: posRadius.small,
    color: colors.ink,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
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
  laterAction: { minWidth: 120 },
  fillAction: { flex: 1 },
}));
