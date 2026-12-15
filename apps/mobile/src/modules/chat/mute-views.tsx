// 按人禁言的弹层：对一个成员能做的操作（禁言、解除、改时长、移出），和选禁言多久。
// 两步在同一个弹层里换内容，不关了再开；成员页从操作那一步进，聊天页长按消息直接进选时长那一步。
import { useState, type ComponentProps } from "react";
import { Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { chatApi } from "./client";
import { titleOf } from "./display";
import { chatErrorKey } from "./errors";
import {
  DEFAULT_MUTE_DURATION,
  describeMuteConfirm,
  describeMuteStatus,
  isMuteActive,
  listMemberActions,
  MUTE_DURATIONS,
  type MemberAction,
} from "./mute";
import type { ConversationDetail, ConversationMember, ConversationSummary, MuteDuration } from "./types";

type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];

const ACTIONS: Record<MemberAction, { icon: IconName; labelKey: string; danger?: boolean }> = {
  mute: { icon: "message-off-outline", labelKey: "mute.action" },
  unmute: { icon: "message-check-outline", labelKey: "mute.unmute" },
  changeMute: { icon: "timer-edit-outline", labelKey: "mute.change" },
  remove: { icon: "account-remove-outline", labelKey: "members.removeFromGroup", danger: true },
};

export function MemberActionsSheet({ conversation, member, startAt, onChanged, onRemove, onDismiss }: {
  conversation: ConversationSummary;
  member: ConversationMember;
  /** menu：先列出能做的操作；duration：直接选禁言多久。 */
  startAt: "menu" | "duration";
  /** 禁言、解除成功后拿到的最新群信息。 */
  onChanged: (detail: ConversationDetail) => void;
  /** 点了「移出群聊」。弹层已经关了，由页面去确认。 */
  onRemove?: (member: ConversationMember) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const [step, setStep] = useState(startAt);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [duration, setDuration] = useState<MuteDuration>(DEFAULT_MUTE_DURATION);
  // 改时长时，「同时禁止对讲」先保持原来的选择。
  const [intercom, setIntercom] = useState(member.mute?.intercom ?? false);
  const now = new Date();
  const name = member.displayName;
  // 对讲只有门店群有，别的群不问这一项。
  const askIntercom = conversation.kind === "store";

  /** 提交期间不能关、不能重复点；没成功时把原因写在弹层里（页面上的提示会被弹层挡住）。 */
  const submit = async (action: () => Promise<ConversationDetail>) => {
    if (busy) return;
    setBusy(true);
    setErrorKey(null);
    try {
      onChanged(await action());
      onDismiss();
    } catch (error) {
      setErrorKey(chatErrorKey(error));
      setBusy(false);
    }
  };

  const run = (action: MemberAction) => {
    switch (action) {
      case "mute":
      case "changeMute":
        setErrorKey(null);
        return setStep("duration");
      case "unmute":
        return void submit(() => chatApi.unmuteMember(conversation.id, member.userGuid));
      case "remove":
        onDismiss();
        return onRemove?.(member);
    }
  };

  const error = errorKey ? <Text style={styles.error} accessibilityRole="alert">{t(errorKey)}</Text> : null;

  if (step === "menu") {
    // 没有「移出」入口的页面（聊天页）不列这一项。
    const actions = listMemberActions(member, now).filter((action) => action !== "remove" || onRemove);
    return (
      <BusinessSheet
        visible
        title={name}
        subtitle={member.mute && isMuteActive(member.mute, now) ? describeMuteStatus(t, member.mute, now) : undefined}
        onDismiss={onDismiss}
        dismissable={!busy}
      >
        {actions.map((action) => {
          const { icon, labelKey, danger } = ACTIONS[action];
          return (
            <Pressable
              key={action}
              accessibilityRole="button"
              disabled={busy}
              onPress={() => run(action)}
              style={({ pressed }) => [styles.action, (pressed || busy) && styles.pressed]}
            >
              <MaterialCommunityIcons name={icon} size={22} color={danger ? HB_COLORS.danger : HB_COLORS.textPrimary} />
              <Text style={[styles.actionText, danger && styles.actionDanger]} numberOfLines={1}>{t(labelKey)}</Text>
            </Pressable>
          );
        })}
        {error}
      </BusinessSheet>
    );
  }

  return (
    <BusinessSheet
      visible
      title={t("mute.actionName", { name })}
      subtitle={member.isManager ? `${titleOf(t, conversation)} · ${t("room.managerTag")}` : titleOf(t, conversation)}
      onDismiss={onDismiss}
      dismissable={!busy}
      onBack={startAt === "menu" && !busy ? () => setStep("menu") : undefined}
      footer={
        <Button
          mode="contained"
          loading={busy}
          disabled={busy}
          onPress={() => void submit(() => chatApi.muteMember(conversation.id, member.userGuid, { duration, intercom: askIntercom && intercom }))}
          contentStyle={styles.confirm}
        >
          {describeMuteConfirm(t, duration)}
        </Button>
      }
    >
      <View accessibilityRole="radiogroup">
        {MUTE_DURATIONS.map(({ value, labelKey }, index) => {
          const selected = value === duration;
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, disabled: busy }}
              disabled={busy}
              onPress={() => setDuration(value)}
              style={({ pressed }) => [styles.option, index > 0 && styles.divider, pressed && styles.pressed]}
            >
              <Text style={[styles.optionText, selected && styles.optionSelected]}>{t(labelKey)}</Text>
              <MaterialCommunityIcons
                name={selected ? "radiobox-marked" : "radiobox-blank"}
                size={22}
                color={selected ? HB_COLORS.action : HB_COLORS.outline}
              />
            </Pressable>
          );
        })}
      </View>
      {askIntercom ? (
        <View style={styles.intercom}>
          <View style={styles.grow}>
            <Text style={styles.intercomLabel}>{t("mute.intercom")}</Text>
            <Text style={styles.hint}>{t("mute.intercomHint")}</Text>
          </View>
          <Switch accessibilityLabel={t("mute.intercom")} value={intercom} disabled={busy} onValueChange={setIntercom} />
        </View>
      ) : null}
      <Text style={styles.hint}>{t("mute.hint", { name })}</Text>
      {error}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  action: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 48 },
  actionText: { flex: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  actionDanger: { color: HB_COLORS.danger },
  option: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 48 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HB_COLORS.outlineMuted },
  optionText: { flex: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  optionSelected: { fontWeight: "600", color: HB_COLORS.action },
  intercom: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.sm,
    minHeight: 56,
    paddingTop: HB_SPACING.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HB_COLORS.outline,
  },
  intercomLabel: { fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  hint: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  error: { fontSize: 14, lineHeight: 20, color: HB_COLORS.danger },
  confirm: { minHeight: 46 },
  pressed: { opacity: 0.6 },
});
