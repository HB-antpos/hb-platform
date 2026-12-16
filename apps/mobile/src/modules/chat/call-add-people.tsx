// 通话里加人。画在通话页自己这一层里：通话页在苹果上是系统窗口最上面的一层，用普通弹层会被它盖住。
import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { canPick, seatsLeft, type CallInfo, type CallPerson } from "./call";
import { inviteToCall } from "./call-runtime";
import { useBottomGap } from "./call-parts";
import { CallPersonRow } from "./call-people-row";
import { chatErrorKey } from "./errors";
import { isSameUser } from "./messages";
import type { ChatPerson } from "./types";
import { useCallPeople } from "./use-call";

export function AddPeopleSheet({ call, seats, onDismiss }: { call: CallInfo; seats: readonly ChatPerson[]; onDismiss: () => void }) {
  const { t } = useAppTranslation(["chat", "common"]);
  const bottomGap = useBottomGap();
  const { height } = useWindowDimensions();
  const { data, error, isLoading, refetch } = useCallPeople(call.conversationId);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const left = seatsLeft(call);

  const inCall = (person: ChatPerson) => seats.some((seat) => isSameUser(seat.userGuid, person.userGuid));
  // 已经在里面的排最前，其余保持群里的顺序。
  const people = useMemo(() => {
    const isIn = (person: CallPerson) => seats.some((seat) => isSameUser(seat.userGuid, person.userGuid));
    return [...(data ?? [])].sort((before, after) => Number(isIn(after)) - Number(isIn(before)));
  }, [data, seats]);
  // 选好以后那个人可能自己进来了。
  const chosen = people.filter((person) => picked.includes(person.userGuid) && !inCall(person));

  const toggle = (person: CallPerson) => {
    setErrorKey(null);
    setPicked((current) =>
      current.includes(person.userGuid) ? current.filter((guid) => guid !== person.userGuid) : [...current, person.userGuid],
    );
  };
  const invite = async () => {
    if (busy || chosen.length === 0) return;
    setBusy(true);
    const problem = await inviteToCall(chosen.map((person) => person.userGuid));
    setBusy(false);
    if (problem) setErrorKey(problem);
    else onDismiss();
  };

  return (
    <View style={styles.overlay}>
      <Pressable style={styles.backdrop} onPress={onDismiss} accessibilityRole="button" accessibilityLabel={t("common:actions.close")} />
      <View style={[styles.sheet, { maxHeight: height * 0.72, paddingBottom: bottomGap }]}>
        <View style={styles.handle} />
        <Text accessibilityRole="header" style={styles.title}>{t("call.add.title")}</Text>
        <Text style={styles.subtitle}>{`${call.conversationName} · ${t("call.add.left", { count: left })}`}</Text>
        {isLoading ? (
          <ActivityIndicator style={styles.placeholder} color={HB_COLORS.action} />
        ) : error && !data ? (
          <Pressable accessibilityRole="button" onPress={() => void refetch()} style={styles.placeholder}>
            <Text style={styles.problem}>{t(chatErrorKey(error))}</Text>
            <Text style={styles.link}>{t("common:actions.retry")}</Text>
          </Pressable>
        ) : (
          <FlatList
            data={people}
            extraData={chosen}
            keyExtractor={(person) => person.userGuid}
            style={styles.list}
            ListEmptyComponent={<Text style={styles.empty}>{t("call.people.empty")}</Text>}
            renderItem={({ item }) => {
              const checked = chosen.includes(item);
              return (
                <CallPersonRow
                  person={item}
                  checked={checked}
                  note={inCall(item) ? t("call.add.already") : undefined}
                  disabled={inCall(item) || !canPick(item) || (!checked && chosen.length >= left)}
                  onPress={() => toggle(item)}
                />
              );
            }}
          />
        )}
        {errorKey ? <Text style={styles.problem} accessibilityRole="alert">{t(errorKey)}</Text> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: chosen.length === 0 || busy, busy }}
          disabled={chosen.length === 0 || busy}
          onPress={() => void invite()}
          style={({ pressed }) => [styles.submit, chosen.length === 0 && styles.submitDisabled, pressed && styles.pressed]}
        >
          {busy ? <ActivityIndicator color={HB_COLORS.white} /> : null}
          <Text style={styles.submitText} numberOfLines={1}>
            {chosen.length === 0
              ? t("call.add.title")
              : chosen.length === 1
                ? t("call.add.submitOne", { name: chosen[0].displayName })
                : t("call.add.submit", { count: chosen.length })}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill, justifyContent: "flex-end", alignItems: "center" },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(16,24,40,0.44)" },
  sheet: {
    width: "100%",
    maxWidth: 680,
    backgroundColor: HB_COLORS.white,
    borderTopLeftRadius: HB_RADIUS.sheet,
    borderTopRightRadius: HB_RADIUS.sheet,
    overflow: "hidden",
  },
  handle: { width: 44, height: 4, marginTop: 10, marginBottom: 12, borderRadius: 2, backgroundColor: HB_COLORS.outline, alignSelf: "center" },
  title: { paddingHorizontal: HB_SPACING.md, fontSize: 20, lineHeight: 28, fontWeight: "700", color: HB_COLORS.textPrimary },
  subtitle: { paddingHorizontal: HB_SPACING.md, paddingBottom: HB_SPACING.xs, fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  list: { flexShrink: 1 },
  placeholder: { minHeight: 160, alignItems: "center", justifyContent: "center", gap: HB_SPACING.xs },
  empty: { paddingVertical: HB_SPACING.xl, textAlign: "center", fontSize: 14, color: HB_COLORS.textSecondary },
  problem: { paddingHorizontal: HB_SPACING.md, paddingTop: HB_SPACING.xs, fontSize: 14, lineHeight: 20, textAlign: "center", color: HB_COLORS.danger },
  link: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
  submit: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: HB_SPACING.xs,
    minHeight: 48,
    marginTop: HB_SPACING.sm,
    marginHorizontal: HB_SPACING.md,
    paddingHorizontal: HB_SPACING.md,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.action,
  },
  submitDisabled: { opacity: 0.4 },
  submitText: { flexShrink: 1, fontSize: 16, lineHeight: 22, fontWeight: "700", color: HB_COLORS.white },
  pressed: { opacity: 0.8 },
});
