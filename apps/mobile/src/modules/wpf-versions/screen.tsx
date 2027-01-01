import * as Clipboard from "expo-clipboard";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Alert,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import QRCode from "react-native-qrcode-svg";
import {
  ActivityIndicator,
  Button,
  Checkbox,
  Divider,
  HelperText,
  IconButton,
  Menu,
  Modal,
  Portal,
  Searchbar,
  SegmentedButtons,
  Snackbar,
  Switch,
  Text,
  TextInput,
} from "react-native-paper";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { useAuthStore } from "@/store/auth-store";
import { formatDateTime } from "@/modules/app-downloads/copy";
import type { WpfChannel } from "@/modules/app-downloads/release-center-nav";
import {
  ConfirmLines,
  Panel,
  Pill,
  PrimaryButton,
  ScreenFrame,
  SecondaryButton,
  SectionHeader,
  TextLink,
  ui,
} from "@/modules/app-downloads/ui";
import {
  getWpfReleases,
  getWpfTargetDevices,
  getWpfTargetStores,
  getWpfUpdateRules,
  saveWpfPolicy,
  updateWpfRelease,
} from "./api";
import {
  buildPromotePolicyRequest,
  buildWpfDecisionLadder,
  canPromoteRelease,
  canSavePolicy,
  compareVersions,
  createLatestRequestGuard,
  filterStoresByKeyword,
  formatFileSize,
  getErrorMessage,
  getPolicySummary,
  getPolicyValidationError,
  getStoreLabel,
  getWpfErrorCode,
  getWpfNewerActiveVersions,
  getWpfPolicyMode,
  getWpfRuleDeviceTotal,
  getWpfRulesUsingVersion,
  inferRollback,
  isPolicyReferencedRelease,
  maskSha256,
  normalizeTargetScope,
  normalizeVersion,
  policySummaryMatchesRequest,
  sortWpfRulesByPriority,
  splitWpfNewerVersionsByRuleUse,
  type WpfDecisionSegment,
  type WpfPolicyMode,
} from "./logic";
import { WpfRuleDeleteSheet, WpfRuleEditorSheet } from "./rule-editor";
import {
  InfoPill,
  RuleTag,
  WpfRuleDetailSheet,
  WpfRulesSection,
  WpfStatsSummary,
} from "./rules-section";
import type {
  WpfDeviceOption,
  WpfPolicySummary,
  WpfRelease,
  WpfReleasePolicyRequest,
  WpfReleaseQuery,
  WpfStoreOption,
  WpfUpdateRule,
  WpfUpdateRuleList,
} from "./types";
import { listSeparator, quoteName } from "@/shared/i18n/punctuation";
import { sortStoresByName } from "@/shared/utils/name-sort";

const PAGE_SIZE = 10;
const DEVICE_PAGE_SIZE = 30;
/** 策略弹层里最多列出多少个可点选的已启用版本。 */
const QUICK_VERSION_LIMIT = 8;

type DetailField = [string, string];

/** 服务器上的策略快照：摘要 + 全量版本（算更新方式、待投放版本都要用全量）。 */
interface PolicySnapshot {
  summary: WpfPolicySummary | null;
  releases: WpfRelease[];
}

function deviceLabel(device: WpfDeviceOption) {
  return [
    device.storeCode ? `[${device.storeCode}]` : "",
    device.systemDeviceNumber || `#${device.deviceRegistrationId}`,
    device.storeName,
    device.remarks,
  ]
    .filter(Boolean)
    .join(" · ");
}

