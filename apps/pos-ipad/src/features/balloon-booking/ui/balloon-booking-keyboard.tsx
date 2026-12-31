import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useState } from "react";
import { Text, View } from "react-native";

import type { BalloonBookingText } from "../balloon-booking-copy";
import {
  shouldCapitalizeNext,
  type BalloonBookingTextKey,
} from "../balloon-booking-form";

import type { PosIconName } from "@/ui/controls/pos-button";
import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  createPosStyles,
  posColors,
  posRadius,
  usePosThemeVersion,
} from "@/ui/theme";

const LETTER_ROWS = ["QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM"].map((row) => [...row]);
const DIGITS = [..."1234567890"];

/**
 * 填姓名和备注的屏幕键盘。
 * 不放系统输入框：安卓平板插着 USB 扫码枪时系统不弹软键盘，扫到的码还会打进输入框里。
 */
export function BalloonBookingTextKeyboard({
  disabled = false,
  field,
  onKey,
  t,
  value,
}: Readonly<{
  disabled?: boolean;
  field: "name" | "note";
  onKey(key: BalloonBookingTextKey): void;
  t: BalloonBookingText;
  value: string;
}>) {
  usePosThemeVersion();
  // null = 按自动大写走；点了 Shift 就按店员点的来，打完一个字母恢复自动。
  const [shift, setShift] = useState<boolean | null>(null);
  const upper = shift ?? shouldCapitalizeNext(value, field);
  const type = (char: string) => {
    onKey({ kind: "char", char });
    setShift(null);
  };
  const press = (kind: "backspace" | "clear" | "space") => {
    onKey({ kind });
    setShift(null);
  };
  const letters = (row: readonly string[]) =>
    row.map((letter) => {
      const char = upper ? letter : letter.toLowerCase();
      return (
        <Key
          disabled={disabled}
          key={letter}
          label={char}
          onPress={() => type(char)}
          testID={`balloon-key-${letter}`}
        />
      );
    });

  return (
    <View style={styles.keyboard} testID="balloon-text-keyboard">
      <View style={styles.row}>
        {DIGITS.map((digit) => (
          <Key
            disabled={disabled}
            key={digit}
            label={digit}
            onPress={() => type(digit)}
            testID={`balloon-key-${digit}`}
          />
        ))}
      </View>
      <View style={styles.row}>{letters(LETTER_ROWS[0] ?? [])}</View>
      <View style={styles.row}>
        <View style={styles.halfKey} />
        {letters(LETTER_ROWS[1] ?? [])}
        <View style={styles.halfKey} />
      </View>
      <View style={styles.row}>
        <Key
          accessibilityLabel={t("key.shift")}
          active={upper}
          disabled={disabled}
          flex={1.5}
          icon="apple-keyboard-shift"
          onPress={() => setShift(!upper)}
          testID="balloon-key-shift"
          tone="function"
        />
        {letters(LETTER_ROWS[2] ?? [])}
        <Key
          accessibilityLabel={t("key.backspace")}
          disabled={disabled}
          flex={1.5}
          icon="backspace-outline"
          onPress={() => press("backspace")}
          testID="balloon-key-backspace"
          tone="function"
        />
      </View>
      <View style={styles.row}>
        <Key
          disabled={disabled}
          flex={1.2}
          label="-"
          onPress={() => type("-")}
          testID="balloon-key-hyphen"
        />
        <Key
          disabled={disabled}
          flex={1.2}
          label="'"
          onPress={() => type("'")}
          testID="balloon-key-apostrophe"
        />
        <Key
          disabled={disabled}
          flex={5.8}
          label={t("key.space")}
          onPress={() => press("space")}
          testID="balloon-key-space"
          tone="function"
        />
        <Key
          disabled={disabled}
          flex={1.8}
          label={t("key.clear")}
          onPress={() => press("clear")}
          testID="balloon-key-clear"
          tone="function"
        />
      </View>
    </View>
  );
}

export type BalloonBookingNumberKey = string | "backspace" | "clear";

/** 数字键盘：填电话、输入分钟共用。 */
export function BalloonBookingNumberPad({
  disabled = false,
  keyHeight = 72,
  onKey,
  t,
  testIDPrefix,
}: Readonly<{
  disabled?: boolean;
  keyHeight?: number;
  onKey(key: BalloonBookingNumberKey): void;
  t: BalloonBookingText;
  testIDPrefix: string;
}>) {
  usePosThemeVersion();
  const digit = (value: string) => (
    <Key
      disabled={disabled}
      height={keyHeight}
      key={value}
      label={value}
      large
      onPress={() => onKey(value)}
      testID={`${testIDPrefix}-${value}`}
    />
  );
  return (
    <View style={styles.keyboard} testID={testIDPrefix}>
      {["123", "456", "789"].map((row) => (
        <View key={row} style={styles.row}>
          {[...row].map(digit)}
        </View>
      ))}
      <View style={styles.row}>
        <Key
          disabled={disabled}
          height={keyHeight}
          label={t("key.clear")}
          onPress={() => onKey("clear")}
          testID={`${testIDPrefix}-clear`}
          tone="function"
        />
        {digit("0")}
        <Key
          accessibilityLabel={t("key.backspace")}
          disabled={disabled}
          height={keyHeight}
          icon="backspace-outline"
          onPress={() => onKey("backspace")}
          testID={`${testIDPrefix}-backspace`}
          tone="function"
        />
      </View>
    </View>
  );
}

function Key({
  accessibilityLabel,
  active = false,
  disabled,
  flex = 1,
  height = 60,
  icon,
  label,
  large = false,
  onPress,
  testID,
  tone = "char",
}: Readonly<{
  accessibilityLabel?: string;
  active?: boolean;
  disabled: boolean;
  flex?: number;
  height?: number;
  icon?: PosIconName;
  label?: string;
  large?: boolean;
  onPress(): void;
  testID: string;
  tone?: "char" | "function";
}>) {
  return (
    <PosPressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      onPress={onPress}
      sound="key"
      style={({ pressed }) => [
        styles.key,
        { flex, height },
        tone === "function" && styles.functionKey,
        active && styles.activeKey,
        disabled && styles.disabledKey,
        pressed && !disabled && styles.pressedKey,
      ]}
      testID={testID}
    >
      {icon ? (
        <MaterialCommunityIcons
          accessible={false}
          color={active ? posColors.accent : posColors.ink}
          name={icon}
          size={26}
        />
      ) : (
        <Text
          numberOfLines={1}
          style={[
            styles.keyText,
            large && styles.largeKeyText,
            tone === "function" && styles.functionKeyText,
          ]}
        >
          {label}
        </Text>
      )}
    </PosPressable>
  );
}

const styles = createPosStyles((colors) => ({
  keyboard: { gap: 8, width: "100%" },
  row: { flexDirection: "row", gap: 7 },
  halfKey: { flex: 0.4 },
  key: {
    alignItems: "center",
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderWidth: 1.5,
    justifyContent: "center",
    minWidth: 44,
  },
  functionKey: { backgroundColor: colors.surfaceSunken },
  activeKey: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  disabledKey: { opacity: 0.5 },
  pressedKey: { opacity: 0.6 },
  keyText: { color: colors.ink, fontSize: 22, fontWeight: "800" },
  largeKeyText: { fontSize: 28 },
  functionKeyText: { fontSize: 17 },
}));
