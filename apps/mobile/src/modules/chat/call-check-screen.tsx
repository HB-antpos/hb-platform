// 来电检查：锁屏收不到来电时看这里。哪一项没开就点右边去开，再试响一次。
import { useCallback, useEffect, useState } from "react";
import { AppState, Linking, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import * as ImagePicker from "expo-image-picker";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button, Snackbar } from "react-native-paper";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import HBCall from "../../../modules/hb-intercom/src/HBCallModule";
import type { IconName } from "./call-parts";
import { testRingThisPhone } from "./call-runtime";
import { useGoBack } from "./manage-page";
import { ChatHeader, ChatPage } from "./ui";
import { useCanCall } from "./use-call";

type CheckKey = "notifications" | "fullScreen" | "microphone" | "camera" | "battery";

const ICONS: Record<CheckKey, IconName> = {
  notifications: "bell-outline",
  fullScreen: "cellphone-screenshot",
  microphone: "microphone-outline",
  camera: "video-outline",
  battery: "battery-heart-variant",
};

export function CallCheckScreen() {
  const { t } = useAppTranslation("chat");
  const canCall = useCanCall();
  return (
    <ChatPage>
      <ChatHeader title={t("call.check.title")} subtitle={t("call.check.hint")} onBack={useGoBack()} />
      {canCall ? <Checks /> : <EmptyState title={t("notAllowed")} />}
    </ChatPage>
  );
}

function Checks() {
  const { t } = useAppTranslation("chat");
  const [checks, setChecks] = useState<{ key: CheckKey; on: boolean }[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const refresh = useCallback(async () => {
    const [microphone, camera, ring] = await Promise.all([
      getRecordingPermissionsAsync(),
      ImagePicker.getCameraPermissionsAsync(),
      HBCall?.getRingChecks?.() ?? null,
    ]);
    // 通知、全屏来电、省电这三项只有安卓要管；苹果的来电界面由系统出，不用开什么。
    setChecks([
      ...(ring ? ([{ key: "notifications", on: ring.notifications }, { key: "fullScreen", on: ring.fullScreen }] as const) : []),
      { key: "microphone", on: microphone.granted },
      { key: "camera", on: camera.granted },
      ...(ring ? ([{ key: "battery", on: ring.battery }] as const) : []),
    ]);
  }, []);

  // 去系统设置里打开以后回来，要马上变成「已开」。
  useEffect(() => {
    void refresh().catch(() => undefined);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh().catch(() => undefined);
    });
    return () => subscription.remove();
  }, [refresh]);

  const fix = async (key: CheckKey) => {
    try {
      if (key === "microphone" || key === "camera") {
        const [read, ask] =
          key === "microphone"
            ? [getRecordingPermissionsAsync, requestRecordingPermissionsAsync]
            : [ImagePicker.getCameraPermissionsAsync, ImagePicker.requestCameraPermissionsAsync];
        // 以前点过「不允许」，系统不会再问，只能去设置里开。
        if ((await read()).canAskAgain) await ask();
        else await Linking.openSettings();
      } else {
        await HBCall?.openRingSetting?.(key);
      }
      await refresh();
    } catch {
      setMessage(t("errors.generic"));
    }
  };

  const ring = async () => {
    setBusy(true);
    const errorKey = await testRingThisPhone();
    setBusy(false);
    setMessage(t(errorKey ?? "call.check.testStarted"));
  };

  return (
    <>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.card}>
          {checks.map(({ key, on }, index) => (
            <View key={key} style={[styles.row, index > 0 && styles.divider]}>
              <MaterialCommunityIcons name={ICONS[key]} size={22} color={HB_COLORS.textSecondary} />
              <View style={styles.body}>
                <Text style={styles.label}>{t(`call.check.${key}`)}</Text>
                {on ? null : <Text style={styles.hint}>{t(`call.check.${key}Hint`)}</Text>}
              </View>
              {on ? (
                <View style={styles.on}>
                  <MaterialCommunityIcons name="check-circle" size={18} color={HB_COLORS.success} />
                  <Text style={styles.onText}>{t("call.check.on")}</Text>
                </View>
              ) : (
                <Button mode="contained" compact style={styles.button} onPress={() => void fix(key)} accessibilityLabel={`${t("call.check.open")}, ${t(`call.check.${key}`)}`}>
                  {t("call.check.open")}
                </Button>
              )}
            </View>
          ))}
        </View>
        <View style={[styles.card, styles.row]}>
          <MaterialCommunityIcons name="phone-ring-outline" size={22} color={HB_COLORS.textSecondary} />
          <View style={styles.body}>
            <Text style={styles.label}>{t("call.check.test")}</Text>
            <Text style={styles.hint}>{t("call.check.testHint")}</Text>
          </View>
          <Button mode="contained" compact style={styles.button} loading={busy} disabled={busy} onPress={() => void ring()}>{t("call.check.testStart")}</Button>
        </View>
        <Text style={styles.footnote}>{t(Platform.OS === "ios" ? "call.check.footnoteIos" : "call.check.footnote")}</Text>
      </ScrollView>
      <Snackbar visible={Boolean(message)} duration={4000} onDismiss={() => setMessage("")}>{message}</Snackbar>
    </>
  );
}

const styles = StyleSheet.create({
  content: { gap: HB_SPACING.sm, padding: HB_SPACING.md },
  card: { borderRadius: HB_RADIUS.surface, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, backgroundColor: HB_COLORS.white },
  row: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 60, paddingHorizontal: HB_SPACING.md, paddingVertical: HB_SPACING.xs },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HB_COLORS.outline },
  body: { flex: 1, minWidth: 0, gap: 2 },
  label: { fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  hint: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  on: { flexDirection: "row", alignItems: "center", gap: 4 },
  onText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.success },
  button: { minWidth: 64, borderRadius: 8 },
  footnote: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textSecondary },
});
