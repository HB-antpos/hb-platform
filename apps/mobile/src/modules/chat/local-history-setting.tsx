// 「更多设置」里的一行：手机上存的聊天记录占多少空间，点了可以清除。
import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { SettingsRow } from "@/modules/settings/ui";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useChatAccess, useMyGuid } from "./hooks";
import { localHistoryOf } from "./local-history-runtime";

export function LocalHistorySetting() {
  const { t } = useAppTranslation(["chat", "common"]);
  const myGuid = useMyGuid();
  const allowed = useChatAccess();
  const [size, setSize] = useState<number | null>(null);

  useEffect(() => {
    if (!allowed) return undefined;
    let shown = true;
    void localHistoryOf(myGuid).size().then((next) => shown && setSize(next));
    return () => {
      shown = false;
    };
  }, [allowed, myGuid]);
  if (!allowed) return null;

  const clear = async () => {
    await localHistoryOf(myGuid).wipe();
    setSize(0);
  };
  return (
    <SettingsRow
      divider
      icon="message-text-clock-outline"
      title={t("localHistory.title")}
      subtitle={size ? t("localHistory.size", { size: Math.max(0.1, size / 1024 / 1024).toFixed(1) }) : t("localHistory.empty")}
      onPress={
        size
          ? () =>
              Alert.alert(t("localHistory.confirmTitle"), t("localHistory.confirmHint"), [
                { text: t("common:actions.cancel"), style: "cancel" },
                { text: t("localHistory.clear"), style: "destructive", onPress: () => void clear() },
              ])
          : undefined
      }
      accessibilityLabel={t("localHistory.title")}
      testID="settings-chat-history"
    />
  );
}
