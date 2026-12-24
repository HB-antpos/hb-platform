// 对讲的界面：聊天页顶部的状态条、底部的按住说话、谁在线、打卡后的提示、列表里的「对讲 N 人」。
// 颜色、圆角沿用群聊现有的写法，不另做一套。
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { ActivityIndicator, PanResponder, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button } from "react-native-paper";
import Svg, { Circle } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { useCallStore } from "./call-store";
import { chatErrorKey } from "./errors";
import { useMyGuid } from "./hooks";
import {
  INTERCOM_MAX_TALK_MS,
  INTERCOM_WARN_REMAINING_MS,
  closeReasonKey,
  describeTalkPhase,
  formatTalkClock,
  remainingTalkSeconds,
  type IntercomMember,
  type IntercomTalkPhase,
  type IntercomTarget,
} from "./intercom";
import { beginIntercomTalk, endIntercomTalk, leaveIntercomPanel, setIntercomTarget, warnTalkEnding } from "./intercom-runtime";
import { useIntercomStore } from "./intercom-store";
import { isSameUser } from "./messages";
import { buildChatRoomHref } from "./routes";
import { CHAT_COLORS, ChatTag, PersonAvatar } from "./ui";
import { useIntercomActions, useIntercomMembers, useIntercomState, useTalkElapsed, type RoomIntercom } from "./use-intercom";

type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];

const ON_BACKGROUND = "#ECFDF3";
const MINE_BACKGROUND = "#EAF2FF";
const RING_TRACK = "#C9DDFB";

// ---- 聊天页顶部的状态条

/** onMessage 收文案键：error 是没开成 / 没关成，info 是「已关闭，这次上班不再弹提示」。 */
type IntercomMessageHandler = (key: string, kind: "error" | "info") => void;

/** 对讲开关，聊天页顶部和群聊信息里是同一个。点一下立即开 / 关，不用再确认。 */
export function IntercomSwitch({ intercom, onMessage }: { intercom: RoomIntercom; onMessage: IntercomMessageHandler }) {
  const { t } = useAppTranslation("chat");
  const busy = useIntercomStore((state) => state.busy);
  const { open, close } = useIntercomActions();
  const toggle = async (next: boolean) => {
    if (next) {
      const result = await open(intercom.conversationId);
      if (!result.ok && result.errorKey) onMessage(result.errorKey, "error");
      return;
    }
    // 没打卡手动开的没有「这次上班」，只说已关闭。
    const closedKey = intercom.manual ? "intercom.closed.manual" : "intercom.closed.byUser";
    const errorKey = await close();
    onMessage(errorKey ?? closedKey, errorKey ? "error" : "info");
  };
  return (
    <Switch
      accessibilityLabel={t("intercom.bar.switch")}
      value={intercom.openHere}
      disabled={busy}
      onValueChange={(next) => void toggle(next)}
    />
  );
}

/**
 * 开着、关着、谁在说，右边是开关。点左边的字看谁开着对讲：群里有对讲权限的人都能看，不用打卡，也不用自己开着。
 * 没打卡的管理员、店长也有开关（手动开）；其他人没打卡时只有「打卡上班后可用」。
 */
