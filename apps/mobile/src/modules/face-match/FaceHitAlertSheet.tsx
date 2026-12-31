// 「疑似匹配」照片弹层（敏感生物识别信息）：左边名单原始照片，右边当前抓拍照片。
//
// 约定与 ReviewTaskModal / CaptureResultDetail 相同（由 source-contract 测试守住）：
// 1. 图片只以 base64 data URI 的形式存在于本组件 state 里，不写磁盘缓存、不进 react-query、不进日志；卸载时立即丢弃
//    （应用离开前台时由宿主卸载本组件），iOS 系统缓存文件另由清理器删除；
// 2. 不显示姓名、名单类别与事件经过；相似度旁固定写「不等于是同一个人的概率」；
// 3. 能不能判断只看服务端 canReview；判断前再确认一步；没有判断权限的人只有「知道了」。
//
// 用绝对定位的 View 而不是原生 Modal：iOS 上已有 Modal 时再开一个会弹不出来；也不会抢走扫码输入框的焦点。
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, Image, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button, IconButton, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { faceMatchApi } from "./api";
import { formatCaptureFullTime } from "./capture-logic";
import { extractHttpStatus } from "./errors";
import { resolveReadOnlyReason } from "./hit-alert-logic";
import { createReviewImageScrubber } from "./http-cache-scrub-runtime";
import { CAPTURE_SLOT, createReviewImageSession, referenceSlot, type ReviewImageSession, type ReviewImageState, type ReviewImageStates } from "./image-session";
import { BAND_LABEL_KEYS, canStepReference, stepReferenceIndex } from "./review-logic";
import { useFaceErrorMessage } from "./shared";
import type { FaceHitDetail, FaceHitResult, FaceReviewVerdict } from "./types";
import { MONO, Notice, Tag } from "./ui";

interface Props {
  hit: FaceHitResult;
  detail: FaceHitDetail;
  /** 收起，仍是未读。 */
  onLater: () => void;
  /** 只有接收权限的人点「知道了」：标记已读并收起。 */
  onAcknowledge: () => void;
  /** 已有结论（自己提交的，或同事先处理了）：标记已读，弹层留着显示结果。 */
  onConcluded: () => void;
}

type Outcome = { tone: "success" | "info"; text: string };

