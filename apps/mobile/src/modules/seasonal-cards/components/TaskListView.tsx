import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Icon, Text } from "react-native-paper";
import { BUSINESS_UI } from "@/components/ui/business-ui";
import { EmptyState } from "@/components/ui/EmptyState";
import { OptionPickerSheet } from "@/components/ui/OptionPickerSheet";
import { useSeasonalCardSuppliers } from "@/modules/seasonal-cards/hooks";
import type { SeasonalCardCountTarget } from "@/modules/seasonal-cards/routes";
import {
  findTaskStore,
  findTaskSupplier,
  formatSeasonalCardTaskDay,
  formatSeasonalCardTaskTime,
  getTaskStoreProgress,
  listOtherPendingStores,
} from "@/modules/seasonal-cards/task-logic";
import type {
  SeasonalCardTask,
  SeasonalCardTaskStore,
  SeasonalCardTaskSupplier,
} from "@/modules/seasonal-cards/types";
import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { sortSuppliersByName } from "@/shared/utils/name-sort";
import { TaskMessage } from "./TaskMessage";

/** 待办：当前分店的填报任务。节日和供应商由后台定好，店长只管点进去填数量。 */
export function SeasonalCardTaskListView({
  storeCode,
  tasks,
  isLoading,
  isRefreshing,
  error,
  onRefresh,
  onCount,
  onSelectStore,
}: {
  storeCode: string;
  tasks: readonly SeasonalCardTask[] | undefined;
  isLoading: boolean;
  isRefreshing: boolean;
  error: unknown;
  onRefresh: () => void;
  onCount: (target: SeasonalCardCountTarget) => void;
  onSelectStore: (storeCode: string) => void;
}) {
  const { t, language } = useAppTranslation(["seasonalCards", "common"]);
  const [pickerTask, setPickerTask] = useState<SeasonalCardTask | null>(null);
  const storeTasks = useMemo(
    () =>
      (tasks ?? []).flatMap((task) => {
        const store = findTaskStore(task, storeCode);
        return store ? [{ task, store }] : [];
      }),
    [storeCode, tasks]
  );
  // 「添加其他供应商」用的完整清单；没有任务就不取。
  const suppliersQuery = useSeasonalCardSuppliers(storeTasks.length > 0);
  const otherStores = useMemo(() => listOtherPendingStores(tasks ?? [], storeCode), [storeCode, tasks]);
  const pickerStore = findTaskStore(pickerTask, storeCode);
  const pickerOptions = useMemo(
    () =>
      sortSuppliersByName(suppliersQuery.data ?? [], language)
        .filter((supplier) => !findTaskSupplier(pickerStore, supplier.supplierCode))
        .map((supplier) => ({
          value: supplier.supplierCode,
          label: `${supplier.supplierName} · ${supplier.supplierCode}`,
        })),
    [language, pickerStore, suppliersQuery.data]
  );

  const refresh = () => {
    onRefresh();
    if (suppliersQuery.isError) void suppliersQuery.refetch();
  };

  if (!tasks) {
    return error && !isLoading ? (
      <EmptyState
        title={t("tasks.loadFailed")}
        description={resolveLocalizedErrorMessage(error, { language, t, fallbackKey: "tasks.loadFailed" })}
        actionLabel={t("banner.retry")}
        onAction={onRefresh}
      />
    ) : (
      <View style={styles.loading}>
        <ActivityIndicator />
      </View>
    );
  }

  return (
    <>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={refresh} />}
      >
        {storeTasks.map(({ task, store }) => (
          <TaskCard
            key={task.taskGuid}
            task={task}
            store={store}
            onCount={(supplierCode) =>
              onCount({ taskGuid: task.taskGuid, storeCode: store.storeCode, supplierCode })
            }
            addSupplierError={suppliersQuery.isError ? t("messages.supplierLoadFailed") : ""}
            onAddSupplier={() => {
              setPickerTask(task);
              if (suppliersQuery.isError) void suppliersQuery.refetch();
            }}
          />
        ))}
        {storeTasks.length ? null : (
          <EmptyState title={t("tasks.emptyTitle")} description={t("tasks.emptyBody")} />
        )}

        {otherStores.length ? (
          <View style={BUSINESS_UI.section}>
            <Text style={styles.otherTitle}>{t("tasks.otherStores")}</Text>
            {otherStores.map((store) => (
              <Pressable
                key={store.storeCode}
                accessibilityRole="button"
                accessibilityLabel={store.storeName}
                onPress={() => onSelectStore(store.storeCode)}
                style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
              >
                <Text style={[styles.rowTitle, styles.rowBody]}>{store.storeName}</Text>
                <Icon source="chevron-right" size={22} color={HB_COLORS.textSecondary} />
              </Pressable>
            ))}
          </View>
        ) : null}
      </ScrollView>

      <OptionPickerSheet
        visible={Boolean(pickerTask && suppliersQuery.data)}
        title={t("form.supplierPickerTitle")}
        cancelLabel={t("common:actions.cancel")}
        options={pickerOptions}
        selectedValue={null}
        searchable
        searchPlaceholder={t("form.supplierSearchPlaceholder")}
        onDismiss={() => setPickerTask(null)}
        onSelect={(supplierCode) => {
          setPickerTask(null);
          if (pickerTask) {
            onCount({ taskGuid: pickerTask.taskGuid, storeCode, supplierCode });
          }
        }}
      />
    </>
  );
}

