// 拍本人半身照：先看要求（只在第一次）→ 对着半身框拍 → 自动检查 → 确认后提交审核。
// 只能现场拍，不提供从相册选。
import { useRef, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { CameraView, useCameraPermissions, type CameraType } from "expo-camera";
import { StatusBar } from "expo-status-bar";
import { useRouter, type Href } from "expo-router";
import { ActivityIndicator, Button, Icon, IconButton, Snackbar, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { EmptyState } from "@/components/ui/EmptyState";
import { AdminScreen } from "@/modules/identity-admin/ui";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { employeeAvatarApi } from "./api";
import { avatarErrorKey } from "./errors";
import { useIntroSeen, useMyAvatar, useSetMyAvatar } from "./hooks";
import { Example, Viewfinder, type EXAMPLES } from "./illustrations";
import { describeCheckPoints, FAILS_BEFORE_MANUAL_REVIEW } from "./logic";
import { prepareCapturedPhoto, type CapturedPhoto } from "./photo";
import { AVATAR_ROUTES } from "./routes";
import type { AvatarCheck } from "./types";
import { Card, CheckLine, HalfBodyPhoto, Notice, SmallPreviews, styles } from "./ui";

/** check 和 error 都为空 = 正在检查。 */
interface Shot {
  photo: CapturedPhoto;
  check: AvatarCheck | null;
  error: unknown;
}

export function EmployeeAvatarCaptureScreen() {
  const { t } = useAppTranslation(["employeeAvatar", "common"]);
  const { data: mine, isLoading, isError, refetch } = useMyAvatar();
  const { seen, markSeen } = useIntroSeen();
  const [showIntro, setShowIntro] = useState<boolean | null>(null);
  const [shot, setShot] = useState<Shot | null>(null);
  const [fails, setFails] = useState(0);
  // 只认最后一次拍的：重拍以后，上一张迟到的检查结果不能盖上来。
  const latest = useRef<CapturedPhoto | null>(null);

  const check = async (photo: CapturedPhoto) => {
    latest.current = photo;
    setShot({ photo, check: null, error: null });
    try {
      const result = await employeeAvatarApi.check(photo.bytes);
      if (latest.current !== photo) return;
      setShot({ photo, check: result, error: null });
      setFails((count) => (result.passed ? 0 : count + 1));
    } catch (error) {
      if (latest.current === photo) setShot({ photo, check: null, error });
    }
  };
  const retake = () => {
    latest.current = null;
    setShot(null);
  };

  if (seen === null || isLoading) {
    return (
      <AdminScreen title={t("capture.title")}>
        <ActivityIndicator style={local.loading} />
      </AdminScreen>
    );
  }
  if (!mine?.enabled) {
    return (
      <AdminScreen title={t("capture.title")}>
        {isError ? (
          <EmptyState title={t("errors.network")} actionLabel={t("common:actions.retry")} onAction={() => void refetch()} />
        ) : (
          <EmptyState title={t("errors.AVATAR_NOT_OPEN")} />
        )}
      </AdminScreen>
    );
  }
  if (shot) return <ConfirmStep shot={shot} fails={fails} onRetake={retake} onCheckAgain={() => void check(shot.photo)} />;
  if (showIntro ?? !seen) {
    return (
      <IntroStep
        onStart={() => {
          markSeen();
          setShowIntro(false);
        }}
      />
    );
  }
  return <CameraStep onShowIntro={() => setShowIntro(true)} onCaptured={check} />;
}

const GOOD_POINTS = ["alone", "facing", "chestUp", "light", "recent"] as const;
const BAD_EXAMPLES: (keyof typeof EXAMPLES)[] = ["faceCovered", "tooFar", "twoPeople", "notAPerson"];

function IntroStep({ onStart }: { onStart: () => void }) {
  const { t } = useAppTranslation("employeeAvatar");
  return (
    <AdminScreen title={t("capture.title")} footer={<Button mode="contained" style={local.wide} onPress={onStart}>{t("capture.openCamera")}</Button>}>
      <ScrollView contentContainerStyle={styles.page}>
        <Card>
          <View style={styles.row}>
            <View style={[local.example, local.goodExample]}><Example name="good" /></View>
            <View style={styles.grow}>
              <Text style={styles.cardTitle}>{t("capture.goodTitle")}</Text>
              {GOOD_POINTS.map((point) => <CheckLine key={point} kind="ok" text={t(`capture.good.${point}`)} />)}
            </View>
          </View>
        </Card>
        <Card title={t("capture.badTitle")}>
          <View style={local.badRow}>
            {BAD_EXAMPLES.map((name) => (
              <View key={name} style={local.bad}>
                <View style={[local.example, local.badExample]}><Example name={name} /></View>
                <Text style={local.badText}>{t(`capture.bad.${name}`)}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.hint}>{t("capture.allowed")}</Text>
        </Card>
        <Notice tone="blue" icon="shield-check-outline" title={t("capture.purposeTitle")} body={t("capture.purpose")} />
      </ScrollView>
    </AdminScreen>
  );
}

function CameraStep({ onShowIntro, onCaptured }: { onShowIntro: () => void; onCaptured: (photo: CapturedPhoto) => void }) {
  const { t } = useAppTranslation(["employeeAvatar", "common"]);
  const goBack = useLeave();
  const window = useWindowDimensions();
  const camera = useRef<CameraView | null>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [facing, setFacing] = useState<CameraType>("front");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  if (permission && !permission.granted) {
    return (
      <AdminScreen title={t("capture.title")}>
        <EmptyState
          title={t("camera.permissionTitle")}
          description={t("camera.permissionBody")}
          actionLabel={t(permission.canAskAgain ? "camera.allow" : "camera.openSettings")}
          onAction={() => void (permission.canAskAgain ? requestPermission() : Linking.openSettings())}
        />
      </AdminScreen>
    );
  }

  const capture = async () => {
    if (busy || !ready) return;
    setBusy(true);
    try {
      const picture = await camera.current?.takePictureAsync({ quality: 1 });
      if (!picture?.uri) throw new Error("Camera returned no photo.");
      onCaptured(await prepareCapturedPhoto(picture.uri));
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };

  // 画面固定 3:4；矮屏和平板上按高度收窄，给底下的按钮留位置。
  const width = Math.min(window.width, ((window.height - 280) * 3) / 4);
  return (
    <SafeAreaView style={local.dark}>
      <StatusBar style="light" />
      <View style={local.darkHeader}>
        <IconButton icon="close" iconColor={HB_COLORS.white} accessibilityLabel={t("common:actions.close")} onPress={goBack} />
        <Text style={local.darkTitle} accessibilityRole="header">{t("camera.title")}</Text>
        <View style={local.headerSpace} />
      </View>
      <View style={[local.finder, { width, height: (width * 4) / 3 }]}>
        {permission?.granted ? (
          <CameraView ref={camera} style={StyleSheet.absoluteFill} facing={facing} ratio="4:3" onCameraReady={() => setReady(true)} />
        ) : null}
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <Viewfinder />
          <Text style={local.tip}>{t("camera.tip")}</Text>
        </View>
      </View>
      <View style={local.controls}>
        <CameraTool icon="help-circle-outline" label={t("camera.requirements")} disabled={busy} onPress={onShowIntro} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("camera.shoot")}
          accessibilityState={{ disabled: busy || !ready, busy }}
          disabled={busy || !ready}
          onPress={() => void capture()}
          style={({ pressed }) => [local.shutter, (pressed || busy) && local.dim]}
        >
          {busy ? <ActivityIndicator color={HB_COLORS.white} /> : <View style={local.shutterInner} />}
        </Pressable>
        <CameraTool
          icon="camera-flip-outline"
          label={t("camera.flip")}
          disabled={busy}
          onPress={() => setFacing((current) => (current === "front" ? "back" : "front"))}
        />
      </View>
      <Text style={local.liveOnly}>{t("camera.liveOnly")}</Text>
      <Snackbar visible={failed} duration={3000} onDismiss={() => setFailed(false)}>{t("camera.failed")}</Snackbar>
    </SafeAreaView>
  );
}

function CameraTool({ icon, label, disabled, onPress }: { icon: string; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={[local.tool, disabled && local.dim]}>
      <Icon source={icon} size={28} color={HB_COLORS.white} />
      <Text style={local.toolText} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

function ConfirmStep({ shot: { photo, check, error }, fails, onRetake, onCheckAgain }: {
  shot: Shot;
  fails: number;
  onRetake: () => void;
  onCheckAgain: () => void;
}) {
  const { t } = useAppTranslation(["employeeAvatar", "common"]);
  const router = useRouter();
  const setMine = useSetMyAvatar();
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<unknown>(null);

  const submit = async (forceReview: boolean) => {
    if (submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      setMine(await employeeAvatarApi.submit(photo.bytes, forceReview));
      // 从个人信息进来的退回那一页，从别处进来的换成那一页：交完就能看到审核进度。
      router.dismissTo(AVATAR_ROUTES.profile as Href);
    } catch (reason) {
      setSubmitError(reason);
      setSubmitting(false);
    }
  };

  const failed = check?.passed === false;
  const checking = !check && !error;
  const canForce = failed && fails >= FAILS_BEFORE_MANUAL_REVIEW;
  return (
    <AdminScreen
      title={t("confirm.title")}
      onBack={submitting ? () => undefined : onRetake}
      footer={
        <>
          <View style={styles.footer}>
            <Button mode={check?.passed || error ? "outlined" : "contained"} style={styles.button} disabled={submitting || checking} onPress={onRetake}>
              {t("confirm.retake")}
            </Button>
            {check?.passed ? (
              <Button mode="contained" style={styles.mainButton} loading={submitting} disabled={submitting} onPress={() => void submit(false)}>
                {t("confirm.submit")}
              </Button>
            ) : null}
            {error ? <Button mode="contained" style={styles.mainButton} onPress={onCheckAgain}>{t("common:actions.retry")}</Button> : null}
          </View>
          {canForce ? (
            <Button mode="text" loading={submitting} disabled={submitting} onPress={() => void submit(true)}>{t("confirm.forceReview")}</Button>
          ) : null}
        </>
      }
    >
      <ScrollView contentContainerStyle={styles.page}>
        {submitError ? <Notice tone="red" icon="alert-circle-outline" title={t("confirm.submitFailed")} body={t(avatarErrorKey(submitError))} /> : null}
        {check?.passed ? (
          <Card>
            <View style={styles.row}>
              <HalfBodyPhoto uri={photo.previewUri} width={186} label={t("photoLabel")} />
              <View style={styles.grow}>
                <Text style={[styles.hint, local.previewTitle]}>{t("confirm.othersSee")}</Text>
                <SmallPreviews uri={check.thumbUri} roundLabel={t("confirm.inLists")} squareLabel={t("confirm.inChat")} />
              </View>
            </View>
          </Card>
        ) : (
          <View style={local.centred}>
            <HalfBodyPhoto uri={photo.previewUri} width={246} label={t("photoLabel")} borderColor={failed ? "#F04438" : undefined} busy={checking} />
          </View>
        )}
        <View accessibilityLiveRegion="polite" style={local.result}>
          {checking ? <Text style={[styles.hint, local.centredText]}>{t("confirm.checking")}</Text> : null}
          {error ? <Notice tone="red" icon="wifi-off" title={t("confirm.checkFailed")} body={t(avatarErrorKey(error))} /> : null}
          {check?.passed ? (
            check.autoChecked ? (
              <Notice tone="green" icon="check-circle" title={t("confirm.passedTitle")} body={t("confirm.passed")} />
            ) : (
              <Notice tone="amber" icon="information-outline" title={t("confirm.uncheckedTitle")} body={t("confirm.unchecked")} />
            )
          ) : null}
          {failed ? (
            <Notice
              tone="red"
              icon="close-circle-outline"
              title={t(`issues.${check.issues[0] ?? "NoFace"}.title`)}
              body={t(`issues.${check.issues[0] ?? "NoFace"}.fix`)}
            />
          ) : null}
        </View>
        {failed && check.issues[0] !== "NoFace" ? (
          <Card>
            {describeCheckPoints(check.issues).map(({ point, ok }) => (
              <CheckLine key={point} kind={ok ? "ok" : "bad"} text={t(`checkPoints.${point}.${ok ? "ok" : "bad"}`)} />
            ))}
          </Card>
        ) : null}
        {check?.passed ? (
          <Card title={t("confirm.nextTitle")}>
            {(["review", "noMatching"] as const).map((item) => (
              <View key={item} style={local.next}>
                <Text style={local.nextTitle}>{t(`confirm.next.${item}`)}</Text>
                <Text style={styles.hint}>{t(`confirm.next.${item}Hint`)}</Text>
              </View>
            ))}
          </Card>
        ) : null}
      </ScrollView>
    </AdminScreen>
  );
}

function useLeave() {
  const router = useRouter();
  return () => (router.canGoBack() ? router.back() : router.replace(AVATAR_ROUTES.profile as Href));
}

const local = StyleSheet.create({
  loading: { marginTop: HB_SPACING.xl },
  wide: { borderRadius: 8 },
  example: { borderRadius: 8, overflow: "hidden" },
  goodExample: { borderColor: "#17B26A", borderWidth: 2, height: 168, width: 126 },
  badExample: { aspectRatio: 3 / 4, borderColor: "#FDA29B", borderWidth: 1.5 },
  badRow: { flexDirection: "row", gap: HB_SPACING.xs },
  bad: { flex: 1, gap: 4 },
  badText: { color: HB_COLORS.danger, fontSize: 12, fontWeight: "600", lineHeight: 16, textAlign: "center" },
  dark: { backgroundColor: "#0B0F17", flex: 1 },
  darkHeader: { alignItems: "center", flexDirection: "row", minHeight: 52 },
  darkTitle: { color: HB_COLORS.white, flex: 1, fontSize: 17, fontWeight: "700", textAlign: "center" },
  headerSpace: { width: 52 },
  finder: { alignSelf: "center", backgroundColor: "#1D2430", overflow: "hidden" },
  tip: { alignSelf: "center", backgroundColor: "rgba(11,15,23,0.72)", borderRadius: 18, color: HB_COLORS.white, fontSize: 15, fontWeight: "600", overflow: "hidden", paddingHorizontal: 16, paddingVertical: 8, position: "absolute", top: 12 },
  controls: { alignItems: "center", flex: 1, flexDirection: "row", justifyContent: "space-around", minHeight: 92, paddingHorizontal: 26 },
  tool: { alignItems: "center", gap: 2, minHeight: 48, width: 92 },
  toolText: { color: HB_COLORS.white, fontSize: 12 },
  shutter: { alignItems: "center", borderColor: HB_COLORS.white, borderRadius: 38, borderWidth: 4, height: 76, justifyContent: "center", width: 76 },
  shutterInner: { backgroundColor: HB_COLORS.white, borderRadius: 30, height: 60, width: 60 },
  dim: { opacity: 0.5 },
  liveOnly: { color: "#CBD2DC", fontSize: 12.5, paddingBottom: HB_SPACING.xs, textAlign: "center" },
  centred: { alignItems: "center" },
  centredText: { textAlign: "center" },
  result: { gap: HB_SPACING.sm },
  previewTitle: { fontWeight: "600", textAlign: "center" },
  next: { paddingVertical: 3 },
  nextTitle: { color: HB_COLORS.textPrimary, fontSize: 14, fontWeight: "600", lineHeight: 20 },
});
