/**
 * 设置 → 外设分区的两级切换控件：
 * - PeripheralTabs：扫码枪 / 打印机 / 客显 三个二级页签，样式与付款设置的刷卡终端页签一致；
 * - ConnectionTiles：每个页签里的「连接方式」磁贴（键盘模式 / 低功耗蓝牙 / 经典蓝牙串口 / USB），
 *   每块常驻显示状态与当前设备，点哪块下面就只显示哪一种连接方式的详情卡。
 *
 * 只负责展示与选择，不持有外设状态；状态由设置页算好传进来。
 */
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Text, View } from "react-native";

import type { PosIconName } from "@/ui/controls/pos-button";
import { PosPill, type PosPillTone } from "@/ui/controls/pos-pill";
import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  createPosStyles,
  posColors,
  posRadius,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

export type PeripheralTabId = "scanner" | "printer" | "display";

/** 页签上的状态圆点：good = 这一组有设备连着；attention = 已保存的设备断开了；null = 不显示。 */
export type PeripheralTabDot = "good" | "attention" | null;

export type PeripheralTabOption = Readonly<{
  id: PeripheralTabId;
  icon: PosIconName;
  label: string;
  dot: PeripheralTabDot;
}>;

export function PeripheralTabs({
  disabled,
  onChange,
  options,
  value,
}: Readonly<{
  /** 忙碌或确认弹窗打开时不允许切页签，与左侧分区目录的禁用条件一致。 */
  disabled: boolean;
  onChange(value: PeripheralTabId): void;
  options: readonly PeripheralTabOption[];
  value: PeripheralTabId;
}>) {
  usePosThemeVersion();
  return (
    <View
      accessibilityRole="tablist"
      style={styles.tabs}
      testID="settings-peripheral-tabs"
    >
      {options.map((option, index) => {
        const selected = option.id === value;
        const foreground = selected
          ? posColors.onInverse
          : disabled
            ? posColors.disabledInk
            : posColors.mutedInk;
        return (
          <PosPressable
            accessibilityLabel={option.label}
            accessibilityRole="tab"
            accessibilityState={{ disabled, selected }}
            disabled={disabled}
            key={option.id}
            onPress={() => {
              if (!selected) onChange(option.id);
            }}
            sound="navigate"
            style={({ pressed }) => [
              styles.tab,
              index > 0 && styles.tabDivider,
              selected && styles.tabSelected,
              pressed && !disabled && !selected && styles.tabPressed,
            ]}
            testID={`settings-peripheral-tab-${option.id}`}
          >
            {option.dot ? (
              <View
                style={[
                  styles.tabDot,
                  option.dot === "attention" && styles.tabDotAttention,
                ]}
                testID={`settings-peripheral-tab-${option.id}-dot-${option.dot}`}
              />
            ) : null}
            <MaterialCommunityIcons
              accessible={false}
              color={foreground}
              name={option.icon}
              size={20}
            />
            <Text
              adjustsFontSizeToFit
              minimumFontScale={0.8}
              numberOfLines={1}
              style={[styles.tabLabel, { color: foreground }]}
            >
              {option.label}
            </Text>
          </PosPressable>
        );
      })}
    </View>
  );
}

export type ConnectionTile<T extends string> = Readonly<{
  id: T;
  icon: PosIconName;
  /** 连接方式名称，例如 Bluetooth LE。 */
  name: string;
  /** 技术缩写角标，例如 BLE / SPP / USB。 */
  tag: string;
  pill: Readonly<{ label: string; tone: PosPillTone }>;
  /** 状态右边的一句补充（当前设备名等），可为空。 */
  detail?: string | null | undefined;
  /** 本机不支持的连接方式（iPad 上的 USB / 经典蓝牙）：灰掉、不可点，状态处写明原因。 */
  unavailable?: boolean | undefined;
}>;

