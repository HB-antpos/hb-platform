import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button, Dialog, Portal, Text } from "react-native-paper";
import {
  formatSeasonalCardTaskDay,
  getTaskStoreProgress,
  type SeasonalCardAlertModel,
} from "@/modules/seasonal-cards/task-logic";
import type { SeasonalCardTaskStore, SeasonalCardTaskSupplier } from "@/modules/seasonal-cards/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { TaskMessage } from "./TaskMessage";

/** 与价格提醒弹窗同一尺寸：列表最多露出 4 行，更多的在列表里滚动。 */
const ROW_HEIGHT = 56;
const MAX_VISIBLE_ROWS = 4;

function RowStatus({ done, text }: { done: boolean; text: string }) {
  return (
    <View style={styles.statusLine}>
      {done ? <MaterialCommunityIcons name="check-circle-outline" size={14} color={HB_COLORS.success} /> : null}
      <Text variant="bodySmall" style={done ? styles.statusDone : styles.statusPending}>
        {text}
      </Text>
    </View>
  );
}

function SupplierRow({ supplier }: { supplier: SeasonalCardTaskSupplier }) {
  const { t } = useAppTranslation("seasonalCards");
  return (
    <View style={styles.row}>
      <View style={styles.rowBody}>
        <Text variant="titleSmall" style={styles.rowName} numberOfLines={1}>
          {supplier.supplierName}
        </Text>
        <RowStatus
          done={supplier.isDone}
          text={
            supplier.isDone
              ? t("tasks.alert.supplierDone", { count: supplier.totalQuantity ?? 0 })
              : t("tasks.notCounted")
          }
        />
      </View>
    </View>
  );
}

function StoreRow({
  store,
  onPress,
}: {
  store: SeasonalCardTaskStore;
  onPress: (storeCode: string) => void;
}) {
  const { t } = useAppTranslation("seasonalCards");
  const progress = getTaskStoreProgress(store);
  const body = (
    <View style={styles.rowBody}>
      <Text
        variant="titleSmall"
        style={[styles.rowName, store.isCompleted ? styles.rowNameDone : null]}
        numberOfLines={1}
      >
        {store.storeName}
      </Text>
      <RowStatus
        done={store.isCompleted}
        text={
          store.isCompleted
            ? t("tasks.alert.allDone")
            : progress.done
              ? t("tasks.progress", progress)
              : t("tasks.alert.notStarted")
        }
      />
    </View>
  );

  // 已填完的分店不可点，也不让它抢走点击。
  if (store.isCompleted) {
    return <View style={styles.row}>{body}</View>;
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={store.storeName}
      onPress={() => onPress(store.storeCode)}
      style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
    >
      {body}
      <MaterialCommunityIcons name="chevron-right" size={22} color={HB_COLORS.textSecondary} />
    </Pressable>
  );
}

