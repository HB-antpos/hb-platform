import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Image, ScrollView, StyleSheet, Text, View } from "react-native";

import { HoldToConfirmButton } from "./hold-to-confirm-button";
import {
  ScreenMessageCompletedSaleBar,
  type ScreenMessageCompletedSale,
} from "./screen-message-completed-sale-bar";
import {
  loadedFaceHitImages,
  ScreenMessageFaceHitBody,
  useFaceHitPhotos,
} from "./screen-message-face-hit-body";
import { formatScreenMessageClock } from "./screen-message-format";
import { ScreenMessageImageViewer } from "./screen-message-image-viewer";
import type { ScreenMessagePhotoLoader } from "./screen-message-photo-loader";
import type { ScreenMessageImage, ScreenMessageView } from "./screen-message-state";

import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  createPosStyles,
  posColors,
  posRadius,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

/** 卡片右侧缩略图的尺寸（设计图：260×195，裁切填满）。 */
export const SCREEN_MESSAGE_THUMBNAIL_WIDTH = 260;
export const SCREEN_MESSAGE_THUMBNAIL_HEIGHT = 195;

export type ScreenMessageCardProps = Readonly<{
  view: ScreenMessageView;
  /** 距发送过去了几分钟（已按服务器时间校正）。 */
  ageMinutes: number;
  /** 当前登录收银员的显示名；没人登录为 null。 */
  cashierName: string | null;
  /** 本机设备编号；还没读到为 null。 */
  deviceCode: string | null;
  /** 刚收完的那一单：显示在卡片最上面。没有为 null。 */
  completedSale?: ScreenMessageCompletedSale | null;
  /** 点「先收银」。 */
  onMinimize(): void;
  /** 按住满 2 秒。 */
  onConfirm(): void;
  /** 比对提醒取照片的办法；只有测试会换掉它。 */
  loadPhoto?: ScreenMessagePhotoLoader;
}>;

const noop = () => undefined;
const NO_IMAGES: readonly ScreenMessageImage[] = [];

/**
 * 收银屏消息的大卡片：居中，带半透明遮罩。
 *
 * 关不掉的设计：遮罩是个什么都不做的按压层（只为吃掉触摸，不让它落到底下的页面）；
 * 没有关闭按钮、没有输入框、不申请扫码租约；两个按钮都不参与键盘焦点，
 * 所以点遮罩、返回键、回车、扫码枪输入都既关不掉也确认不了。
 * 扫码枪照常工作：扫了商品后本机不再空闲，bridge 会把卡片自动换成顶栏消息条。
 *
 * 整个浮层是普通绝对定位 View，不是原生 Modal（原生 Modal 另开窗口，会截走扫码枪按键和条码框焦点）。
 */
