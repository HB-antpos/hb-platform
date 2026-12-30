import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LogBadgeDot } from "@/components/legacy-employee-logs/LogBadgeDot";
import { useAppNavigationAccess } from "@/modules/navigation/access-context";
import { TAB_PATHS } from "@/modules/navigation/default-route";
import {
  buildPrimaryNavigation,
  resolveMeTabLabel,
  resolvePrimaryNavigationAction,
  resolvePrimaryTabBadge,
  resolvePrimaryTabDot,
} from "@/modules/navigation/primary-navigation";
import { markReportHubNavigationStart } from "@/modules/reports/report-load-performance";
import { useAuthStore } from "@/store/auth-store";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { wideContentColumnStyle } from "@/shared/layout/WideContentFrame";
import { HB_COLORS } from "@/shared/theme/tokens";

interface PrimaryTabBarProps {
  activeRouteName?: string;
}

export function PrimaryTabBar({ activeRouteName }: PrimaryTabBarProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useAppTranslation("common");
  const { orderedVisibleRouteNames, isDeviceMode, faceHitUnreadCount, legacyLogBadgeLevel, chatUnreadCount } = useAppNavigationAccess();
  const fullName = useAuthStore((state) => state.user?.fullName);
  const username = useAuthStore((state) => state.user?.username);
  const items = buildPrimaryNavigation({
    activeRouteName,
    visibleRouteNames: orderedVisibleRouteNames,
    isDeviceMode,
  });

  return (
    <View
      style={[
        styles.container,
        {
          paddingBottom: Math.max(insets.bottom, Platform.OS === "android" ? 4 : 0),
        },
      ]}
    >
      {/* 底栏背景仍铺满整屏；页签这一行在 iPad 上与页面内容栏同宽并居中，其余设备撑满，与原来一致。 */}
      <View style={[styles.row, wideContentColumnStyle]}>
      {items.map((item) => {
        const targetPath = TAB_PATHS[item.targetRouteName];
        const baseLabel = t(item.labelKey);
        // 「我的」换成当前登录人姓名；无障碍标签保留「我的」前缀，读屏仍能识别入口用途。
        const label =
          item.key === "me"
            ? resolveMeTabLabel({ fullName, username, isDeviceMode, fallbackLabel: baseLabel })
            : baseLabel;
        const baseAccessibilityLabel = label === baseLabel ? baseLabel : `${baseLabel} ${label}`;
        // 红色数字徽标（> 0 才有，99 封顶）：无障碍标签带上真实数字，读屏不依赖视觉上的红点。
        const badge = resolvePrimaryTabBadge(item.key, { faceHitUnreadCount, chatUnreadCount });
        // 员工操作日志圆点（无数字）：没有数字徽标时才显示，数字优先不叠加；无障碍标签说明原因，不只靠颜色。
        const dot = resolvePrimaryTabDot(item.key, { faceHitUnreadCount, legacyLogBadgeLevel });
        const accessibilityLabel = badge
          ? t(item.key === "chat" ? "tabs.unreadMessagesLabel" : "tabs.unreadHitsLabel", { label: baseAccessibilityLabel, count: badge.count })
          : dot
            ? t(dot === "danger" ? "tabs.logDangerLabel" : "tabs.logWarningLabel", { label: baseAccessibilityLabel })
            : baseAccessibilityLabel;
        const iconColor = item.active ? HB_COLORS.brand : HB_COLORS.textSecondary;
        const labelColor = item.active ? HB_COLORS.action : HB_COLORS.textSecondary;

        const onPress = () => {
          if (!targetPath) {
            return;
          }

          const action = resolvePrimaryNavigationAction(activeRouteName, item);
          if (action === "none") {
            return;
          }
          if (item.targetRouteName === "reports") {
            // 报告路由常驻且可能停留在商品页签，实际活动页签会认领并整组消费这次点击。
            markReportHubNavigationStart();
          }
          if (action === "dismiss-to") {
            // 工作台与同一一级上下文的子页都回固定根页，离页仍受 usePreventRemove 保护。
            router.dismissTo(targetPath as Parameters<typeof router.dismissTo>[0]);
          } else if (action === "navigate") {
            router.navigate(targetPath as Parameters<typeof router.navigate>[0]);
          }
        };

        return (
          <Pressable
            key={item.key}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            accessibilityState={{ selected: item.active }}
            onPress={onPress}
            style={({ pressed }) => [
              styles.item,
              pressed ? styles.itemPressed : null,
            ]}
          >
            <View style={styles.iconArea}>
              {item.active ? <View style={styles.activeIndicator} /> : null}
              <MaterialCommunityIcons name={item.icon} color={iconColor} size={23} />
              {badge ? (
                <View style={styles.badge} pointerEvents="none">
                  <Text allowFontScaling={false} style={styles.badgeText}>
                    {badge.text}
                  </Text>
                </View>
              ) : null}
              {dot ? <LogBadgeDot level={dot} borderColor={HB_COLORS.surface} style={styles.dot} /> : null}
            </View>
            <Text
              allowFontScaling
              maxFontSizeMultiplier={1.6}
              numberOfLines={2}
              ellipsizeMode="tail"
              style={[
                styles.label,
                item.active ? styles.labelActive : null,
                { color: labelColor },
              ]}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    backgroundColor: HB_COLORS.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HB_COLORS.outline,
  },
  row: {
    flexDirection: "row",
    width: "100%",
  },
  item: {
    flex: 1,
    minHeight: Platform.OS === "android" ? 56 : 50,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 2,
    paddingVertical: 5,
  },
  itemPressed: {
    backgroundColor: "#EAF2FF",
  },
  iconArea: {
    minWidth: 32,
    minHeight: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  activeIndicator: {
    position: "absolute",
    top: -5,
    width: 24,
    height: 3,
    borderRadius: 2,
    backgroundColor: HB_COLORS.brand,
  },
  // 红色数字徽标：挂在图标右上角，红底白字、白色描边，不挤占标签宽度（设计稿 01/02：#D92D20、11px 加粗、最小 18×18）。
  badge: {
    position: "absolute",
    top: -4,
    right: -3,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: HB_COLORS.surface,
    backgroundColor: "#D92D20",
    alignItems: "center",
    justifyContent: "center",
  },
  // 圆点：与数字徽标同一落点（图标右上角），10px、白色描边，不带数字。
  dot: {
    position: "absolute",
    top: -3,
    right: 1,
  },
  badgeText: {
    color: HB_COLORS.white,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
    includeFontPadding: false,
  },
  label: {
    marginTop: 1,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
    textAlign: "center",
  },
  labelActive: {
    fontWeight: "700",
  },
});