export function FaceHitAlertSheet({ hit, detail, onLater, onAcknowledge, onConcluded }: Props) {
  const { t } = useAppTranslation(["faceMatch", "common"]);
  const describeError = useFaceErrorMessage();
  const insets = useSafeAreaInsets();
  const [states, setStates] = useState<ReviewImageStates>(() => new Map());
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const [referenceIndex, setReferenceIndex] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [zoomSlot, setZoomSlot] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<FaceReviewVerdict | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const sessionRef = useRef<ReviewImageSession | null>(null);

  const { taskId } = hit;
  const referenceCount = detail.targetPhotoCount;

  useEffect(() => {
    const scrubber = createReviewImageScrubber();
    const session = createReviewImageSession({
      referenceCount,
      fetchCapture: (signal) => scrubber.wrap(() => faceMatchApi.fetchHitImage(taskId, signal)),
      fetchReference: (index, signal) => scrubber.wrap(() => faceMatchApi.fetchHitReferenceImage(taskId, index, signal)),
      onChange: setStates,
    });
    sessionRef.current = session;
    void session.start();
    return () => {
      session.dispose();
      void scrubber.release();
      sessionRef.current = null;
      setStates(new Map());
    };
  }, [taskId, referenceCount, attempt]);

  const dismiss = () => {
    if (submitting) return;
    if (zoomSlot) setZoomSlot(null);
    else onLater();
  };
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      dismissRef.current();
      return true;
    });
    return () => subscription.remove();
  }, []);

  // 任一张没加载出来：点一下，两张一起重新取。
  const retry = () => {
    setBroken(new Set());
    setReferenceIndex(0);
    setAttempt((value) => value + 1);
  };
  const selectReference = (delta: -1 | 1) => {
    const next = stepReferenceIndex(referenceIndex, referenceCount, delta);
    setReferenceIndex(next);
    void sessionRef.current?.loadReference(next);
  };
  const submit = (verdict: FaceReviewVerdict) => {
    setSubmitting(true);
    setErrorText(null);
    faceMatchApi
      .reviewTask(taskId, verdict)
      .then(() => {
        setOutcome({ tone: "success", text: t(verdict === "match" ? "review.submittedMatch" : "review.submittedNotMatch") });
        onConcluded();
      })
      .catch((error: unknown) => {
        // 409：同事先处理了，或已超过 30 分钟由系统确认。结果在命中详情里看。
        if (extractHttpStatus(error) === 409) {
          setOutcome({ tone: "info", text: t("hitAlert.alreadyHandled") });
          onConcluded();
        } else {
          setErrorText(describeError(error));
        }
      })
      .finally(() => {
        setConfirming(null);
        setSubmitting(false);
      });
  };

  const referenceKey = referenceSlot(referenceIndex);
  // 补弹的旧命中多半已由系统自动确认或同事处理过：提示写清是哪一种，而不是一律写成没有权限。
  const readOnlyReason = resolveReadOnlyReason(hit);
  const readOnlyText =
    readOnlyReason === "autoConfirmed"
      ? t("hitAlert.autoConfirmed")
      : readOnlyReason === "reviewed"
        ? t("hitAlert.reviewed")
        : readOnlyReason === "noPermission"
          ? t("hitAlert.viewOnly")
          : null;
  const photo = (slot: string, alt: string, large = false) => (
    <PhotoSlot
      key={`${slot}-${attempt}`}
      state={states.get(slot)}
      isBroken={broken.has(slot)}
      alt={alt}
      large={large}
      onBroken={() => setBroken((current) => new Set(current).add(slot))}
      onRetry={retry}
      onPress={() => setZoomSlot(large ? null : slot)}
    />
  );

  return (
    <View style={styles.root} accessibilityViewIsModal>
      <Pressable style={styles.scrim} accessibilityLabel={t("hitAlert.later")} onPress={dismiss} />
      <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, HB_SPACING.sm) }]}>
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text style={styles.title} accessibilityRole="header">
              {t("hitAlert.title")}
            </Text>
            <Text style={styles.muted}>{`${hit.storeName ?? hit.storeCode} · ${hit.cameraId}`}</Text>
          </View>
          <IconButton icon="close" accessibilityLabel={t("hitAlert.later")} disabled={submitting} onPress={dismiss} style={styles.headerClose} />
        </View>

        {/* 结束后不再显示照片，只留结果。 */}
        {outcome ? (
          <Notice tone={outcome.tone} text={outcome.text} />
        ) : (
          <ScrollView style={styles.scroll} contentContainerStyle={styles.body}>
            <View style={styles.pair}>
              <View style={styles.column}>
                <Text style={styles.columnTitle}>{t("hitAlert.referenceTitle")}</Text>
                {referenceCount > 0 ? photo(referenceKey, t("hitAlert.referenceTitle")) : <Notice tone="warning" text={t("review.noReference")} />}
                {referenceCount > 1 ? (
                  <View style={styles.referenceNav}>
                    <IconButton icon="chevron-left" size={20} accessibilityLabel={t("review.referencePrev")} disabled={!canStepReference(referenceIndex, referenceCount, -1)} onPress={() => selectReference(-1)} />
                    <Text style={[styles.muted, MONO]}>{`${referenceIndex + 1} / ${referenceCount}`}</Text>
                    <IconButton icon="chevron-right" size={20} accessibilityLabel={t("review.referenceNext")} disabled={!canStepReference(referenceIndex, referenceCount, 1)} onPress={() => selectReference(1)} />
                  </View>
                ) : null}
              </View>
              <View style={styles.column}>
                <Text style={styles.columnTitle}>{t("hitAlert.captureTitle")}</Text>
                {photo(CAPTURE_SLOT, t("hitAlert.captureTitle"))}
                <Text style={[styles.muted, MONO]}>{formatCaptureFullTime(hit.capturedAtUtc)}</Text>
              </View>
            </View>
            <View style={styles.similarityRow}>
              <Text style={[styles.similarity, MONO]}>{t("capture.detail.hitSimilarity", { percent: hit.scorePercent })}</Text>
              <Tag label={t(BAND_LABEL_KEYS[hit.band])} tone={hit.band === "high" ? "danger" : "warning"} />
              <Text style={styles.muted}>{t("hitAlert.notProbability")}</Text>
            </View>
            {readOnlyText ? <Notice text={readOnlyText} /> : null}
            {errorText ? <Notice tone="danger" text={errorText} /> : null}
          </ScrollView>
        )}

        {outcome || !hit.canReview ? (
          <Button mode="contained" onPress={outcome ? onLater : onAcknowledge}>
            {t("hitAlert.gotIt")}
          </Button>
        ) : confirming ? (
          <>
            <Text style={styles.confirmTitle}>{t(confirming === "match" ? "review.confirmMatch.title" : "review.confirmNotMatch.title")}</Text>
            <Text style={styles.muted}>
              {confirming === "match" ? t("review.confirmMatch.content", { percent: hit.scorePercent }) : t("review.confirmNotMatch.content")}
            </Text>
            <View style={styles.actions}>
              <Button style={styles.action} mode="outlined" disabled={submitting} onPress={() => setConfirming(null)}>
                {t("review.confirmBack")}
              </Button>
              <Button style={styles.action} mode="contained" loading={submitting} disabled={submitting} onPress={() => submit(confirming)}>
                {t("review.confirmOk")}
              </Button>
            </View>
          </>
        ) : (
          <>
            <View style={styles.actions}>
              <Button style={styles.action} mode="outlined" onPress={() => setConfirming("notMatch")}>
                {t("review.verdict.notMatch")}
              </Button>
              <Button style={styles.action} mode="contained" onPress={() => setConfirming("match")}>
                {t("review.verdict.match")}
              </Button>
            </View>
            <Button onPress={onLater}>{t("hitAlert.later")}</Button>
          </>
        )}
      </View>

      {zoomSlot && !outcome ? (
        <View style={[styles.zoom, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <IconButton icon="close" iconColor={HB_COLORS.white} accessibilityLabel={t("review.close")} onPress={() => setZoomSlot(null)} style={styles.close} />
          {photo(zoomSlot, t(zoomSlot === CAPTURE_SLOT ? "hitAlert.captureTitle" : "hitAlert.referenceTitle"), true)}
        </View>
      ) : null}
    </View>
  );
}

