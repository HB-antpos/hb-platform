// 库存各页共用的小组件：页面框架、来源标、库存数字、提示条。
// 卡片、扫码框、分段、胶囊沿用打包页的（packing/components/pack-ui.tsx），这里只放库存自己的。
import { useCallback, type ComponentProps, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { Chip, PACK_COLORS, packStyles, type Option } from "@/modules/packing/components/pack-ui";
import { PickHeader } from "@/modules/warehouse-picking/components/PickHeader";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { isNetworkUnavailableError } from "@/shared/network/network-error";
import { inventoryErrorMessage } from "./errors";
import { sourceLabel, type Tr } from "./labels";
import { APPROX, formatQuantity } from "./logic";
import { firstParam } from "./routes";
import type { InventoryStore, StockFigures } from "./types";
import { useHasInventoryMenu, useInventoryStores, type PagedQuery } from "./use-store-inventory";

export type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];

/** 设计图里打包页配色没有的几个：实盘、入库累计、没数据。 */
export const STOCK_COLORS = {
  counted: "#17B26A",
  accumulated: "#2E90FA",
  predicted: "#F79009",
  predictedFill: "#FEC84B",
  none: "#D0D5DD",
  badge: "#D92D20",
} as const;

export function useInventoryText() {
  const { t, language } = useAppTranslation(["storeInventory", "common"]);
  const tr = t as unknown as Tr;
  const errorText = useCallback((error: unknown) => inventoryErrorMessage(error, tr, language), [language, tr]);
  return { t: tr, errorText };
}

// ---- 页面框架 ----

/** fullScreen：这一页不显示全局底栏（自己有底部操作栏），底下的安全区由页面自己留。 */
export function InventoryFrame({ title, subtitle, right, showBleScanner, fullScreen = false, children }: {
  title: string;
  subtitle?: string | null;
  right?: ReactNode;
  showBleScanner?: boolean;
  fullScreen?: boolean;
  children: ReactNode;
}) {
  const { t } = useInventoryText();
  const router = useRouter();
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/(shell)/workbench"));
  return (
    <SafeAreaView edges={fullScreen ? ["top", "bottom", "left", "right"] : ["top", "left", "right"]} style={packStyles.screen}>
      <PickHeader
        title={title}
        subtitle={subtitle}
        onBack={goBack}
        backLabel={t("common:actions.back")}
        right={right}
        showBleScanner={showBleScanner}
      />
      {children}
    </SafeAreaView>
  );
}

export function LoadFailed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t, errorText } = useInventoryText();
  return <EmptyState title={errorText(error)} actionLabel={t("common:actions.retry")} onAction={onRetry} />;
}

/** 列表最底下：正在取下一页的转圈，没取成的给重试，都取完了才放 children。 */
export function ListTail({ query, children }: { query: PagedQuery; children?: ReactNode }) {
  const { t } = useInventoryText();
  if (query.isFetchNextPageError) {
    return <Button onPress={() => void query.fetchNextPage()}>{t("common:actions.retry")}</Button>;
  }
  if (query.hasNextPage) return query.isFetchingNextPage ? <ActivityIndicator style={styles.tail} /> : null;
  return <>{children}</>;
}

/**
 * 首页以外各页的入口：按路由里的分店去找，没启用或者看不到这家店就说清楚，不悄悄换成别家。
 * 找到之后才画里面的页面，页面里的 store 一定有。
 */
export function InventoryStoreGate({ title, fullScreen, offlineStore, children }: {
  title: string;
  fullScreen?: boolean;
  /** 断网也要能接着干活的页面才传（盘点）：连不上、手机上又没有分店缓存时，先拿它顶着。 */
  offlineStore?: (storeCode: string) => InventoryStore;
  children: (store: InventoryStore) => ReactNode;
}) {
  const { t } = useInventoryText();
  const params = useLocalSearchParams<{ storeCode?: string }>();
  // 店员下班、闭店后菜单先没了：里面的页面马上收起来，不再去问。核对到一半的离开守卫跟着页面一起解除，
  // 不然外壳要退回工作台会被它拦住，人停在一个什么都提交不了的页面上。
  const hasMenu = useHasInventoryMenu();
  const storesQuery = useInventoryStores(hasMenu);
  const storeCode = firstParam(params.storeCode);
  const isOffline = !storesQuery.data && isNetworkUnavailableError(storesQuery.error);
  const store = !hasMenu
    ? undefined
    : isOffline && storeCode
      ? offlineStore?.(storeCode)
      : storesQuery.data?.stores.find((item) => item.isEnabled && item.storeCode === storeCode);
  if (store) return <>{children(store)}</>;
  return (
    <InventoryFrame title={title} fullScreen={fullScreen}>
      {!hasMenu ? (
        <EmptyState title={t("errors.notAllowed")} />
      ) : storesQuery.data ? (
        <EmptyState title={t("storeNotEnabled")} />
      ) : storesQuery.isError ? (
        <LoadFailed error={storesQuery.error} onRetry={() => void storesQuery.refetch()} />
      ) : (
        <ActivityIndicator style={packStyles.loading} />
      )}
    </InventoryFrame>
  );
}

// ---- 标签和数字 ----

type MarkTone = "counted" | "accumulated" | "predicted" | "none" | "danger";

