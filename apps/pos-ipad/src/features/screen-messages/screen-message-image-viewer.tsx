import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { Image, StyleSheet, Text, View } from "react-native";

import type { ScreenMessageImage } from "./screen-message-state";

import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  createPosStyles,
  posColors,
  posRadius,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

export type ScreenMessageImageViewerProps = Readonly<{
  images: readonly ScreenMessageImage[];
  index: number;
  /** 下载失败的图片 id：显示占位和「图片没下载下来」。 */
  failedIds: ReadonlySet<string>;
  onChangeIndex(index: number): void;
  onClose(): void;
  onImageError(id: string): void;
}>;

/**
 * 看大图：盖在消息卡片所在的同一个浮层里（普通 View，不是原生 Modal），等比完整显示，
 * 多张用左右两个按钮切换，右上角关闭回到卡片。所有按钮都不参与键盘焦点。
 */
export function ScreenMessageImageViewer({
  failedIds,
  images,
  index,
  onChangeIndex,
  onClose,
  onImageError,
}: ScreenMessageImageViewerProps) {
  usePosThemeVersion();
  const { t } = useTranslation();
  const total = images.length;
  const safeIndex = Math.min(Math.max(index, 0), Math.max(total - 1, 0));
  const image = images[safeIndex];
  if (!image) return null;
  const failed = failedIds.has(image.id);

  return (
    <View style={styles.viewer} testID="screen-message-image-viewer">
      <View style={styles.stage}>
        {failed ? (
          <View style={styles.failed} testID="screen-message-viewer-failed">
            <MaterialCommunityIcons
              accessible={false}
              color={posColors.mutedInk}
              name="image-off-outline"
              size={56}
            />
            <Text style={styles.failedText}>
              {t("screenMessage.image.failed")}
            </Text>
          </View>
        ) : (
          <Image
            accessibilityLabel={t("screenMessage.image.accessibilityLabel", {
              position: safeIndex + 1,
              total,
            })}
            // 换图时重新挂载，避免上一张的画面在新图下载完之前残留。
            key={image.id}
            onError={() => onImageError(image.id)}
            resizeMode="contain"
            source={{ uri: image.url }}
            style={styles.image}
            testID="screen-message-viewer-image"
          />
        )}
      </View>

      <PosPressable
        accessibilityLabel={t("screenMessage.image.close")}
        accessibilityRole="button"
        focusable={false}
        onPress={onClose}
        sound="navigate"
        style={styles.close}
        testID="screen-message-viewer-close"
      >
        <MaterialCommunityIcons
          accessible={false}
          color={posColors.onInverse}
          name="close"
          size={30}
        />
        <Text style={styles.closeText}>{t("screenMessage.image.close")}</Text>
      </PosPressable>

      {total > 1 ? (
        <>
          <PosPressable
            accessibilityLabel={t("screenMessage.image.previous")}
            accessibilityRole="button"
            disabled={safeIndex === 0}
            focusable={false}
            onPress={() => onChangeIndex(safeIndex - 1)}
            sound="navigate"
            style={[
              styles.arrow,
              styles.arrowLeft,
              safeIndex === 0 && styles.arrowDisabled,
            ]}
            testID="screen-message-viewer-previous"
          >
            <MaterialCommunityIcons
              accessible={false}
              color={posColors.onInverse}
              name="chevron-left"
              size={44}
            />
          </PosPressable>
          <PosPressable
            accessibilityLabel={t("screenMessage.image.next")}
            accessibilityRole="button"
            disabled={safeIndex >= total - 1}
            focusable={false}
            onPress={() => onChangeIndex(safeIndex + 1)}
            sound="navigate"
            style={[
              styles.arrow,
              styles.arrowRight,
              safeIndex >= total - 1 && styles.arrowDisabled,
            ]}
            testID="screen-message-viewer-next"
          >
            <MaterialCommunityIcons
              accessible={false}
              color={posColors.onInverse}
              name="chevron-right"
              size={44}
            />
          </PosPressable>
          <View pointerEvents="none" style={styles.counter}>
            <Text style={styles.counterText} testID="screen-message-viewer-counter">
              {t("screenMessage.position", {
                position: safeIndex + 1,
                total,
              })}
            </Text>
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  // 在卡片的遮罩之上再压一层，让底下的收银页面退得更暗，图片看得清。
  viewer: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.overlay,
  },
  stage: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 104,
    paddingVertical: 72,
  },
  image: { height: "100%", width: "100%" },
  failed: {
    alignItems: "center",
    backgroundColor: colors.surfaceSunken,
    borderRadius: posRadius.sheet,
    gap: 12,
    justifyContent: "center",
    minHeight: 260,
    minWidth: 360,
    padding: 32,
  },
  failedText: { color: colors.mutedInk, fontSize: 18, fontWeight: "700" },
  close: {
    alignItems: "center",
    backgroundColor: colors.inverseSurface,
    borderRadius: posRadius.large,
    flexDirection: "row",
    gap: 6,
    minHeight: posTouch.medium,
    paddingHorizontal: 18,
    position: "absolute",
    right: 24,
    top: 24,
  },
  closeText: { color: colors.onInverse, fontSize: 18, fontWeight: "800" },
  arrow: {
    alignItems: "center",
    backgroundColor: colors.inverseSurface,
    borderRadius: posTouch.large / 2,
    height: posTouch.large,
    justifyContent: "center",
    marginTop: -posTouch.large / 2,
    position: "absolute",
    top: "50%",
    width: posTouch.large,
  },
  arrowLeft: { left: 20 },
  arrowRight: { right: 20 },
  arrowDisabled: { opacity: 0.35 },
  counter: {
    alignItems: "center",
    bottom: 22,
    left: 0,
    position: "absolute",
    right: 0,
  },
  counterText: {
    backgroundColor: colors.inverseSurface,
    borderRadius: 999,
    color: colors.onInverse,
    fontSize: 16,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
    overflow: "hidden",
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
}));
