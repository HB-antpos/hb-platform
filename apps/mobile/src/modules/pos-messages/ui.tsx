// 收银屏消息三个页面共用的小组件：标签行、图片缩略图、底部固定按钮栏。
// 视觉沿用设备管理页（StatusTag）与设备管家页（顶栏、卡片、按钮见 device-agent/ui.tsx）和 HB 令牌，不引入新风格。
import type { ReactNode } from "react";
import { Image, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusTag } from "@/components/device-management/primitives";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { renderPosMessageText, type PosMessageTag, type PosMessageText } from "./logic";
import type { PosMessageImage } from "./types";

export type PosMessageTranslate = (key: string, options?: Record<string, unknown>) => string;

/** 把「原文或待翻译文案」变成字符串：字符串是不用翻译的原文（设备编号、Windows 等）。 */
export function resolvePosMessageText(t: PosMessageTranslate, text: PosMessageText | string): string {
  return typeof text === "string" ? text : renderPosMessageText(t, text);
}

/** 一行状态标签，放不下自动换行。 */
export function PosMessageTagRow({ tags, t }: { tags: PosMessageTag[]; t: PosMessageTranslate }) {
  if (tags.length === 0) return null;
  return (
    <View style={styles.tags}>
      {tags.map((tag) => (
        <StatusTag key={tag.id} tone={tag.tone} label={renderPosMessageText(t, tag.text)} icon={tag.icon} />
      ))}
    </View>
  );
}

/**
 * 消息图片的缩略图（裁切填满）。给了 onOpen 就可点开看大图；列表卡片里不给，整张卡片本身可点。
 * 地址是短时效签名地址：加载失败时回调 onError，由页面重新取数据。
 */
export function PosMessageThumbs({
  images,
  size,
  imageLabel,
  onOpen,
  onError,
}: {
  images: PosMessageImage[];
  size: "small" | "large";
  /** 读屏用：「第 N 张图片」。 */
  imageLabel: (index: number) => string;
  onOpen?: (index: number) => void;
  onError?: () => void;
}) {
  if (images.length === 0) return null;
  const frame = size === "small" ? styles.thumbSmall : styles.thumbLarge;
  return (
    <View style={styles.thumbs}>
      {images.map((image, index) => {
        const picture = (
          <Image source={{ uri: image.url }} style={[frame, styles.thumbImage]} resizeMode="cover" onError={onError} accessibilityIgnoresInvertColors />
        );
        return onOpen ? (
          <Pressable
            key={image.id}
            accessibilityRole="imagebutton"
            accessibilityLabel={imageLabel(index)}
            onPress={() => onOpen(index)}
            style={({ pressed }) => [frame, pressed && styles.pressed]}
          >
            {picture}
          </Pressable>
        ) : (
          <View key={image.id} style={frame} accessible accessibilityRole="image" accessibilityLabel={imageLabel(index)}>
            {picture}
          </View>
        );
      })}
    </View>
  );
}

/** 底部固定按钮栏：白底、上边一条线，底部让出安全区（本模块的页面都隐藏了全局底栏，见 primary-navigation.ts）。 */
export function PosMessageBottomBar({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, HB_SPACING.sm) }]}>{children}</View>;
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  tags: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  thumbs: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  thumbSmall: { width: 54, height: 40, borderRadius: 6, overflow: "hidden" },
  thumbLarge: { width: 68, height: 68, borderRadius: HB_RADIUS.control, overflow: "hidden" },
  thumbImage: { backgroundColor: HB_COLORS.surfaceMuted },
  bar: {
    gap: HB_SPACING.xs,
    paddingTop: 10,
    paddingHorizontal: 14,
    backgroundColor: HB_COLORS.white,
    borderTopWidth: 1,
    borderTopColor: HB_COLORS.outlineMuted,
  },
});
