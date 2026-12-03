// 名单条目「查看照片」弹框（敏感生物识别信息）：逐张查看条目提交时上传的参考照片（1–5 张）。
//
// 约定（由 source-contract / entries-logic 测试守住）：
// 1. 父组件只在用户点了「查看照片」后才挂载本组件；挂载后只拉第 1 张，切到哪张才拉哪张，不预取、不在列表里加载；
// 2. 图片只以 base64 data URI 的形式存在于本组件 state 里（经 createEntryPhotoSession），不写磁盘、不进 react-query、不进日志；
//    弹框关闭 / 卸载 / 应用离开前台（切后台、下拉通知栏、应用切换器）时立即丢弃并中止在途请求；
//    iOS 系统网络层会自行把响应写进缓存目录（即使 no-store），读取后由清理器删除这些文件（缓解，非根治）；
// 3. 服务端每读一张都写审计，所以已拉过的留在 state 不重复拉；失败不自动重拉，由用户点「重试」；
//    410（条目已到期 / 已撤回）显示「照片已清理」且不给重试；
// 4. 只显示照片本身，不显示姓名与事件细节。
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, Image, Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button, IconButton, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { faceMatchApi } from "./api";
import {
  canRetryEntryPhoto,
  createEntryPhotoSession,
  entryPhotoErrorKey,
  type EntryPhotoSession,
  type EntryPhotoStates,
} from "./entries-logic";
import { createReviewImageScrubber } from "./http-cache-scrub-runtime";
import type { ReviewImageState } from "./image-session";
import { canStepReference, stepReferenceIndex } from "./review-logic";
import type { FaceUnwelcomeEntry } from "./types";
import { MONO } from "./ui";

interface Props {
  /** 要查看的条目快照（只用到编号与照片张数）。 */
  entry: Pick<FaceUnwelcomeEntry, "entryId" | "photoCount">;
  onClose: () => void;
}

