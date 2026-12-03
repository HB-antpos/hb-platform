// 提交名单条目时，由抓拍带过来的第 1 张参考照片预览（敏感生物识别信息）。
// 这里只是给提交人确认是哪个人：提交时图片由服务端复制，客户端只传抓拍编号，图片字节不上传。
//
// 约定与抓拍详情一致（source-contract 测试守住）：
// 1. 只以 base64 data URI 存在于组件 state，不进 react-query、不写磁盘缓存、不进日志；
// 2. 卸载或应用离开前台（含 inactive）立即丢弃，回到前台再读一次（每次读取服务端写审计）；
// 3. iOS 系统网络层的缓存文件由清理器删除。
import { useEffect, useState } from "react";
import { ActivityIndicator, AppState, Image, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Text } from "react-native-paper";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { faceMatchApi } from "./api";
import { createCaptureImageSession, type CaptureImageStates } from "./capture-image-session";
import { createReviewImageScrubber } from "./http-cache-scrub-runtime";

export function CaptureSourcePhoto({ captureId, imageId }: { captureId: string; imageId: string }) {
  const { t } = useAppTranslation("faceMatch");
  const [foreground, setForeground] = useState(true);
  const [states, setStates] = useState<CaptureImageStates>(() => new Map());

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => setForeground(next === "active"));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!foreground) return;
    const scrubber = createReviewImageScrubber();
    const session = createCaptureImageSession({
      fetchers: {
        face: (signal) => scrubber.wrap(() => faceMatchApi.fetchCaptureImage(captureId, imageId, signal)),
        scene: null,
      },
      onChange: setStates,
    });
    void session.start();
    return () => {
      session.dispose();
      void scrubber.release();
      setStates(new Map());
    };
  }, [captureId, imageId, foreground]);

  const state = states.get("face");

  return (
    <View style={styles.card}>
      <View style={styles.frame}>
        {state?.status === "loaded" ? (
          <Image
            source={{ uri: state.uri }}
            resizeMode="contain"
            fadeDuration={0}
            style={styles.image}
            accessibilityLabel={t("form.captureSource.title")}
          />
        ) : state?.status === "error" ? (
          <MaterialCommunityIcons name="image-off-outline" size={26} color={HB_COLORS.textSecondary} />
        ) : (
          <ActivityIndicator color={HB_COLORS.brand} />
        )}
      </View>
      <View style={styles.text}>
        <Text style={styles.title}>{t("form.captureSource.title")}</Text>
        <Text style={styles.hint}>
          {state?.status === "error" ? t(`review.imageErrors.${state.kind}`) : t("form.captureSource.hint")}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    gap: HB_SPACING.sm,
    padding: HB_SPACING.sm,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
  },
  frame: {
    width: 88,
    height: 104,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  image: { width: "100%", height: "100%" },
  text: { flex: 1, minWidth: 0, gap: 4 },
  title: { fontSize: 14, fontWeight: "700", color: HB_COLORS.textPrimary },
  hint: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
});