export function IntercomBar({ intercom, managerGuids, onMessage }: {
  intercom: RoomIntercom;
  managerGuids: ReadonlySet<string>;
  onMessage: IntercomMessageHandler;
}) {
  const { t } = useAppTranslation("chat");
  const { bar } = intercom;
  const elapsedMs = useTalkElapsed(bar.kind === "talking" ? bar.talk : null);
  const [membersOpen, setMembersOpen] = useState(false);
  const canView = intercom.viewableCount !== null && Boolean(intercom.conversationId);
  // 正看着名单时状态变了（开始说话、群不能看了）就收起来。
  useEffect(() => {
    if (!canView) setMembersOpen(false);
  }, [canView]);
  const inCall = useCallStore((state) => state.live !== null && state.live.stage !== "over");
  if (bar.kind === "hidden") return null;
  // 打电话时对讲听不到也说不了，挂断后自己恢复，开关先收起来。
  if (inCall && intercom.openHere) {
    return (
      <View style={[styles.bar, styles.barOff]}>
        <MaterialCommunityIcons name="radio-handheld" size={18} color={HB_COLORS.textSecondary} />
        <Text style={[styles.barText, { color: HB_COLORS.textSecondary }]} numberOfLines={2}>{t("call.intercomPaused")}</Text>
      </View>
    );
  }

  const tone = bar.kind === "talking" && bar.talk.mine ? "mine" : bar.kind === "on" || bar.kind === "talking" ? "on" : "off";
  const color = tone === "mine" ? HB_COLORS.action : tone === "on" ? HB_COLORS.success : HB_COLORS.textSecondary;
  const text = (() => {
    switch (bar.kind) {
      case "offDuty":
        return bar.onlineCount ? t("intercom.bar.offDutyOnline", { count: bar.onlineCount }) : t("intercom.bar.offDuty");
      case "storeClosed":
        return bar.onlineCount ? t("intercom.bar.storeClosedOnline", { count: bar.onlineCount }) : t("intercom.bar.storeClosed");
      case "watch":
        return t("intercom.bar.watch", { count: bar.onlineCount });
      case "off": {
        if (bar.elsewhere) return t("intercom.bar.elsewhere");
        const reason = closeReasonKey(bar.reason);
        return reason ? t(reason) : t("intercom.bar.off", { count: bar.onlineCount });
      }
      case "on":
        return t("intercom.bar.on", { count: bar.onlineCount });
      case "talking":
        if (bar.talk.mine) {
          const clock = { elapsed: formatTalkClock(elapsedMs), limit: formatTalkClock(INTERCOM_MAX_TALK_MS) };
          return bar.talk.directed
            ? t("intercom.bar.mineTalkingTo", { ...clock, name: bar.talk.recipientName || t("unknownPerson") })
            : t("intercom.bar.mineTalking", clock);
        }
        return t(bar.talk.directed ? "intercom.bar.otherTalkingToMe" : "intercom.bar.otherTalking", {
          name: bar.talk.speakerName || t("unknownPerson"),
          elapsed: formatTalkClock(elapsedMs),
        });
    }
  })();

  return (
    <View style={[styles.bar, tone === "mine" ? styles.barMine : tone === "on" ? styles.barOn : styles.barOff]}>
      <Pressable
        accessibilityRole={canView ? "button" : undefined}
        accessibilityHint={canView ? t("intercom.bar.viewMembers") : undefined}
        disabled={!canView}
        onPress={() => setMembersOpen(true)}
        style={({ pressed }) => [styles.barMain, pressed && styles.pressed]}
      >
        <MaterialCommunityIcons name={bar.kind === "talking" ? "waveform" : "radio-handheld"} size={18} color={color} />
        {/* 读秒每 250 毫秒变一次，不让读屏跟着念。 */}
        <Text
          style={[styles.barText, { color }]}
          numberOfLines={2}
          accessibilityLiveRegion={bar.kind === "talking" ? "none" : "polite"}
        >
          {text}
        </Text>
        {canView ? <MaterialCommunityIcons name="chevron-right" size={18} color={color} /> : null}
      </Pressable>
      {intercom.usable ? <IntercomSwitch intercom={intercom} onMessage={onMessage} /> : null}
      {membersOpen && canView ? (
        <IntercomMembersSheet
          conversationId={intercom.conversationId!}
          storeName={intercom.storeName}
          managerGuids={managerGuids}
          target={null}
          // 从状态条点开只是看，不在这里选「只对谁说」：那个在按住说话旁边的名单里选。
          onPick={undefined}
          onDismiss={() => setMembersOpen(false)}
        />
      ) : null}
    </View>
  );
}

// ---- 聊天页底部：按住说话

const RING_SIZE = 148;
const RING_STROKE = 6;
const BUTTON_SIZE = 120;

/**
 * 底部的对讲面板。左边回到打字，右边看谁在线。
 * canType：全员禁言时只禁文字不禁对讲，这时没有「打字」。
 * mute：自己被按人禁言时，上面多一行说明；blocked 是连对讲也禁了，按住说话变灰按不动（听不受影响）。
 */