function isSafeDownloadUrl(value: string | null | undefined): value is string {
  if (!value?.trim()) return false;
  try {
    const protocol = new URL(value.trim()).protocol.toLowerCase();
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

const EMPTY_POLICY = (channel: string): WpfReleasePolicyRequest => ({
  channel,
  targetVersion: "",
  minimumSupportedVersion: "",
  forceUpdate: false,
  isRollback: false,
  targetScope: "all",
  targetStoreGuids: [],
  targetDeviceRegistrationIds: [],
});

/** 把服务器策略摘要还原成编辑表单；无策略时给空表单，允许管理员创建首条策略。 */
function policyFormFromSummary(
  channel: string,
  summary: WpfPolicySummary | null,
): WpfReleasePolicyRequest {
  if (!summary) return EMPTY_POLICY(channel);
  return {
    channel: summary.channel,
    targetVersion: summary.targetVersion,
    minimumSupportedVersion: summary.minimumSupportedVersion,
    forceUpdate: summary.forceUpdate,
    targetScope: summary.targetScope,
    targetStoreGuids: summary.targetStoreGuids,
    targetDeviceRegistrationIds: summary.targetDeviceRegistrationIds,
    isRollback: false,
    rollbackConfirmed: undefined,
  };
}

export interface WpfReleaseViewProps {
  /** 合并页的页头（标题、终端切换、生产 / 预览页签），由版本发布中心传入。 */
  header: ReactNode;
  /** 当前通道由页头页签控制。 */
  channel: WpfChannel;
  /** 保存中通知父级锁住终端与通道切换，避免写到一半切走。 */
  onBusyChange?: (busy: boolean) => void;
  /** 策略、规则或版本状态写入后通知父级刷新投放总览缓存。 */
  onChanged?: () => void;
}

/**
 * 版本发布中心的「WPF 收银端」视图（原 WPF 版本管理页）：
 * 推送规则（可新增、修改、删除）+ 默认策略卡 + 「调整默认策略」弹层（编辑 → 确认两步）+ 已登记版本列表。
 * 读取、保存后回读核验、回滚判断的逻辑沿用原页面。
 */
export function WpfReleaseView({
  header,
  channel,
  onBusyChange,
  onChanged,
}: WpfReleaseViewProps) {
  const { t, language } = useAppTranslation(["wpfVersions", "common"]);
  const isAdmin = useAuthStore((state) => state.access.isAdmin);
  const [query, setQuery] = useState<WpfReleaseQuery>({
    channel,
    includeDisabled: false,
    page: 1,
    pageSize: PAGE_SIZE,
  });
  const [releases, setReleases] = useState<WpfRelease[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [policyReady, setPolicyReady] = useState(false);
  const [snapshot, setSnapshot] = useState<PolicySnapshot | null>(null);
  const [activeVersions, setActiveVersions] = useState<string[]>([]);
  // 推送规则：null 表示还没读到；读失败时保留上一次读到的内容，另外显示错误。
  const [ruleList, setRuleList] = useState<WpfUpdateRuleList | null>(null);
  const [rulesError, setRulesError] = useState("");
  const [ruleDetail, setRuleDetail] = useState<WpfUpdateRule | null>(null);
  // 规则表单：rule 为 null 是新增；key 每次打开都换，保证拿到一份新草稿。
  const [ruleEditor, setRuleEditor] = useState<{
    rule: WpfUpdateRule | null;
    key: number;
  } | null>(null);
  const [ruleDeleting, setRuleDeleting] = useState<WpfUpdateRule | null>(null);
  const [ruleBusy, setRuleBusy] = useState(false);
  const [detail, setDetail] = useState<WpfRelease | null>(null);
  const [qrRelease, setQrRelease] = useState<WpfRelease | null>(null);
  const [menuReleaseId, setMenuReleaseId] = useState("");
  const [snackbar, setSnackbar] = useState("");
  const [updatingId, setUpdatingId] = useState("");
  const [policySaving, setPolicySaving] = useState(false);
  const [policySheetOpen, setPolicySheetOpen] = useState(false);
  const [policyStep, setPolicyStep] = useState<"edit" | "confirm">("edit");
  const [policySheetError, setPolicySheetError] = useState("");
  // 行内「设为默认版本 / 回退到该版本」的确认弹层：打开时就把要提交的策略算好，确认时原样提交。
  const [promoteConfirm, setPromoteConfirm] = useState<{
    release: WpfRelease;
    payload: WpfReleasePolicyRequest;
  } | null>(null);
  const [promoteError, setPromoteError] = useState("");
  const [policy, setPolicy] = useState<WpfReleasePolicyRequest>(
    EMPTY_POLICY(channel),
  );
  const [stores, setStores] = useState<WpfStoreOption[]>([]);
  // 目标分店勾选列表统一按分店名字排序（接口原序不保证）。
  const sortedStores = useMemo(() => sortStoresByName(stores, language), [stores, language]);
  // 目标分店搜索只过滤显示，不影响已勾选的分店。
  const [storeKeyword, setStoreKeyword] = useState("");
  const visibleStores = useMemo(
    () => filterStoresByKeyword(sortedStores, storeKeyword),
    [sortedStores, storeKeyword],
  );
  const [devices, setDevices] = useState<WpfDeviceOption[]>([]);
  const [deviceKeywordDraft, setDeviceKeywordDraft] = useState("");
  const [deviceKeywordApplied, setDeviceKeywordApplied] = useState("");
  const [devicePage, setDevicePage] = useState(1);
  const [deviceTotal, setDeviceTotal] = useState(0);
  const [targetLoading, setTargetLoading] = useState(false);
  const [targetError, setTargetError] = useState("");
  const releasesGuard = useRef(createLatestRequestGuard());
  const policyGuard = useRef(createLatestRequestGuard());
  const rulesGuard = useRef(createLatestRequestGuard());
  const targetGuard = useRef(createLatestRequestGuard());
  const storesLoadedRef = useRef(false);
  const devicesLoadedRef = useRef(false);
  const deviceKeywordAppliedRef = useRef("");

  // 通道由页头页签驱动：切换时回到第一页。
  useEffect(() => {
    setQuery((current) =>
      current.channel === channel ? current : { ...current, channel, page: 1 },
    );
  }, [channel]);

  const loadReleases = useCallback(
    async (nextQuery: WpfReleaseQuery = query) => {
      const requestId = releasesGuard.current.next();
      setLoading(true);
      setLoadError("");
      try {
        const result = await getWpfReleases(nextQuery);
        if (!releasesGuard.current.isCurrent(requestId)) return null;
        setReleases(result.items);
        setTotal(result.total);
        return result;
      } catch (error) {
        if (releasesGuard.current.isCurrent(requestId)) {
          setReleases([]);
          setTotal(0);
          setLoadError(getErrorMessage(error, t("loadFailed")));
        }
        return null;
      } finally {
        if (releasesGuard.current.isCurrent(requestId)) setLoading(false);
      }
    },
    [query, t],
  );

  /** 读推送规则。失败只影响规则区，不挡默认策略和版本列表；本函数不抛错。 */
  const loadRules = useCallback(
    async (rulesChannel: string) => {
      const requestId = rulesGuard.current.next();
      try {
        const result = await getWpfUpdateRules(rulesChannel);
        if (!rulesGuard.current.isCurrent(requestId)) return;
        setRuleList(result);
        setRulesError("");
      } catch (error) {
        if (rulesGuard.current.isCurrent(requestId))
          setRulesError(getErrorMessage(error, t("rules.loadFailed")));
      }
    },
    [t],
  );

  const loadPolicySnapshot = useCallback(
    async (snapshotChannel: string) => {
      const requestId = policyGuard.current.next();
      setPolicyReady(false);
      // 每次重读默认策略都顺带重读规则：改默认策略、禁用版本都会让规则的命中统计变化。
      void loadRules(snapshotChannel);
      try {
        // 策略 lane 独立读取第一页全量视图，避免分页列表或编辑草稿覆盖当前服务器策略。
        const firstPage = await getWpfReleases({
          channel: snapshotChannel,
          includeDisabled: true,
          page: 1,
          pageSize: 100,
        });
        if (!policyGuard.current.isCurrent(requestId))
          return { ok: false as const, summary: null };
        const allReleases = [...firstPage.items];
        const pageCount = Math.max(
          1,
          Math.ceil(firstPage.total / Math.max(1, firstPage.pageSize)),
        );
        for (let page = 2; page <= pageCount; page += 1) {
          const nextPage = await getWpfReleases({
            channel: snapshotChannel,
            includeDisabled: true,
            page,
            pageSize: firstPage.pageSize,
          });
          if (!policyGuard.current.isCurrent(requestId))
            return { ok: false as const, summary: null };
          allReleases.push(...nextPage.items);
        }
        const summary = getPolicySummary(allReleases);
        const availableVersions = [
          ...new Set(
            allReleases
              .filter((item) => item.isActive)
              .map((item) => normalizeVersion(item.version))
              .filter(Boolean),
          ),
        ].sort();
        setActiveVersions(availableVersions);
        setSnapshot({ summary, releases: allReleases });
        // 成功读取但尚无策略时允许管理员创建首条策略；保存后的核验仍要求服务端返回完整摘要。
        setPolicyReady(true);
        return { ok: true as const, summary };
      } catch (error) {
        if (policyGuard.current.isCurrent(requestId)) {
          setPolicyReady(false);
          setSnackbar(getErrorMessage(error, t("policyLoadFailed")));
        }
        return { ok: false as const, summary: null };
      }
    },
    [loadRules, t],
  );

  useEffect(() => {
    void loadReleases(query);
  }, [loadReleases, query]);

  useEffect(() => {
    setReleases([]);
    setTotal(0);
    setLoadError("");
  }, [query.channel, query.includeDisabled, query.page]);

  useEffect(() => {
    setPolicyReady(false);
    setSnapshot(null);
    setActiveVersions([]);
    setPolicySheetOpen(false);
    setPromoteConfirm(null);
    // 换通道：上一个通道的规则不能留在屏幕上。
    setRuleList(null);
    setRulesError("");
    setRuleDetail(null);
    setRuleEditor(null);
    setRuleDeleting(null);
    setPolicy(EMPTY_POLICY(query.channel));
    void loadPolicySnapshot(query.channel);
  }, [loadPolicySnapshot, query.channel]);

  useEffect(
    () => () => {
      releasesGuard.current.invalidate();
      policyGuard.current.invalidate();
      rulesGuard.current.invalidate();
      targetGuard.current.invalidate();
    },
    [],
  );

  const loadStores = useCallback(async () => {
    const requestId = targetGuard.current.next();
    setTargetLoading(true);
    setTargetError("");
    try {
      const result = await getWpfTargetStores();
      if (targetGuard.current.isCurrent(requestId)) {
        setStores(result);
        storesLoadedRef.current = true;
      }
    } catch (error) {
      if (targetGuard.current.isCurrent(requestId))
        setTargetError(getErrorMessage(error, t("targetLoadFailed")));
    } finally {
      if (targetGuard.current.isCurrent(requestId)) setTargetLoading(false);
    }
  }, [t]);

  const loadDevices = useCallback(
    async (
      keyword = deviceKeywordAppliedRef.current,
      nextPage = 1,
      append = false,
    ) => {
      const requestId = targetGuard.current.next();
      setTargetLoading(true);
      setTargetError("");
      try {
        const result = await getWpfTargetDevices({
          keyword,
          page: nextPage,
          pageSize: DEVICE_PAGE_SIZE,
        });
        if (!targetGuard.current.isCurrent(requestId)) return;
        setDevices((current) => {
          const merged = append ? [...current, ...result.items] : result.items;
          return [
            ...new Map(
              merged.map((item) => [item.deviceRegistrationId, item]),
            ).values(),
          ];
        });
        setDevicePage(result.page);
        setDeviceTotal(result.total);
        const appliedKeyword = keyword.trim();
        setDeviceKeywordApplied(appliedKeyword);
        deviceKeywordAppliedRef.current = appliedKeyword;
        devicesLoadedRef.current = true;
      } catch (error) {
        if (targetGuard.current.isCurrent(requestId))
          setTargetError(getErrorMessage(error, t("targetLoadFailed")));
      } finally {
        if (targetGuard.current.isCurrent(requestId)) setTargetLoading(false);
      }
    },
    [t],
  );

  // 只在策略弹层打开时按范围懒加载门店 / 设备选项。
  useEffect(() => {
    if (!policySheetOpen) return;
    targetGuard.current.invalidate();
    setTargetError("");
    if (policy.targetScope === "stores" && !storesLoadedRef.current)
      void loadStores();
    if (policy.targetScope === "devices" && !devicesLoadedRef.current)
      void loadDevices("", 1, false);
  }, [loadDevices, loadStores, policy.targetScope, policySheetOpen]);

  const summary = snapshot?.summary ?? null;
  const currentTargetVersion = summary?.targetVersion ?? null;
  // 规则按匹配顺序排好（指定机器 → 指定分店）；下面各处提示都用这一份。
  const rules = useMemo(
    () => sortWpfRulesByPriority(ruleList?.rules ?? []),
    [ruleList],
  );
  const hasRules = rules.length > 0;
  // 走规则的机器总数；有规则没统计时为 null，文案改说「几条规则」。
  const ruleDeviceTotal = getWpfRuleDeviceTotal(rules);
  const ruleNames = (items: readonly WpfUpdateRule[]) =>
    items.map((rule) => quoteName(rule.name)).join(listSeparator());
  // 几句提示连成一段：中文直接相连，英文句子之间要空格。
  const joinSentences = (parts: (string | null | false)[]) =>
    parts.filter(Boolean).join(language.toLowerCase().startsWith("zh") ? "" : " ");
  const policyError = getPolicyValidationError({ ...policy, activeVersions });
  const mutationBusy = policySaving || Boolean(updatingId) || ruleBusy;
  const pages = Math.max(1, Math.ceil(total / query.pageSize));

  useEffect(() => {
    onBusyChange?.(mutationBusy);
  }, [mutationBusy, onBusyChange]);
  // 离开 WPF 终端时解除父级的切换锁，避免卸载瞬间残留「保存中」。
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const updateQuery = (patch: Partial<WpfReleaseQuery>) =>
    setQuery((current) => ({
      ...current,
      ...patch,
      ...(patch.channel || patch.includeDisabled !== undefined
        ? { page: 1 }
        : {}),
    }));

  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        loadReleases(query),
        loadPolicySnapshot(query.channel),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const readReleaseById = useCallback(
    async (releaseId: string, releaseChannel: string) => {
      let page = 1;
      const pageSize = 100;
      while (true) {
        const result = await getWpfReleases({
          channel: releaseChannel,
          includeDisabled: true,
          page,
          pageSize,
        });
        const match = result.items.find((item) => item.id === releaseId);
        if (match) return match;
        const effectivePageSize = Math.max(1, result.pageSize || pageSize);
        if (
          result.items.length === 0 ||
          page * effectivePageSize >= result.total
        )
          break;
        page += 1;
      }
      return null;
    },
    [],
  );

  const openUrl = useCallback(
    async (url: string | null) => {
      if (!url) {
        setSnackbar(t("noDownloadUrl"));
        return;
      }
      try {
        if (!isSafeDownloadUrl(url)) throw new Error("URL_NOT_SUPPORTED");
        if (!(await Linking.canOpenURL(url)))
          throw new Error("URL_NOT_SUPPORTED");
        await Linking.openURL(url);
      } catch (error) {
        setSnackbar(getErrorMessage(error, t("openFailed")));
      }
    },
    [t],
  );

  /**
   * 规则保存或删除成功：关弹层、提示，再重读默认策略和规则
   * （规则一变，每条规则和默认策略的命中统计都跟着变），并让投放总览的缓存失效。
   */
  const afterRuleChanged = useCallback(
    (message: string) => {
      setRuleEditor(null);
      setRuleDeleting(null);
      setSnackbar(message);
      void loadPolicySnapshot(query.channel);
      onChanged?.();
    },
    [loadPolicySnapshot, onChanged, query.channel],
  );
  const reloadRules = useCallback(
    () => void loadRules(query.channel),
    [loadRules, query.channel],
  );
  const channelLabel =
    query.channel === "preview" ? t("preview") : t("production");

  const copyUrl = useCallback(
    async (url: string | null) => {
      if (!isSafeDownloadUrl(url)) {
        setSnackbar(t("noDownloadUrl"));
        return;
      }
      try {
        await Clipboard.setStringAsync(url);
        setSnackbar(t("copySuccess"));
      } catch (error) {
        setSnackbar(getErrorMessage(error, t("copyFailed")));
      }
    },
    [t],
  );

  const toggleRelease = async (release: WpfRelease) => {
    setUpdatingId(release.id);
    try {
      await updateWpfRelease(release.id, { isActive: !release.isActive });
      // 状态写入完成后独立重新读取，避免把本地乐观状态当作服务器事实。
      let readBack: WpfRelease | null = null;
      let readBackFailed = false;
      try {
        readBack = await readReleaseById(release.id, query.channel);
      } catch {
        readBackFailed = true;
      }
      const refreshed = await loadReleases(query);
      let policyReadBack: { ok: boolean; summary: WpfPolicySummary | null } = {
        ok: false,
        summary: null,
      };
      try {
        policyReadBack = await loadPolicySnapshot(query.channel);
      } catch {
        readBackFailed = true;
      }
      onChanged?.();
      if (
        readBackFailed ||
        readBack === null ||
        refreshed === null ||
        !policyReadBack.ok ||
        readBack.isActive !== !release.isActive
      ) {
        setSnackbar(t("savedButReadFailed"));
      } else {
        setSnackbar(
          release.isActive ? t("disableSuccess") : t("restoreSuccess"),
        );
      }
    } catch (error) {
      // 版本还被规则或默认策略引用时后台会拒绝，附带的明细只是规则名字，单独弹出来看不懂；
      // 按错误码换成整句说明。被规则引用时顺带重读规则，让卡片和菜单马上显示是哪条规则在用。
      const code = getWpfErrorCode(error);
      if (code === "WPF_RELEASE_REFERENCED_BY_RULE") {
        setSnackbar(t("disableRejectedByRule"));
        void loadRules(query.channel);
      } else if (code === "WPF_RELEASE_REFERENCED_BY_POLICY") {
        setSnackbar(t("disableBlockedByPolicy"));
      } else {
        setSnackbar(getErrorMessage(error, t("saveFailed")));
      }
    } finally {
      setUpdatingId("");
    }
  };

  // 禁用 / 恢复先二次确认（与 Web 一致）。调用方已先关掉菜单，再弹系统确认框。
  const confirmToggleRelease = (release: WpfRelease) => {
    Alert.alert(
      release.isActive ? t("disableConfirm") : t("restoreConfirm"),
      release.version,
      [
        { text: t("cancel"), style: "cancel" },
        {
          text: release.isActive ? t("disable") : t("restore"),
          style: release.isActive ? "destructive" : "default",
          onPress: () => void toggleRelease(release),
        },
      ],
    );
  };

  // 每次打开都从服务器策略重新填表，避免上次没保存的草稿冒充当前策略。
  const openPolicySheet = () => {
    if (!policyReady) return;
    setPolicy(policyFormFromSummary(query.channel, summary));
    setPolicyStep("edit");
    setPolicySheetError("");
    setStoreKeyword("");
    setPolicySheetOpen(true);
  };

  const closePolicySheet = () => {
    if (policySaving) return;
    setPolicySheetOpen(false);
  };

  /**
   * 写入策略并回读核验：「调整默认策略」弹层与行内「设为默认版本 / 回退到该版本」共用。
   * 写入失败时留在各自的弹层里显示错误；写入成功先关弹层，再独立重读核验。
   */
  const submitPolicy = async (
    payload: WpfReleasePolicyRequest,
    sheet: { showError: (message: string) => void; close: () => void },
  ) => {
    setPolicySaving(true);
    sheet.showError("");
    try {
      await saveWpfPolicy(payload);
    } catch (error) {
      // 写入失败：留在弹层确认步，错误显示在弹层内。
      sheet.showError(getErrorMessage(error, t("saveFailed")));
      setPolicySaving(false);
      return;
    }
    // 写入已成功：关闭弹层，再独立重新请求版本与策略摘要核验服务端最终状态。
    sheet.close();
    try {
      const verifiedList = await loadReleases(query);
      const verifiedPolicy = await loadPolicySnapshot(query.channel);
      setSnackbar(
        verifiedList !== null &&
          verifiedPolicy.ok &&
          verifiedPolicy.summary &&
          policySummaryMatchesRequest(payload, verifiedPolicy.summary)
          ? t("policyVerified")
          : t("savedButReadFailed"),
      );
    } catch {
      setSnackbar(t("savedButReadFailed"));
    } finally {
      onChanged?.();
      setPolicySaving(false);
    }
  };

  const performSavePolicy = async (rollbackConfirmed: boolean) => {
    if (!policyReady || !canSavePolicy({ ...policy, activeVersions })) return;
    const targetVersion = normalizeVersion(policy.targetVersion);
    await submitPolicy(
      {
        ...policy,
        channel: query.channel,
        targetVersion,
        minimumSupportedVersion: normalizeVersion(
          policy.minimumSupportedVersion,
        ),
        isRollback: inferRollback(targetVersion, currentTargetVersion),
        rollbackConfirmed: rollbackConfirmed || undefined,
      },
      {
        showError: setPolicySheetError,
        close: () => setPolicySheetOpen(false),
      },
    );
  };

  // 行内「设为默认版本 / 回退到该版本」：只换目标版本，其余沿用服务器当前策略；先校验再进确认弹层。
  const openPromoteConfirm = (release: WpfRelease) => {
    if (!canPromoteRelease(release, policyReady)) return;
    // 列表按当前通道读取，通道以页头页签为准（与「调整默认策略」保存、回读核验用同一个值）。
    const payload = buildPromotePolicyRequest(
      { ...release, channel: query.channel },
      summary,
    );
    const validationError = getPolicyValidationError({
      ...payload,
      activeVersions,
    });
    if (validationError) {
      setSnackbar(t(`validation.${validationError}`));
      return;
    }
    setPromoteError("");
    setPromoteConfirm({ release, payload });
  };

  const closePromoteConfirm = () => {
    if (policySaving) return;
    setPromoteConfirm(null);
  };

  const performPromote = async () => {
    if (!promoteConfirm || !policyReady) return;
    await submitPolicy(promoteConfirm.payload, {
      showError: setPromoteError,
      close: () => setPromoteConfirm(null),
    });
  };

  const policyIsRollback = inferRollback(
    policy.targetVersion,
    currentTargetVersion,
  );
  const storeLabel = (storeGuid: string) => {
    const store =
      stores.find((item) => item.storeGuid === storeGuid) ??
      summary?.targetStoreSummaries.find((item) => item.storeGuid === storeGuid);
    return store ? getStoreLabel(store) : storeGuid;
  };
  const deviceLabelById = (deviceId: number) => {
    const device =
      devices.find((item) => item.deviceRegistrationId === deviceId) ??
      summary?.targetDeviceSummaries.find(
        (item) => item.deviceRegistrationId === deviceId,
      );
    return device ? deviceLabel(device) : `#${deviceId}`;
  };
  /** 确认弹层里的策略摘要行：「调整默认策略」确认步与行内操作确认共用。 */
  const policyConfirmLines = (request: WpfReleasePolicyRequest) => {
    const scopeLine =
      request.targetScope === "stores"
        ? request.targetStoreGuids.map(storeLabel).join(listSeparator())
        : request.targetScope === "devices"
          ? request.targetDeviceRegistrationIds
              .map(deviceLabelById)
              .join(listSeparator())
          : "";
    return [
      `${t("targetVersion")}: ${normalizeVersion(request.targetVersion)}`,
      `${t("minimumVersion")}: ${normalizeVersion(request.minimumSupportedVersion)}`,
      `${t("forceUpdate")}: ${request.forceUpdate ? t("yes") : t("no")}`,
      `${t("targetScope")}: ${t(
        request.targetScope === "stores"
          ? "stores"
          : request.targetScope === "devices"
            ? "devices"
            : "allTargets",
      )}`,
      ...(scopeLine ? [scopeLine] : []),
    ];
  };

  const scopeText = (target: WpfPolicySummary) =>
    target.targetScope === "stores"
      ? t("scopeStores", { count: target.targetStoreGuids.length })
      : target.targetScope === "devices"
        ? t("scopeDevices", { count: target.targetDeviceRegistrationIds.length })
        : t("scopeAll");
  const modeText = (mode: WpfPolicyMode) =>
    mode === "required"
      ? t("modeRequired")
      : mode === "minimum"
        ? t("modeMinimum")
        : t("modeOptional");
  const ladderRange = (segment: WpfDecisionSegment) => {
    switch (segment.kind) {
      case "force":
      case "optional":
        return segment.variant === "between"
          ? t("ladder.between", { bound: segment.bound })
          : t("ladder.below", { bound: segment.bound });
      case "latest":
        return t("ladder.equal", { bound: segment.bound });
      case "rollback":
        return t("ladder.above", { bound: segment.bound });
    }
  };

  if (!isAdmin) {
    return (
      <ScreenFrame header={header} refreshing={false} onRefresh={() => {}}>
        <Panel>
          <View style={ui.cardBody}>
            <Text style={ui.muted}>{t("adminOnly")}</Text>
          </View>
        </Panel>
      </ScreenFrame>
    );
  }

  const modeInfo = summary
    ? getWpfPolicyMode(snapshot?.releases ?? [], summary)
    : null;
  const newerVersions = summary
    ? getWpfNewerActiveVersions(snapshot?.releases ?? [], summary.targetVersion)
    : [];
  // 比默认目标新的版本里，已经有规则在推的不算「未投放」，单独说明。
  const newerSplit = splitWpfNewerVersionsByRuleUse(newerVersions, rules);
  const scopedLabels = summary
    ? summary.targetScope === "stores"
      ? summary.targetStoreSummaries.map(
          (store) => store.storeCode || store.storeName || store.storeGuid,
        )
      : summary.targetDeviceSummaries.map(
          (device) =>
            device.systemDeviceNumber || `#${device.deviceRegistrationId}`,
        )
    : [];

  const policyCard = (
    <Panel>
      <View style={styles.policyBody}>
        <View style={ui.headRow}>
          {hasRules ? (
            <RuleTag kind="neutral" label={t("rules.defaultTag")} />
          ) : null}
          <Text accessibilityRole="header" style={[ui.cardTitle, ui.flexText]}>
            {t("policyCardTitle")}
          </Text>
          {policyReady ? (
            <Pill
              label={summary ? t("statusActive") : t("statusInactive")}
              tone={summary ? "success" : "neutral"}
            />
          ) : null}
        </View>
        {/* 有规则时点明默认策略排在规则后面，免得把它当成全部机器的策略 */}
        {hasRules ? (
          <Text style={ui.caption}>{t("rules.defaultHint")}</Text>
        ) : null}
        {!policyReady ? (
          <ActivityIndicator color={HB_COLORS.action} style={styles.loader} />
        ) : summary && modeInfo ? (
          <>
            <View style={styles.factGrid}>
              <View style={styles.fact}>
                <Text style={ui.caption}>{t("targetVersion")}</Text>
                <Text style={styles.factValue}>{summary.targetVersion}</Text>
              </View>
              <View style={styles.fact}>
                <Text style={ui.caption}>{t("minimumVersion")}</Text>
                <Text style={styles.factValue}>
                  {summary.minimumSupportedVersion}
                </Text>
              </View>
              <View style={styles.fact}>
                <Text style={ui.caption}>{t("updateMode")}</Text>
                <View style={styles.factPill}>
                  <Pill
                    label={modeText(modeInfo.mode)}
                    tone={
                      modeInfo.mode === "required"
                        ? "danger"
                        : modeInfo.mode === "minimum"
                          ? "warning"
                          : "neutral"
                    }
                  />
                </View>
              </View>
              <View style={styles.fact}>
                <Text style={ui.caption}>{t("scopeLabel")}</Text>
                <Text style={styles.factValueSmall}>{scopeText(summary)}</Text>
              </View>
              {hasRules ? (
                <View style={[styles.fact, styles.factWide]}>
                  <Text style={ui.caption}>{t("hitDevices")}</Text>
                  <WpfStatsSummary
                    stats={ruleList?.defaultPolicyStats ?? null}
                  />
                </View>
              ) : null}
              <View style={[styles.fact, styles.factWide]}>
                <Text style={ui.caption}>{t("lastUpdated")}</Text>
                <Text style={ui.body}>
                  {[
                    formatDateTime(summary.policyUpdatedAt),
                    summary.policyUpdatedBy,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>
            </View>
            {summary.targetScope !== "all" ? (
              <View style={styles.notice}>
                <Text style={styles.noticeText}>
                  {hasRules
                    ? // 有规则时「范围外的机器保持现状」不成立：一部分走规则，剩下的才是真收不到更新。
                      joinSentences([
                        t("partialRolloutDefault", {
                          scope: scopedLabels.length
                            ? scopedLabels.join(listSeparator())
                            : scopeText(summary),
                          target: summary.targetVersion,
                        }),
                        ruleDeviceTotal === null
                          ? t("partialRolloutRuleCount", {
                              count: rules.length,
                            })
                          : t("partialRolloutRuleDevices", {
                              count: ruleDeviceTotal,
                            }),
                        (ruleList?.notTargetedCount ?? 0) > 0 &&
                          t("partialRolloutNotTargeted", {
                            count: ruleList?.notTargetedCount ?? 0,
                          }),
                      ])
                    : t("partialRollout", {
                        scope: scopedLabels.length
                          ? scopedLabels.join(listSeparator())
                          : scopeText(summary),
                        target: summary.targetVersion,
                      })}
                </Text>
              </View>
            ) : null}
            {newerSplit.notRolledOut.length ? (
              <View style={styles.notice}>
                <Text style={styles.noticeText}>
                  {t("pendingRelease", {
                    count: newerSplit.notRolledOut.length,
                    latest: newerSplit.notRolledOut[0],
                  })}
                </Text>
              </View>
            ) : null}
            {newerSplit.pushedByRules.map((item) => (
              <View key={item.version} style={styles.infoNotice}>
                <Text style={styles.infoNoticeText}>
                  {t("pendingPushedByRules", {
                    version: item.version,
                    rules: item.ruleNames
                      .map((name) => quoteName(name))
                      .join(listSeparator()),
                  })}
                </Text>
              </View>
            ))}
            <View style={styles.ladder}>
              <Text style={ui.caption}>
                {t("ladderTitle")} ·{" "}
                {hasRules ? t("ladderHintWithRules") : t("ladderHint")}
              </Text>
              <View style={styles.ladderGrid}>
                {buildWpfDecisionLadder(
                  modeInfo.mode,
                  summary.targetVersion,
                  modeInfo.minimum,
                ).map((segment) => (
                  <View
                    key={`${segment.kind}-${segment.bound}`}
                    style={[styles.ladderCell, ladderTone[segment.kind].box]}
                  >
                    <Text
                      style={[styles.ladderKind, ladderTone[segment.kind].text]}
                    >
                      {t(`ladder.${segment.kind}`)}
                    </Text>
                    <Text style={styles.ladderRange}>{ladderRange(segment)}</Text>
                  </View>
                ))}
              </View>
            </View>
          </>
        ) : (
          <Text style={ui.muted}>{t("noPolicy")}</Text>
        )}
        <SecondaryButton
          label={summary ? t("adjustPolicy") : t("createPolicy")}
          icon="tune-variant"
          onPress={openPolicySheet}
          disabled={!policyReady || mutationBusy}
        />
      </View>
    </Panel>
  );

  const releaseList = (
    <View style={styles.section}>
      <SectionHeader
        title={`${t("releaseList")} · ${t("count", { count: total })}`}
        action={
          <View style={styles.inlineSwitch}>
            <Text style={ui.muted}>{t("showDisabled")}</Text>
            <Switch
              value={query.includeDisabled}
              onValueChange={(value) => updateQuery({ includeDisabled: value })}
              disabled={mutationBusy}
              accessibilityLabel={t("includeDisabled")}
            />
          </View>
        }
      />
      {loading && releases.length === 0 ? (
        <ActivityIndicator color={HB_COLORS.action} style={styles.loader} />
      ) : null}
      {loadError ? (
        <Panel>
          <View style={ui.cardBody}>
            <Text style={ui.error}>{loadError}</Text>
            <TextLink
              icon="refresh"
              label={t("refresh")}
              onPress={() => void loadReleases(query)}
            />
          </View>
        </Panel>
      ) : null}
      {!loading && releases.length === 0 && !loadError ? (
        <Text style={ui.muted}>{t("empty")}</Text>
      ) : null}
      {releases.map((release) => {
        const canUseUrl = isSafeDownloadUrl(release.downloadUrl);
        // 被策略引用（目标版本 / 最低支持版本）的版本不能禁用。
        const disableBlocked =
          release.isActive && isPolicyReferencedRelease(release);
        // 被推送规则用着（目标版本 / 最低支持版本）的版本同样不能禁用，后台也会拒绝。
        const usingRules = getWpfRulesUsingVersion(rules, release.version);
        const disableBlockedByRules =
          release.isActive && usingRules.length > 0;
        // 低于当前策略目标的版本：同一个入口显示为「回退到该版本」。
        const promoteIsRollback = inferRollback(
          release.version,
          currentTargetVersion,
        );
        return (
          <Panel
            key={
              release.id ||
              `${release.channel}-${release.version}-${release.fileName}`
            }
            style={release.isCurrent ? styles.currentCard : undefined}
          >
            <View style={styles.releaseBody}>
              <View style={styles.releaseTitleRow}>
                <Text style={styles.releaseVersion}>{release.version}</Text>
                {release.isCurrent ? (
                  <Pill label={t("current")} tone="success" />
                ) : null}
                {!release.isActive ? (
                  <Pill label={t("disabledBadge")} tone="neutral" />
                ) : null}
                {/* 强制更新开关属于策略，接口每行都带；只在当前目标版本上标出（与 Web 一致）。 */}
                {release.isCurrent && release.forceUpdate ? (
                  <Pill label={t("forced")} tone="danger" />
                ) : null}
                {release.isRollback ? (
                  <Pill label={t("rollbackBadge")} tone="warning" />
                ) : null}
                {usingRules.length ? (
                  <InfoPill label={t("rules.inUse")} />
                ) : null}
              </View>
              <Text style={ui.muted} numberOfLines={1}>
                {release.fileName || "-"} · {formatFileSize(release.fileSize)} ·{" "}
                {release.installerType?.toUpperCase() || "-"}
              </Text>
              <Text style={ui.caption}>
                {t("registeredAt", {
                  time: formatDateTime(release.updatedAt || release.createdAt),
                })}{" "}
                · SHA {maskSha256(release.sha256)}
              </Text>
              {usingRules.length ? (
                <Text style={ui.caption}>
                  {t("rules.usedBy", { rules: ruleNames(usingRules) })}
                </Text>
              ) : null}
              <View style={styles.releaseActions}>
                <TextLink
                  icon="qrcode"
                  label={t("qrCode")}
                  onPress={() => setQrRelease(release)}
                  disabled={!canUseUrl || mutationBusy}
                />
                <TextLink
                  icon="content-copy"
                  label={t("copyLink")}
                  onPress={() => void copyUrl(release.downloadUrl)}
                  disabled={!canUseUrl || mutationBusy}
                />
                <View style={ui.flexText} />
                {/* 次要操作收进 Paper 菜单（页面级 Portal），不叠加原生弹层 */}
                <Menu
                  visible={menuReleaseId === release.id}
                  onDismiss={() => setMenuReleaseId("")}
                  anchor={
                    <IconButton
                      icon="dots-horizontal"
                      accessibilityLabel={t("moreActions")}
                      onPress={() => setMenuReleaseId(release.id)}
                      disabled={mutationBusy || updatingId === release.id}
                      style={styles.moreButton}
                    />
                  }
                >
                  <Menu.Item
                    leadingIcon="open-in-new"
                    title={t("openDownload")}
                    disabled={!canUseUrl}
                    onPress={() => {
                      setMenuReleaseId("");
                      void openUrl(release.downloadUrl);
                    }}
                  />
                  <Menu.Item
                    leadingIcon="information-outline"
                    title={t("details")}
                    onPress={() => {
                      setMenuReleaseId("");
                      setDetail(release);
                    }}
                  />
                  <Menu.Item
                    leadingIcon={promoteIsRollback ? "backup-restore" : "target"}
                    title={promoteIsRollback ? t("rollbackTo") : t("setCurrent")}
                    disabled={!canPromoteRelease(release, policyReady)}
                    onPress={() => {
                      setMenuReleaseId("");
                      openPromoteConfirm(release);
                    }}
                  />
                  <Menu.Item
                    leadingIcon={
                      release.isActive ? "eye-off-outline" : "eye-outline"
                    }
                    title={release.isActive ? t("disable") : t("restore")}
                    disabled={
                      !policyReady || disableBlocked || disableBlockedByRules
                    }
                    onPress={() => {
                      // 先关菜单再弹确认，避免确认框被正在收起的菜单带走。
                      setMenuReleaseId("");
                      confirmToggleRelease(release);
                    }}
                  />
                  {disableBlocked ? (
                    <Text style={styles.menuHint}>
                      {t("disableBlockedByPolicy")}
                    </Text>
                  ) : null}
                  {disableBlockedByRules ? (
                    <Text style={styles.menuHint}>
                      {t("disableBlockedByRule", {
                        rules: ruleNames(usingRules),
                      })}
                    </Text>
                  ) : null}
                </Menu>
              </View>
            </View>
          </Panel>
        );
      })}
      {total > query.pageSize ? (
        <View style={styles.pagination}>
          <Button
            mode="outlined"
            onPress={() => updateQuery({ page: Math.max(1, query.page - 1) })}
            disabled={query.page <= 1 || loading}
          >
            {t("previous")}
          </Button>
          <Text style={ui.muted}>
            {t("page", { page: query.page, total: pages })}
          </Text>
          <Button
            mode="outlined"
            onPress={() =>
              updateQuery({ page: Math.min(pages, query.page + 1) })
            }
            disabled={query.page >= pages || loading}
          >
            {t("next")}
          </Button>
        </View>
      ) : null}
    </View>
  );

  // 按版本号从新到旧（字符串排序会把 1.0.100 排在 1.0.99 前面）。
  const quickVersions = [...activeVersions]
    .sort((left, right) => compareVersions(right, left) ?? 0)
    .slice(0, QUICK_VERSION_LIMIT);

  const policyEditor = (
    <View style={styles.sheetBody}>
      {/* 改默认策略前先说清楚改不到谁：规则里的机器不受影响。放在弹层里，不用 Snackbar（会被弹层盖住）。 */}
      {hasRules ? (
        <View style={styles.infoNotice}>
          <Text style={styles.infoNoticeText}>
            {ruleDeviceTotal === null
              ? t("rules.unaffectedCount", { count: rules.length })
              : t("rules.unaffectedDevices", { count: ruleDeviceTotal })}
          </Text>
          {rules.map((rule) => (
            <Text key={rule.id} style={styles.infoNoticeItem}>
              {"· "}
              {rule.stats
                ? t("rules.unaffectedItem", {
                    name: rule.name,
                    count: rule.stats.total,
                  })
                : rule.name}
            </Text>
          ))}
        </View>
      ) : null}
      <TextInput
        label={t("targetVersion")}
        value={policy.targetVersion}
        onChangeText={(value) =>
          setPolicy((current) => ({ ...current, targetVersion: value }))
        }
        mode="outlined"
        autoCapitalize="none"
      />
      {quickVersions.length ? (
        <View style={styles.quickVersions}>
          <Text style={ui.caption}>{t("activeVersionsHint")}</Text>
          <View style={styles.chipRow}>
            {quickVersions.map((version) => {
              const selected =
                normalizeVersion(policy.targetVersion) === version;
              return (
                <Pressable
                  key={version}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() =>
                    setPolicy((current) => ({
                      ...current,
                      targetVersion: version,
                    }))
                  }
                  style={[styles.chip, selected && styles.chipSelected]}
                >
                  <Text
                    style={[styles.chipLabel, selected && styles.chipLabelSelected]}
                  >
                    {version}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
      <TextInput
        label={t("minimumVersion")}
        value={policy.minimumSupportedVersion}
        onChangeText={(value) =>
          setPolicy((current) => ({
            ...current,
            minimumSupportedVersion: value,
          }))
        }
        mode="outlined"
        autoCapitalize="none"
      />
      {policyError ? (
        <HelperText type="error">{t(`validation.${policyError}`)}</HelperText>
      ) : null}
      <View style={styles.switchRow}>
        <Text style={ui.body}>{t("forceUpdate")}</Text>
        <Switch
          value={policy.forceUpdate}
          onValueChange={(value) =>
            setPolicy((current) => ({ ...current, forceUpdate: value }))
          }
        />
      </View>
      <Text style={styles.fieldLabel}>{t("targetScope")}</Text>
      <SegmentedButtons
        value={normalizeTargetScope(policy.targetScope)}
        onValueChange={(value) =>
          setPolicy((current) => ({
            ...current,
            targetScope: normalizeTargetScope(value),
            targetStoreGuids: [],
            targetDeviceRegistrationIds: [],
          }))
        }
        buttons={[
          { value: "all", label: t("allTargets"), disabled: policySaving },
          { value: "stores", label: t("stores"), disabled: policySaving },
          { value: "devices", label: t("devices"), disabled: policySaving },
        ]}
      />
      {hasRules ? (
        <Text style={ui.caption}>{t("rules.scopeAllHint")}</Text>
      ) : null}
      {targetError ? <HelperText type="error">{targetError}</HelperText> : null}
      {policy.targetScope === "stores" ? (
        <View style={styles.targetList}>
          <Searchbar
            value={storeKeyword}
            onChangeText={setStoreKeyword}
            placeholder={t("searchStores")}
          />
          {targetLoading && stores.length === 0 ? (
            <ActivityIndicator />
          ) : stores.length > 0 && visibleStores.length === 0 ? (
            <Text style={[ui.muted, styles.targetEmpty]}>
              {t("noMatchingStores")}
            </Text>
          ) : (
            visibleStores.map((store) => (
              <Checkbox.Item
                key={store.storeGuid}
                label={getStoreLabel(store)}
                status={
                  policy.targetStoreGuids.includes(store.storeGuid)
                    ? "checked"
                    : "unchecked"
                }
                onPress={() =>
                  setPolicy((current) => ({
                    ...current,
                    targetStoreGuids: current.targetStoreGuids.includes(
                      store.storeGuid,
                    )
                      ? current.targetStoreGuids.filter(
                          (value) => value !== store.storeGuid,
                        )
                      : [...current.targetStoreGuids, store.storeGuid],
                  }))
                }
              />
            ))
          )}
        </View>
      ) : null}
      {policy.targetScope === "devices" ? (
        <View style={styles.targetList}>
          <Searchbar
            value={deviceKeywordDraft}
            onChangeText={setDeviceKeywordDraft}
            onSubmitEditing={() =>
              !targetLoading && void loadDevices(deviceKeywordDraft, 1, false)
            }
            placeholder={t("searchDevices")}
          />
          <View style={styles.searchActions}>
            <Button
              mode="text"
              onPress={() => void loadDevices(deviceKeywordDraft, 1, false)}
              disabled={targetLoading}
            >
              {t("search")}
            </Button>
            {deviceTotal > devices.length ? (
              <Button
                mode="text"
                onPress={() =>
                  void loadDevices(deviceKeywordApplied, devicePage + 1, true)
                }
                loading={targetLoading}
                disabled={targetLoading}
              >
                {t("loadMore")}
              </Button>
            ) : null}
          </View>
          {devices.map((device) => (
            <Checkbox.Item
              key={device.deviceRegistrationId}
              label={deviceLabel(device)}
              status={
                policy.targetDeviceRegistrationIds.includes(
                  device.deviceRegistrationId,
                )
                  ? "checked"
                  : "unchecked"
              }
              onPress={() =>
                setPolicy((current) => ({
                  ...current,
                  targetDeviceRegistrationIds:
                    current.targetDeviceRegistrationIds.includes(
                      device.deviceRegistrationId,
                    )
                      ? current.targetDeviceRegistrationIds.filter(
                          (value) => value !== device.deviceRegistrationId,
                        )
                      : [
                          ...current.targetDeviceRegistrationIds,
                          device.deviceRegistrationId,
                        ],
                }))
              }
            />
          ))}
        </View>
      ) : null}
    </View>
  );

  const policyConfirm = (
    <View style={styles.sheetBody}>
      <Text style={ui.body}>
        {policyIsRollback ? t("rollbackMessage") : t("confirmPolicyMessage")}
      </Text>
      <ConfirmLines lines={policyConfirmLines(policy)} />
    </View>
  );

  return (
    <View style={styles.root}>
      <ScreenFrame
        header={header}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
      >
        <WpfRulesSection
          rules={rules}
          loaded={ruleList !== null}
          error={rulesError}
          onRetry={() => void loadRules(query.channel)}
          onOpenRule={setRuleDetail}
          onCreate={() => setRuleEditor({ rule: null, key: Date.now() })}
        />
        {policyCard}
        {releaseList}
      </ScreenFrame>
      <WpfRuleDetailSheet
        rule={ruleDetail}
        rules={rules}
        channelLabel={channelLabel}
        onDismiss={() => setRuleDetail(null)}
        // 先关详情再开表单 / 删除确认：同一时间只留一个弹层。
        onEdit={(rule) => {
          setRuleDetail(null);
          setRuleEditor({ rule, key: Date.now() });
        }}
        onDelete={(rule) => {
          setRuleDetail(null);
          setRuleDeleting(rule);
        }}
      />
      {ruleEditor ? (
        <WpfRuleEditorSheet
          key={ruleEditor.key}
          channel={query.channel}
          channelLabel={channelLabel}
          rule={ruleEditor.rule}
          rules={rules}
          activeVersions={activeVersions}
          defaultMinimumVersion={summary?.minimumSupportedVersion ?? null}
          onDismiss={() => setRuleEditor(null)}
          onSaved={() => afterRuleChanged(t("ruleEditor.saved"))}
          onRulesStale={reloadRules}
          onBusyChange={setRuleBusy}
        />
      ) : null}
      {ruleDeleting ? (
        <WpfRuleDeleteSheet
          key={ruleDeleting.id}
          channel={query.channel}
          rule={ruleDeleting}
          onDismiss={() => setRuleDeleting(null)}
          onDeleted={() => afterRuleChanged(t("ruleEditor.deleted"))}
          onRulesStale={reloadRules}
          onBusyChange={setRuleBusy}
        />
      ) : null}

      <BusinessSheet
        visible={policySheetOpen}
        title={
          policyStep === "confirm"
            ? policyIsRollback
              ? t("rollbackTitle")
              : t("confirmPolicyTitle")
            : t("adjustPolicy")
        }
        subtitle={t("policySheetSubtitle", {
          channel:
            query.channel === "preview" ? t("preview") : t("production"),
        })}
        dismissable={!policySaving}
        onDismiss={closePolicySheet}
        footer={
          <View style={styles.sheetFooter}>
            {policySheetError ? (
              <Text accessibilityRole="alert" style={ui.error}>
                {policySheetError}
              </Text>
            ) : null}
            {policyStep === "edit" ? (
              <PrimaryButton
                label={t("savePolicy")}
                icon="content-save"
                onPress={() => {
                  setPolicySheetError("");
                  setPolicyStep("confirm");
                }}
                disabled={!policyReady || Boolean(policyError) || loading}
              />
            ) : (
              <View style={styles.confirmButtons}>
                <SecondaryButton
                  label={t("backToEdit")}
                  onPress={() => setPolicyStep("edit")}
                  disabled={policySaving}
                  style={ui.flexText}
                />
                <PrimaryButton
                  label={
                    policyIsRollback ? t("confirmRollback") : t("confirmSave")
                  }
                  onPress={() => void performSavePolicy(policyIsRollback)}
                  loading={policySaving}
                  style={ui.flexText}
                />
              </View>
            )}
          </View>
        }
      >
        {policyStep === "edit" ? policyEditor : policyConfirm}
      </BusinessSheet>

      <BusinessSheet
        visible={Boolean(promoteConfirm)}
        title={
          promoteConfirm?.payload.isRollback
            ? t("rollbackTitle")
            : t("setCurrent")
        }
        subtitle={promoteConfirm?.release.version}
        dismissable={!policySaving}
        onDismiss={closePromoteConfirm}
        footer={
          <View style={styles.sheetFooter}>
            {promoteError ? (
              <Text accessibilityRole="alert" style={ui.error}>
                {promoteError}
              </Text>
            ) : null}
            <View style={styles.confirmButtons}>
              <SecondaryButton
                label={t("cancel")}
                onPress={closePromoteConfirm}
                disabled={policySaving}
                style={ui.flexText}
              />
              <PrimaryButton
                label={
                  promoteConfirm?.payload.isRollback
                    ? t("confirmRollback")
                    : t("confirm")
                }
                onPress={() => void performPromote()}
                loading={policySaving}
                style={ui.flexText}
              />
            </View>
          </View>
        }
      >
        {promoteConfirm ? (
          <View style={styles.sheetBody}>
            <Text style={ui.body}>
              {promoteConfirm.payload.isRollback
                ? t("rollbackConfirmDescription")
                : t("setCurrentConfirm")}
            </Text>
            <ConfirmLines lines={policyConfirmLines(promoteConfirm.payload)} />
          </View>
        ) : null}
      </BusinessSheet>

      <Portal>
        <Modal
          visible={Boolean(detail)}
          style={styles.sheetOverlay}
          onDismiss={() => setDetail(null)}
          contentContainerStyle={styles.modal}
        >
          <View style={styles.modalHeader}>
            <Text variant="titleLarge">{detail?.version || t("details")}</Text>
            <IconButton
              icon="close"
              accessibilityLabel={t("cancel")}
              onPress={() => setDetail(null)}
            />
          </View>
          <Divider />
          {detail ? (
            <ScrollView>
              {(
                [
                  [t("channel"), detail.channel],
                  [t("fileName"), detail.fileName],
                  [t("fileSize"), formatFileSize(detail.fileSize)],
                  [t("installerArguments"), detail.installerArguments || "-"],
                  [t("releaseNotes"), detail.releaseNotes || "-"],
                  [t("downloadUrl"), detail.downloadUrl || "-"],
                  [
                    t("currentTarget"),
                    detail.targetVersion ||
                      (detail.isCurrent ? detail.version : "-"),
                  ],
                  [t("objectKey"), detail.objectKey || "-"],
                  [t("createdAt"), formatDateTime(detail.createdAt)],
                  [t("updatedAt"), formatDateTime(detail.updatedAt)],
                ] as DetailField[]
              ).map(([label, value]) => (
                <View key={label} style={styles.detailRow}>
                  <Text variant="labelMedium" style={styles.detailLabel}>
                    {label}
                  </Text>
                  <Text selectable>{value}</Text>
                </View>
              ))}
            </ScrollView>
          ) : null}
        </Modal>
      </Portal>
      <Portal>
        <Modal
          visible={Boolean(qrRelease)}
          onDismiss={() => setQrRelease(null)}
          contentContainerStyle={styles.qrModal}
        >
          <Text variant="titleLarge">{qrRelease?.version || t("qrCode")}</Text>
          {qrRelease?.downloadUrl ? (
            <QRCode
              value={qrRelease.downloadUrl}
              size={220}
              backgroundColor="white"
              color="black"
            />
          ) : null}
          <Text selectable style={styles.qrUrl}>
            {qrRelease?.downloadUrl || ""}
          </Text>
          <Button
            mode="contained"
            icon="content-copy"
            onPress={() => void copyUrl(qrRelease?.downloadUrl ?? null)}
          >
            {t("copy")}
          </Button>
        </Modal>
      </Portal>
      <Portal>
        <Snackbar
          visible={Boolean(snackbar)}
          onDismiss={() => setSnackbar("")}
          duration={3500}
        >
          {snackbar}
        </Snackbar>
      </Portal>
    </View>
  );
}

// 决策预览配色：强制 = 警示，可选 = 信息，无需更新 = 成功，回退 = 中性（与 Web 版本发布中心一致）。
const ladderTone = {
  force: StyleSheet.create({
    box: { backgroundColor: "#FFFAEB" },
    text: { color: "#93370D" },
  }),
  optional: StyleSheet.create({
    box: { backgroundColor: "#EEF4FF" },
    text: { color: HB_COLORS.action },
  }),
  latest: StyleSheet.create({
    box: { backgroundColor: "#ECFDF3" },
    text: { color: HB_COLORS.success },
  }),
  rollback: StyleSheet.create({
    box: { backgroundColor: HB_COLORS.surfaceMuted },
    text: { color: "#344054" },
  }),
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  section: { gap: HB_SPACING.sm },
  loader: { marginVertical: HB_SPACING.lg },
  policyBody: { padding: HB_SPACING.md, gap: 14 },
  factGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: 14,
  },
  fact: { width: "50%", gap: 4, paddingRight: HB_SPACING.xs },
  factWide: { width: "100%" },
  factValue: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  factValueSmall: {
    fontSize: 14,
    lineHeight: 22,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
  },
  factPill: { flexDirection: "row" },
  notice: {
    paddingHorizontal: HB_SPACING.sm,
    paddingVertical: 10,
    borderRadius: HB_RADIUS.control,
    backgroundColor: "#FFFAEB",
  },
  noticeText: { fontSize: 13, lineHeight: 20, color: "#93370D" },
  // 蓝底提示：说明性的信息（和规则有关），不是要处理的警告。
  infoNotice: {
    paddingHorizontal: HB_SPACING.sm,
    paddingVertical: 10,
    borderRadius: HB_RADIUS.control,
    backgroundColor: "#EEF4FF",
    gap: 2,
  },
  infoNoticeText: { fontSize: 13, lineHeight: 20, color: HB_COLORS.action },
  infoNoticeItem: {
    fontSize: 12,
    lineHeight: 18,
    color: HB_COLORS.textSecondary,
  },
  ladder: { gap: 6 },
  ladderGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  ladderCell: {
    flexGrow: 1,
    flexBasis: "45%",
    padding: HB_SPACING.xs,
    borderRadius: HB_RADIUS.control,
    gap: 2,
  },
  ladderKind: { fontSize: 12, lineHeight: 18, fontWeight: "600" },
  ladderRange: { fontSize: 12, lineHeight: 18, color: "#344054" },
  inlineSwitch: { flexDirection: "row", alignItems: "center", gap: 6 },
  currentCard: { borderColor: "#B2CCFF" },
  releaseBody: {
    paddingHorizontal: HB_SPACING.md,
    paddingTop: 14,
    paddingBottom: 6,
    gap: 6,
  },
  releaseTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: HB_SPACING.xs,
  },
  releaseVersion: {
    fontSize: 18,
    lineHeight: 26,
    fontWeight: "700",
    color: HB_COLORS.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  releaseActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
  },
  moreButton: { margin: 0 },
  menuHint: {
    maxWidth: 268,
    paddingHorizontal: HB_SPACING.md,
    paddingBottom: HB_SPACING.xs,
    fontSize: 12,
    lineHeight: 18,
    color: HB_COLORS.textSecondary,
  },
  pagination: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sheetBody: { gap: HB_SPACING.sm },
  sheetFooter: { gap: HB_SPACING.xs },
  confirmButtons: { flexDirection: "row", gap: HB_SPACING.sm },
  fieldLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    color: "#344054",
  },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
  },
  quickVersions: { gap: 6 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    minHeight: 36,
    paddingHorizontal: HB_SPACING.sm,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    justifyContent: "center",
    backgroundColor: HB_COLORS.white,
  },
  chipSelected: { borderColor: HB_COLORS.action, backgroundColor: "#EEF4FF" },
  chipLabel: {
    fontSize: 13,
    color: "#344054",
    fontVariant: ["tabular-nums"],
  },
  chipLabelSelected: { color: HB_COLORS.action, fontWeight: "600" },
  targetList: { borderRadius: HB_RADIUS.control, overflow: "hidden" },
  targetEmpty: { paddingVertical: HB_SPACING.sm },
  searchActions: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  modal: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 680,
    padding: 16,
    paddingBottom: 28,
    backgroundColor: "white",
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    maxHeight: "92%",
  },
  sheetOverlay: { justifyContent: "flex-end" },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  detailRow: {
    paddingVertical: 12,
    gap: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
  detailLabel: { color: HB_COLORS.textSecondary },
  qrModal: {
    margin: 20,
    padding: 24,
    alignItems: "center",
    gap: 16,
    backgroundColor: "white",
    borderRadius: 12,
  },
  qrUrl: { textAlign: "center", opacity: 0.72 },
});