export function EntryPhotosModal({ entry, onClose }: Props) {
  const { t } = useAppTranslation(["faceMatch", "common"]);
  const insets = useSafeAreaInsets();
  const [states, setStates] = useState<EntryPhotoStates>(() => new Map());
  // 字节已拿到但系统解码失败（内容损坏）的照片下标。
  const [broken, setBroken] = useState<ReadonlySet<number>>(() => new Set());
  const [index, setIndex] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const sessionRef = useRef<EntryPhotoSession | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const entryId = entry.entryId;
  const photoCount = Math.max(0, entry.photoCount);

  useEffect(() => {
    if (photoCount <= 0) return undefined;
    // iOS 的系统 HTTP 缓存会把图片响应写进应用缓存目录（即使 no-store），读取后由清理器删掉（局限见 http-cache-scrub.ts）。
    const scrubber = createReviewImageScrubber();
    const session = createEntryPhotoSession({
      photoCount,
      fetchPhoto: (photoIndex, signal) => scrubber.wrap(() => faceMatchApi.fetchEntryPhoto(entryId, photoIndex, signal)),
      onChange: setStates,
    });
    sessionRef.current = session;
    // 打开后只拉第 1 张；其余在切换时才拉。
    void session.load(0);
    // 关闭 / 切换条目 / 卸载：中止在途请求、清空全部图片引用，并清理系统缓存里的图片文件。
    return () => {
      session.dispose();
      void scrubber.release();
      sessionRef.current = null;
      setStates(new Map());
    };
  }, [entryId, photoCount]);

  // 应用离开前台（含 iOS 的 inactive：下拉通知、应用切换器快照前）就关闭弹框，图片随之丢弃。
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") closeRef.current();
    });
    return () => subscription.remove();
  }, []);

  const step = (delta: -1 | 1) => {
    const next = stepReferenceIndex(index, photoCount, delta);
    setIndex(next);
    void sessionRef.current?.load(next);
  };

  const retry = (photoIndex: number) => {
    setBroken((current) => {
      const copy = new Set(current);
      copy.delete(photoIndex);
      return copy;
    });
    void sessionRef.current?.retry(photoIndex);
  };

  const markBroken = (photoIndex: number) => setBroken((current) => new Set(current).add(photoIndex));
  const state = states.get(index);
  const isBroken = broken.has(index);

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="fullScreen"
      statusBarTranslucent
      onRequestClose={() => {
        if (zoomed) setZoomed(false);
        else onClose();
      }}
    >
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.header}>
          <IconButton icon="close" accessibilityLabel={t("unwelcome.photos.close")} onPress={onClose} />
          <Text style={styles.headerTitle} numberOfLines={1}>
            {t("unwelcome.photos.title")}
          </Text>
          <View style={styles.headerSpacer} />
        </View>

        <ScrollView contentContainerStyle={[styles.body, { paddingBottom: Math.max(insets.bottom, HB_SPACING.md) }]}>
          <Text style={styles.muted}>{t("unwelcome.photos.sensitiveNotice")}</Text>
          <PhotoSlot
            // 切换照片时换 key：旧图卸载，不残留上一张的解码失败状态。
            key={`photo-${index}`}
            state={state}
            isBroken={isBroken}
            alt={t("unwelcome.photos.title")}
            onBroken={() => markBroken(index)}
            onRetry={() => retry(index)}
            onPress={() => setZoomed(true)}
          />
          {photoCount > 1 ? (
            <View style={styles.nav}>
              <IconButton
                mode="outlined"
                icon="chevron-left"
                size={20}
                accessibilityLabel={t("unwelcome.photos.prev")}
                disabled={!canStepReference(index, photoCount, -1)}
                onPress={() => step(-1)}
              />
              <Text style={[styles.counter, MONO]}>{`${index + 1} / ${photoCount}`}</Text>
              <IconButton
                mode="outlined"
                icon="chevron-right"
                size={20}
                accessibilityLabel={t("unwelcome.photos.next")}
                disabled={!canStepReference(index, photoCount, 1)}
                onPress={() => step(1)}
              />
            </View>
          ) : null}
        </ScrollView>

        {/* 放大查看：同一个弹框内的覆盖层，图片仍只在 states 里，不额外持有引用。 */}
        {zoomed && state?.status === "loaded" && !isBroken ? (
          <View style={[styles.zoom, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
            <IconButton
              icon="close"
              iconColor={HB_COLORS.white}
              accessibilityLabel={t("unwelcome.photos.close")}
              onPress={() => setZoomed(false)}
              style={styles.zoomClose}
            />
            <Pressable accessibilityRole="imagebutton" accessibilityLabel={t("unwelcome.photos.title")} onPress={() => setZoomed(false)} style={styles.zoomImage}>
              <Image source={{ uri: state.uri }} resizeMode="contain" fadeDuration={0} style={styles.image} onError={() => markBroken(index)} />
            </Pressable>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

/** 单张照片：Image 的 uri 永远是内存里的 data URI，不是后端地址。 */
function PhotoSlot({
  state,
  isBroken,
  alt,
  onBroken,
  onRetry,
  onPress,
}: {
  state: ReviewImageState | undefined;
  isBroken: boolean;
  alt: string;
  onBroken: () => void;
  onRetry: () => void;
  onPress: () => void;
}) {
  const { t } = useAppTranslation(["faceMatch", "common"]);
  if (!state || state.status === "loading") {
    return (
      <View style={[styles.imageBox, styles.center]} accessibilityLabel={t("unwelcome.photos.loading")}>
        <ActivityIndicator color={HB_COLORS.brand} />
      </View>
    );
  }
  if (state.status === "error" || isBroken) {
    // 字节解码失败按普通失败处理（可重试）；只有 410 / 已清理不给重试。
    const kind = state.status === "error" ? state.kind : "failed";
    return (
      <View style={[styles.imageBox, styles.center, styles.imageError]}>
        <MaterialCommunityIcons name="image-off-outline" size={28} color={HB_COLORS.textSecondary} />
        <Text style={styles.imageErrorText}>{t(entryPhotoErrorKey(kind))}</Text>
        {canRetryEntryPhoto(kind) ? (
          <Button mode="outlined" compact icon="refresh" onPress={onRetry}>
            {t("common:actions.retry")}
          </Button>
        ) : null}
      </View>
    );
  }
  return (
    <Pressable accessibilityRole="imagebutton" accessibilityLabel={alt} onPress={onPress} style={styles.imageBox}>
      <Image source={{ uri: state.uri }} resizeMode="contain" fadeDuration={0} style={styles.image} onError={onBroken} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: HB_COLORS.background },
  header: { flexDirection: "row", alignItems: "center" },
  headerTitle: { flex: 1, fontSize: 17, fontWeight: "700", color: HB_COLORS.textPrimary },
  headerSpacer: { width: 48 },
  body: { padding: HB_SPACING.md, gap: HB_SPACING.sm },
  muted: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  imageBox: {
    width: "100%",
    aspectRatio: 3 / 4,
    borderRadius: HB_RADIUS.control,
    overflow: "hidden",
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  image: { width: "100%", height: "100%" },
  center: { alignItems: "center", justifyContent: "center", gap: HB_SPACING.xs, padding: HB_SPACING.sm },
  imageError: { borderWidth: 1, borderColor: HB_COLORS.outlineMuted },
  imageErrorText: { fontSize: 13, textAlign: "center", color: HB_COLORS.textSecondary },
  nav: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: HB_SPACING.md },
  counter: { fontSize: 14, color: HB_COLORS.textPrimary },
  zoom: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,0.94)" },
  zoomClose: { alignSelf: "flex-end" },
  zoomImage: { flex: 1, width: "100%" },
});