export function IntercomPanel({ intercom, canType, managerGuids, mute = null, onType }: {
  intercom: RoomIntercom;
  canType: boolean;
  managerGuids: ReadonlySet<string>;
  mute?: { text: string; blocked: boolean } | null;
  onType: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const insets = useSafeAreaInsets();
  const talk = useIntercomStore((state) => state.talk);
  const pressing = useIntercomStore((state) => state.pressing);
  const target = useIntercomStore((state) => state.target);
  const [membersOpen, setMembersOpen] = useState(false);
  const elapsedMs = useTalkElapsed(talk);
  const phase = describeTalkPhase(talk, pressing);
  const onlineCount = intercom.state?.onlineCount ?? 0;
  const remaining = remainingTalkSeconds(elapsedMs);
  const blocked = Boolean(mute?.blocked);

  // 剩 5 秒时提醒一次。
  const warnedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!talk?.mine || warnedFor.current === talk.talkId) return;
    if (INTERCOM_MAX_TALK_MS - elapsedMs <= INTERCOM_WARN_REMAINING_MS) {
      warnedFor.current = talk.talkId;
      warnTalkEnding();
    }
  }, [elapsedMs, talk]);

  useEffect(() => leaveIntercomPanel, []);

  const hint = (() => {
    // 别人正在说时仍然写谁在说：被禁言的人照样听得到。
    if (blocked && phase !== "other") return t("mute.canListen");
    switch (phase) {
      case "mine":
        if (talk?.directed) {
          return t("intercom.panel.remainingTo", { seconds: remaining, name: talk.recipientName || t("unknownPerson") });
        }
        // 在线人数里有自己。
        return onlineCount > 1
          ? t("intercom.panel.remainingListeners", { seconds: remaining, count: onlineCount - 1 })
          : t("intercom.panel.remaining", { seconds: remaining });
      case "other":
        return talk?.speakerName ? t("intercom.panel.waitHint", { name: talk.speakerName }) : t("intercom.panel.waitHintUnknown");
      case "connecting":
        return t("intercom.panel.connectingHint");
      case "idle":
        return t("intercom.panel.holdHint");
    }
  })();

  return (
    <View style={[styles.panel, { paddingBottom: Math.max(insets.bottom, HB_SPACING.sm) }]}>
      {mute ? (
        <View style={styles.muted}>
          <MaterialCommunityIcons name="message-off-outline" size={18} color={HB_COLORS.danger} />
          <Text style={styles.mutedText} numberOfLines={2} accessibilityLiveRegion="polite">{mute.text}</Text>
        </View>
      ) : null}
      {/* 说不了的时候也不留「只对某某说」那一行。 */}
      {target && !blocked ? <TargetRow target={target} locked={pressing || Boolean(talk)} /> : null}
      <View style={styles.panelRow}>
        {canType ? (
          <SideButton icon="keyboard-outline" label={t("intercom.panel.type")} onPress={onType} />
        ) : (
          <View style={styles.side} />
        )}
        <TalkButton phase={phase} blocked={blocked} progress={phase === "mine" ? Math.min(1, elapsedMs / INTERCOM_MAX_TALK_MS) : 0} />
        <SideButton
          icon="account-group-outline"
          label={t("intercom.panel.online", { count: onlineCount })}
          onPress={() => setMembersOpen(true)}
        />
      </View>
      <Text style={styles.panelHint} numberOfLines={1} accessibilityLiveRegion={phase === "mine" ? "none" : "polite"}>{hint}</Text>
      {membersOpen && intercom.conversationId ? (
        <IntercomMembersSheet
          conversationId={intercom.conversationId}
          storeName={intercom.storeName}
          managerGuids={managerGuids}
          target={target}
          // 被禁了对讲：名单照样能看，但不能选「只对谁说」。
          onPick={blocked ? undefined : (member) => {
            setIntercomTarget({ userGuid: member.userGuid, displayName: member.displayName, reply: false });
            setMembersOpen(false);
          }}
          onDismiss={() => setMembersOpen(false)}
        />
      ) : null}
    </View>
  );
}