export function ConnectionTiles<T extends string>({
  accessibilityLabel,
  disabled,
  onChange,
  testIDPrefix,
  tiles,
  value,
}: Readonly<{
  accessibilityLabel: string;
  disabled: boolean;
  onChange(value: T): void;
  /** 每块磁贴的 testID 为 `${testIDPrefix}-${id}`。 */
  testIDPrefix: string;
  tiles: readonly ConnectionTile<T>[];
  value: T;
}>) {
  usePosThemeVersion();
  return (
    <View
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="radiogroup"
      style={styles.tiles}
      testID={testIDPrefix}
    >
      {tiles.map((tile) => {
        const selected = tile.id === value && !tile.unavailable;
        const inactive = disabled || tile.unavailable === true;
        return (
          <PosPressable
            accessibilityLabel={`${tile.name} ${tile.tag}, ${tile.pill.label}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected, disabled: inactive }}
            disabled={inactive}
            key={tile.id}
            onPress={() => {
              if (!selected) onChange(tile.id);
            }}
            sound="navigate"
            style={({ pressed }) => [
              styles.tile,
              selected && styles.tileSelected,
              tile.unavailable && styles.tileUnavailable,
              pressed && !inactive && !selected && styles.tilePressed,
            ]}
            testID={`${testIDPrefix}-${tile.id}`}
          >
            <View
              style={[
                styles.tileIcon,
                selected && styles.tileIconSelected,
                tile.unavailable && styles.tileIconUnavailable,
              ]}
            >
              <MaterialCommunityIcons
                accessible={false}
                color={
                  tile.unavailable
                    ? posColors.disabledInk
                    : selected
                      ? posColors.accent
                      : posColors.ink
                }
                name={tile.icon}
                size={26}
              />
            </View>
            <View style={styles.tileCopy}>
              <View style={styles.tileTitleRow}>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.tileName,
                    tile.unavailable && styles.tileTextUnavailable,
                  ]}
                >
                  {tile.name}
                </Text>
                <Text style={styles.tileTag}>{tile.tag}</Text>
              </View>
              <View style={styles.tileStatusRow}>
                <PosPill
                  label={tile.pill.label}
                  style={styles.tilePill}
                  testID={`${testIDPrefix}-${tile.id}-status`}
                  tone={tile.unavailable ? "neutral" : tile.pill.tone}
                />
                {tile.detail && !tile.unavailable ? (
                  <Text
                    numberOfLines={1}
                    style={styles.tileDetail}
                    testID={`${testIDPrefix}-${tile.id}-detail`}
                  >
                    {tile.detail}
                  </Text>
                ) : null}
              </View>
            </View>
            {/* 选中磁贴底边的小尖角，指向下面的详情卡。 */}
            {selected ? <View pointerEvents="none" style={styles.tilePointer} /> : null}
          </PosPressable>
        );
      })}
    </View>
  );
}

/**
 * 未连接时的三步引导：按操作顺序横排，current 标出当前该做的那一步（例如「先在系统蓝牙里配对」）。
 * 样式与蓝牙扫码枪搜索弹窗里的三步一致。
 */
export function SetupSteps({
  current,
  steps,
  testID,
}: Readonly<{
  /** 高亮哪一步（从 0 起）；不传则都不高亮。 */
  current?: number | undefined;
  steps: readonly string[];
  testID?: string | undefined;
}>) {
  usePosThemeVersion();
  return (
    <View style={styles.steps} testID={testID}>
      {steps.map((step, index) => {
        const highlighted = index === current;
        return (
          <View
            key={step}
            style={[styles.step, highlighted && styles.stepCurrent]}
          >
            <Text
              style={[styles.stepIndex, highlighted && styles.stepIndexCurrent]}
            >
              {index + 1}
            </Text>
            <Text style={styles.stepText}>{step}</Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  // ---- 三步引导 ----
  steps: { flexDirection: "row", gap: 8 },
  step: {
    alignItems: "center",
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderWidth: 1,
    flex: 1,
    flexDirection: "row",
    gap: 8,
    minWidth: 0,
    padding: 10,
  },
  stepCurrent: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accent,
  },
  stepIndex: {
    backgroundColor: colors.inverseSurface,
    borderRadius: 12,
    color: colors.onInverse,
    fontSize: 12,
    fontWeight: "900",
    height: 24,
    lineHeight: 24,
    overflow: "hidden",
    textAlign: "center",
    width: 24,
  },
  stepIndexCurrent: {
    backgroundColor: colors.accent,
    color: colors.onAccent,
  },
  stepText: {
    color: colors.ink,
    flex: 1,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
  },

  // ---- 二级页签：与付款设置的 paymentTabs 同一套尺寸 ----
  tabs: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderWidth: 1.5,
    flexDirection: "row",
    minHeight: posTouch.medium,
    overflow: "hidden",
  },
  tab: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: posTouch.medium,
    paddingHorizontal: 16,
  },
  tabDivider: { borderLeftColor: colors.border, borderLeftWidth: 1 },
  tabSelected: { backgroundColor: colors.inverseSurface },
  tabPressed: { backgroundColor: colors.surfaceAlt },
  tabDot: {
    backgroundColor: colors.green,
    borderRadius: 5,
    height: 9,
    width: 9,
  },
  tabDotAttention: { backgroundColor: colors.red },
  tabLabel: { flexShrink: 1, fontSize: 15.5, fontWeight: "800" },

  // ---- 连接方式磁贴 ----
  tiles: { flexDirection: "row", gap: 10 },
  tile: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 2,
    flex: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 80,
    minWidth: 0,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  tileSelected: {
    backgroundColor: colors.selectedSurface,
    borderColor: colors.accent,
  },
  tilePressed: { backgroundColor: colors.surfaceAlt },
  tileUnavailable: {
    backgroundColor: colors.disabledSurface,
    borderColor: colors.disabledBorder,
  },
  tileIcon: {
    alignItems: "center",
    backgroundColor: colors.surfaceSunken,
    borderRadius: posRadius.medium,
    height: 48,
    justifyContent: "center",
    width: 48,
  },
  tileIconSelected: { backgroundColor: colors.accentSoft },
  tileIconUnavailable: { backgroundColor: colors.disabledBorder },
  tileCopy: { flex: 1, gap: 6, minWidth: 0 },
  tileTitleRow: { alignItems: "center", flexDirection: "row", gap: 8 },
  tileName: { color: colors.ink, flexShrink: 1, fontSize: 16, fontWeight: "900" },
  tileTextUnavailable: { color: colors.disabledInk },
  tileTag: {
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: 6,
    borderWidth: 1,
    color: colors.mutedInk,
    fontSize: 11.5,
    fontWeight: "900",
    letterSpacing: 0.6,
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  tileStatusRow: { alignItems: "center", flexDirection: "row", gap: 8 },
  tilePill: { flexShrink: 0 },
  tileDetail: {
    color: colors.mutedInk,
    flexShrink: 1,
    fontSize: 12.5,
    fontWeight: "600",
    minWidth: 0,
  },
  // 旋转 45° 的小方块只留右、下两条边，露在磁贴底边外形成尖角。
  tilePointer: {
    backgroundColor: colors.selectedSurface,
    borderBottomColor: colors.accent,
    borderBottomWidth: 2,
    borderRightColor: colors.accent,
    borderRightWidth: 2,
    bottom: -8,
    height: 12,
    left: "50%",
    marginLeft: -6,
    position: "absolute",
    transform: [{ rotate: "45deg" }],
    width: 12,
  },
}));