/** 单张照片：Image 的 uri 永远是内存里的 data URI，不是后端地址。 */
function PhotoSlot({
  state,
  isBroken,
  alt,
  large,
  onBroken,
  onRetry,
  onPress,
}: {
  state: ReviewImageState | undefined;
  isBroken: boolean;
  alt: string;
  large: boolean;
  onBroken: () => void;
  onRetry: () => void;
  onPress: () => void;
}) {
  const { t } = useAppTranslation("faceMatch");
  const boxStyle = large ? styles.imageLarge : styles.imageBox;
  if (!state || state.status === "loading") {
    return (
      <View style={[boxStyle, styles.center]} accessibilityLabel={t("review.loadingImage")}>
        <ActivityIndicator color={large ? HB_COLORS.white : HB_COLORS.brand} />
      </View>
    );
  }
  if (state.status === "error" || isBroken) {
    const kind = state.status === "error" ? state.kind : "failed";
    // 只有临时失败才值得重试；没权限、已清理的说明原因即可。
    const retryable = kind === "failed";
    return (
      <Pressable accessibilityRole={retryable ? "button" : undefined} disabled={!retryable} onPress={onRetry} style={[boxStyle, styles.center]}>
        <MaterialCommunityIcons name={retryable ? "refresh" : "image-off-outline"} size={26} color={HB_COLORS.textSecondary} />
        <Text style={styles.imageErrorText}>{retryable ? t("hitAlert.photoRetry") : t(`review.imageErrors.${kind}`)}</Text>
      </Pressable>
    );
  }
  return (
    <Pressable accessibilityRole="imagebutton" accessibilityLabel={alt} onPress={onPress} style={boxStyle}>
      <Image source={{ uri: state.uri }} resizeMode="contain" fadeDuration={0} style={styles.image} onError={onBroken} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // 低于账号切换面板（900），高于页面与底部导航。
  root: { ...StyleSheet.absoluteFill, zIndex: 800, elevation: 800, justifyContent: "flex-end" },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(16,24,40,0.45)" },
  sheet: {
    maxHeight: "92%",
    width: "100%",
    maxWidth: 640,
    alignSelf: "center",
    paddingHorizontal: HB_SPACING.md,
    paddingTop: HB_SPACING.md,
    gap: HB_SPACING.sm,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    backgroundColor: HB_COLORS.white,
  },
  header: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.xs },
  headerText: { flex: 1, gap: 2 },
  title: { fontSize: 19, fontWeight: "700", color: HB_COLORS.textPrimary },
  headerClose: { margin: 0 },
  close: { margin: 0, alignSelf: "flex-end" },
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: { gap: HB_SPACING.sm },
  pair: { flexDirection: "row", gap: HB_SPACING.sm },
  column: { flex: 1, gap: 6 },
  columnTitle: { fontSize: 13, fontWeight: "700", color: HB_COLORS.textPrimary },
  imageBox: { width: "100%", aspectRatio: 3 / 4, borderRadius: HB_RADIUS.control, overflow: "hidden", backgroundColor: HB_COLORS.surfaceMuted },
  imageLarge: { flex: 1, width: "100%" },
  image: { width: "100%", height: "100%" },
  center: { alignItems: "center", justifyContent: "center", gap: 6, padding: HB_SPACING.xs },
  imageErrorText: { fontSize: 12, textAlign: "center", color: HB_COLORS.textSecondary },
  referenceNav: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  similarityRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: HB_SPACING.xs },
  similarity: { fontSize: 16, fontWeight: "700", color: HB_COLORS.textPrimary },
  muted: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  confirmTitle: { fontSize: 15, fontWeight: "700", color: HB_COLORS.textPrimary },
  actions: { flexDirection: "row", gap: HB_SPACING.xs },
  action: { flex: 1 },
  zoom: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.94)" },
});
