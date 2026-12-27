// 头像几个页面共用的小部件：卡片、提示条、逐条清单、键值行、照片框。
import type { ReactNode } from "react";
import { Image, StyleSheet, View } from "react-native";
import { ActivityIndicator, Icon, Text } from "react-native-paper";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { PEOPLE_TONES, type PeopleTone } from "@/modules/people/ui";

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View style={styles.card}>
      {title ? <Text style={styles.cardTitle}>{title}</Text> : null}
      {children}
    </View>
  );
}

export function Notice({ tone, icon, title, body, children }: { tone: PeopleTone; icon: string; title: string; body?: string; children?: ReactNode }) {
  const { fg, bg } = PEOPLE_TONES[tone];
  return (
    <View style={[styles.notice, { backgroundColor: bg }]} accessibilityRole={tone === "red" ? "alert" : undefined}>
      <Icon source={icon} size={22} color={fg} />
      <View style={styles.grow}>
        <Text style={[styles.noticeTitle, { color: fg }]}>{title}</Text>
        {body ? <Text style={styles.noticeBody}>{body}</Text> : null}
        {children}
      </View>
    </View>
  );
}

const CHECK_ICONS = {
  ok: { source: "check-circle", color: HB_COLORS.success },
  bad: { source: "close-circle", color: HB_COLORS.danger },
  confirm: { source: "account-check-outline", color: HB_COLORS.action },
};

export function CheckLine({ kind, text }: { kind: keyof typeof CHECK_ICONS; text: string }) {
  return (
    <View style={styles.check}>
      <Icon size={18} {...CHECK_ICONS[kind]} />
      <Text style={styles.checkText}>{text}</Text>
    </View>
  );
}

export function Fact({ label, value, tone }: { label: string; value: string; tone?: PeopleTone }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.hint}>{label}</Text>
      <Text style={[styles.factValue, tone && { color: PEOPLE_TONES[tone].fg }]}>{value}</Text>
    </View>
  );
}

/** 3:4 的半身照。没有地址时是空框；busy 时盖一个转圈。 */
export function HalfBodyPhoto({ uri, width, label, borderColor, busy = false, onLoad, onError }: {
  uri: string | null;
  width: number;
  label: string;
  borderColor?: string;
  busy?: boolean;
  onLoad?: () => void;
  onError?: () => void;
}) {
  return (
    <View style={[styles.photo, { width, height: (width * 4) / 3 }, borderColor ? { borderColor, borderWidth: 3 } : null]}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityLabel={label} onLoad={onLoad} onError={onError} /> : <Icon source="account-outline" size={width / 3} color="#98A2B3" />}
      {busy ? (
        <View style={[StyleSheet.absoluteFill, styles.busy]}>
          <ActivityIndicator color={HB_COLORS.white} />
        </View>
      ) : null}
    </View>
  );
}

/** 同事平时看到的小头像：人员和考勤里是圆的，群聊里是圆角方的。 */
export function SmallPreviews({ uri, roundLabel, squareLabel }: { uri: string | null; roundLabel: string; squareLabel: string }) {
  if (!uri) return null;
  return (
    <View style={styles.previews}>
      <Image source={{ uri }} style={styles.round} accessible={false} />
      <Text style={styles.hint}>{roundLabel}</Text>
      <Image source={{ uri }} style={styles.square} accessible={false} />
      <Text style={styles.hint}>{squareLabel}</Text>
    </View>
  );
}

export const styles = StyleSheet.create({
  page: { gap: HB_SPACING.sm, padding: HB_SPACING.md, paddingBottom: HB_SPACING.lg },
  grow: { flex: 1, minWidth: 0 },
  row: { flexDirection: "row", gap: HB_SPACING.md },
  footer: { flexDirection: "row", gap: HB_SPACING.sm },
  button: { flex: 1, borderRadius: HB_RADIUS.control },
  mainButton: { flex: 1.8, borderRadius: HB_RADIUS.control },
  hint: { color: HB_COLORS.textSecondary, fontSize: 13, lineHeight: 19 },
  card: { backgroundColor: HB_COLORS.white, borderColor: HB_COLORS.outlineMuted, borderRadius: HB_RADIUS.surface, borderWidth: 1, gap: HB_SPACING.xs, padding: HB_SPACING.md },
  cardTitle: { color: HB_COLORS.textPrimary, fontSize: 16, fontWeight: "700", lineHeight: 22 },
  notice: { borderRadius: HB_RADIUS.surface, flexDirection: "row", gap: 10, padding: HB_SPACING.sm },
  noticeTitle: { fontSize: 15, fontWeight: "700", lineHeight: 22 },
  noticeBody: { color: HB_COLORS.textPrimary, fontSize: 13.5, lineHeight: 20, marginTop: 2 },
  check: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.xs, paddingVertical: 3 },
  checkText: { color: HB_COLORS.textPrimary, flex: 1, fontSize: 14, lineHeight: 20 },
  fact: { flexDirection: "row", gap: HB_SPACING.xs, justifyContent: "space-between", paddingVertical: 4 },
  factValue: { color: HB_COLORS.textPrimary, flexShrink: 1, fontSize: 13.5, fontWeight: "600", lineHeight: 19, textAlign: "right" },
  photo: { alignItems: "center", backgroundColor: HB_COLORS.surfaceMuted, borderRadius: HB_RADIUS.surface, justifyContent: "center", overflow: "hidden" },
  busy: { alignItems: "center", backgroundColor: "rgba(16,24,40,0.45)", justifyContent: "center" },
  previews: { alignItems: "center", flex: 1, gap: 6, justifyContent: "center" },
  round: { borderRadius: 40, height: 80, width: 80 },
  square: { borderRadius: 8, height: 44, marginTop: HB_SPACING.xs, width: 44 },
});
