// 一条指令的摘要（类型 + 阶段标签、谁何时下达、阶段说明、平板回报的原因）。
// 查找类指令与重置锁屏密码用各自的文案组（findDevice.* / lockReset.*），规则照网页端 FindDeviceSection / DeviceDetailDrawer。
import { StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { StatusTag } from "@/components/device-management/primitives";
import { HB_COLORS } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import {
  DEVICE_AGENT_FIND_RESULT_DETAILS,
  DEVICE_AGENT_LOCK_RESET_REASONS,
  getDeviceAgentCommandStage,
  getDeviceAgentFindCommandType,
  getDeviceAgentKnownValue,
} from "./logic";
import { DEVICE_AGENT_COMMAND_STAGE_TONES, formatDeviceAgentDateTime } from "./presentation";
import type { DeviceAgentCommand } from "./types";

type Translate = ReturnType<typeof useAppTranslation>["t"];

/** 查找类指令的阶段说明：等待中写「到 X 还没取走就作废」，其余写平板结束时间。 */
export function describeDeviceAgentFindCommand(command: DeviceAgentCommand, t: Translate) {
  const stage = getDeviceAgentCommandStage(command);
  const type = getDeviceAgentFindCommandType(command);
  const knownDetail = getDeviceAgentKnownValue(command.resultDetail, DEVICE_AGENT_FIND_RESULT_DETAILS);
  return {
    stage,
    typeLabel: type ? t(`deviceAgent:findDevice.actions.${type}`) : command.type || "—",
    stageLabel: t(`deviceAgent:findDevice.stage.${stage}`),
    requestedLine: t("deviceAgent:findDevice.requestedLine", {
      by: command.requestedBy || "—",
      at: formatDeviceAgentDateTime(command.requestedAtUtc),
    }),
    hint: stage === "waiting"
      ? t("deviceAgent:findDevice.stageHint.waiting", { at: formatDeviceAgentDateTime(command.expiresAtUtc) })
      : t(`deviceAgent:findDevice.stageHint.${stage}`, { at: formatDeviceAgentDateTime(command.finishedAtUtc) }),
    // 平板回报的原文只当文本：认识的翻成人话，不认识的原样显示。
    resultLine: command.resultDetail
      ? t("deviceAgent:findDevice.resultLine", {
        detail: knownDetail ? t(`deviceAgent:findDevice.resultDetail.${knownDetail}`) : command.resultDetail,
      })
      : null,
  };
}

/** 重置锁屏密码的阶段说明：还在等（Pending）统一写有效期；做成了不写原因。 */
export function describeDeviceAgentLockResetCommand(command: DeviceAgentCommand, t: Translate) {
  const stage = getDeviceAgentCommandStage(command);
  const knownReason = getDeviceAgentKnownValue(command.resultDetail, DEVICE_AGENT_LOCK_RESET_REASONS);
  return {
    stage,
    typeLabel: t("deviceAgent:commands.type.reset_lock_password"),
    stageLabel: t(`deviceAgent:lockReset.stage.${stage}`),
    requestedLine: t("deviceAgent:lockReset.requestedLine", {
      by: command.requestedBy || "—",
      at: formatDeviceAgentDateTime(command.requestedAtUtc),
    }),
    hint: command.status === "Pending"
      ? t("deviceAgent:lockReset.stageHint.pending", { at: formatDeviceAgentDateTime(command.expiresAtUtc) })
      : t(`deviceAgent:lockReset.stageHint.${stage}`, { at: formatDeviceAgentDateTime(command.finishedAtUtc) }),
    resultLine: command.resultDetail && stage !== "done"
      ? t("deviceAgent:lockReset.reasonLine", {
        reason: knownReason ? t(`deviceAgent:lockReset.reason.${knownReason}`) : command.resultDetail,
      })
      : null,
  };
}

export function DeviceAgentCommandSummary({
  command,
  kind,
  t,
  showType = true,
}: {
  command: DeviceAgentCommand;
  kind: "find" | "lockReset";
  t: Translate;
  showType?: boolean;
}) {
  const summary = kind === "find" ? describeDeviceAgentFindCommand(command, t) : describeDeviceAgentLockResetCommand(command, t);
  return (
    <View style={styles.wrap}>
      <View style={styles.titleRow}>
        {showType ? <Text style={styles.type}>{summary.typeLabel}</Text> : null}
        <StatusTag tone={DEVICE_AGENT_COMMAND_STAGE_TONES[summary.stage]} label={summary.stageLabel} />
      </View>
      <Text style={styles.secondary}>{summary.requestedLine}</Text>
      <Text style={styles.secondary}>{summary.hint}</Text>
      {summary.resultLine ? <Text style={styles.result} selectable>{summary.resultLine}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 4 },
  titleRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  type: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  secondary: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textSecondary },
  result: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textPrimary },
});
