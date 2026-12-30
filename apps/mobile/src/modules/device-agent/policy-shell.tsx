// 策略编辑的外壳（policy/_layout.tsx 用）：草稿容器 + 内层 Stack + 两个全局弹层 + 离开守卫。
// 守卫放在这一层：只有整个策略页被移走才问，总览与分类页之间来回不问。
import { useEffect, useRef } from "react";
import { Alert } from "react-native";
import { Stack, useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useAuthStore } from "@/store/auth-store";
import { DeviceAgentPolicyProvider, useDeviceAgentPolicyEditor } from "./policy-draft";
import { sortPolicyCategories } from "./policy-logic";
import { formatPolicyCategories } from "./policy-presentation";
import { PolicyConflictSheet, PolicyReviewSheet } from "./policy-save-sheets";

export function DeviceAgentPolicyShell() {
  return (
    <DeviceAgentPolicyProvider>
      <PolicyLeaveGuard />
      <Stack screenOptions={{ headerShown: false, gestureEnabled: true }} />
      <PolicyReviewSheet />
      <PolicyConflictSheet />
    </DeviceAgentPolicyProvider>
  );
}

function PolicyLeaveGuard() {
  const navigation = useNavigation();
  const { t } = useAppTranslation(["deviceAgentPolicy", "common"]);
  // 登出、换账号时页面必须能被移走，不拦。
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const { changes, saving, discard } = useDeviceAgentPolicyEditor();
  const guarded = isAuthenticated && (changes.length > 0 || saving);

  // 「放弃修改」分两步：先清掉草稿，等拦截解除了再继续刚才的离开动作。
  // 拦截还在时直接重发，SDK 58 的 expo-router 会再拦一次，弹窗就关不掉了。
  const pendingActionRef = useRef<Parameters<typeof navigation.dispatch>[0] | null>(null);
  useEffect(() => {
    const action = pendingActionRef.current;
    if (guarded || !action) return;
    pendingActionRef.current = null;
    // source 要显式写回原值（多半是 undefined）：不写的话 SDK 58 会补上策略页自己的 key，
    // 底部导航「回工作台」是发给外层栈的，外层栈里找不到这个 key，就会清了草稿却哪也没去。
    navigation.dispatch({ ...action, source: action.source });
  }, [guarded, navigation]);

  usePreventRemove(guarded, ({ data }) => {
    if (saving) {
      Alert.alert(t("leave.savingTitle"), t("leave.savingContent"), [{ text: t("common:actions.confirm") }]);
      return;
    }
    Alert.alert(
      t("leave.title"),
      t("leave.content", {
        count: changes.length,
        categories: formatPolicyCategories(sortPolicyCategories(changes.map((change) => change.category)), t),
      }),
      [
        { text: t("leave.keep"), style: "cancel" },
        {
          text: t("leave.discard"),
          style: "destructive",
          onPress: () => {
            pendingActionRef.current = data.action;
            discard();
          },
        },
      ],
    );
  });
  return null;
}