const MARK_TONES: Record<MarkTone, { text: string; background: string; border: string }> = {
  counted: { text: PACK_COLORS.success, background: PACK_COLORS.successBg, border: PACK_COLORS.successBorder },
  accumulated: { text: "#175CD3", background: "#EFF8FF", border: "#B2DDFF" },
  predicted: { text: PACK_COLORS.warning, background: PACK_COLORS.warningBg, border: STOCK_COLORS.predicted },
  none: { text: PACK_COLORS.textSecondary, background: PACK_COLORS.neutralChipBg, border: PACK_COLORS.outlineMuted },
  danger: { text: PACK_COLORS.danger, background: PACK_COLORS.dangerBg, border: PACK_COLORS.dangerBorder },
};

/** 带边框的小标。预测用虚线边，和实数一眼分得开。 */
export function Mark({ tone, label }: { tone: MarkTone; label: string }) {
  const colors = MARK_TONES[tone];
  return (
    <View
      style={[
        styles.mark,
        { backgroundColor: colors.background, borderColor: colors.border },
        tone === "predicted" ? styles.markDashed : null,
      ]}
    >
      <Text numberOfLines={1} style={[styles.markText, { color: colors.text }]}>{label}</Text>
    </View>
  );
}

/** 这个库存数是哪来的；卖超了的先写卖超。 */
export function SourceMark({ figures, today }: { figures: StockFigures; today: string }) {
  const { t } = useInventoryText();
  return figures.isOversold
    ? <Mark tone="danger" label={t("source.oversold")} />
    : <Mark tone={figures.source} label={sourceLabel(figures, today, t)} />;
}

const NUMBER_SIZES = {
  hero: { fontSize: 40, lineHeight: 46 },
  row: { fontSize: 22, lineHeight: 26 },
  small: { fontSize: 16, lineHeight: 22 },
} as const;

/** 库存数字。预测的前面带琥珀色「≈」，没货和卖超是红的。 */
export function StockNumber({ figures, size }: {
  figures: Pick<StockFigures, "source" | "quantity">;
  size: keyof typeof NUMBER_SIZES;
}) {
  const text = NUMBER_SIZES[size];
  const isOut = typeof figures.quantity === "number" && figures.quantity <= 0;
  return (
    <Text numberOfLines={1} style={[styles.number, text, isOut ? styles.numberOut : null]}>
      {figures.source === "predicted"
        ? <Text style={[styles.approx, text, { fontSize: Math.round(text.fontSize * 0.82) }]}>{APPROX}</Text>
        : null}
      {formatQuantity(figures.quantity)}
    </Text>
  );
}

/** 红底白字的张数；没有就不画。 */
export function CountBadge({ count, style }: { count: number; style?: ComponentProps<typeof View>["style"] }) {
  if (count <= 0) return null;
  return (
    <View style={[styles.badge, style]}>
      <Text style={styles.badgeText}>{count > 99 ? "99+" : count}</Text>
    </View>
  );
}

/** 一排可换行的单选胶囊。打包页的胶囊只有 36 高，外面再包一层，点到上下边也算，站着单手不容易点空。 */
export function ChoiceChips<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly Option<T>[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.chips}>
      {options.map((option) => {
        const choose = () => onChange(option.key);
        return (
          <Pressable key={option.key} accessible={false} onPress={choose} style={styles.chip}>
            <Chip label={option.label} selected={value === option.key} onPress={choose} />
          </Pressable>
        );
      })}
    </View>
  );
}

/** 灰底的说明，或者橙底的提醒。 */
export function NoteCard({ tone = "info", children }: { tone?: "info" | "warning"; children: string }) {
  const isWarning = tone === "warning";
  return (
    <View style={[styles.note, isWarning ? styles.noteWarning : null]}>
      <MaterialCommunityIcons
        name={isWarning ? "alert-outline" : "information-outline"}
        size={18}
        color={isWarning ? PACK_COLORS.warning : PACK_COLORS.textSecondary}
      />
      <Text style={[styles.noteText, isWarning ? styles.noteTextWarning : null]}>{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tail: { marginVertical: 16 },
  mark: {
    minHeight: 20,
    maxWidth: "100%",
    justifyContent: "center",
    paddingHorizontal: 7,
    borderRadius: 10,
    borderWidth: 1,
  },
  markDashed: { borderStyle: "dashed" },
  markText: { fontSize: 11.5, lineHeight: 15, fontWeight: "600", fontVariant: ["tabular-nums"] },
  number: { fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  numberOut: { color: PACK_COLORS.danger },
  approx: { fontWeight: "600", color: STOCK_COLORS.predicted },
  badge: {
    minWidth: 20,
    height: 20,
    paddingHorizontal: 6,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: STOCK_COLORS.badge,
  },
  badgeText: { fontSize: 11.5, lineHeight: 15, fontWeight: "700", color: PACK_COLORS.white, fontVariant: ["tabular-nums"] },
  chips: { flexDirection: "row", flexWrap: "wrap", columnGap: 8 },
  chip: { minWidth: 44, minHeight: 44, justifyContent: "center" },
  note: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: PACK_COLORS.outlineMuted,
    backgroundColor: PACK_COLORS.neutralChipBg,
  },
  noteWarning: { borderColor: PACK_COLORS.warningBorder, backgroundColor: PACK_COLORS.warningBg },
  noteText: { flex: 1, fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary },
  noteTextWarning: { color: PACK_COLORS.warning },
});
