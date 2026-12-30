import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { Modal, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { ThemeSwatch } from "./pos-theme-picker";

import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  createPosStyles,
  POS_THEME_IDS,
  POS_THEMES,
  posColors,
  posRadius,
  usePosTheme,
  type PosThemeId,
} from "@/ui/theme";
import { usePosThemeController } from "@/ui/theme-controller";

/** 面板宽度：一行 4 块色样，10 套主题排成浅色 2 行 + 深色 1 行。 */
export const POS_THEME_QUICK_PANEL_WIDTH = 600;
const PANEL_SCREEN_MARGIN = 12;
// 面板右缘比主题键右缘多伸出一点，这样小三角落在按钮正中、面板也不贴着按钮边。
const PANEL_OVERHANG = 16;
const PANEL_GAP_BELOW_TOP_BAR = 8;
const PANEL_PADDING_X = 20;
const PANEL_BORDER_WIDTH = 1;
const TILE_GAP = 10;
const TILES_PER_ROW = 4;
const CARET_SIZE = 16;

/** 主题键在窗口里的横向位置（measureInWindow 量出），用来把面板对齐到按钮下方。 */
export type PosThemeQuickPanelAnchor = Readonly<{ x: number; width: number }>;

export type PosThemeQuickPanelProps = Readonly<{
  /** 量不到按钮位置（单测、首帧）时为 null，面板贴屏幕右边距显示。 */
  anchor: PosThemeQuickPanelAnchor | null;
  /** zh 开头显示中文名称，其余显示英文。 */
  language: string;
  onClose(): void;
  /** 顶栏高度由顶栏传入，避免本文件反向引用 status-strip 造成循环依赖。 */
  topBarHeight: number;
  visible: boolean;
}>;

/**
 * 顶栏主题键弹出的主题面板：10 套色样分浅色 / 深色两组，点一下立即换色并记在本机。
 * 不加遮罩、选完不自动收起：背后的页面跟着变色，收银员看着效果再关；点 ✕ 或面板外收起。
 * 和设置页、「全部功能」里的主题选择走同一个 selectTheme，三处天然同步。
 */
