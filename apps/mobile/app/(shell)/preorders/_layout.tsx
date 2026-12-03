import { Stack } from "expo-router";

export const unstable_settings = {
  anchor: "index",
};

export default function PreorderStackLayout() {
  return <Stack screenOptions={{ headerShown: false, gestureEnabled: true }} />;
}