/** 正停在只对一个人说。右边点一下回到全店；正在说或正在听时不能换。 */
function TargetRow({ target, locked }: { target: IntercomTarget; locked: boolean }) {
  const { t } = useAppTranslation("chat");
  const name = target.displayName || t("unknownPerson");
  return (
    <View style={styles.target}>
      <MaterialCommunityIcons name={target.reply ? "reply" : "account-voice"} size={18} color={HB_COLORS.action} />
      <Text style={styles.targetText} numberOfLines={1} accessibilityLiveRegion="polite">
        {t(target.reply ? "intercom.panel.targetReply" : "intercom.panel.target", { name })}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: locked }}
        disabled={locked}
        hitSlop={12}
        onPress={() => setIntercomTarget(null)}
        style={({ pressed }) => [styles.targetReset, locked && styles.dim, pressed && styles.pressed]}
      >
        <Text style={styles.targetResetText}>{t("intercom.panel.toEveryone")}</Text>
      </Pressable>
    </View>
  );
}

const PHASE_LABELS: Record<IntercomTalkPhase, string> = {
  idle: "intercom.panel.hold",
  connecting: "intercom.panel.connecting",
  mine: "intercom.panel.release",
  other: "intercom.panel.wait",
};

/** blocked：被禁言并且连对讲也禁了。按钮变灰、不接手势；正按着的时候被禁，马上松开。 */
function TalkButton({ phase, progress, blocked }: { phase: IntercomTalkPhase; progress: number; blocked: boolean }) {
  const { t } = useAppTranslation("chat");
  const pressing = useIntercomStore((state) => state.pressing);
  useEffect(() => {
    if (blocked) endIntercomTalk();
  }, [blocked]);
  // 手势回调只创建一次，按下和松手都直接问 store 现在的状态。
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // 说话时手指滑到聊天记录上，也不让列表抢走。
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: beginIntercomTalk,
      onPanResponderRelease: endIntercomTalk,
      onPanResponderTerminate: endIntercomTalk,
    }),
  ).current;

  const waiting = phase === "other" || blocked;
  const active = phase === "mine" && !blocked;
  const connecting = phase === "connecting" && !blocked;
  const radius = (RING_SIZE - RING_STROKE) / 2;
  const circumference = 2 * Math.PI * radius;
  const color = active ? HB_COLORS.white : waiting ? HB_COLORS.textSecondary : HB_COLORS.action;

  return (
    <View
      {...(blocked ? {} : responder.panHandlers)}
      // 触摸只落在这一层，不落在里面的图标和字上：按下后话筒会换成转圈，手指要是正按在话筒上，
      // 被按的视图没了，松手的事件就丢了，松开以后还在说。
      pointerEvents="box-only"
      accessible
      accessibilityRole="button"
      accessibilityLabel={t(blocked ? "intercom.panel.hold" : PHASE_LABELS[phase])}
      accessibilityHint={waiting ? undefined : t("intercom.panel.accessibilityHint")}
      accessibilityState={{ disabled: waiting, busy: phase === "connecting" && !blocked }}
      // 读屏模式下按不住，改成点一下开始、再点一下结束。
      accessibilityActions={blocked ? [] : [{ name: "activate" }]}
      onAccessibilityAction={() => (blocked ? undefined : pressing ? endIntercomTalk() : beginIntercomTalk())}
      style={styles.ring}
    >
      <Svg width={RING_SIZE} height={RING_SIZE} style={StyleSheet.absoluteFill}>
        <Circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={radius}
          fill="none"
          strokeWidth={RING_STROKE}
          stroke={waiting ? HB_COLORS.outlineMuted : active ? RING_TRACK : MINE_BACKGROUND}
        />
        {active ? (
          // 外圈走时间：从 12 点方向顺时针走满是 30 秒。
          <Circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={radius}
            fill="none"
            strokeWidth={RING_STROKE}
            stroke={HB_COLORS.action}
            strokeLinecap="round"
            strokeDasharray={`${circumference * progress} ${circumference}`}
            rotation={-90}
            origin={`${RING_SIZE / 2}, ${RING_SIZE / 2}`}
          />
        ) : null}
      </Svg>
      <View style={[styles.talk, active && styles.talkActive, waiting && styles.talkWaiting, connecting && styles.talkConnecting]}>
        {connecting ? (
          <ActivityIndicator color={HB_COLORS.action} />
        ) : (
          <MaterialCommunityIcons name={waiting ? "microphone-off" : "microphone"} size={30} color={color} />
        )}
        <Text style={[styles.talkText, { color }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
          {t(blocked ? "intercom.panel.hold" : PHASE_LABELS[phase])}
        </Text>
      </View>
    </View>
  );
}

function SideButton({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [styles.side, pressed && styles.pressed]}
    >
      <View style={styles.sideCircle}>
        <MaterialCommunityIcons name={icon} size={22} color={HB_COLORS.textPrimary} />
      </View>
      <Text style={styles.sideText} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

// ---- 谁在线

/**
 * 这家店谁开着对讲（包括没打卡手动开的管理员、店长），今天在班但没开的也列。
 * onPick 有值时（自己开着对讲），点一个开着对讲的同事就只对他说；为空时只是看。
 */
function IntercomMembersSheet({ conversationId, storeName, managerGuids, target, onPick, onDismiss }: {
  conversationId: string;
  storeName: string;
  managerGuids: ReadonlySet<string>;
  target: IntercomTarget | null;
  onPick: ((member: IntercomMember) => void) | undefined;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const myGuid = useMyGuid();
  const members = useIntercomMembers(conversationId);
  const list = members.data ?? [];
  const online = list.filter((member) => member.intercomOn).length;
  const canPick = (member: IntercomMember) => Boolean(onPick) && member.intercomOn && !isSameUser(member.userGuid, myGuid);

  return (
    <BusinessSheet
      visible
      title={members.data ? t("intercom.members.title", { count: online }) : t("intercom.members.loading")}
      subtitle={t("intercom.members.subtitle", { store: storeName })}
      onDismiss={onDismiss}
    >
      {list.some(canPick) ? <Text style={styles.pickHint}>{t("intercom.members.pickHint")}</Text> : null}
      {members.data ? (
        list.length ? (
          list.map((member, index) => (
            <MemberRow
              key={member.userGuid}
              member={member}
              first={index === 0}
              mine={isSameUser(member.userGuid, myGuid)}
              manager={managerGuids.has(member.userGuid.toLowerCase())}
              picked={isSameUser(member.userGuid, target?.userGuid ?? "")}
              onPick={onPick && canPick(member) ? () => onPick(member) : undefined}
            />
          ))
        ) : (
          <Text style={styles.sheetNote}>{t("intercom.members.empty")}</Text>
        )
      ) : members.isError ? (
        <Text style={styles.sheetNote}>{t(chatErrorKey(members.error))}</Text>
      ) : (
        <ActivityIndicator style={styles.sheetLoading} color={HB_COLORS.action} />
      )}
      {onPick ? (
        <View style={styles.speakerNote}>
          <MaterialCommunityIcons name="volume-high" size={16} color={HB_COLORS.textSecondary} />
          <Text style={styles.speakerNoteText}>{t("intercom.members.speaker")}</Text>
        </View>
      ) : null}
    </BusinessSheet>
  );
}

function MemberRow({ member, first, mine, manager, picked, onPick }: {
  member: IntercomMember;
  first: boolean;
  mine: boolean;
  manager: boolean;
  picked: boolean;
  /** 为空表示不能点：自己，或者没开对讲。 */
  onPick: (() => void) | undefined;
}) {
  const { t } = useAppTranslation("chat");
  const name = member.displayName || t("unknownPerson");
  const status = t(
    member.isSpeaking ? "intercom.members.speaking" : member.intercomOn ? "intercom.members.online" : "intercom.members.off",
  );
  return (
    <Pressable
      accessibilityRole={onPick ? "button" : undefined}
      accessibilityLabel={`${name}, ${status}`}
      accessibilityHint={onPick ? t("intercom.members.pickAction", { name }) : undefined}
      accessibilityState={onPick ? { selected: picked } : undefined}
      disabled={!onPick}
      onPress={onPick}
      style={({ pressed }) => [styles.member, !first && styles.memberDivider, pressed && styles.pressed]}
    >
      <View style={member.intercomOn ? undefined : styles.dim}>
        <PersonAvatar userGuid={member.userGuid} name={name} mine={mine} size={40} />
      </View>
      <View style={styles.memberName}>
        <Text style={[styles.memberNameText, !member.intercomOn && styles.memberOff]} numberOfLines={1}>
          {mine ? t("intercom.members.me", { name }) : name}
        </Text>
        {manager ? <ChatTag tone="manager" label={t("room.managerTag")} /> : null}
      </View>
      <Text style={[styles.memberStatus, !member.intercomOn && styles.memberStatusOff]}>{status}</Text>
      {onPick ? (
        <MaterialCommunityIcons name={picked ? "check-circle" : "microphone-outline"} size={20} color={HB_COLORS.action} />
      ) : null}
    </Pressable>
  );
}

// ---- 打卡后的提示

const PROMPT_POINTS: { icon: IconName; key: string }[] = [
  { icon: "microphone", key: "intercom.prompt.pointTalk" },
  { icon: "lock-outline", key: "intercom.prompt.pointLocked" },
  { icon: "clock-outline", key: "intercom.prompt.pointAutoOff" },
];

/**
 * 打完上班卡弹一次「开启对讲」。挂在外壳里：打卡页、任何页面上都能弹出来。
 * 要不要弹由服务端按「这个人 + 这张上班卡」决定（shouldPrompt），换手机、重装都不会多弹。
 */
export function IntercomPrompt() {
  const router = useRouter();
  const state = useIntercomState();
  const busy = useIntercomStore((store) => store.busy);
  const { open, close } = useIntercomActions();
  const [errorKey, setErrorKey] = useState<string | null>(null);
  // 点了「这次不开」先收起来，不等服务端回答。
  const [dismissed, setDismissed] = useState(false);
  const shouldPrompt = Boolean(state?.available && state.shouldPrompt && !state.isOpen);

  useEffect(() => {
    // 服务端记下选择以后复位，下一张上班卡才能再弹。
    if (!shouldPrompt) {
      setDismissed(false);
      setErrorKey(null);
    }
  }, [shouldPrompt]);

  if (!state || !shouldPrompt || dismissed) return null;

  const accept = async () => {
    setErrorKey(null);
    const result = await open();
    if (!result.ok) {
      if (result.errorKey) setErrorKey(result.errorKey);
      return;
    }
    // 直接进本店门店群，底部停在按住说话。
    if (result.state.conversationId) router.push(buildChatRoomHref(result.state.conversationId) as Href);
  };
  const skip = () => {
    setDismissed(true);
    void close();
  };

  return <IntercomPromptSheet storeName={state.storeName} busy={busy} errorKey={errorKey} onAccept={() => void accept()} onSkip={skip} />;
}

/** 提示的样子。划掉和点「这次不开」一样，都保持关闭。 */
function IntercomPromptSheet({ storeName, busy, errorKey, onAccept, onSkip }: {
  storeName: string;
  busy: boolean;
  errorKey: string | null;
  onAccept: () => void;
  onSkip: () => void;
}) {
  const { t } = useAppTranslation("chat");
  return (
    <BusinessSheet visible title={t("intercom.prompt.title", { store: storeName })} onDismiss={onSkip} dismissable={!busy}>
      <View style={styles.promptBanner}>
        <MaterialCommunityIcons name="check-circle" size={18} color={HB_COLORS.success} />
        <Text style={styles.promptBannerText} numberOfLines={1}>{t("intercom.prompt.banner", { store: storeName })}</Text>
      </View>
      {PROMPT_POINTS.map(({ icon, key }) => (
        <View key={key} style={styles.promptPoint}>
          <MaterialCommunityIcons name={icon} size={20} color={HB_COLORS.action} />
          <Text style={styles.promptPointText}>{t(key)}</Text>
        </View>
      ))}
      {errorKey ? <Text style={styles.promptError} accessibilityRole="alert">{t(errorKey)}</Text> : null}
      <Button mode="contained" loading={busy} disabled={busy} onPress={onAccept} contentStyle={styles.promptButton}>
        {t("intercom.prompt.open")}
      </Button>
      <Button mode="text" disabled={busy} onPress={onSkip} contentStyle={styles.promptButton}>
        {t("intercom.prompt.skip")}
      </Button>
      <Text style={styles.promptFootnote}>{t("intercom.prompt.footnote")}</Text>
    </BusinessSheet>
  );
}

// ---- 群聊列表

/** 本店门店群名字后面的「对讲 N 人」。 */
export function IntercomTag({ count }: { count: number }) {
  const { t } = useAppTranslation("chat");
  return (
    <View style={styles.tag}>
      <MaterialCommunityIcons name="radio-handheld" size={12} color={HB_COLORS.success} />
      <Text style={styles.tagText} numberOfLines={1}>{t("intercom.tag", { count })}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 44,
    marginHorizontal: HB_SPACING.sm,
    marginBottom: 6,
    paddingHorizontal: 10,
    borderRadius: HB_RADIUS.control,
  },
  barOn: { backgroundColor: ON_BACKGROUND },
  barMine: { backgroundColor: MINE_BACKGROUND },
  barOff: { backgroundColor: HB_COLORS.surfaceMuted },
  // 字和图标是一个可点的区域，高度撑满状态条（44）才好点。
  barMain: { flex: 1, flexDirection: "row", alignItems: "center", alignSelf: "stretch", gap: HB_SPACING.xs },
  barText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", fontVariant: ["tabular-nums"] },
  panel: {
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingTop: HB_SPACING.sm,
    paddingHorizontal: HB_SPACING.md,
    backgroundColor: HB_COLORS.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HB_COLORS.outline,
  },
  panelRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", alignSelf: "stretch", maxWidth: 420 },
  panelHint: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  muted: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "stretch",
    gap: HB_SPACING.xs,
    minHeight: 44,
    paddingHorizontal: 10,
    borderRadius: HB_RADIUS.control,
    backgroundColor: CHAT_COLORS.mutedBackground,
  },
  mutedText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.danger },
  target: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "stretch",
    gap: HB_SPACING.xs,
    minHeight: 44,
    paddingHorizontal: 10,
    borderRadius: HB_RADIUS.control,
    backgroundColor: MINE_BACKGROUND,
  },
  targetText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
  targetReset: { minHeight: 32, justifyContent: "center" },
  targetResetText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  ring: { width: RING_SIZE, height: RING_SIZE, alignItems: "center", justifyContent: "center" },
  talk: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    borderRadius: BUTTON_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    borderWidth: 1,
    borderColor: RING_TRACK,
    backgroundColor: HB_COLORS.white,
  },
  talkActive: { borderColor: HB_COLORS.action, backgroundColor: HB_COLORS.action },
  talkWaiting: { borderColor: HB_COLORS.outlineMuted, backgroundColor: HB_COLORS.surfaceMuted },
  talkConnecting: { backgroundColor: MINE_BACKGROUND },
  talkText: { fontSize: 16, lineHeight: 22, fontWeight: "700" },
  side: { width: 72, alignItems: "center", gap: 6 },
  sideCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.white,
  },
  sideText: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  pressed: { opacity: 0.6 },
  member: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 56 },
  memberDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HB_COLORS.outlineMuted },
  memberName: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  memberNameText: { flexShrink: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  memberOff: { color: HB_COLORS.textSecondary },
  memberStatus: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.success },
  memberStatusOff: { fontWeight: "400", color: HB_COLORS.textSecondary },
  dim: { opacity: 0.45 },
  pickHint: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  sheetNote: { paddingVertical: HB_SPACING.md, textAlign: "center", fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  sheetLoading: { paddingVertical: HB_SPACING.md },
  speakerNote: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingTop: HB_SPACING.xs },
  speakerNoteText: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  promptBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 40,
    paddingHorizontal: 10,
    borderRadius: HB_RADIUS.control,
    backgroundColor: ON_BACKGROUND,
  },
  promptBannerText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.success },
  promptPoint: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 28 },
  promptPointText: { flex: 1, fontSize: 15, lineHeight: 22, color: HB_COLORS.textPrimary },
  promptError: { fontSize: 14, lineHeight: 20, color: HB_COLORS.danger },
  promptButton: { minHeight: 46 },
  promptFootnote: { textAlign: "center", fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  tag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 1,
    backgroundColor: ON_BACKGROUND,
  },
  tagText: { fontSize: 11, lineHeight: 16, fontWeight: "600", color: HB_COLORS.success },
});
