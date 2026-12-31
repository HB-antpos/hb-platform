import { useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ActivityIndicator, IconButton, Snackbar, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { BUSINESS_UI } from "@/components/ui/business-ui";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { useAuthStore } from "@/store/auth-store";
import { SeasonalCardSubmitView, type SeasonalCardSubmitTarget } from "./components/SubmitView";
import { useSeasonalCardSuppliers, useSeasonalCardTasks } from "./hooks";
import { buildSeasonalCardsHref, parseSeasonalCardCountParams } from "./routes";
import { findTaskStore, findTaskSupplier, formatSeasonalCardTaskDay } from "./task-logic";
import type { SeasonalCardTask, SeasonalCardTaskStore } from "./types";

/** 填数量：一个任务、一家店、一家供应商。任务里的填完就返回待办；店长另外加的留在本页看结果。 */
export function SeasonalCardCountScreen() {
  const { t, language } = useAppTranslation(["seasonalCards", "common"]);
  const router = useRouter();
  const params = useLocalSearchParams<Record<string, string | string[]>>();
  const { taskGuid, storeCode, supplierCode } = parseSeasonalCardCountParams(params);
  const canSubmit = useAuthStore((state) => state.access.canSubmitSeasonalCardRemaining);
  const userGuid = useAuthStore((state) => state.user?.userGUID ?? "");
  const [snackbar, setSnackbar] = useState("");

  const tasksQuery = useSeasonalCardTasks({ userGuid, enabled: canSubmit });
  const liveTask = tasksQuery.data?.find((item) => item.taskGuid === taskGuid);
  const liveStore = findTaskStore(liveTask, storeCode);
  // 填到一半后台结束了任务：保留打开时的内容，已经输入的数量不能丢（后端仍接收填报）。
  const opened = useRef<{ task: SeasonalCardTask; store: SeasonalCardTaskStore } | null>(null);
  if (liveTask && liveStore) {
    opened.current = { task: liveTask, store: liveStore };
  }
  const task = opened.current?.task;
  const store = opened.current?.store;

  const taskSupplier = findTaskSupplier(store, supplierCode);
  // 不在任务里的供应商（店长另外加的）名字要从供应商清单里找。
  const suppliersQuery = useSeasonalCardSuppliers(canSubmit && Boolean(store) && !taskSupplier);
  const supplierName =
    taskSupplier?.supplierName ??
    suppliersQuery.data?.find((item) => item.supplierCode === supplierCode)?.supplierName ??
    supplierCode;
  const seasonYear = task?.seasonYear;
  const cardType = task?.cardType;
  const target = useMemo<SeasonalCardSubmitTarget | null>(
    () =>
      seasonYear != null && cardType != null && supplierCode
        ? { seasonYear, cardType, supplierCode, supplierName }
        : null,
    [cardType, seasonYear, supplierCode, supplierName]
  );

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(buildSeasonalCardsHref(storeCode) as Parameters<typeof router.replace>[0]);
  };

  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right"]}>
      <View style={styles.header}>
        <IconButton
          icon="arrow-left"
          accessibilityLabel={t("common:actions.back")}
          onPress={goBack}
          style={styles.back}
        />
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={2}>
            {target ? supplierName : t("title")}
          </Text>
          {task && store ? (
            <Text style={BUSINESS_UI.subtitle}>
              {[
                store.storeName,
                t("tasks.season", { holiday: t(`cardTypes.${task.cardType}`), year: task.seasonYear }),
                t("tasks.due", { date: formatSeasonalCardTaskDay(task.dueDate, language) }),
              ].join(" · ")}
            </Text>
          ) : null}
        </View>
      </View>

      {store && target ? (
        <SeasonalCardSubmitView
          storeCode={store.storeCode}
          canSubmit={canSubmit}
          target={target}
          onNotify={setSnackbar}
          onSubmitted={taskSupplier ? goBack : undefined}
        />
      ) : canSubmit && tasksQuery.isFetching ? (
        <View style={styles.loading}>
          <ActivityIndicator />
        </View>
      ) : (
        <EmptyState
          title={t(tasksQuery.isError ? "tasks.loadFailed" : "tasks.unavailableTitle")}
          description={tasksQuery.isError ? undefined : t("tasks.unavailableBody")}
          actionLabel={tasksQuery.isError ? t("banner.retry") : t("common:actions.back")}
          onAction={tasksQuery.isError ? () => void tasksQuery.refetch() : goBack}
        />
      )}

      {/* 底部有固定栏，提示条抬高到固定栏上方，避免挡住合计和按钮。 */}
      <Snackbar visible={Boolean(snackbar)} onDismiss={() => setSnackbar("")} wrapperStyle={styles.snackbar}>
        {snackbar}
      </Snackbar>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { ...BUSINESS_UI.screen, backgroundColor: HB_COLORS.white },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xxs,
    paddingRight: HB_SPACING.md,
    paddingVertical: HB_SPACING.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
  back: { margin: 0, marginLeft: HB_SPACING.xxs },
  headerText: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 18, lineHeight: 26, fontWeight: "700", color: HB_COLORS.textPrimary },
  loading: { flex: 1, alignItems: "center", justifyContent: "center" },
  snackbar: { bottom: 84 },
});
