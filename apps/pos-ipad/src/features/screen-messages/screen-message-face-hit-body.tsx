import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Image, ScrollView, Text, View } from "react-native";

import { formatScreenMessageCaptureTime } from "./screen-message-format";
import {
  loadScreenMessagePhoto,
  type ScreenMessagePhotoLoader,
} from "./screen-message-photo-loader";
import type {
  ScreenMessageFaceHit,
  ScreenMessageImage,
} from "./screen-message-state";

import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  createPosStyles,
  posColors,
  posRadius,
  usePosThemeVersion,
} from "@/ui/theme";

/** 照片框：竖版 4:5，两张并排加右侧说明刚好放进 860 宽的卡片。 */
export const FACE_HIT_PHOTO_WIDTH = 240;
export const FACE_HIT_PHOTO_HEIGHT = 300;

/** 图片 id → 内存里的 data URI；"failed" = 没取到；没有这一项 = 还在取。 */
export type FaceHitPhotos = ReadonlyMap<string, string>;
const FAILED = "failed";
const EMPTY_PHOTOS: FaceHitPhotos = new Map();

/**
 * 名单比对的两张照片，只放在卡片的内存状态里：卡片收起（变成消息条、确认、撤回）就随组件一起丢掉，
 * 下次弹出重新取。普通总部消息传空数组，什么都不做。
 */
export function useFaceHitPhotos(
  images: readonly ScreenMessageImage[],
  load: ScreenMessagePhotoLoader = loadScreenMessagePhoto,
): Readonly<{ photos: FaceHitPhotos; retry(): void }> {
  const [photos, setPhotos] = useState<FaceHitPhotos>(EMPTY_PHOTOS);
  const [attempt, setAttempt] = useState(0);
  // 轮询每次都会给新的数组对象：只在图片真的变了时才重新取。
  const signature = images.map((image) => `${image.id} ${image.url}`).join("\n");

  useEffect(() => {
    if (!signature) return undefined;
    const controller = new AbortController();
    setPhotos(EMPTY_PHOTOS);
    for (const line of signature.split("\n")) {
      const separator = line.indexOf(" ");
      const id = line.slice(0, separator);
      load(line.slice(separator + 1), controller.signal).then(
        (uri) => uri,
        () => FAILED,
      ).then((value) => {
        if (controller.signal.aborted) return;
        setPhotos((current) => new Map(current).set(id, value));
      });
    }
    return () => {
      controller.abort();
      setPhotos(EMPTY_PHOTOS);
    };
  }, [attempt, load, signature]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { photos, retry };
}

/** 已经取到的照片，按原来的顺序给看大图用；地址换成内存里的 data URI。 */
export function loadedFaceHitImages(
  images: readonly ScreenMessageImage[],
  photos: FaceHitPhotos,
): readonly ScreenMessageImage[] {
  return images.flatMap((image) => {
    const uri = photos.get(image.id);
    return uri && uri !== FAILED ? [{ ...image, url: uri }] : [];
  });
}

export type ScreenMessageFaceHitBodyProps = Readonly<{
  faceHit: ScreenMessageFaceHit;
  images: readonly ScreenMessageImage[];
  photos: FaceHitPhotos;
  onOpen(imageId: string): void;
  onRetry(): void;
}>;

/** 比对提醒卡片的中间部分：左边名单原始照片，右边当前抓拍照片，最右是相似度和怎么做。 */
export function ScreenMessageFaceHitBody({
  faceHit,
  images,
  onOpen,
  onRetry,
  photos,
}: ScreenMessageFaceHitBodyProps) {
  usePosThemeVersion();
  const { t } = useTranslation();
  const slot = (role: "reference" | "capture") => {
    const image = images.find((item) => item.role === role);
    const value = image ? photos.get(image.id) : FAILED;
    const title = t(`screenMessage.faceHit.${role}`);
    const failed = value === FAILED;
    return (
      <View style={styles.column}>
        <Text style={styles.columnTitle}>{title}</Text>
        <PosPressable
          accessibilityLabel={
            failed ? t("screenMessage.faceHit.photoRetry") : title
          }
          accessibilityRole={failed ? "button" : "imagebutton"}
          disabled={value === undefined || !image}
          focusable={false}
          onPress={() => {
            if (!image) return;
            if (failed) onRetry();
            else onOpen(image.id);
          }}
          sound="navigate"
          style={styles.photo}
          testID={`screen-message-face-${role}`}
        >
          {value === undefined ? (
            <ActivityIndicator color={posColors.mutedInk} />
          ) : failed ? (
            <>
              <MaterialCommunityIcons
                accessible={false}
                color={posColors.mutedInk}
                name="refresh"
                size={36}
              />
              <Text style={styles.failedText}>
                {t("screenMessage.faceHit.photoRetry")}
              </Text>
            </>
          ) : (
            <Image
              accessible={false}
              resizeMode="contain"
              source={{ uri: value }}
              style={styles.image}
              testID={`screen-message-face-${role}-image`}
            />
          )}
        </PosPressable>
        <Text style={styles.caption}>
          {role === "capture" && faceHit.capturedAtMs !== null
            ? formatScreenMessageCaptureTime(faceHit.capturedAtMs)
            : t("screenMessage.image.zoom")}
        </Text>
      </View>
    );
  };

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      focusable={false}
      style={styles.scroll}
      testID="screen-message-face-hit"
    >
      {slot("reference")}
      {slot("capture")}
      <View style={styles.notes}>
        {faceHit.scorePercent !== null ? (
          <>
            <Text style={styles.similarity} testID="screen-message-similarity">
              {t("screenMessage.faceHit.similarity", {
                percent: faceHit.scorePercent,
              })}
            </Text>
            <Text style={styles.muted}>
              {t("screenMessage.faceHit.notProbability")}
            </Text>
          </>
        ) : null}
        <Text style={styles.instruction}>
          {t("screenMessage.faceHit.instruction")}
        </Text>
        <Text style={styles.muted}>{t("screenMessage.faceHit.noRefusal")}</Text>
      </View>
    </ScrollView>
  );
}

const styles = createPosStyles((colors) => ({
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: {
    flexDirection: "row",
    gap: 20,
    paddingHorizontal: 26,
    paddingVertical: 20,
  },
  column: { gap: 8, width: FACE_HIT_PHOTO_WIDTH },
  columnTitle: { color: colors.ink, fontSize: 17, fontWeight: "700" },
  photo: {
    alignItems: "center",
    backgroundColor: colors.surfaceSunken,
    borderRadius: posRadius.large,
    gap: 8,
    height: FACE_HIT_PHOTO_HEIGHT,
    justifyContent: "center",
    overflow: "hidden",
    width: FACE_HIT_PHOTO_WIDTH,
  },
  image: { height: "100%", width: "100%" },
  failedText: {
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "700",
    paddingHorizontal: 16,
    textAlign: "center",
  },
  caption: {
    color: colors.mutedInk,
    fontSize: 14,
    fontVariant: ["tabular-nums"],
  },
  notes: { flex: 1, gap: 6, minWidth: 0, paddingTop: 30 },
  similarity: {
    color: colors.ink,
    fontSize: 25,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  muted: { color: colors.mutedInk, fontSize: 15, lineHeight: 22 },
  instruction: {
    color: colors.ink,
    fontSize: 18,
    fontWeight: "700",
    lineHeight: 28,
    marginVertical: 14,
  },
}));
