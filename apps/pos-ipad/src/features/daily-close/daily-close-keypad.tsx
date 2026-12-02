import { Text, View } from "react-native";

import { dailyCloseText, type DailyCloseLocale } from "./daily-close-copy";
import { type DailyCloseKeypadKey } from "./daily-close-domain";

import { PosButton } from "@/ui/controls/pos-button";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { createPosStyles, posRadius, usePosThemeVersion } from "@/ui/theme";

/** 3 列 × 4 行：1–9，最后一行「清零 / 0 / 退格」。 */
const KEY_ROWS: readonly (readonly DailyCloseKeypadKey[])[] = [
  ["1", "2", "3"],
  ["4", "5", "6"],
  ["7", "8", "9"],
  ["clear", "0", "backspace"],
];

export const DAILY_CLOSE_KEYPAD_WIDTH = 272;

type DailyCloseKeypadProps = Readonly<{
  /** 当前面额的显示名，例如 `$20`；没有可输入的面额时为 null。 */
  denominationLabel: string | null;
  disabled: boolean;
  locale: DailyCloseLocale;
  /** 「下一格」按钮上显示的下一个面额名。 */
  nextDenominationLabel: string | null;
  onKey(key: DailyCloseKeypadKey): void;
  onNext(): void;
  quantity: number;
}>;

/**
 * 点钞用的应用内数字键盘。
 *
 * 不依赖系统软键盘：USB 扫码枪在安卓眼里是一把实体键盘，插上后系统不再弹软键盘，
 * 点钞时就没法输入。键盘固定贴在页面里，面额格只负责「选中」，数字都从这里进。
 */
export function DailyCloseKeypad({
  denominationLabel,
  disabled,
  locale,
  nextDenominationLabel,
  onKey,
  onNext,
  quantity,
}: DailyCloseKeypadProps) {
  usePosThemeVersion();
  const inactive = disabled || denominationLabel === null;
  return (
    <View style={styles.keypad} testID="daily-close-keypad">
      <View style={styles.header}>
        <Text numberOfLines={1} style={styles.headerLabel}>
          {dailyCloseText(locale, "keypad.editing")}
        </Text>
        <View style={styles.headerRow}>
          <Text
            adjustsFontSizeToFit
            numberOfLines={1}
            style={styles.headerDenomination}
            testID="daily-close-keypad-denomination"
          >
            {denominationLabel ?? "—"}
          </Text>
          <Text
            numberOfLines={1}
            style={styles.headerQuantity}
            testID="daily-close-keypad-quantity"
          >
            {dailyCloseText(locale, "keypad.quantity", { quantity })}
          </Text>
        </View>
      </View>

      <View style={styles.keys}>
        {KEY_ROWS.map((row) => (
          <View key={row.join("")} style={styles.keyRow}>
            {row.map((key) => (
              <PosPressable
                accessibilityLabel={keyLabel(locale, key)}
                accessibilityRole="button"
                accessibilityState={{ disabled: inactive }}
                disabled={inactive}
                key={key}
                onPress={() => onKey(key)}
                style={({ pressed }) => [
                  styles.key,
                  (key === "clear" || key === "backspace") && styles.keyFunction,
                  pressed && styles.keyPressed,
                  inactive && styles.keyDisabled,
                ]}
                testID={`daily-close-key-${key}`}
              >
                <Text
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                  numberOfLines={1}
                  style={[
                    styles.keyLabel,
                    (key === "clear" || key === "backspace") &&
                      styles.keyLabelFunction,
                    inactive && styles.keyLabelDisabled,
                  ]}
                >
                  {keyText(locale, key)}
                </Text>
              </PosPressable>
            ))}
          </View>
        ))}
      </View>

      <PosButton
        disabled={inactive}
        label={dailyCloseText(locale, "keypad.next", {
          denomination: nextDenominationLabel ?? "",
        })}
        onPress={onNext}
        size="button"
        testID="daily-close-key-next"
        tone="primary"
        trailingIcon="arrow-right"
      />
      <Text style={styles.hint}>{dailyCloseText(locale, "count.hint")}</Text>
    </View>
  );
}

function keyText(locale: DailyCloseLocale, key: DailyCloseKeypadKey): string {
  if (key === "clear") return dailyCloseText(locale, "keypad.clear");
  if (key === "backspace") return "⌫";
  return key;
}

function keyLabel(locale: DailyCloseLocale, key: DailyCloseKeypadKey): string {
  if (key === "clear") return dailyCloseText(locale, "keypad.clear");
  if (key === "backspace") return dailyCloseText(locale, "keypad.backspace");
  return key;
}

const styles = createPosStyles((colors) => ({
  keypad: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    gap: 10,
    minHeight: 0,
    padding: 12,
    width: DAILY_CLOSE_KEYPAD_WIDTH,
  },
  header: {
    gap: 2,
  },
  headerLabel: {
    color: colors.mutedInk,
    fontSize: 12,
    fontWeight: "800",
  },
  headerRow: {
    alignItems: "baseline",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
  },
  headerDenomination: {
    color: colors.ink,
    flexShrink: 1,
    fontSize: 22,
    fontWeight: "900",
  },
  headerQuantity: {
    color: colors.mutedInk,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
  // 键区吃掉剩余高度：4 行等分，键帽随屏幕高度伸缩，但每个键至少 52。
  keys: {
    flex: 1,
    gap: 8,
    minHeight: 0,
  },
  keyRow: {
    flex: 1,
    flexDirection: "row",
    gap: 8,
    minHeight: 52,
  },
  key: {
    alignItems: "center",
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderWidth: 1.5,
    flex: 1,
    justifyContent: "center",
  },
  keyFunction: {
    backgroundColor: colors.surfaceSunken,
  },
  keyPressed: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accent,
  },
  keyDisabled: {
    backgroundColor: colors.disabledSurface,
    borderColor: colors.disabledBorder,
  },
  keyLabel: {
    color: colors.ink,
    fontSize: 28,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  keyLabelFunction: {
    color: colors.mutedInk,
    fontSize: 16,
    fontWeight: "800",
  },
  keyLabelDisabled: {
    color: colors.disabledInk,
  },
  hint: {
    color: colors.mutedInk,
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 15,
  },
}));
