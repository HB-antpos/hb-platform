import { Text, View } from "react-native";

import type { BalloonBookingRuntimeService } from "../balloon-booking-runtime";
import { dateKeyOf, type BalloonBookingLocale } from "../balloon-booking-time";

import {
  useBalloonBookingEnabled,
  useBalloonBookingSnapshot,
  useBalloonBookingText,
  useServerNow,
} from "./use-balloon-booking";

import { PosButton } from "@/ui/controls/pos-button";
import { createPosStyles, usePosThemeVersion } from "@/ui/theme";

type EntryProps = Readonly<{
  locale: BalloonBookingLocale;
  onPress(): void;
}>;

/** 特殊商品页页头的「充气预定」；右上角红点是今天还没充的个数。开关关着时不出现。 */
export function BalloonBookingEntryButton({
  service,
  ...props
}: EntryProps &
  Readonly<{ service: BalloonBookingRuntimeService | null | undefined }>) {
  const enabled = useBalloonBookingEnabled(service);
  return service && enabled ? <EnabledEntry {...props} service={service} /> : null;
}

function EnabledEntry({
  locale,
  onPress,
  service,
}: EntryProps & Readonly<{ service: BalloonBookingRuntimeService }>) {
  usePosThemeVersion();
  const t = useBalloonBookingText(locale);
  const { records, timeZoneId } = useBalloonBookingSnapshot(service);
  const today = dateKeyOf(useServerNow(service, 30_000), timeZoneId);
  // 昨天以前没处理的也算今天的活。
  const count = records.filter(
    ({ booking }) =>
      booking.status === "Pending" &&
      dateKeyOf(booking.pickupAtMs, timeZoneId) <= today,
  ).length;
  return (
    <View>
      <PosButton
        accessibilityLabel={
          count > 0
            ? `${t("special.button")}, ${t("special.today", { count })}`
            : t("special.button")
        }
        icon="balloon"
        label={t("special.button")}
        onPress={onPress}
        size="medium"
        sound="navigate"
        testID="special-products-balloon-bookings"
      />
      {count > 0 ? (
        <View pointerEvents="none" style={styles.badge}>
          <Text style={styles.badgeText} testID="balloon-bookings-badge">
            {count > 99 ? "99+" : count}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  badge: {
    alignItems: "center",
    backgroundColor: colors.red,
    borderColor: colors.surface,
    borderRadius: 12,
    borderWidth: 2,
    height: 24,
    justifyContent: "center",
    minWidth: 24,
    paddingHorizontal: 5,
    position: "absolute",
    right: -8,
    top: -6,
  },
  badgeText: {
    color: colors.onAccent,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
}));