function TaskCard({
  task,
  store,
  addSupplierError,
  onCount,
  onAddSupplier,
}: {
  task: SeasonalCardTask;
  store: SeasonalCardTaskStore;
  addSupplierError: string;
  onCount: (supplierCode: string) => void;
  onAddSupplier: () => void;
}) {
  const { t, language } = useAppTranslation("seasonalCards");
  const progress = getTaskStoreProgress(store);
  const season = t("tasks.season", { holiday: t(`cardTypes.${task.cardType}`), year: task.seasonYear });
  const daysText =
    store.daysLeft < 0
      ? t("tasks.overdue", { count: -store.daysLeft })
      : store.daysLeft === 0
        ? t("tasks.dueToday")
        : t("tasks.daysLeft", { count: store.daysLeft });

  return (
    <View style={BUSINESS_UI.section}>
      {store.isCompleted ? (
        <View style={styles.doneHeader}>
          <Icon source="check-circle" size={44} color={HB_COLORS.success} />
          <Text style={[styles.cardTitle, styles.centered]}>{t("tasks.doneTitle", { season })}</Text>
          <Text style={[styles.cardMeta, styles.centered]}>
            {t("tasks.doneBody", { date: formatSeasonalCardTaskDay(task.closesOn, language) })}
          </Text>
        </View>
      ) : (
        <View style={styles.header}>
          <Text style={styles.cardTitle}>{season}</Text>
          <Text style={[styles.cardMeta, store.daysLeft < 0 ? styles.overdue : null]}>
            {t("tasks.due", { date: formatSeasonalCardTaskDay(task.dueDate, language) })}
            {" · "}
            {daysText}
          </Text>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${(progress.done / Math.max(progress.total, 1)) * 100}%` }]} />
          </View>
          <Text style={styles.cardMeta}>{t("tasks.progress", progress)}</Text>
          {task.message ? <TaskMessage text={task.message} /> : null}
        </View>
      )}

      {store.suppliers.map((supplier) => (
        <SupplierRow
          key={supplier.localSupplierCode}
          supplier={supplier}
          onPress={() => onCount(supplier.localSupplierCode)}
        />
      ))}

      <Pressable
        accessibilityRole="button"
        onPress={onAddSupplier}
        style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
      >
        <Icon source="plus" size={24} color={HB_COLORS.action} />
        <View style={styles.rowBody}>
          <Text style={[styles.rowTitle, styles.addTitle]}>{t("tasks.addSupplier")}</Text>
          <Text style={[styles.rowMeta, addSupplierError ? styles.overdue : null]}>
            {addSupplierError || t("tasks.addSupplierHint")}
          </Text>
        </View>
      </Pressable>
    </View>
  );
}

function SupplierRow({
  supplier,
  onPress,
}: {
  supplier: SeasonalCardTaskSupplier;
  onPress: () => void;
}) {
  const { t, language } = useAppTranslation("seasonalCards");
  if (!supplier.isDone) {
    return (
      <View style={styles.row}>
        <View style={styles.rowBody}>
          <Text style={styles.rowTitle}>{supplier.supplierName}</Text>
          <Text style={[styles.rowMeta, styles.notCounted]}>{t("tasks.notCounted")}</Text>
        </View>
        <Button
          mode="contained"
          accessibilityLabel={t("tasks.countA11y", { supplier: supplier.supplierName })}
          onPress={onPress}
          style={styles.countButton}
          contentStyle={styles.countButtonContent}
        >
          {t("tasks.count")}
        </Button>
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
    >
      <Icon source="check-circle" size={24} color={HB_COLORS.success} />
      <View style={styles.rowBody}>
        <Text style={styles.rowTitle}>{supplier.supplierName}</Text>
        <Text style={styles.rowMeta}>
          {[
            t("tasks.cards", { count: supplier.totalQuantity ?? 0 }),
            formatSeasonalCardTaskTime(supplier.submittedAt, language),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>
      <Icon source="chevron-right" size={22} color={HB_COLORS.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { ...BUSINESS_UI.content, flexGrow: 1 },
  loading: { flex: 1, alignItems: "center", justifyContent: "center" },
  header: { padding: HB_SPACING.md, gap: 10 },
  doneHeader: {
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.lg,
    paddingVertical: HB_SPACING.lg,
  },
  centered: { textAlign: "center" },
  cardTitle: { fontSize: 18, lineHeight: 26, fontWeight: "700", color: HB_COLORS.textPrimary },
  cardMeta: { fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  overdue: { color: HB_COLORS.danger, fontWeight: "600" },
  track: { height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: HB_COLORS.outlineMuted },
  fill: { height: 6, borderRadius: 3, backgroundColor: HB_COLORS.success },
  otherTitle: {
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: HB_SPACING.sm,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    color: HB_COLORS.textSecondary,
  },
  row: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.sm,
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: HB_COLORS.outlineMuted,
  },
  rowPressed: { backgroundColor: HB_COLORS.surfaceMuted },
  rowBody: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { fontSize: 15, lineHeight: 22, fontWeight: "600", color: HB_COLORS.textPrimary },
  rowMeta: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  notCounted: { color: HB_COLORS.warning, fontWeight: "600" },
  addTitle: { color: HB_COLORS.action },
  countButton: { borderRadius: 10, backgroundColor: HB_COLORS.action },
  countButtonContent: { minHeight: 44 },
});
