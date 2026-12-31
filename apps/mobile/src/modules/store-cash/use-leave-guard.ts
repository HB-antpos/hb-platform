// 离开页面的守卫：表单有未提交内容（尤其是已拍好的照片）时先确认，提交进行中不允许离开。
// 进行中离开会丢掉本次 clientRequestId，重新进入再提交就可能重复记账，所以直接拦住。
import { useRef, type MutableRefObject } from "react";
import { Alert } from "react-native";
import { useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";

export function useLeaveGuard(options: {
  dirty: boolean;
  busy: boolean;
  /** 提交成功后置 true，随后的 router.replace 不再被拦截。 */
  allowLeaveRef: MutableRefObject<boolean>;
}) {
  const { t } = useAppTranslation(["storeCash", "common"]);
  const navigation = useNavigation();
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const disablePrevention = usePreventRemove(options.dirty || options.busy, ({ data }) => {
    const current = optionsRef.current;
    if (current.allowLeaveRef.current) {
      leave(data.action);
      return;
    }
    if (current.busy) {
      Alert.alert(t("leave.busyTitle"), t("leave.busyMessage"), [{ text: t("common:actions.confirm") }]);
      return;
    }
    Alert.alert(t("leave.discardTitle"), t("leave.discardMessage"), [
      { text: t("leave.keepEditing"), style: "cancel" },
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
}
