import { Stack } from "expo-router";

// 从通知直接打开某一张时，返回仍能回到审核列表。
export const unstable_settings = {
  anchor: "index",
};

export default function EmployeeAvatarReviewLayout() {
  return <Stack screenOptions={{ headerShown: false, gestureEnabled: true }} />;
}
