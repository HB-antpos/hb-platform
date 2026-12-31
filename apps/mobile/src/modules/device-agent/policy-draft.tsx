// 策略编辑的草稿容器：放在 policy/_layout.tsx，总览与 7 个分类页共用一份草稿，来回切换不丢，保存一次下发一版。
// 状态怎么变在 policy-draft-state.ts（纯函数、有测试），这里只管读写接口、提示和弹层开关。
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { useRouter, type Href } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useDeviceAgentAccess, useDeviceAgentDevices } from "./hooks";
import { classifyPolicySaveError, fetchDeviceAgentPolicy, saveDeviceAgentPolicy } from "./policy-api";
import {
  createPolicyDraft,
  discardPolicyDraft,
  isPolicyDraftAlreadySaved,
  isPolicyDraftStale,
  rebasePolicyDraft,
  receivePolicy,
  updatePolicyDraft,
  type DeviceAgentPolicyDraft,
} from "./policy-draft-state";
import { useDeviceAgentPolicy, useDeviceAgentStores } from "./policy-hooks";
import { getActivePolicyDevices } from "./policy-impact";
import {
  buildPolicyPayload,
  diffPolicyDocuments,
  normalizePolicyStoreCode,
  validatePolicyDocument,
  type DeviceAgentPolicyChange,
  type DeviceAgentPolicyIssue,
} from "./policy-logic";
import type { DeviceAgentPolicy, DeviceAgentPolicyDocument } from "./policy-types";
import { DEVICE_AGENT_ROUTES, deviceAgentKeys } from "./routes";
import type { DeviceAgentDevice } from "./types";

/** 刚保存完的提示：unchanged = 主后台认为内容没变，没有升版。 */
export interface DeviceAgentPolicyNotice {
  kind: "saved" | "unchanged";
  version: number;
}

/** 冲突弹层从哪里打开的：保存时撞上（failed），还是自己点「换到新版」（stale）。 */
export type DeviceAgentPolicyConflictSource = "failed" | "stale";

export interface DeviceAgentPolicyEditor {
  canView: boolean;
  canEdit: boolean;
  draft: DeviceAgentPolicyDraft | null;
  changes: DeviceAgentPolicyChange[];
  issues: DeviceAgentPolicyIssue[];
  /** 受管平板（不含已吊销）；还没读到为 null，此时算不出影响几台。 */
  devices: DeviceAgentDevice[] | null;
  devicesFailed: boolean;
  stores: { code: string; name: string }[];
  storesFailed: boolean;
  /** 「1012 Glendale」；没有名称时只有门店号。 */
  storeLabel: (code: string) => string;
  loadFailed: boolean;
  /** 手上有内容，但最近一次刷新失败。 */
  refreshFailed: boolean;
  refreshing: boolean;
  refresh: () => void;
  update: (change: (document: DeviceAgentPolicyDocument) => DeviceAgentPolicyDocument) => void;
  notice: DeviceAgentPolicyNotice | null;
  reviewOpen: boolean;
  openReview: () => void;
  closeReview: () => void;
  conflict: DeviceAgentPolicyConflictSource | null;
  openConflict: () => void;
  closeConflict: () => void;
  saving: boolean;
  saveError: string | null;
  save: () => Promise<void>;
  /** 把选中的改动带到最新版继续改（仍是草稿）。 */
  carryToLatest: (keys: Iterable<string>) => void;
  /** 放弃全部修改，换成最新版。 */
  discard: () => void;
}

const PolicyEditorContext = createContext<DeviceAgentPolicyEditor | null>(null);

export function useDeviceAgentPolicyEditor(): DeviceAgentPolicyEditor {
  const editor = useContext(PolicyEditorContext);
  if (!editor) throw new Error("useDeviceAgentPolicyEditor must be used inside DeviceAgentPolicyProvider");
  return editor;
}

