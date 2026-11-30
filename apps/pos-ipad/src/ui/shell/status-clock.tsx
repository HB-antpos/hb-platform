import { useEffect, useState } from "react";
import { AppState, Text, View } from "react-native";

import {
  formatStatusClock,
  millisecondsToNextMinute,
} from "./status-clock-format";

import { createPosStyles, usePosThemeVersion } from "@/ui/theme";

/** 时钟占用的大约宽度：顶栏据此给分店名那一格预留下限，时钟不会被裁掉。 */
export const POS_TOP_BAR_CLOCK_WIDTH = 172;

/** 当前时间：每到整分钟刷新一次；从后台回到前台时立即刷新（后台期间定时器会停）。 */
function useCurrentMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = (): void => {
      clearTimeout(timer);
      const current = new Date();
      setNow(current);
      timer = setTimeout(tick, millisecondsToNextMinute(current));
    };
    tick();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") tick();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, []);
  return now;
}

/** 顶栏的当前日期时间（只给隐藏系统状态栏的安卓平板用，iPad 系统栏自带时间）。 */
export function PosStatusClock({ language }: Readonly<{ language: string }>) {
  usePosThemeVersion();
  const { date, time } = formatStatusClock(useCurrentMinute(), language);
  return (
    <View
      accessible
      accessibilityLabel={`${time} ${date}`}
      style={styles.clock}
      testID="status-strip-clock"
    >
      <Text style={styles.time}>{time}</Text>
      <Text numberOfLines={1} style={styles.date}>
        {date}
      </Text>
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  clock: {
    alignItems: "center",
    borderLeftColor: colors.chromeBorder,
    borderLeftWidth: 1,
    flexDirection: "row",
    flexShrink: 0,
    gap: 9,
    marginLeft: 10,
    paddingLeft: 12,
  },
  date: {
    color: colors.chromeMuted,
    fontSize: 13,
    fontWeight: "700",
  },
  time: {
    color: colors.chromeInk,
    fontSize: 20,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
}));