/** 贺卡任务提醒：只管一家店列供应商，管几家店列分店；样式沿用价格提醒弹窗。 */
export function SeasonalCardTaskAlertDialog({
  visible,
  model,
  onLater,
  onSelectStore,
}: {
  visible: boolean;
  model: SeasonalCardAlertModel;
  onLater: () => void;
  onSelectStore: (storeCode: string) => void;
}) {
  const { t, language } = useAppTranslation("seasonalCards");
  const { task, stores, primaryStore, daysLeft } = model;
  const isMulti = model.variant === "multi";
  const isOverdue = daysLeft < 0;
  const holiday = t(`cardTypes.${task.cardType}`);
  const due = t("tasks.due", { date: formatSeasonalCardTaskDay(task.dueDate, language) });

  const title = isMulti
    ? t("tasks.alert.titleMulti", { count: model.pendingStoreCount })
    : t(isOverdue ? "tasks.alert.titleSingleOverdue" : "tasks.alert.titleSingle", { holiday });
  const subtitle = [
    isMulti ? t("tasks.season", { holiday, year: task.seasonYear }) : primaryStore.storeName,
    due,
  ].join(" · ");
  const primaryLabel = isMulti
    ? t("tasks.alert.startWith", { store: primaryStore.storeName })
    : t(getTaskStoreProgress(primaryStore).done ? "tasks.alert.continue" : "tasks.alert.start");
  const footer = t(
    isOverdue
      ? "tasks.alert.footerOverdue"
      : daysLeft === 0
        ? "tasks.alert.footerDueToday"
        : "tasks.alert.footer"
  );

  return (
    <Portal>
      <Dialog
        visible={visible}
        onDismiss={onLater}
        style={styles.dialog}
        theme={{ colors: { elevation: { level3: HB_COLORS.white } } }}
      >
        <Dialog.Content style={styles.content} accessibilityLabel={t("tasks.alert.accessibility")}>
          <View style={styles.top}>
            {/* 多分店的列表已经很高，去掉图标把高度让给列表。 */}
            {isMulti ? null : (
              <View style={styles.iconWrap}>
                <MaterialCommunityIcons name="cards-outline" size={24} color={HB_COLORS.action} />
              </View>
            )}
            <Text style={styles.title}>{title}</Text>
            <Text variant="bodyMedium" style={styles.subtitle}>
              {subtitle}
            </Text>
          </View>

          {isOverdue ? (
            <View style={styles.overdue}>
              <MaterialCommunityIcons name="clock-alert-outline" size={18} color={HB_COLORS.danger} />
              <Text variant="bodySmall" style={styles.overdueText}>
                {t("tasks.alert.overdue", {
                  count: -daysLeft,
                  date: formatSeasonalCardTaskDay(task.closesOn, language),
                })}
              </Text>
            </View>
          ) : null}

          <View style={styles.list}>
            <ScrollView style={{ maxHeight: ROW_HEIGHT * MAX_VISIBLE_ROWS }} nestedScrollEnabled>
              {isMulti
                ? stores.map((store, index) => (
                    <View key={store.storeCode} style={index > 0 ? styles.divider : null}>
                      <StoreRow store={store} onPress={onSelectStore} />
                    </View>
                  ))
                : primaryStore.suppliers.map((supplier, index) => (
                    <View key={supplier.localSupplierCode} style={index > 0 ? styles.divider : null}>
                      <SupplierRow supplier={supplier} />
                    </View>
                  ))}
            </ScrollView>
          </View>

          {/* 多分店的弹窗已经很高，留言到任务页再看。 */}
          {task.message && !isMulti ? <TaskMessage text={task.message} maxLines={3} /> : null}

          <View style={styles.actions}>
            <Button
              mode="contained"
              onPress={() => onSelectStore(primaryStore.storeCode)}
              contentStyle={styles.primaryContent}
              style={styles.primary}
            >
              {primaryLabel}
            </Button>
            <Button mode="text" onPress={onLater}>
              {t("tasks.alert.later")}
            </Button>
          </View>
          <Text variant="labelSmall" style={styles.footer}>
            {footer}
          </Text>
        </Dialog.Content>
      </Dialog>
    </Portal>
  );
}

const styles = StyleSheet.create({
  dialog: { borderRadius: 28, backgroundColor: HB_COLORS.white },
  content: { gap: HB_SPACING.sm, paddingHorizontal: HB_SPACING.md },
  top: { alignItems: "center", gap: HB_SPACING.xs },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#E8F1FF",
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontSize: 20, lineHeight: 28, fontWeight: "700", color: HB_COLORS.textPrimary, textAlign: "center" },
  subtitle: { color: HB_COLORS.textSecondary, textAlign: "center" },
  overdue: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    borderRadius: HB_RADIUS.control,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: "#FEE4E2",
  },
  overdueText: { flex: 1, color: HB_COLORS.danger },
  list: {
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
    overflow: "hidden",
  },
  divider: { borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  row: {
    minHeight: ROW_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingLeft: HB_SPACING.sm,
    paddingRight: HB_SPACING.xs,
  },
  rowPressed: { backgroundColor: HB_COLORS.surfaceMuted },
  rowBody: { flex: 1, minWidth: 0, gap: 2 },
  rowName: { fontWeight: "700", color: HB_COLORS.textPrimary },
  rowNameDone: { color: HB_COLORS.textSecondary },
  statusLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  statusDone: { color: HB_COLORS.success, fontWeight: "600" },
  statusPending: { color: HB_COLORS.warning, fontWeight: "600" },
  actions: { gap: 4 },
  primary: { borderRadius: 22, backgroundColor: HB_COLORS.action },
  primaryContent: { minHeight: 44 },
  footer: { textAlign: "center", color: HB_COLORS.textSecondary },
});