export function DeviceAgentPolicyProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t } = useAppTranslation("deviceAgentPolicy");
  const { canView, canEditPolicy: canEdit } = useDeviceAgentAccess();
  const policyQuery = useDeviceAgentPolicy(canView, true);
  const devicesQuery = useDeviceAgentDevices(canView);
  const storesQuery = useDeviceAgentStores(canView);

  const [draft, setDraft] = useState<DeviceAgentPolicyDraft | null>(null);
  const [notice, setNotice] = useState<DeviceAgentPolicyNotice | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [conflict, setConflict] = useState<DeviceAgentPolicyConflictSource | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const savingRef = useRef(false);

  // 读到新内容：没改动就跟到最新版；有改动时只记下「有新版」，草稿不动。
  const loadedPolicy = policyQuery.data;
  useEffect(() => {
    if (loadedPolicy) setDraft((current) => receivePolicy(current, loadedPolicy));
  }, [loadedPolicy]);

  const { refetch: refetchPolicy } = policyQuery;
  const { refetch: refetchDevices } = devicesQuery;
  const refresh = useCallback(() => {
    void refetchPolicy();
    void refetchDevices();
  }, [refetchPolicy, refetchDevices]);

  // 切回前台时重读：离开这段时间别人可能已经在网页端保存了新版，平板也可能套用了。
  useEffect(() => {
    if (!canView) return undefined;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => subscription.remove();
  }, [canView, refresh]);

  const changes = useMemo(() => (draft ? diffPolicyDocuments(draft.base.document, draft.document) : []), [draft]);
  // 没改动时不检查：已保存的内容主后台收下过，只看不改的人不该看到「要先处理」。
  // 安装包有没有，按最近读到的算，不按底稿算（编辑期间服务器上可能刚放了包）。
  const issues = useMemo(
    () => (draft && canEdit && changes.length > 0 ? validatePolicyDocument(draft.document, draft.base.document, draft.latest) : []),
    [draft, canEdit, changes],
  );
  const devices = useMemo(() => (devicesQuery.data ? getActivePolicyDevices(devicesQuery.data) : null), [devicesQuery.data]);
  const stores = useMemo(
    () => (storesQuery.data ?? [])
      .map((store) => ({ code: store.storeCode.trim(), name: (store.storeName ?? "").trim() }))
      .filter((store) => store.code),
    [storesQuery.data],
  );
  const storeNames = useMemo(() => new Map(stores.map((store) => [normalizePolicyStoreCode(store.code), store.name])), [stores]);
  const storeLabel = useCallback(
    (code: string) => {
      const name = storeNames.get(normalizePolicyStoreCode(code));
      return name ? `${code} ${name}` : code;
    },
    [storeNames],
  );

  const update = useCallback<DeviceAgentPolicyEditor["update"]>((change) => {
    setNotice(null);
    setSaveError(null);
    setDraft((current) => (current ? updatePolicyDraft(current, change) : current));
  }, []);

  const openReview = () => {
    setSaveError(null);
    // 已经知道有新版：直接去选带哪些改动，不让人核对完再失败。
    if (draft && isPolicyDraftStale(draft)) {
      setConflict("stale");
      return;
    }
    // 影响几台按最新的平板列表算。
    void refetchDevices();
    setReviewOpen(true);
  };

  const finishSaved = (saved: DeviceAgentPolicy, previousVersion: number) => {
    queryClient.setQueryData(deviceAgentKeys.policy(), saved);
    setDraft(createPolicyDraft(saved));
    setNotice({ kind: saved.policyVersion > previousVersion ? "saved" : "unchanged", version: saved.policyVersion });
    setReviewOpen(false);
    setConflict(null);
    // 列表、详情的「策略落后」标记跟着新版本号走。
    void queryClient.invalidateQueries({ queryKey: deviceAgentKeys.devices() });
    void queryClient.invalidateQueries({ queryKey: deviceAgentKeys.policyVersion() });
    router.dismissTo(DEVICE_AGENT_ROUTES.policy as Href);
  };

  const showConflict = (next: DeviceAgentPolicyDraft) => {
    setDraft(next);
    setReviewOpen(false);
    setConflict("failed");
  };

  const save = async () => {
    if (!draft || savingRef.current) return;
    if (isPolicyDraftStale(draft)) {
      showConflict(draft);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    const policyKey = { queryKey: deviceAgentKeys.policy() };
    try {
      // 先停掉正在路上的定时重读，免得它拿着保存前的内容晚一步回来。
      await queryClient.cancelQueries(policyKey);
      const saved = await saveDeviceAgentPolicy(draft.base.policyVersion, buildPolicyPayload(draft.base, draft.document));
      finishSaved(saved, draft.base.policyVersion);
    } catch (error) {
      const failure = classifyPolicySaveError(error);
      if (failure.kind === "invalid") {
        setSaveError(failure.reason ? t("saveError.invalid", { reason: failure.reason }) : t("saveError.invalidNoReason"));
        return;
      }
      if (failure.kind === "rejected") {
        setSaveError(t("saveError.rejected"));
        return;
      }
      // 版本冲突，或断网 / 超时没拿到结果：先重读一次弄清现状，绝不自动再发一遍。
      // 不用 fetchQuery：它会复用正在进行的请求，可能拿到保存之前的内容。
      await queryClient.cancelQueries(policyKey);
      const latest = await fetchDeviceAgentPolicy().catch(() => null);
      if (!latest) {
        setSaveError(t(failure.kind === "conflict" ? "saveError.conflictRefreshFailed" : "saveError.unknown"));
        return;
      }
      queryClient.setQueryData(deviceAgentKeys.policy(), latest);
      const next = receivePolicy(draft, latest);
      if (isPolicyDraftAlreadySaved(next)) {
        // 新版里已经有我的全部改动：多半是请求到了、回应丢了，当作已保存。
        finishSaved(latest, draft.base.policyVersion);
      } else if (isPolicyDraftStale(next)) {
        showConflict(next);
      } else {
        setSaveError(t("saveError.notSaved"));
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const carryToLatest = (keys: Iterable<string>) => {
    const selected = [...keys];
    setDraft((current) => (current ? rebasePolicyDraft(current, selected) : current));
    setSaveError(null);
    setConflict(null);
  };

  const discard = () => {
    setDraft((current) => (current ? discardPolicyDraft(current) : current));
    setSaveError(null);
    setReviewOpen(false);
    setConflict(null);
  };

  const editor: DeviceAgentPolicyEditor = {
    canView,
    canEdit,
    draft,
    changes,
    issues,
    devices,
    devicesFailed: devicesQuery.isError && !devicesQuery.data,
    stores,
    storesFailed: storesQuery.isError && !storesQuery.data,
    storeLabel,
    loadFailed: policyQuery.isError && !draft,
    refreshFailed: policyQuery.isError && Boolean(draft),
    refreshing: policyQuery.isFetching || devicesQuery.isFetching,
    refresh,
    update,
    notice,
    reviewOpen,
    openReview,
    closeReview: () => setReviewOpen(false),
    conflict,
    openConflict: () => setConflict("stale"),
    closeConflict: () => setConflict(null),
    saving,
    saveError,
    save,
    carryToLatest,
    discard,
  };

  return <PolicyEditorContext.Provider value={editor}>{children}</PolicyEditorContext.Provider>;
}
