import { MaterialCommunityIcons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { BalloonBookingText } from "../balloon-booking-copy";
import {
  formatClock,
  formatDay,
  type BalloonBookingLocale,
} from "../balloon-booking-time";
import type { BalloonBooking } from "../balloon-booking-types";

import type { PosIconName } from "@/ui/controls/pos-button";
import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  createPosStyles,
  posColors,
  posRadius,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

const noop = () => undefined;

/**
 * 弹窗的遮罩和卡片。
 * 是普通绝对定位 View，不是原生 Modal：原生 Modal 另开窗口，会截走扫码枪按键和条码框焦点。
 * 遮罩只吃掉触摸，点它不会关，防止误触把提醒点没了。
 */
export function BalloonBookingDialog({
  children,
  testID,
}: Readonly<{ children: ReactNode; testID: string }>) {
  usePosThemeVersion();
  return (
    <View accessibilityViewIsModal style={styles.layer} testID={testID}>
      <PosPressable
        accessible={false}
        focusable={false}
        onPress={noop}
        sound={false}
        style={styles.scrim}
        testID={`${testID}-scrim`}
      />
      <View accessibilityRole="alert" style={styles.card}>
        {children}
      </View>
    </View>
  );
}

export function BalloonBookingDialogHeader({
  accessory,
  booking,
  icon,
  locale,
  nowMs,
  overdue = false,
  subtitle,
  t,
  title,
}: Readonly<{
  /** 紧跟标题的「1 / 2」翻页。 */
  accessory?: ReactNode;
  booking: BalloonBooking;
  icon: PosIconName;
  locale: BalloonBookingLocale;
  nowMs: number;
  overdue?: boolean;
  subtitle: string;
  t: BalloonBookingText;
  title: string;
}>) {
  return (
    <View style={[styles.header, overdue && styles.headerOverdue]}>
      <View style={[styles.badge, overdue && styles.badgeOverdue]}>
        <MaterialCommunityIcons
          accessible={false}
          color={overdue ? posColors.onAccent : posColors.accent}
          name={icon}
          size={28}
        />
      </View>
      <View style={styles.headerCopy}>
        <View style={styles.titleRow}>
          <Text
            numberOfLines={1}
            style={[styles.title, overdue && styles.titleOverdue]}
            testID="balloon-dialog-title"
          >
            {title}
          </Text>
          {accessory}
        </View>
        <Text numberOfLines={2} style={styles.subtitle}>
          {subtitle}
        </Text>
      </View>
      <View style={styles.pickup}>
        <Text style={[styles.clock, overdue && styles.titleOverdue]}>
          {formatClock(booking.pickupAtMs, booking.timeZoneId)}
        </Text>
        <Text style={styles.subtitle}>
          {t("reminder.pickupDay", {
            day: formatDay(booking.pickupAtMs, nowMs, booking.timeZoneId, locale),
          })}
        </Text>
      </View>
    </View>
  );
}

/** 弹窗底部的两行按钮：动作 + 一行小字说明。都不参与键盘焦点，扫码枪的回车点不到。 */
export function BalloonBookingDialogButton({
  disabled = false,
  flex = 1,
  hint,
  label,
  onPress,
  testID,
  tone,
}: Readonly<{
  disabled?: boolean;
  flex?: number;
  hint?: string;
  label: string;
  onPress(): void;
  testID: string;
  tone: "quiet" | "soft" | "danger" | "primary";
}>) {
  const color = disabled
    ? posColors.disabledInk
    : tone === "quiet"
      ? posColors.ink
      : tone === "soft"
        ? posColors.accent
        : tone === "danger"
          ? posColors.red
          : posColors.onAccent;
  return (
    <PosPressable
      accessibilityLabel={hint ? `${label}, ${hint}` : label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      focusable={false}
      onPress={onPress}
      sound="tap"
      style={({ pressed }) => [
        styles.button,
        { flex },
        tone === "soft" && styles.buttonSoft,
        tone === "danger" && styles.buttonDanger,
        tone === "primary" && styles.buttonPrimary,
        disabled && styles.buttonDisabled,
        pressed && !disabled && styles.buttonPressed,
      ]}
      testID={testID}
    >
      <Text
        adjustsFontSizeToFit
        minimumFontScale={0.75}
        numberOfLines={2}
        style={[styles.buttonLabel, { color }]}
      >
        {label}
      </Text>
      {hint ? (
        <Text
          adjustsFontSizeToFit
          minimumFontScale={0.8}
          numberOfLines={1}
          style={[styles.buttonHint, { color }]}
        >
          {hint}
        </Text>
      ) : null}
    </PosPressable>
  );
}

export const balloonBookingDialogStyles = createPosStyles((colors) => ({
  body: { flexShrink: 1, gap: 14, paddingHorizontal: 26, paddingVertical: 20 },
  footer: {
    backgroundColor: colors.surfaceAlt,
    borderTopColor: colors.border,
    borderTopWidth: 1,
    gap: 12,
    paddingBottom: 18,
    paddingHorizontal: 26,
    paddingTop: 16,
  },
  actions: { alignItems: "stretch", flexDirection: "row", gap: 12 },
  error: { color: colors.red, fontSize: 16, fontWeight: "700", lineHeight: 22 },
  label: { color: colors.mutedInk, fontSize: 15, fontWeight: "700" },
  note: {
    color: colors.mutedInk,
    flex: 1,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 21,
  },
  strong: { color: colors.ink, fontSize: 18, fontWeight: "800" },
}));

const styles = createPosStyles((colors) => ({
  layer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingVertical: 16,
  },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.overlay },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.sheet,
    borderWidth: 1,
    elevation: 16,
    maxHeight: "100%",
    maxWidth: 900,
    overflow: "hidden",
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 24 },
    shadowOpacity: 0.35,
    shadowRadius: 30,
    width: "100%",
  },
  header: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 14,
    paddingHorizontal: 26,
    paddingVertical: 16,
  },
  headerOverdue: {
    backgroundColor: colors.redSoft,
    borderBottomColor: colors.redBorder,
  },
  badge: {
    alignItems: "center",
    backgroundColor: colors.accentSoft,
    borderRadius: 26,
    height: 52,
    justifyContent: "center",
    width: 52,
  },
  badgeOverdue: { backgroundColor: colors.red },
  headerCopy: { flex: 1, minWidth: 0 },
  titleRow: { alignItems: "center", flexDirection: "row", gap: 12 },
  title: { color: colors.ink, flexShrink: 1, fontSize: 24, fontWeight: "900" },
  titleOverdue: { color: colors.red },
  subtitle: { color: colors.mutedInk, fontSize: 15, fontWeight: "600", marginTop: 2 },
  pickup: { alignItems: "flex-end" },
  clock: {
    color: colors.ink,
    fontSize: 30,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  button: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1.5,
    gap: 2,
    justifyContent: "center",
    minHeight: posTouch.primary,
    minWidth: 0,
    paddingHorizontal: 10,
  },
  buttonSoft: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  buttonDanger: { backgroundColor: colors.redSoft, borderColor: colors.redBorder },
  buttonPrimary: { backgroundColor: colors.accent, borderColor: colors.accent },
  buttonDisabled: {
    backgroundColor: colors.disabledSurface,
    borderColor: colors.disabledBorder,
  },
  buttonPressed: { opacity: 0.72 },
  buttonLabel: { fontSize: 20, fontWeight: "900", textAlign: "center" },
  buttonHint: { fontSize: 13, fontWeight: "700", textAlign: "center" },
}));
