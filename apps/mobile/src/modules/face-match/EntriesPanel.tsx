// 「名单条目」分区：按状态 / 门店筛选的条目列表，下拉刷新、触底翻页；批准、续期、撤回、申诉备注；提交新条目入口。
// 按钮可用性只认 GET /face-match/config 的权限标志与服务端条目上的 canApprove / canRenew，App 不自己推断谁能批准、能否续期。
// 卡片头像：只取屏幕里看得到的条目的 128px 缩略图（第 1 张参考照片），经 use-thumbnails 只放内存，
// 受「眼睛」开关控制，离开页面 / 切后台立即清空；本文件不直接取图、不渲染图片。
// 「查看照片」（原图）：点了才挂载 EntryPhotosModal（关闭即卸载，图片随之丢弃）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View, type ListViewToken } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useMutation } from "@tanstack/react-query";
import { useRouter, useIsFocused } from "expo-router";
import { ActivityIndicator, Button, Snackbar, Text } from "react-native-paper";
import { EmptyState } from "@/components/ui/EmptyState";
import { StorePickerModal } from "@/components/ui/StorePickerModal";
import type { Store } from "@/modules/shop/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { canSubmitEntries, isWriteBlocked } from "./access";
import { faceMatchApi } from "./api";
import { describeRowThumbnail, type ThumbDisplay } from "./capture-logic";
import {
  ENTRY_STATUS_FILTERS,
  activationNoticeKeys,
  collectEntryThumbnailTargets,
  planEntryThumbnail,
  resolveEntryActions,
  type EntryStatusFilterKey,
  entryStatusFromFilter,
} from "./entries-logic";
import { extractHttpStatus } from "./errors";
import { EntryActionDialogs, type EntryAction } from "./EntryActionDialogs";
import { EntryCard } from "./EntryCard";
import { EntryPhotosModal } from "./EntryPhotosModal";
import { useFaceErrorMessage } from "./shared";
import { thumbnailKey } from "./thumbnail-loader";
import type { FaceMatchConfig, FaceUnwelcomeEntry } from "./types";
import { useInvalidateUnwelcome, useUnwelcomeEntries } from "./use-face-match";
import { useThumbnails, useThumbnailsVisible } from "./use-thumbnails";
import { FilterChip, Notice, faceStyles } from "./ui";

/** 屏幕可见比例达到这个值才算「可见」（与抓拍列表一致）。 */
const VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 20 } as const;

interface MutationInput {
  kind: EntryAction["kind"];
  entry: FaceUnwelcomeEntry;
  /** 撤回原因 / 申诉备注；续期时是新的到期时刻（UTC ISO）。 */
  text?: string;
}

