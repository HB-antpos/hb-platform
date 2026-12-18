import { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Pressable,
  StyleSheet,
  View,
  type AccessibilityActionEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  // 1.0.15 原生包是 RN 0.81：ScrollView 还是类，没有 ScrollViewInstance 这个类型，直接用类当 ref 类型。
  type ScrollView,
} from "react-native";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";
import {
  changeWheelDatePart,
  clampWheelDate,
  getWheelDayOptions,
  getWheelMonthOptions,
  getWheelYearOptions,
  parseWheelDate,
  type WheelDateBounds,
} from "./wheel-date";

/** 每行高度与可见行数：中间一行是选中行，上下各露两行。 */
export const WHEEL_ITEM_HEIGHT = 44;
const SIDE_ROWS = 2;
const VISIBLE_ROWS = SIDE_ROWS * 2 + 1;
// 松手后若没有惯性滚动，等这么久再按当前位置对齐（有惯性时由 onMomentumScrollEnd 处理）。
const SETTLE_DELAY_MS = 120;

interface WheelColumnItem {
  value: number;
  label: string;
  disabled?: boolean;
}

interface WheelColumnProps {
  items: WheelColumnItem[];
  selectedValue: number;
  onChange: (value: number) => void;
  accessibilityLabel: string;
  flex?: number;
}

/**
 * 单列滚轮：纯 JS（ScrollView 按行吸附），不依赖原生选择器，可以走热更新。
 * 停下后对齐到中间一行；停在不可选的行（如今天以后）会弹回当前选中行。
 */
function WheelColumn({ items, selectedValue, onChange, accessibilityLabel, flex = 1 }: WheelColumnProps) {
  const scrollRef = useRef<ScrollView>(null);
  const foundIndex = items.findIndex((item) => item.value === selectedValue);
  const selectedIndex = foundIndex >= 0 ? foundIndex : 0;
  const scrollY = useRef(new Animated.Value(selectedIndex * WHEEL_ITEM_HEIGHT)).current;
  // 初始位置只在挂载时给一次：之后若随选中项变化，iOS 会在 scrollTo 动画进行中又被直接改位置，
  // 动画按增量继续走，结果多滚一行（点 +1 行会停在 +2 行）。之后的位置一律由 scrollTo 负责。
  const [initialOffset] = useState(() => ({ x: 0, y: selectedIndex * WHEEL_ITEM_HEIGHT }));
  // 滚轮当前停在的行：外部值变化（被收回范围、月份列表变了）时据此判断要不要转过去。
  const restingIndexRef = useRef(selectedIndex);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scrollToIndex = (index: number, animated: boolean) => {
    scrollRef.current?.scrollTo({ y: index * WHEEL_ITEM_HEIGHT, animated });
  };

  useEffect(() => {
    if (restingIndexRef.current !== selectedIndex) {
      restingIndexRef.current = selectedIndex;
      scrollToIndex(selectedIndex, true);
    }
  }, [selectedIndex]);

  useEffect(() => () => {
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
  }, []);

  const clearSettleTimer = () => {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };

  const select = (index: number) => {
    const item = items[index];
    if (!item) return;
    if (item.disabled) {
      // 不可选：转回当前选中行，值不变。
      restingIndexRef.current = selectedIndex;
      scrollToIndex(selectedIndex, true);
      return;
    }
    restingIndexRef.current = index;
    if (item.value !== selectedValue) onChange(item.value);
  };

  const settle = (offsetY: number) => {
    clearSettleTimer();
    const index = Math.min(items.length - 1, Math.max(0, Math.round(offsetY / WHEEL_ITEM_HEIGHT)));
    if (Math.abs(offsetY - index * WHEEL_ITEM_HEIGHT) > 1) scrollToIndex(index, true);
    select(index);
  };

  const handleScrollEndDrag = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetY = event.nativeEvent.contentOffset.y;
    clearSettleTimer();
    settleTimerRef.current = setTimeout(() => settle(offsetY), SETTLE_DELAY_MS);
  };

  const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
    // 读屏「调整」手势：上一项 / 下一项，跳过不可选的行。
    const step = event.nativeEvent.actionName === "increment" ? 1 : -1;
    for (let index = selectedIndex + step; index >= 0 && index < items.length; index += step) {
      if (!items[index].disabled) {
        select(index);
        return;
      }
    }
  };

  return (
    <View
      style={[styles.column, { flex }]}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ text: items[selectedIndex]?.label ?? "" }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={handleAccessibilityAction}
    >
      <Animated.ScrollView
        ref={scrollRef}
        contentOffset={initialOffset}
        onLayout={() => scrollToIndex(restingIndexRef.current, false)}
        showsVerticalScrollIndicator={false}
        snapToInterval={WHEEL_ITEM_HEIGHT}
        decelerationRate="fast"
        nestedScrollEnabled
        scrollEventThrottle={16}
        contentContainerStyle={styles.columnContent}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true })}
        onScrollBeginDrag={clearSettleTimer}
        onScrollEndDrag={handleScrollEndDrag}
        onMomentumScrollBegin={clearSettleTimer}
        onMomentumScrollEnd={(event) => settle(event.nativeEvent.contentOffset.y)}
      >
        {items.map((item, index) => {
          // 离中间越远越淡、越小，近似原生滚轮的透视效果。
          const inputRange = [-2, -1, 0, 1, 2].map((offset) => (index + offset) * WHEEL_ITEM_HEIGHT);
          const opacity = scrollY.interpolate({ inputRange, outputRange: [0.35, 0.65, 1, 0.65, 0.35], extrapolate: "clamp" });
          const scale = scrollY.interpolate({ inputRange, outputRange: [0.76, 0.86, 1, 0.86, 0.76], extrapolate: "clamp" });
          return (
            <Pressable
              key={item.value}
              style={styles.item}
              disabled={item.disabled}
              importantForAccessibility="no"
              onPress={() => {
                scrollToIndex(index, true);
                select(index);
              }}
            >
              <Animated.Text
                numberOfLines={1}
                style={[styles.itemText, item.disabled ? styles.itemTextDisabled : null, { opacity, transform: [{ scale }] }]}
              >
                {item.label}
              </Animated.Text>
            </Pressable>
          );
        })}
      </Animated.ScrollView>
    </View>
  );
}