export function ScreenMessageCard({
  ageMinutes,
  cashierName,
  completedSale = null,
  deviceCode,
  loadPhoto,
  onConfirm,
  onMinimize,
  view,
}: ScreenMessageCardProps) {
  usePosThemeVersion();
  const { t } = useTranslation();
  const { message } = view;
  const faceHit = message.faceHit ?? null;
  const { photos, retry: retryPhotos } = useFaceHitPhotos(
    faceHit ? message.images : NO_IMAGES,
    loadPhoto,
  );
  // 比对提醒看大图时只用已经取到内存里的照片，绝不把下载地址交给图片组件。
  const images = faceHit
    ? loadedFaceHitImages(message.images, photos)
    : message.images;
  const [imageIndex, setImageIndex] = useState(0);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const markFailed = useCallback((id: string) => {
    setFailedIds((current) =>
      current.has(id) ? current : new Set([...current, id]),
    );
  }, []);

  const safeIndex = Math.min(imageIndex, Math.max(images.length - 1, 0));
  const image = images[safeIndex] ?? null;
  const sending = view.ackStatus === "sending";
  const laterHint = t(
    faceHit ? "screenMessage.faceHit.laterHint" : "screenMessage.laterHint",
  );
  const device = deviceCode ?? t("screenMessage.receipt.unknownDevice");

  return (
    <View
      accessibilityViewIsModal
      style={styles.layer}
      testID="screen-message-card-layer"
    >
      <PosPressable
        accessible={false}
        focusable={false}
        onPress={noop}
        sound={false}
        style={styles.scrim}
        testID="screen-message-scrim"
      />
      {viewerOpen && images.length > 0 ? (
        <ScreenMessageImageViewer
          failedIds={failedIds}
          images={images}
          index={safeIndex}
          onChangeIndex={setImageIndex}
          onClose={() => setViewerOpen(false)}
          onImageError={markFailed}
        />
      ) : (
        <View
          accessibilityRole="alert"
          style={styles.card}
          testID="screen-message-card"
        >
          {completedSale ? (
            <ScreenMessageCompletedSaleBar sale={completedSale} />
          ) : null}
          <View style={styles.header}>
            <View style={styles.badge}>
              <MaterialCommunityIcons
                accessible={false}
                color={posColors.accent}
                name={faceHit ? "account-alert-outline" : "bullhorn-outline"}
                size={28}
              />
            </View>
            <View style={styles.who}>
              <View style={styles.titleRow}>
                <Text style={styles.title}>
                  {t(faceHit ? "screenMessage.faceHit.title" : "screenMessage.title")}
                </Text>
                {message.isUrgent ? (
                  <View style={styles.urgent} testID="screen-message-urgent">
                    <MaterialCommunityIcons
                      accessible={false}
                      color={posColors.onAccent}
                      name="alarm-light-outline"
                      size={16}
                    />
                    <Text style={styles.urgentText}>
                      {t("screenMessage.urgent")}
                    </Text>
                  </View>
                ) : null}
                {view.total > 1 ? (
                  <Text style={styles.position} testID="screen-message-position">
                    {t("screenMessage.position", {
                      position: view.position,
                      total: view.total,
                    })}
                  </Text>
                ) : null}
              </View>
              <Text
                numberOfLines={2}
                style={styles.subtitle}
                testID="screen-message-subtitle"
              >
                {faceHit
                  ? t("screenMessage.faceHit.subtitle")
                  : t(
                      message.targetAllDevices
                        ? "screenMessage.subtitle.allDevices"
                        : "screenMessage.subtitle.thisDevice",
                      { sender: message.senderName },
                    )}
              </Text>
            </View>
            <View style={styles.when}>
              <Text style={styles.clock} testID="screen-message-sent-at">
                {formatScreenMessageClock(message.createdAtMs)}
              </Text>
              <Text style={styles.age} testID="screen-message-age">
                {ageMinutes < 1
                  ? t("screenMessage.age.justNow")
                  : t("screenMessage.age.minutes", { minutes: ageMinutes })}
              </Text>
            </View>
          </View>

          {faceHit ? (
            <ScreenMessageFaceHitBody
              faceHit={faceHit}
              images={message.images}
              onOpen={(id) => {
                setImageIndex(
                  Math.max(images.findIndex((item) => item.id === id), 0),
                );
                setViewerOpen(true);
              }}
              onRetry={retryPhotos}
              photos={photos}
            />
          ) : (
          <View style={styles.body}>
            {/* 正文最长 300 个字：超出卡片高度时在这一块里上下滑动，按钮始终留在屏幕内。 */}
            <ScrollView
              contentContainerStyle={styles.bodyTextContent}
              // 安卓的滚动容器默认能拿键盘焦点：关掉，免得扫码枪的按键落到它上面。
              focusable={false}
              style={styles.bodyTextScroll}
            >
              <Text style={styles.bodyText} testID="screen-message-body">
                {message.body}
              </Text>
            </ScrollView>
            {image ? (
              <View style={styles.picture}>
                <PosPressable
                  accessibilityHint={t("screenMessage.image.zoom")}
                  accessibilityLabel={t("screenMessage.image.accessibilityLabel", {
                    position: safeIndex + 1,
                    total: images.length,
                  })}
                  accessibilityRole="imagebutton"
                  focusable={false}
                  onPress={() => setViewerOpen(true)}
                  sound="navigate"
                  style={styles.thumbnail}
                  testID="screen-message-thumbnail"
                >
                  {failedIds.has(image.id) ? (
                    <View
                      style={styles.thumbnailFailed}
                      testID="screen-message-thumbnail-failed"
                    >
                      <MaterialCommunityIcons
                        accessible={false}
                        color={posColors.mutedInk}
                        name="image-off-outline"
                        size={40}
                      />
                      <Text style={styles.thumbnailFailedText}>
                        {t("screenMessage.image.failed")}
                      </Text>
                    </View>
                  ) : (
                    <Image
                      accessible={false}
                      key={image.id}
                      onError={() => markFailed(image.id)}
                      resizeMode="cover"
                      source={{ uri: image.url }}
                      style={styles.thumbnailImage}
                      testID="screen-message-thumbnail-image"
                    />
                  )}
                </PosPressable>
                <View style={styles.caption}>
                  <View style={styles.dots}>
                    {images.length > 1
                      ? images.map((item, index) => (
                          <View
                            key={item.id}
                            style={[
                              styles.dot,
                              index === safeIndex && styles.dotActive,
                            ]}
                          />
                        ))
                      : null}
                  </View>
                  <View style={styles.zoomHint}>
                    <MaterialCommunityIcons
                      accessible={false}
                      color={posColors.mutedInk}
                      name="magnify-plus-outline"
                      size={15}
                    />
                    <Text
                      style={styles.captionText}
                      testID="screen-message-zoom-hint"
                    >
                      {images.length > 1
                        ? t("screenMessage.image.zoomHint", {
                            position: safeIndex + 1,
                            total: images.length,
                          })
                        : t("screenMessage.image.zoom")}
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}
          </View>
          )}

          <View style={styles.footer}>
            <View style={styles.actions}>
              <PosPressable
                accessibilityHint={laterHint}
                accessibilityLabel={t("screenMessage.later")}
                accessibilityRole="button"
                accessibilityState={{ disabled: sending }}
                disabled={sending}
                focusable={false}
                onPress={onMinimize}
                sound="navigate"
                style={({ pressed }) => [
                  styles.later,
                  sending && styles.laterDisabled,
                  pressed && !sending && styles.pressed,
                ]}
                testID="screen-message-later"
              >
                <Text
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                  numberOfLines={1}
                  style={styles.laterLabel}
                >
                  {t("screenMessage.later")}
                </Text>
                <Text
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                  numberOfLines={2}
                  style={styles.laterHint}
                >
                  {laterHint}
                </Text>
              </PosPressable>
              <HoldToConfirmButton
                busy={sending}
                busyLabel={t("screenMessage.confirming")}
                holdingLabel={t("screenMessage.holding")}
                label={t("screenMessage.hold")}
                onConfirmed={onConfirm}
              />
            </View>
            {view.ackStatus === "network-error" ? (
              <Text
                accessibilityRole="alert"
                style={styles.networkError}
                testID="screen-message-network-error"
              >
                {t("screenMessage.networkError")}
              </Text>
            ) : null}
            <View style={styles.foot}>
              <Text style={styles.footText} testID="screen-message-receipt">
                {t(
                  faceHit
                    ? "screenMessage.faceHit.receiptLabel"
                    : "screenMessage.receipt.label",
                )}
                <Text style={styles.footStrong}>
                  {cashierName
                    ? t("screenMessage.receipt.cashier", {
                        cashier: cashierName,
                        deviceCode: device,
                      })
                    : t("screenMessage.receipt.device", { deviceCode: device })}
                </Text>
              </Text>
              <Text style={[styles.footText, styles.footNote]}>
                {t(
                  faceHit
                    ? "screenMessage.faceHit.note"
                    : "screenMessage.dismissNote",
                )}
              </Text>
            </View>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  layer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  scrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.overlay,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.sheet,
    borderWidth: 1,
    elevation: 16,
    maxHeight: "100%",
    maxWidth: 860,
    overflow: "hidden",
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 24 },
    shadowOpacity: 0.35,
    shadowRadius: 30,
    width: "100%",
  },
  header: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 14,
    paddingBottom: 16,
    paddingHorizontal: 26,
    paddingTop: 20,
  },
  badge: {
    alignItems: "center",
    backgroundColor: colors.accentSoft,
    borderRadius: 26,
    height: 52,
    justifyContent: "center",
    width: 52,
  },
  who: { flex: 1, minWidth: 0 },
  titleRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  title: { color: colors.ink, fontSize: 24, fontWeight: "800" },
  urgent: {
    alignItems: "center",
    backgroundColor: colors.red,
    borderRadius: 6,
    flexDirection: "row",
    gap: 4,
    height: 26,
    paddingHorizontal: 10,
  },
  urgentText: { color: colors.onAccent, fontSize: 14, fontWeight: "700" },
  position: {
    color: colors.mutedInk,
    fontSize: 16,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
  subtitle: { color: colors.mutedInk, fontSize: 15.5, marginTop: 3 },
  when: { alignItems: "flex-end" },
  clock: {
    color: colors.ink,
    fontSize: 20,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
  age: { color: colors.mutedInk, fontSize: 15, marginTop: 2 },
  body: {
    alignItems: "flex-start",
    flexDirection: "row",
    flexShrink: 1,
    gap: 24,
    paddingHorizontal: 26,
    paddingVertical: 22,
  },
  bodyTextScroll: { flex: 1, maxHeight: 312 },
  bodyTextContent: { flexGrow: 1 },
  bodyText: {
    color: colors.ink,
    fontSize: 25,
    fontWeight: "500",
    lineHeight: 39,
  },
  picture: { width: SCREEN_MESSAGE_THUMBNAIL_WIDTH },
  thumbnail: {
    backgroundColor: colors.surfaceSunken,
    borderRadius: posRadius.large,
    height: SCREEN_MESSAGE_THUMBNAIL_HEIGHT,
    overflow: "hidden",
    width: SCREEN_MESSAGE_THUMBNAIL_WIDTH,
  },
  thumbnailImage: { height: "100%", width: "100%" },
  thumbnailFailed: {
    alignItems: "center",
    flex: 1,
    gap: 8,
    justifyContent: "center",
    padding: 12,
  },
  thumbnailFailedText: {
    color: colors.mutedInk,
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
  },
  caption: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 8,
  },
  dots: { alignItems: "center", flexDirection: "row", gap: 6 },
  dot: {
    backgroundColor: colors.border,
    borderRadius: 4,
    height: 8,
    width: 8,
  },
  dotActive: { backgroundColor: colors.ink },
  zoomHint: { alignItems: "center", flexDirection: "row", gap: 4 },
  captionText: {
    color: colors.mutedInk,
    fontSize: 13.5,
    fontVariant: ["tabular-nums"],
  },
  footer: {
    backgroundColor: colors.surfaceAlt,
    borderTopColor: colors.border,
    borderTopWidth: 1,
    paddingBottom: 20,
    paddingHorizontal: 26,
    paddingTop: 16,
  },
  actions: { alignItems: "stretch", flexDirection: "row", gap: 16 },
  later: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderRadius: posRadius.large,
    borderWidth: 1.5,
    gap: 3,
    justifyContent: "center",
    minHeight: posTouch.primary,
    paddingHorizontal: 12,
    width: 210,
  },
  laterDisabled: {
    backgroundColor: colors.disabledSurface,
    borderColor: colors.disabledBorder,
  },
  pressed: { opacity: 0.72 },
  laterLabel: { color: colors.ink, fontSize: 20, fontWeight: "700" },
  laterHint: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "500",
    textAlign: "center",
  },
  networkError: {
    color: colors.red,
    fontSize: 15,
    fontWeight: "700",
    marginTop: 10,
    textAlign: "right",
  },
  foot: {
    flexDirection: "row",
    gap: 16,
    justifyContent: "space-between",
    marginTop: 14,
  },
  footText: { color: colors.mutedInk, flexShrink: 1, fontSize: 14 },
  footStrong: { color: colors.ink, fontWeight: "600" },
  footNote: { textAlign: "right" },
}));
