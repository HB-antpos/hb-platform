// 详情 · 指令记录：主后台每台平板只给最近一条查找类指令和最近一条重置锁屏密码，这里把各阶段时间摊开列。
import { StyleSheet, View } from "react-native";
import { HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { DeviceAgentCommandSummary } from "./command-summary";
import { getDeviceAgentFindCommandType } from "./logic";
import { formatDeviceAgentDateTime } from "./presentation";
import type { DeviceAgentCommand, DeviceAgentDevice } from "./types";
import { HintText, InfoRows, SectionCard } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

export function CommandsTab({ device, t }: { device: DeviceAgentDevice; t: Translate }) {
  const findCommand = device.latestFindCommand && getDeviceAgentFindCommandType(device.latestFindCommand)
    ? device.latestFindCommand
    : null;
  return (
    <View style={styles.stack}>
      <HintText>{t("commands.intro")}</HintText>
      <SectionCard title={t("commands.findTitle")}>
        {findCommand ? <CommandDetail command={findCommand} kind="find" t={t} /> : <HintText>{t("findDevice.none")}</HintText>}
      </SectionCard>
      <SectionCard title={t("commands.lockResetTitle")}>
        {device.latestLockResetCommand ? (
          <CommandDetail command={device.latestLockResetCommand} kind="lockReset" t={t} />
        ) : (
          <HintText>{t("lockReset.none")}</HintText>
        )}
      </SectionCard>
    </View>
  );
}

function CommandDetail({ command, kind, t }: { command: DeviceAgentCommand; kind: "find" | "lockReset"; t: Translate }) {
  const notYet = t("commands.notYet");
  return (
    <View style={styles.detail}>
      <DeviceAgentCommandSummary command={command} kind={kind} t={t} />
      <InfoRows
        items={[
          {
            label: t("commands.stepRequested"),
            value: t("commands.requestedValue", { by: command.requestedBy || "—", at: formatDeviceAgentDateTime(command.requestedAtUtc) }),
          },
          { label: t("commands.stepDelivered"), value: command.deliveredAtUtc ? formatDeviceAgentDateTime(command.deliveredAtUtc) : notYet },
          { label: t("commands.stepFinished"), value: command.finishedAtUtc ? formatDeviceAgentDateTime(command.finishedAtUtc) : notYet },
          { label: t("commands.stepExpires"), value: formatDeviceAgentDateTime(command.expiresAtUtc) },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: HB_SPACING.sm },
  detail: { gap: HB_SPACING.sm },
});
