import { Text, View } from "react-native";

import { createPosStyles, posRadius } from "@/ui/theme";

/**
 * 更新提示卡里的下载进度：细轨道 + 等宽数字。
 * percent 为 null 表示进度未知：只显示文字，不画假的进度条。
 * 不做宽度动画，每前进 1% 直接跳到新宽度，避免下载期间额外占用收银页的帧。
 */
export function AppUpdateDownloadProgress({
  detail,
  label,
  percent,
}: Readonly<{
  label: string;
  percent: number | null;
  /** 右侧补充说明，例如「42%」或「42% · 78 / 186 MB」；不传时按 percent 显示百分比。 */
  detail?: string;
}>) {
  const clamped =
    percent === null
      ? null
      : Math.min(100, Math.max(0, Math.floor(percent)));
  const right = detail ?? (clamped === null ? null : `${clamped}%`);
  return (
    <View style={styles.container} testID="app-update-download-progress">
      {clamped === null ? null : (
        <View
          accessibilityLabel={label}
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: 100, now: clamped }}
          accessible
          style={styles.track}
        >
          <View style={[styles.fill, { width: `${clamped}%` }]} />
        </View>
      )}
      <View style={styles.labelRow}>
        <Text numberOfLines={1} style={styles.label}>
          {clamped === null ? `${label}…` : label}
        </Text>
        {right === null ? null : (
          <Text numberOfLines={1} style={styles.detail}>
            {right}
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  container: {
    gap: 6,
    marginTop: 14,
  },
  track: {
    backgroundColor: colors.accentSoft,
    borderRadius: posRadius.small,
    height: 6,
    overflow: "hidden",
  },
  fill: {
    backgroundColor: colors.accent,
    borderRadius: posRadius.small,
    height: "100%",
  },
  labelRow: {
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
  label: {
    color: colors.mutedInk,
    flexShrink: 1,
    fontSize: 13,
    fontWeight: "700",
  },
  detail: {
    color: colors.mutedInk,
    flexShrink: 0,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
}));
