import { useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";

import {
  settingsText,
  type SettingsCopyKey,
  type SettingsLocale,
} from "./settings-copy";

import {
  normalizeScanRepeatWindowMs,
  SCAN_REPEAT_WINDOW_DEFAULT_MS,
  SCAN_REPEAT_WINDOW_MAX_MS,
  SCAN_REPEAT_WINDOW_MIN_MS,
  SCAN_REPEAT_WINDOW_STEP_MS,
} from "@/core/peripherals/scanner/scan-repeat-guard";
import type { ScanRepeatWindowSetting } from "@/core/peripherals/scanner/scan-repeat-window-setting";
import { PosButton } from "@/ui/controls/pos-button";
import { PosPill } from "@/ui/controls/pos-pill";
import { createPosStyles, usePosThemeVersion } from "@/ui/theme";

/**
 * 设置页外设分区的「扫码枪重复读码过滤」调节（对齐 WPF 设置页「扫码枪灵敏度」）：
 * 100～1000ms、每点一次 ±100ms，改了直接保存并立即生效，设备级、不跟随员工。
 * 保存期间两个按钮都禁用，避免连点把还没落库的中间值叠上去；保存失败显示提示，数值保持原值。
 * 只渲染卡片内容，外层卡片由设置页提供。
 */
export function ScanRepeatWindowControl({
  disabled,
  locale,
  scopeLabel,
  setting,
}: Readonly<{
  disabled: boolean;
  locale: SettingsLocale;
  /** 标题旁的适用范围标签（外设页写「所有连接方式」）；不传不显示。 */
  scopeLabel?: string | undefined;
  setting: ScanRepeatWindowSetting;
}>) {
  usePosThemeVersion();
  const t = (
    key: SettingsCopyKey,
    values?: Readonly<Record<string, string | number>>,
  ) => settingsText(locale, key, values);
  const currentMs = useSyncExternalStore(
    (listener) => setting.subscribe(listener),
    () => setting.currentMs,
    () => setting.currentMs,
  );
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const decreaseDisabled =
    disabled || saving || currentMs <= SCAN_REPEAT_WINDOW_MIN_MS;
  const increaseDisabled =
    disabled || saving || currentMs >= SCAN_REPEAT_WINDOW_MAX_MS;

  const step = (delta: number): void => {
    if (disabled || saving) return;
    const next = normalizeScanRepeatWindowMs(currentMs + delta);
    if (next === currentMs) return;
    setSaving(true);
    setSaveFailed(false);
    void setting
      .set(next)
      .catch(() => setSaveFailed(true))
      .finally(() => setSaving(false));
  };

  return (
    <View style={styles.root} testID="settings-scan-repeat-window">
      <View style={styles.copy}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>{t("peripherals.scanRepeatWindow")}</Text>
          {scopeLabel ? (
            <PosPill
              label={scopeLabel}
              testID="settings-scan-repeat-window-scope"
              tone="neutral"
            />
          ) : null}
        </View>
        <Text style={styles.hint}>{t("peripherals.scanRepeatWindowHint")}</Text>
        {saveFailed ? (
          <Text
            accessibilityLiveRegion="polite"
            style={styles.error}
            testID="settings-scan-repeat-window-error"
          >
            {t("peripherals.scanRepeatWindowSaveFailed")}
          </Text>
        ) : null}
      </View>
      {/* 步进器只放图标：半宽、窄屏下也不折行；读屏仍读「缩短 / 加长过滤时间」。 */}
      <View style={styles.stepper}>
        <PosButton
          accessibilityState={{ disabled: decreaseDisabled }}
          disabled={decreaseDisabled}
          icon="minus"
          label={t("peripherals.scanRepeatWindowDecrease")}
          onPress={() => step(-SCAN_REPEAT_WINDOW_STEP_MS)}
          renderLabel={() => null}
          size="small"
          testID="settings-scan-repeat-window-decrease"
          tone="secondary"
        />
        <View style={styles.valueBox}>
          <Text
            accessibilityLiveRegion="polite"
            style={styles.value}
            testID="settings-scan-repeat-window-value"
          >
            {t("peripherals.scanRepeatWindowValue", { ms: currentMs })}
          </Text>
          <Text style={styles.defaultNote}>
            {t("peripherals.scanRepeatWindowDefault", {
              ms: SCAN_REPEAT_WINDOW_DEFAULT_MS,
            })}
          </Text>
        </View>
        <PosButton
          accessibilityState={{ disabled: increaseDisabled }}
          disabled={increaseDisabled}
          icon="plus"
          label={t("peripherals.scanRepeatWindowIncrease")}
          onPress={() => step(SCAN_REPEAT_WINDOW_STEP_MS)}
          renderLabel={() => null}
          size="small"
          testID="settings-scan-repeat-window-increase"
          tone="secondary"
        />
      </View>
    </View>
  );
}

// 字号沿用设置页已有层级：卡片标题 17/900、说明 12.5/600，不另起新字号。
const styles = createPosStyles((colors) => ({
  root: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 16,
  },
  copy: { flex: 1, gap: 2, minWidth: 260 },
  titleRow: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 8 },
  title: { color: colors.ink, fontSize: 17, fontWeight: "900" },
  hint: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "600",
    lineHeight: 18,
  },
  stepper: { alignItems: "center", flexDirection: "row", gap: 10 },
  valueBox: { alignItems: "center", minWidth: 104 },
  value: {
    color: colors.ink,
    fontSize: 17,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  defaultNote: { color: colors.mutedInk, fontSize: 12, fontWeight: "600" },
  error: { color: colors.red, fontSize: 13, fontWeight: "700", marginTop: 4 },
}));