export function PosThemeQuickPanel({
  anchor,
  language,
  onClose,
  topBarHeight,
  visible,
}: PosThemeQuickPanelProps) {
  const activeTheme = usePosTheme();
  const { selectTheme } = usePosThemeController();
  const { t } = useTranslation();
  const { width: windowWidth } = useWindowDimensions();
  const topInset = useContext(SafeAreaInsetsContext)?.top ?? 0;
  const zh = language.toLowerCase().startsWith("zh");
  const { caretRight, panelRight, panelWidth, tileWidth } =
    placeThemeQuickPanel(windowWidth, anchor);

  const lightThemes = POS_THEME_IDS.filter((id) => !POS_THEMES[id].dark);
  const darkThemes = POS_THEME_IDS.filter((id) => POS_THEMES[id].dark);

  const renderGroup = (
    themeIds: readonly PosThemeId[],
    icon: keyof typeof MaterialCommunityIcons.glyphMap,
    label: string,
    testID: string,
  ) => (
    <View style={styles.group}>
      <View style={styles.groupLabelRow}>
        <MaterialCommunityIcons
          accessible={false}
          color={posColors.mutedInk}
          name={icon}
          size={15}
        />
        <Text style={styles.groupLabel}>{label}</Text>
      </View>
      <View accessibilityRole="radiogroup" style={styles.grid} testID={testID}>
        {themeIds.map((themeId) => {
          const theme = POS_THEMES[themeId];
          const selected = themeId === activeTheme.id;
          const name = zh ? theme.label.zh : theme.label.en;
          const description = zh ? theme.description.zh : theme.description.en;
          return (
            <PosPressable
              accessibilityHint={description}
              accessibilityLabel={name}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              key={themeId}
              onPress={() => selectTheme(themeId)}
              style={({ pressed }) => [
                styles.tile,
                { width: tileWidth },
                selected && styles.tileSelected,
                pressed && styles.tilePressed,
              ]}
              testID={`pos-theme-quick-panel-${themeId}`}
            >
              <ThemeSwatch style={styles.tileSwatch} themeId={themeId} />
              <Text numberOfLines={1} style={styles.tileName}>
                {name}
              </Text>
              <Text numberOfLines={1} style={styles.tileDescription}>
                {description}
              </Text>
              {selected ? (
                <View style={styles.tileCheck}>
                  <MaterialCommunityIcons
                    accessible={false}
                    color={posColors.accent}
                    name="check-circle"
                    size={26}
                  />
                </View>
              ) : null}
            </PosPressable>
          );
        })}
      </View>
    </View>
  );

  return (
    <Modal
      animationType="fade"
      onRequestClose={onClose}
      presentationStyle="overFullScreen"
      supportedOrientations={["landscape-left", "landscape-right"]}
      transparent
      visible={visible}
    >
      <View style={styles.root}>
        {/* 透明的点外关闭层：不压暗背后页面，换色效果一眼可见。 */}
        <PosPressable
          accessibilityLabel={t("nav.close")}
          accessible={false}
          onPress={onClose}
          sound="navigate"
          style={styles.dismissLayer}
          testID="pos-theme-quick-panel-backdrop"
        />
        <View
          accessibilityViewIsModal
          style={[
            styles.panel,
            {
              right: panelRight,
              top: topInset + topBarHeight + PANEL_GAP_BELOW_TOP_BAR,
              width: panelWidth,
            },
          ]}
          testID="pos-theme-quick-panel"
        >
          {caretRight !== null ? (
            <View
              pointerEvents="none"
              style={[styles.caret, { right: caretRight }]}
              testID="pos-theme-quick-panel-caret"
            />
          ) : null}
          <View style={styles.header}>
            <View style={styles.headerIcon}>
              <MaterialCommunityIcons
                accessible={false}
                color={posColors.accent}
                name="palette-outline"
                size={24}
              />
            </View>
            <View style={styles.headerCopy}>
              <Text accessibilityRole="header" style={styles.title}>
                {t("theme.title")}
              </Text>
              <Text numberOfLines={2} style={styles.subtitle}>
                {t("theme.quickHint")}
              </Text>
            </View>
            <PosPressable
              accessibilityLabel={t("nav.close")}
              accessibilityRole="button"
              hitSlop={4}
              onPress={onClose}
              sound="navigate"
              style={({ pressed }) => [
                styles.closeButton,
                pressed && styles.tilePressed,
              ]}
              testID="pos-theme-quick-panel-close"
            >
              <MaterialCommunityIcons
                accessible={false}
                color={posColors.ink}
                name="close"
                size={22}
              />
            </PosPressable>
          </View>
          {/* 分组容器的 testID 带 group-，避免和主题 id「dark」的色样 testID 重名。 */}
          {renderGroup(
            lightThemes,
            "white-balance-sunny",
            t("theme.groupLight"),
            "pos-theme-quick-panel-group-light",
          )}
          {renderGroup(
            darkThemes,
            "weather-night",
            t("theme.groupDark"),
            "pos-theme-quick-panel-group-dark",
          )}
          <View style={styles.footer}>
            <MaterialCommunityIcons
              accessible={false}
              color={posColors.mutedInk}
              name="cog-outline"
              size={16}
            />
            <Text numberOfLines={2} style={styles.footerText}>
              {t("theme.quickFooter")}
            </Text>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export type PosThemeQuickPanelPlacement = Readonly<{
  /** 小三角距面板右缘的距离；量不到按钮或对不准（会落到圆角外）时为 null，不画小三角。 */
  caretRight: number | null;
  /** 面板距屏幕右边的距离。 */
  panelRight: number;
  panelWidth: number;
  /** 每块色样的宽度：一行 4 块平分面板内宽（按数值算，不用百分比，避免 gap 让一行放不下）。 */
  tileWidth: number;
}>;

/**
 * 面板摆放：右缘对齐主题键右缘（略外伸），但始终留在屏幕边距以内；屏幕太窄时面板随之收窄。
 * 抽成纯函数便于单测各种屏宽与按钮位置。
 */
export function placeThemeQuickPanel(
  windowWidth: number,
  anchor: PosThemeQuickPanelAnchor | null,
): PosThemeQuickPanelPlacement {
  const panelWidth = Math.min(
    POS_THEME_QUICK_PANEL_WIDTH,
    Math.max(0, windowWidth - PANEL_SCREEN_MARGIN * 2),
  );
  // 内宽要扣掉两侧描边：漏扣 2pt 时 4 块正好放不下，真机上会折成一行 3 块。向下取整也是为了不因小数挤掉一块。
  const tileWidth = Math.max(
    0,
    Math.floor(
      (panelWidth -
        PANEL_BORDER_WIDTH * 2 -
        PANEL_PADDING_X * 2 -
        TILE_GAP * (TILES_PER_ROW - 1)) /
        TILES_PER_ROW,
    ),
  );
  if (!anchor) {
    return { caretRight: null, panelRight: PANEL_SCREEN_MARGIN, panelWidth, tileWidth };
  }
  const maxRight = Math.max(
    PANEL_SCREEN_MARGIN,
    windowWidth - panelWidth - PANEL_SCREEN_MARGIN,
  );
  const panelRight = clamp(
    windowWidth - (anchor.x + anchor.width) - PANEL_OVERHANG,
    PANEL_SCREEN_MARGIN,
    maxRight,
  );
  const caret =
    windowWidth - panelRight - (anchor.x + anchor.width / 2) - CARET_SIZE / 2;
  const caretFits =
    caret >= posRadius.sheet && caret <= panelWidth - posRadius.sheet - CARET_SIZE;
  return {
    caretRight: caretFits ? caret : null,
    panelRight,
    panelWidth,
    tileWidth,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

const styles = createPosStyles((colors) => ({
  caret: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderLeftWidth: 1,
    borderTopWidth: 1,
    height: CARET_SIZE,
    position: "absolute",
    top: -CARET_SIZE / 2 - 1,
    transform: [{ rotate: "45deg" }],
    width: CARET_SIZE,
  },
  closeButton: {
    alignItems: "center",
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderWidth: 1,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  dismissLayer: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  footer: {
    alignItems: "center",
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 8,
    marginTop: 14,
    paddingTop: 12,
  },
  footerText: {
    color: colors.mutedInk,
    flex: 1,
    fontSize: 12.5,
    fontWeight: "600",
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: TILE_GAP,
  },
  group: {
    marginTop: 6,
  },
  groupLabel: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "800",
  },
  groupLabelRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    marginBottom: 8,
    marginHorizontal: 2,
    marginTop: 6,
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    marginBottom: 6,
  },
  headerCopy: {
    flex: 1,
    minWidth: 0,
  },
  headerIcon: {
    alignItems: "center",
    backgroundColor: colors.accentSoft,
    borderRadius: posRadius.large,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  panel: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.sheet,
    borderWidth: PANEL_BORDER_WIDTH,
    elevation: 16,
    paddingBottom: 16,
    paddingHorizontal: PANEL_PADDING_X,
    paddingTop: 18,
    position: "absolute",
    shadowColor: colors.shadow,
    shadowOffset: { height: 18, width: 0 },
    shadowOpacity: 0.28,
    shadowRadius: 30,
  },
  root: {
    flex: 1,
  },
  subtitle: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "600",
    marginTop: 2,
  },
  tile: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1.5,
    paddingBottom: 9,
    paddingHorizontal: 8,
    paddingTop: 8,
  },
  tileCheck: {
    backgroundColor: colors.surface,
    borderRadius: 13,
    position: "absolute",
    right: -8,
    top: -8,
  },
  tileDescription: {
    color: colors.mutedInk,
    fontSize: 11,
    fontWeight: "600",
    marginTop: 1,
  },
  tileName: {
    color: colors.ink,
    fontSize: 14.5,
    fontWeight: "900",
    marginTop: 8,
  },
  tilePressed: {
    opacity: 0.72,
  },
  // 选中边框加粗 1pt，内边距同步减 1pt，块的外形尺寸保持不变、不会把整行挤动。
  tileSelected: {
    backgroundColor: colors.selectedSurface,
    borderColor: colors.accent,
    borderWidth: 2.5,
    paddingBottom: 8,
    paddingHorizontal: 7,
    paddingTop: 7,
  },
  tileSwatch: {
    height: 62,
    width: "100%",
  },
  title: {
    color: colors.ink,
    fontSize: 19,
    fontWeight: "900",
  },
}));
