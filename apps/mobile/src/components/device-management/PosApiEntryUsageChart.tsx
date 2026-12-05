// 「线路用量」的请求趋势：各线路请求数的堆叠柱图。几何计算在 pos-api-entry-usage-logic.ts（与 Web 同一套算法），这里只负责画。
// Web 用鼠标悬停看提示；手机上改成点柱子选中，明细由调用方显示在图下方。
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View, type GestureResponderEvent, type LayoutChangeEvent } from "react-native";
import Svg, { G, Line, Rect, Text as SvgText } from "react-native-svg";
import { ROUTE_COLORS, type RouteColorKey } from "@/components/device-management/PosApiEntryParts";
import {
  buildStackedChart,
  formatBucketAxisLabel,
  formatCount,
  getUsageChartWidth,
  type PosApiEntryUsageBucket,
  type PosApiEntryUsageEntry,
  type PosApiEntryUsageGranularity,
} from "@/modules/device-management/pos-api-entry-usage-logic";

const HEIGHT = 220;
// 左侧留给纵轴刻度（千分位数字最长约 9 个字符）
const PAD = { left: 58, right: 12, top: 12, bottom: 26 } as const;
/** 横轴一个日期标签大约占多宽（按「YYYY-MM」估），用来决定隔几根柱子标一个。 */
const AXIS_LABEL_WIDTH = 46;
const AXIS_TEXT = "#667085";
const GRID = "#EEF2F7";
const BASELINE = "#D0D5DD";
const SELECTED_BAND = "#F2F4F7";

/** 用量里的线路 → 配色：识别不出的 unknown 用灰色。 */
export function getUsageEntryColor(entry: PosApiEntryUsageEntry): RouteColorKey {
  return entry === "unknown" ? "neutral" : entry;
}

export function PosApiEntryUsageChart({
  buckets,
  granularity,
  selectedBucketStart,
  onSelect,
  accessibilityLabel,
}: {
  buckets: readonly PosApiEntryUsageBucket[];
  /** 当前展示的数据的粒度（不是筛选里刚选的粒度），决定横轴标签格式。 */
  granularity: PosApiEntryUsageGranularity;
  selectedBucketStart: string | null;
  /** 点柱子选中；再点一次同一根取消。 */
  onSelect: (bucketStart: string | null) => void;
  accessibilityLabel: string;
}) {
  const [containerWidth, setContainerWidth] = useState(0);
  const onLayout = (event: LayoutChangeEvent) => setContainerWidth(Math.round(event.nativeEvent.layout.width));
  // 桶少时铺满容器；桶多时按每根柱子的最小宽度撑开画布，外层横向滚动
  const width = getUsageChartWidth(containerWidth, buckets.length, PAD.left + PAD.right);
  const chart = useMemo(
    () =>
      buildStackedChart(buckets, {
        width,
        height: HEIGHT,
        padLeft: PAD.left,
        padRight: PAD.right,
        padTop: PAD.top,
        padBottom: PAD.bottom,
        maxLabels: Math.max(1, Math.floor((width - PAD.left - PAD.right) / AXIS_LABEL_WIDTH)),
      }),
    [buckets, width],
  );
  const step = buckets.length > 0 ? chart.plot.width / buckets.length : chart.plot.width;
  const selectedIndex = selectedBucketStart ? chart.bars.findIndex((bar) => bar.bucketStart === selectedBucketStart) : -1;

  // 整个绘图区一块透明点击层：按横坐标换算点中的是第几根柱子（柱子很细时也点得中它所在的那一格）
  const handlePress = (event: GestureResponderEvent) => {
    if (chart.bars.length === 0) return;
    const index = Math.min(chart.bars.length - 1, Math.max(0, Math.floor(event.nativeEvent.locationX / step)));
    const bucketStart = chart.bars[index].bucketStart;
    onSelect(bucketStart === selectedBucketStart ? null : bucketStart);
  };

  return (
    <View style={styles.wrap} onLayout={onLayout} accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>
      {containerWidth > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={width > containerWidth} bounces={false} nestedScrollEnabled>
          <View style={{ width, height: HEIGHT }}>
            <Svg width={width} height={HEIGHT}>
              {selectedIndex >= 0 ? (
                <Rect x={chart.plot.left + selectedIndex * step} y={chart.plot.top} width={step} height={chart.plot.height} fill={SELECTED_BAND} />
              ) : null}
              {chart.ticks.map((tick) => (
                <G key={`tick-${tick.value}`}>
                  <Line
                    x1={chart.plot.left}
                    x2={chart.plot.left + chart.plot.width}
                    y1={tick.y}
                    y2={tick.y}
                    stroke={tick.value === 0 ? BASELINE : GRID}
                    strokeWidth={1}
                  />
                  <SvgText x={chart.plot.left - 6} y={tick.y + 3.5} fontSize={10.5} fill={AXIS_TEXT} textAnchor="end">
                    {formatCount(tick.value)}
                  </SvgText>
                </G>
              ))}
              {chart.bars.map((bar) => (
                <G key={bar.bucketStart}>
                  {bar.segments.map((segment) => (
                    <Rect
                      key={segment.entry}
                      x={bar.x}
                      y={segment.y}
                      width={bar.width}
                      height={segment.height}
                      fill={ROUTE_COLORS[getUsageEntryColor(segment.entry)].solid}
                    />
                  ))}
                  {bar.showLabel ? (
                    <SvgText x={bar.x + bar.width / 2} y={chart.plot.top + chart.plot.height + 16} fontSize={10.5} fill={AXIS_TEXT} textAnchor="middle">
                      {formatBucketAxisLabel(bar.bucketStart, granularity)}
                    </SvgText>
                  ) : null}
                </G>
              ))}
            </Svg>
            <Pressable
              accessible={false}
              onPress={handlePress}
              style={[styles.hit, { left: chart.plot.left, top: chart.plot.top, width: chart.plot.width, height: chart.plot.height }]}
            />
          </View>
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: "100%", height: HEIGHT },
  hit: { position: "absolute" },
});
