// 离开页面的守卫：改过的实收还没入库、填的登记还没提交时先确认；提交进行中不允许离开，不然不知道到底成没成。
import { useRef } from "react";
import { Alert } from "react-native";
import { useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";

export function useLeaveGuard(options: {
  dirty: boolean;
  busy: boolean;
  /** 不传就是核对实收那一页的话 */
  text?: { title: string; message: string; stay: string };
}): () => void {
  const { t } = useAppTranslation(["storeInventory", "common"]);
  const navigation = useNavigation();
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const disablePrevention = usePreventRemove(options.dirty || options.busy, ({ data }) => {
    if (optionsRef.current.busy) {
      Alert.alert(t("leave.busyTitle"), t("leave.busyMessage"), [{ text: t("common:actions.confirm") }]);
      return;
    }
    const { text } = optionsRef.current;
    Alert.alert(text?.title ?? t("leave.discardTitle"), text?.message ?? t("leave.discardMessage"), [
      { text: text?.stay ?? t("leave.keepEditing"), style: "cancel" },
      { text: t("leave.discard"), style: "destructive", onPress: () => leave(data.action) },
    ]);
  });

  // 放行被拦下的离开动作：必须先解除拦截再重发。
  // SDK 58 的 expo-router 里，拦截还开着时重发同一个动作会再被拦一次、又回到这里再重发，
  // 形成「拦截 → 重发 → 再拦截」的死循环，页面卡住不动（2026-12-21 人脸名单「提交后卡住」同一原因）。
  // source 显式写回原值（多半是 undefined）：不写的话 SDK 58 会补上本页的 route key，
  // 发给外层壳栈的动作（例如底部导航回工作台）就会找不到目标而原地不动。
  function leave(action: Parameters<typeof navigation.dispatch>[0]) {
    disablePrevention();
    navigation.dispatch({ ...action, source: action.source });
  }

  // 提交成了自己要跳走的页面，跳之前先调它：这时 busy 还是 true，不解除会被自己拦住。
  // 也不能等拦下来再重发：「收掉两页、再打开结果」是连着的两个动作，前一个晚一步，结果页就被一起收掉了。
  return disablePrevention;
}
