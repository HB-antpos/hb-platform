// 生成锁机应答码（底部弹层）：店员念平板上的 8 位口令 → 选动作 → 生成 8 位数字应答码念回去。
// 应答码只放在这个弹层的组件状态里：弹层关掉内容就卸载，码随之丢弃，不进查询缓存、不落本机存储。
import { useState } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { HelperText, Icon, Text, TextInput } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { createDeviceAgentKioskUnlockCode } from "./api";
import {
  DEVICE_AGENT_KIOSK_UNLOCK_ACTIONS,
  formatDeviceAgentUnlockCode,
  getDeviceAgentErrorCode,
  normalizeDeviceAgentKioskChallenge,
  resolveDeviceAgentErrorKey,
} from "./logic";
import { DEVICE_AGENT_ERROR_KEYS } from "./presentation";
import type { DeviceAgentDevice, DeviceAgentKioskUnlockAction } from "./types";
import { ActionButton, HintText, deviceAgentStyles } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

export function UnlockCodeSheet({
  visible,
  device,
  t,
  onDismiss,
}: {
  visible: boolean;
  device: DeviceAgentDevice;
  t: Translate;
  onDismiss: () => void;
}) {
  return (
    <BusinessSheet
      visible={visible}
      title={t("unlock.title")}
      subtitle={t("unlockSheet.intro", { store: device.storeCode })}
      onDismiss={onDismiss}
    >
      <UnlockCodeForm device={device} t={t} onDone={onDismiss} />
    </BusinessSheet>
  );
}

interface UnlockResult {
  code: string;
  challenge: string;
  action: DeviceAgentKioskUnlockAction;
}

function UnlockCodeForm({ device, t, onDone }: { device: DeviceAgentDevice; t: Translate; onDone: () => void }) {
  const [challenge, setChallenge] = useState("");
  const [action, setAction] = useState<DeviceAgentKioskUnlockAction>("maintenance15");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<UnlockResult | null>(null);
  const [copied, setCopied] = useState(false);

  const generate = async () => {
    const trimmed = challenge.trim();
    const normalized = normalizeDeviceAgentKioskChallenge(trimmed);
    if (!trimmed) {
      setFieldError(t("unlock.challengeRequired"));
      return;
    }
    if (!normalized) {
      setFieldError(t("unlock.challengeInvalid"));
      return;
    }
    setFieldError(null);
    setSubmitError(null);
    setSubmitting(true);
    try {
      const code = await createDeviceAgentKioskUnlockCode(device.deviceId, normalized, action);
      setResult({ code, challenge: normalized, action });
      setCopied(false);
    } catch (error) {
      // 口令 / 动作不对单独提示（与网页端一致），其余按错误码，最后回退到通用失败。
      setSubmitError(
        getDeviceAgentErrorCode(error) === "DEVICE_AGENT_INVALID_REQUEST"
          ? t("unlock.invalidRequest")
          : t(resolveDeviceAgentErrorKey(error, "deviceAgent:unlock.failed", DEVICE_AGENT_ERROR_KEYS)),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const again = () => {
    setResult(null);
    setChallenge("");
    setCopied(false);
  };

  const copy = async () => {
    if (!result) return;
    await Clipboard.setStringAsync(result.code);
    setCopied(true);
  };

  if (result) {
    return (
      <View style={styles.body}>
        <View style={styles.codeBox} accessible accessibilityLabel={`${t("unlock.codeTitle")} ${result.code.split("").join(" ")}`}>
          <Text style={styles.codeMeta}>
            {`${t("unlock.codeTitle")} · ${t("unlock.codeFor", { challenge: result.challenge, action: t(`unlock.actions.${result.action}`) })}`}
          </Text>
          <Text style={styles.code} selectable>{formatDeviceAgentUnlockCode(result.code)}</Text>
          <Text style={styles.codeMeta}>{t("unlock.codeHint")}</Text>
        </View>
        <View style={deviceAgentStyles.buttonRow}>
          <View style={deviceAgentStyles.buttonCell}>
            <ActionButton
              label={copied ? t("unlockSheet.copied") : t("unlockSheet.copy")}
              icon={copied ? "check" : "content-copy"}
              onPress={() => void copy()}
            />
          </View>
          <View style={deviceAgentStyles.buttonCell}>
            <ActionButton label={t("unlock.done")} variant="primary" onPress={onDone} />
          </View>
        </View>
        <Pressable accessibilityRole="button" onPress={again} style={styles.againLink} hitSlop={8}>
          <Text style={styles.againText}>{t("unlock.again")}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.body}>
      {device.revokedAtUtc ? <HintText tone="warn">{t("unlock.revokedNote")}</HintText> : null}
      <Text style={styles.label}>{t("unlock.challenge")}</Text>
      <TextInput
        mode="outlined"
        value={challenge}
        onChangeText={(value) => {
          setChallenge(value);
          if (fieldError) setFieldError(null);
        }}
        placeholder={t("unlock.challengePlaceholder")}
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        maxLength={12}
        returnKeyType="done"
        onSubmitEditing={() => void generate()}
        error={Boolean(fieldError)}
        accessibilityLabel={t("unlock.challenge")}
        contentStyle={styles.challengeInput}
      />
      {fieldError ? <HelperText type="error" visible padding="none">{fieldError}</HelperText> : null}

      <Text style={styles.label}>{t("unlock.action")}</Text>
      <View style={styles.options}>
        {DEVICE_AGENT_KIOSK_UNLOCK_ACTIONS.map((option) => {
          const selected = option === action;
          const danger = option === "suspend";
          return (
            <Pressable
              key={option}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              onPress={() => setAction(option)}
              style={({ pressed }) => [styles.option, selected && styles.optionSelected, pressed && styles.pressed]}
            >
              {selected ? <Icon source="check" size={16} color={HB_COLORS.action} /> : null}
              <Text
                style={[styles.optionText, danger && styles.optionDanger, selected && styles.optionTextSelected]}
                numberOfLines={2}
              >
                {t(`unlock.actions.${option}`)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <HintText>{t(action === "suspend" ? "unlock.actionHints.suspend" : "unlock.actionHints.maintenance")}</HintText>
      {submitError ? <HintText tone="danger">{submitError}</HintText> : null}
      <ActionButton
        label={t("unlock.generate")}
        icon="key-chain-variant"
        variant="primary"
        loading={submitting}
        onPress={() => void generate()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  body: { gap: HB_SPACING.xs, paddingBottom: HB_SPACING.sm },
  label: { marginTop: HB_SPACING.xs, fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.textPrimary },
  challengeInput: {
    fontSize: 20,
    fontWeight: "700",
    letterSpacing: 3,
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
  },
  options: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  option: {
    flexBasis: "47%",
    flexGrow: 1,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: HB_SPACING.xs,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  optionSelected: { borderWidth: 1.5, borderColor: HB_COLORS.action, backgroundColor: "#EAF2FF" },
  optionText: { fontSize: 14, lineHeight: 19, color: HB_COLORS.textPrimary, textAlign: "center", flexShrink: 1 },
  optionTextSelected: { color: HB_COLORS.action, fontWeight: "700" },
  optionDanger: { color: HB_COLORS.danger },
  codeBox: {
    gap: 2,
    marginTop: HB_SPACING.xs,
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
  codeMeta: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary, textAlign: "center" },
  againLink: { alignSelf: "center", paddingVertical: HB_SPACING.xs },
  againText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
});
