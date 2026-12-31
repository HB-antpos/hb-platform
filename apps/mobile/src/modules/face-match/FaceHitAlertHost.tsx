// 「疑似匹配」照片弹层的宿主：挂在主界面布局里，在哪个页面都能弹。
//
// 触发：命中未读数每重取一次（前台收到推送、每分钟轮询、回到前台）就看一眼有没有该弹的，不读推送内容；
//       PDA 收不到推送，靠每分钟轮询走同一条路。
// 门店没开「员工 App 弹照片」的不弹，只更新未读数。同一条在这次登录里只弹一次；「稍后看」后仍是未读。
// 两周内还没看的都弹（最新的先弹，关掉一条再弹下一条）；更早的只留在「人脸比对 · 命中」里。
import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, StyleSheet, TextInput, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { IconButton, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { faceMatchApi } from "./api";
import { FaceHitAlertSheet } from "./FaceHitAlertSheet";
import { HIT_ALERT_MAX_AGE_MS, HIT_ALERT_PAGE_SIZE, selectAlertCandidates } from "./hit-alert-logic";
import type { FaceHitDetail, FaceHitResult } from "./types";
import { useHitReadActions, useInvalidateUnwelcome } from "./use-face-match";

interface Props {
  /** 与命中未读数同一条件：有接收权限的个人账号、非审核会话。 */
  enabled: boolean;
  appActive: boolean;
  unreadCount: number;
  /** 未读数每成功重取一次就变化一次。 */
  unreadSignal: number;
}

interface ActiveAlert {
  hit: FaceHitResult;
  detail: FaceHitDetail;
  /** 弹出时正在输入 / 扫码：先出一条横条，点开才显示照片。 */
  asBanner: boolean;
}

async function vibrateOnce(): Promise<void> {
  try {
    const Haptics = await import("expo-haptics");
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  } catch {
    // 没有震动能力的设备忽略
  }
}

export function FaceHitAlertHost({ enabled, appActive, unreadCount, unreadSignal }: Props) {
  const [active, setActive] = useState<ActiveAlert | null>(null);
  const handled = useRef(new Set<string>());
  const { markRead } = useHitReadActions();
  const invalidateReview = useInvalidateUnwelcome();
  const activeTaskId = active?.hit.taskId ?? null;

  // 离开前台：立即收起、清掉照片；没处理的那条回来后重新弹。
  useEffect(() => {
    if ((appActive && enabled) || !activeTaskId) return;
    handled.current.delete(activeTaskId);
    setActive(null);
  }, [activeTaskId, appActive, enabled]);

  useEffect(() => {
    if (!enabled || !appActive || unreadCount <= 0 || activeTaskId) return undefined;
    const controller = new AbortController();
    void (async () => {
      const nowMs = Date.now();
      const page = await faceMatchApi.listHits(
        { hitStatus: "unread", fromUtc: new Date(nowMs - HIT_ALERT_MAX_AGE_MS).toISOString(), page: 1, pageSize: HIT_ALERT_PAGE_SIZE },
        controller.signal,
      );
      for (const hit of selectAlertCandidates(page.items, handled.current, nowMs)) {
        const detail = await faceMatchApi.getHitDetail(hit.taskId, controller.signal);
        if (controller.signal.aborted) return;
        handled.current.add(hit.taskId);
        if (!detail.photoAlertEnabled) continue;
        setActive({ hit, detail, asBanner: TextInput.State.currentlyFocusedInput() != null });
        void vibrateOnce();
        return;
      }
    })().catch(() => undefined); // 取不到就等下一次未读刷新，不打扰当前操作
    return () => controller.abort();
  }, [activeTaskId, appActive, enabled, unreadCount, unreadSignal]);

  const close = useCallback(() => setActive(null), []);
  if (!active || !enabled || !appActive) return null;

  const acknowledge = () => {
    void markRead(active.hit.taskId).catch(() => undefined);
  };
  if (active.asBanner) {
    return (
      <FaceHitAlertBanner
        onOpen={() => {
          Keyboard.dismiss();
          setActive({ ...active, asBanner: false });
        }}
        onLater={close}
      />
    );
  }
  return (
    <FaceHitAlertSheet
      key={active.hit.taskId}
      hit={active.hit}
      detail={active.detail}
      onLater={close}
      onAcknowledge={() => {
        acknowledge();
        close();
      }}
      onConcluded={() => {
        acknowledge();
        void invalidateReview();
      }}
    />
  );
}

/** 顶部横条：不写原因、不显示照片，也不抢输入焦点。 */
function FaceHitAlertBanner({ onOpen, onLater }: { onOpen: () => void; onLater: () => void }) {
  const { t } = useAppTranslation("faceMatch");
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bannerWrap, { top: insets.top + HB_SPACING.xs }]} pointerEvents="box-none">
      <View style={styles.banner} accessibilityRole="alert" accessibilityLiveRegion="polite">
        <MaterialCommunityIcons name="bell-outline" size={20} color={HB_COLORS.warning} />
        <Text style={styles.bannerText}>{t("hitAlert.banner")}</Text>
        <Pressable accessibilityRole="button" onPress={onOpen} style={styles.bannerOpen}>
          <Text style={styles.bannerOpenText}>{t("hitAlert.open")}</Text>
        </Pressable>
        <IconButton icon="close" size={20} accessibilityLabel={t("hitAlert.later")} onPress={onLater} style={styles.bannerClose} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bannerWrap: { position: "absolute", left: 0, right: 0, zIndex: 800, elevation: 800, paddingHorizontal: HB_SPACING.sm },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingLeft: HB_SPACING.sm,
    borderRadius: HB_RADIUS.surface,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
  },
  bannerText: { flex: 1, fontSize: 14, fontWeight: "600", color: HB_COLORS.textPrimary, paddingVertical: HB_SPACING.sm },
  bannerOpen: { minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center" },
  bannerOpenText: { fontSize: 14, fontWeight: "700", color: HB_COLORS.action },
  bannerClose: { margin: 0 },
});