interface DateWheelProps {
  /** 当前日期（YYYY-MM-DD）；超出范围时按范围收回显示。 */
  value: string;
  minDate: string;
  maxDate: string;
  onChange: (date: string) => void;
}

/** 年 / 月 / 日三列滚轮，各自上下滚；任意一列变化后整体收进 [minDate, maxDate]。 */
export function DateWheel({ value, minDate, maxDate, onChange }: DateWheelProps) {
  const { t } = useAppTranslation("common");
  const bounds = useMemo<WheelDateBounds>(() => ({ minDate, maxDate }), [minDate, maxDate]);
  const current = clampWheelDate(value, bounds);
  const parts = parseWheelDate(current) ?? parseWheelDate(maxDate) ?? { year: 1970, month: 1, day: 1 };

  const years = getWheelYearOptions(bounds).map((year) => ({ value: year, label: t("dateWheel.year", { year }) }));
  const months = getWheelMonthOptions(parts.year, bounds).map((month) => ({
    value: month,
    label: t(`dateWheel.months.${month}`),
  }));
  const days = getWheelDayOptions(parts.year, parts.month, bounds).map(({ day, disabled }) => ({
    value: day,
    label: t("dateWheel.day", { day }),
    disabled,
  }));

  return (
    <View style={styles.wheel}>
      {/* 中间选中行的底色条，不拦截触摸。 */}
      <View pointerEvents="none" style={styles.band} />
      <WheelColumn
        flex={1.25}
        items={years}
        selectedValue={parts.year}
        accessibilityLabel={t("dateWheel.columns.year")}
        onChange={(year) => onChange(changeWheelDatePart(current, "year", year, bounds))}
      />
      <WheelColumn
        items={months}
        selectedValue={parts.month}
        accessibilityLabel={t("dateWheel.columns.month")}
        onChange={(month) => onChange(changeWheelDatePart(current, "month", month, bounds))}
      />
      <WheelColumn
        items={days}
        selectedValue={parts.day}
        accessibilityLabel={t("dateWheel.columns.day")}
        onChange={(day) => onChange(changeWheelDatePart(current, "day", day, bounds))}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wheel: {
    height: WHEEL_ITEM_HEIGHT * VISIBLE_ROWS,
    flexDirection: "row",
    gap: 4,
  },
  band: {
    position: "absolute",
    left: 0,
    right: 0,
    top: WHEEL_ITEM_HEIGHT * SIDE_ROWS,
    height: WHEEL_ITEM_HEIGHT,
    borderRadius: 10,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  column: {
    height: WHEEL_ITEM_HEIGHT * VISIBLE_ROWS,
  },
  columnContent: {
    paddingVertical: WHEEL_ITEM_HEIGHT * SIDE_ROWS,
  },
  item: {
    height: WHEEL_ITEM_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
  itemText: {
    fontSize: 21,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  itemTextDisabled: {
    color: HB_COLORS.outline,
  },
});