export function EntriesPanel({ config, stores }: { config: FaceMatchConfig; stores: readonly Store[] }) {
  const { t } = useAppTranslation(["faceMatch", "common"]);
  const router = useRouter();
  const describeError = useFaceErrorMessage();
  const invalidate = useInvalidateUnwelcome();
  const [statusKey, setStatusKey] = useState<EntryStatusFilterKey>("all");
  const [storeCode, setStoreCode] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [action, setAction] = useState<EntryAction | null>(null);
  // 正在查看照片的条目；为 null 时弹框不挂载，不发任何照片请求。
  const [photoEntry, setPhotoEntry] = useState<FaceUnwelcomeEntry | null>(null);
  const [actionError, setActionError] = useState<string | undefined>();
  const [snack, setSnack] = useState("");
  const [snackHasNotice, setSnackHasNotice] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const { query, items, refresh } = useUnwelcomeEntries(entryStatusFromFilter(statusKey), storeCode, true);
  const writeBlocked = isWriteBlocked(config);
  const { permissions } = config;

  const mutation = useMutation({
    mutationFn: async ({ kind, entry, text }: MutationInput) => {
      if (kind === "approve") return faceMatchApi.approveEntry(entry.entryId);
      if (kind === "renew") return faceMatchApi.renewEntry(entry.entryId, text ?? "");
      if (kind === "withdraw") return faceMatchApi.withdrawEntry(entry.entryId, text ?? "");
      return faceMatchApi.setDisputeNote(entry.entryId, text ?? "");
    },
    onSuccess: async (result, input) => {
      setAction(null);
      setActionError(undefined);
      // 条目已生效但有要留意的事（腾讯云没收下备份 / 部分照片用不了）：接在成功提示后面一起显示。
      const notices = activationNoticeKeys(result);
      setSnackHasNotice(notices.length > 0);
      setSnack([`unwelcome.${input.kind}.done`, ...notices].map((key) => t(key)).join("\n"));
      await invalidate();
    },
    onError: async (error) => {
      setActionError(describeError(error));
      // 404 / 409：条目刚被别人处理或状态已变，刷新列表让按钮与进度回到真实状态。
      const status = extractHttpStatus(error);
      if (status === 404 || status === 409) await invalidate();
    },
  });

  const run = (input: MutationInput) => mutation.mutate(input);
  const openAction = (kind: EntryAction["kind"], entry: FaceUnwelcomeEntry) => {
    setActionError(undefined);
    mutation.reset();
    setAction({ kind, entry });
  };

  // ───────── 头像缩略图：只加载看得到的几条（加前后预取），只放内存；与抓拍列表共用同一个「眼睛」偏好 ─────────
  const isFocused = useIsFocused();
  const { visible: thumbsVisible, ready: thumbsReady, setVisible: setThumbsVisible } = useThumbnailsVisible();
  const thumbsEnabled = thumbsReady && thumbsVisible;
  // 页面失焦（压入「提交条目」等路由）时销毁缩略图；切走页签会卸载本面板，同样销毁。切后台由钩子自己处理。
  const thumbs = useThumbnails(thumbsEnabled && isFocused, "entries");
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const visibleIndexesRef = useRef<number[]>([]);
  const requestThumbnails = thumbs.request;
  const requestVisible = useCallback(() => {
    requestThumbnails(collectEntryThumbnailTargets(itemsRef.current, visibleIndexesRef.current));
  }, [requestThumbnails]);
  const requestVisibleRef = useRef(requestVisible);
  requestVisibleRef.current = requestVisible;
  // FlatList 不允许运行中更换 onViewableItemsChanged，所以用稳定的回调，内部读最新的 ref。
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ListViewToken[] }) => {
    visibleIndexesRef.current = viewableItems.map((token) => token.index).filter((index): index is number => typeof index === "number");
    requestVisibleRef.current();
  }).current;
  // 翻页追加 / 筛选切换 / 刷新 / 操作后条目状态变化（例如续期后照片重新可看）时，可见的行没变也要补取。
  useEffect(() => {
    requestVisible();
  }, [items, requestVisible]);

  const toggleThumbs = () => {
    // 隐藏：先同步清空内存里的缩略图并中止在途请求，再记住选择。
    if (thumbsVisible) thumbs.clear();
    setThumbsVisible(!thumbsVisible);
  };
  const thumbFor = (entry: FaceUnwelcomeEntry): ThumbDisplay => {
    const plan = planEntryThumbnail(entry);
    const state = plan.type === "request" ? thumbs.states.get(thumbnailKey(plan.target)) : undefined;
    return describeRowThumbnail(plan, state, thumbsEnabled);
  };
  // 缩略图状态或开关变化时让 FlatList 重绘可见的卡片。
  const listExtra = useMemo(() => ({ states: thumbs.states, enabled: thumbsEnabled }), [thumbs.states, thumbsEnabled]);

  const onRefresh = async () => {
    setRefreshing(true);
    // 失败的缩略图只在下拉刷新时重试。
    thumbs.retryFailed();
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  };

  const selectedStore = stores.find((store) => store.storeCode === storeCode) ?? null;
  const canCreate = permissions.unwelcomeManage;
  const canSubmit = canSubmitEntries(config);

  const header = (
    <View style={styles.header}>
      <Notice
        text={t("unwelcome.intro")}
        trailing={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(thumbsVisible ? "thumb.hide" : "thumb.show")}
            accessibilityHint={t("thumb.hint")}
            hitSlop={8}
            onPress={toggleThumbs}
            style={styles.eye}
          >
            <MaterialCommunityIcons name={thumbsVisible ? "eye-outline" : "eye-off-outline"} size={22} color={HB_COLORS.action} />
          </Pressable>
        }
      />
      {canCreate && !config.objectStoreConfigured ? <Notice tone="warning" text={t("unwelcome.objectStoreMissing")} /> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {ENTRY_STATUS_FILTERS.map((filter) => (
          <FilterChip key={filter.key} label={t(filter.labelKey)} selected={filter.key === statusKey} onPress={() => setStatusKey(filter.key)} />
        ))}
      </ScrollView>
      <View style={faceStyles.rowBetween}>
        <FilterChip
          icon="storefront-outline"
          label={selectedStore ? selectedStore.storeName || selectedStore.storeCode : t("filters.allStores")}
          selected={storeCode !== null}
          onPress={() => setPickerOpen(true)}
        />
        {canCreate ? (
          <Button
            mode="contained"
            icon="plus"
            compact
            disabled={!canSubmit}
            onPress={() => router.push({ pathname: "/(shell)/face-unwelcome/entry-new" })}
          >
            {t("unwelcome.actions.create")}
          </Button>
        ) : null}
      </View>
    </View>
  );

  let footer = null;
  if (query.isFetchingNextPage) footer = <ActivityIndicator size="small" color={HB_COLORS.brand} style={styles.footer} />;
  else if (query.isFetchNextPageError) {
    footer = (
      <Pressable accessibilityRole="button" onPress={() => void query.fetchNextPage()} style={styles.footer}>
        <Text style={styles.footerError}>{t("states.loadMoreFailed")}</Text>
      </Pressable>
    );
  } else if (items.length > 0 && !query.hasNextPage) {
    footer = <Text style={[faceStyles.muted, styles.footer]}>{t("states.end")}</Text>;
  }

  let empty;
  if (query.isPending) {
    empty = (
      <View style={faceStyles.state}>
        <ActivityIndicator color={HB_COLORS.brand} />
        <Text style={faceStyles.muted}>{t("states.loading")}</Text>
      </View>
    );
  } else if (query.isError && items.length === 0) {
    empty = (
      <View style={faceStyles.state}>
        <EmptyState title={t("states.loadFailed")} description={describeError(query.error)} actionLabel={t("common:actions.retry")} onAction={() => void query.refetch()} />
      </View>
    );
  } else {
    empty = (
      <View style={faceStyles.state}>
        <EmptyState title={t("unwelcome.empty")} />
      </View>
    );
  }

  return (
    <View style={styles.flex}>
      <FlatList
        data={items}
        keyExtractor={(item) => item.entryId}
        renderItem={({ item }) => (
          <EntryCard
            entry={item}
            actions={resolveEntryActions(item, permissions, writeBlocked)}
            busy={mutation.isPending && action?.entry.entryId === item.entryId}
            thumb={thumbFor(item)}
            onApprove={() => openAction("approve", item)}
            onRenew={() => openAction("renew", item)}
            onDispute={() => openAction("dispute", item)}
            onWithdraw={() => openAction("withdraw", item)}
            onViewPhotos={() => setPhotoEntry(item)}
          />
        )}
        extraData={listExtra}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY_CONFIG}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={footer ?? undefined}
        onEndReachedThreshold={0.4}
        onEndReached={() => {
          if (query.hasNextPage && !query.isFetchingNextPage && !query.isFetchNextPageError) void query.fetchNextPage();
        }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={HB_COLORS.brand} />}
        contentContainerStyle={styles.content}
      />
      <StorePickerModal
        presentation="sheet"
        visible={pickerOpen}
        stores={[...stores]}
        selectedStoreCode={storeCode}
        includeAllOption
        allLabel={t("filters.allStores")}
        title={t("filters.pickStore")}
        cancelLabel={t("common:actions.cancel")}
        onDismiss={() => setPickerOpen(false)}
        onSelectStore={(store) => {
          setStoreCode(store?.storeCode ?? null);
          setPickerOpen(false);
        }}
      />
      <EntryActionDialogs
        action={action}
        busy={mutation.isPending}
        errorMessage={actionError}
        onCancel={() => setAction(null)}
        onApprove={(entry) => run({ kind: "approve", entry })}
        onRenew={(entry, expiresAtUtc) => run({ kind: "renew", entry, text: expiresAtUtc })}
        onWithdraw={(entry, text) => run({ kind: "withdraw", entry, text })}
        onDispute={(entry, text) => run({ kind: "dispute", entry, text })}
      />
      {photoEntry ? <EntryPhotosModal entry={photoEntry} onClose={() => setPhotoEntry(null)} /> : null}
      <Snackbar visible={snack !== ""} onDismiss={() => setSnack("")} duration={snackHasNotice ? 10000 : 3000}>
        {snack}
      </Snackbar>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingBottom: HB_SPACING.xl },
  header: { paddingHorizontal: HB_SPACING.md, paddingTop: HB_SPACING.sm, paddingBottom: HB_SPACING.xs, gap: HB_SPACING.xs },
  chips: { gap: HB_SPACING.xs, paddingVertical: 2 },
  eye: { width: 36, height: 36, alignItems: "center", justifyContent: "center", marginVertical: -8, marginRight: -6 },
  footer: { paddingVertical: HB_SPACING.sm, alignItems: "center", textAlign: "center" },
  footerError: { fontSize: 13, color: HB_COLORS.action },
});
