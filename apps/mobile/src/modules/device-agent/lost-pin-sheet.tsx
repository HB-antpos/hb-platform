// 看丢失平板的解锁 PIN（底部弹层，要 ViewLostPin）。
// 点「显示 PIN」才向主后台要（每看一次都记录），显示 30 秒就清；关弹层、离开页面、App 进后台也立刻清，晚到的结果丢掉。
// PIN 只在 createDeviceAgentLostPinViewer 和本组件的 state 里：不进查询缓存、不落本机、不进剪贴板、不写日志。
// 没有做防截屏：员工 App 没有现成的防截屏模块，加一个要动原生层，走不了 OTA。
import { useEffect, useRef, useState } from "react";
import { AppState, Platform, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { fetchDeviceAgentLostPin } from "./api";
import { formatDeviceAgentUnlockCode, resolveDeviceAgentErrorKey } from "./logic";
import { createDeviceAgentLostPinViewer, type DeviceAgentLostPinState, type DeviceAgentLostPinViewer } from "./lost-logic";
import { DEVICE_AGENT_ERROR_KEYS, formatDeviceAgentTitle } from "./presentation";
import type { DeviceAgentDevice } from "./types";
import { ActionButton, HintText } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

export function LostPinSheet({
  visible,
  device,
  caseId,
  t,
  onDismiss,
}: {
  visible: boolean;
  device: DeviceAgentDevice;
  caseId: number;
  t: Translate;
  onDismiss: () => void;
}) {
  return (
    <BusinessSheet
      visible={visible}
      title={t("lost.pin.title")}
      subtitle={t("lost.sheet.subtitle", { store: device.storeCode, device: device.serialNumber || formatDeviceAgentTitle(device) })}
      onDismiss={onDismiss}
    >
      <LostPinContent key={caseId} caseId={caseId} t={t} />
    </BusinessSheet>
  );
}

function LostPinContent({ caseId, t }: { caseId: number; t: Translate }) {
  const viewerRef = useRef<DeviceAgentLostPinViewer | null>(null);
  const [state, setState] = useState<DeviceAgentLostPinState>({ status: "idle" });

  useEffect(() => {
    const viewer = createDeviceAgentLostPinViewer({
      fetchPin: (signal) => fetchDeviceAgentLostPin(caseId, signal),
      onChange: setState,
    });
    viewerRef.current = viewer;
    // 进后台（含切换 App 时的快照、锁屏）就清：PIN 不能留在系统的最近任务画面里。
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") viewer.hide();
    });
    return () => {
      subscription.remove();
      viewerRef.current = null;
      viewer.dispose();
    };
  }, [caseId]);

  const reveal = () => void viewerRef.current?.reveal();

  return (
    <View style={styles.body}>
      <HintText>{t("lost.pin.intro")}</HintText>
      {state.status === "visible" ? (
        <>
          <View style={styles.codeBox} accessible accessibilityLabel={`${t("lost.pin.title")} ${state.pin.split("").join(" ")}`}>
            {/* 不可选中：选中复制会把 PIN 留在剪贴板里。 */}
            <Text style={styles.code}>{formatDeviceAgentUnlockCode(state.pin)}</Text>
            <PinCountdown hideAtMs={state.hideAtMs} t={t} />
          </View>
          {state.pinAppliedAtUtc ? null : <HintText tone="warn">{t("lost.pin.notApplied")}</HintText>}
          <HintText>{t("lost.pin.onlyUnlock")}</HintText>
          <ActionButton label={t("lost.pin.hide")} icon="eye-off-outline" onPress={() => viewerRef.current?.hide()} />
        </>
      ) : (
        <>
          {state.status === "hidden" ? <Text style={styles.hidden}>{t("lost.pin.hidden")}</Text> : null}
          {state.status === "failed" ? (
            <HintText tone="danger">{t(resolveDeviceAgentErrorKey(state.error, "deviceAgent:lost.pin.failed", DEVICE_AGENT_ERROR_KEYS))}</HintText>
          ) : null}
          <ActionButton
            label={t(state.status === "hidden" ? "lost.pin.again" : "lost.pin.show")}
            icon="eye-outline"
            variant="primary"
            loading={state.status === "loading"}
            onPress={reveal}
          />
        </>
      )}
    </View>
  );
}

/** 还剩几秒：只管显示，到点清 PIN 由 createDeviceAgentLostPinViewer 负责。 */
function PinCountdown({ hideAtMs, t }: { hideAtMs: number; t: Translate }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <Text style={styles.countdown}>{t("lost.pin.countdown", { count: Math.max(0, Math.ceil((hideAtMs - now) / 1000)) })}</Text>;
}

const styles = StyleSheet.create({
  body: { gap: HB_SPACING.xs, paddingBottom: HB_SPACING.sm },
  codeBox: {
    gap: 2,
    marginTop: HB_SPACING.xxs,
    paddingVertical: HB_SPACING.sm,
    paddingHorizontal: 14,
    borderRadius: HB_RADIUS.surface,
    borderWidth: 1,
    borderColor: "#C9DDFD",
    backgroundColor: "#F0F6FF",
    alignItems: "center",
  },
  code: {
    fontSize: 36,
    lineHeight: 46,
    fontWeight: "700",
    letterSpacing: 6,
    color: HB_COLORS.textPrimary,
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    fontVariant: ["tabular-nums"],
  },
  countdown: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  hidden: { fontSize: 14, lineHeight: 21, color: HB_COLORS.textPrimary },
});
