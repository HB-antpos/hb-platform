import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AppState } from "react-native";

import { usePosShellStore } from "./pos-shell-store";
import {
  evaluateRestartReminder,
  localDayKey,
  shouldShowRestartReminder,
  type RestartReminderSnapshot,
} from "./restart-reminder";

import { createExpoAttendanceSecurityAdapter } from "@/core/peripherals/attendance-security/native";

/** 重新核对运行时长的周期：一天的粒度，10 分钟足够；回前台时也会立即核对。 */
const REFRESH_INTERVAL_MS = 10 * 60 * 1000;

type RestartReminderBridgeProps = Readonly<{
  /** 可注入的「开机至今」毫秒数；默认读原生模块，读失败（旧包 / 开发包）视为没有提醒。 */
  readUptimeMilliseconds?: () => number;
}>;

function readNativeUptimeMilliseconds(): number {
  return createExpoAttendanceSecurityAdapter().getSystemUptimeMilliseconds();
}

/**
 * 重启提醒桥接：设备连续运行 ≥7 天，顶栏出现「已运行 N 天 · 建议重启」胶囊，
 * 点开说明原因；满 10 天变红且不可忽略。登录页、收银页等所有带顶栏的页面都会显示，
 * 配合「日结后自动锁定」，店员关店锁屏后在登录页顶栏就能看到。
 * 只提示、不打断收银：不弹模态、不锁操作。
 */
export function RestartReminderBridge({
  readUptimeMilliseconds = readNativeUptimeMilliseconds,
}: RestartReminderBridgeProps = {}) {
  const { t } = useTranslation();
  // 点按时才取文案，语言切换后无需重建订阅（重建会清掉「今日不再提醒」）。
  const translateRef = useRef(t);
  translateRef.current = t;
  const setRestartReminder = usePosShellStore(
    (state) => state.setRestartReminder,
  );

  useEffect(() => {
    let active = true;
    // 「今日不再提醒」：仅内存保存，App 重启即清零——重启本身就是提醒要达成的目的。
    let snoozedDayKey: string | null = null;

    const showDetails = (snapshot: RestartReminderSnapshot) => {
      const translate = translateRef.current;
      const buttons =
        snapshot.level === "warn"
          ? [
              {
                text: translate("status.restartReminder.snooze"),
                onPress: () => {
                  snoozedDayKey = localDayKey(new Date());
                  refresh();
                },
              },
              { text: translate("status.restartReminder.ok") },
            ]
          : [{ text: translate("status.restartReminder.ok") }];
      Alert.alert(
        translate("status.restartReminder.alertTitle"),
        translate("status.restartReminder.alertBody", { days: snapshot.days }),
        buttons,
      );
    };

    const refresh = () => {
      if (!active) return;
      let snapshot: RestartReminderSnapshot | null = null;
      try {
        snapshot = evaluateRestartReminder(readUptimeMilliseconds());
      } catch {
        // 原生模块缺失 / 返回非法值：不提醒，绝不因此影响收银。
        snapshot = null;
      }
      if (!shouldShowRestartReminder(snapshot, snoozedDayKey, new Date())) {
        setRestartReminder(null, null);
        return;
      }
      const shown = snapshot;
      setRestartReminder(shown, () => showDetails(shown));
    };

    refresh();
    const timer = setInterval(refresh, REFRESH_INTERVAL_MS);
    const appState = AppState.addEventListener("change", (next) => {
      if (next === "active") refresh();
    });
    return () => {
      active = false;
      clearInterval(timer);
      appState.remove();
      setRestartReminder(null, null);
    };
  }, [readUptimeMilliseconds, setRestartReminder]);

  return null;
}
