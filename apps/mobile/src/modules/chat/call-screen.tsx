// 全屏的通话页：等接听、一对一、语音、几个人一起、没接通。数据都从 call-store.ts 读，按钮都调 call-runtime.ts。
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { router, type Href } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";
import { AddPeopleSheet } from "./call-add-people";
import { formatDuration, isLastMinute, rowsOf, seatsLeft, seatsOf, talkedMs, titleOfPeople, type CallSeat } from "./call";
import type { CallTile } from "./call-media";
import { CALL_COLORS, CallButton, CallVideo, Draggable, MAX_FONT_SCALE, RingingDots, useBottomGap, type IconName } from "./call-parts";
import { askUnlock, dismissCall, flipCallCamera, hangUpCall, minimizeCall, setCallCamera, setCallMuted, setSpeaker } from "./call-runtime";
import type { LiveCall } from "./call-store";
import type { ChatTranslate } from "./display";
import { buildChatRoomHref } from "./routes";
import { PersonAvatar } from "./ui";
import { useCallActions, useSecondClock } from "./use-call";

/** 「正在用手机流量」只在刚接通时提示这么久。 */
const CELLULAR_TIP_MS = 8_000;
const SELF_SIZE = { width: 100, height: 142 };
const TOP_BAR_HEIGHT = 52;

/** 这一通叫什么、打了多久。通话页和小窗写得一样。 */
export function describeCall(t: ChatTranslate, live: LiveCall, now: number) {
  const seats = seatsOf(live, live.plan?.people);
  const groupName = live.info?.conversationName || live.plan?.conversationName || "";
  const answered = live.info !== null && live.info.answeredAt !== null;
  const clock = formatDuration(answered ? talkedMs(live.info, now, live.clockOffset) : now - live.sinceMs);
  const status = (() => {
    if (live.stage === "over") return live.overKey ? t(live.overKey) : "";
    if (live.stage === "reconnecting") return t("call.status.reconnecting");
    if (!live.outgoing && live.stage !== "live") return t("call.status.connecting");
    return answered ? clock : t("call.status.ringing", { time: clock });
  })();
  return { seats, groupName, answered, status };
}

export function CallScreen({ live, adding, onAdding }: { live: LiveCall; adding: boolean; onAdding: (adding: boolean) => void }) {
  const { t } = useAppTranslation("chat");
  const insets = useSafeAreaInsets();
  const bottomGap = useBottomGap();
  const now = useSecondClock(live.stage !== "over");
  const { seats, groupName, answered, status } = describeCall(t, live, now);
  const mine = live.tiles.find((tile) => tile.mine) ?? null;
  const kindText = t(live.kind === "video" || live.cameraOn ? "call.video" : "call.voice");

  if (live.stage === "over") return <OverView live={live} kindText={t(live.kind === "video" ? "call.video" : "call.voice")} groupName={groupName} reason={status} />;

  const group = seats.length > 1;
  const other = group ? null : seats[0] ?? null;
  const otherVideo = other?.tile?.video ? other.tile : null;
  // 还没人接时先看到自己；接了以后对方占满，自己缩到角上。对方没开摄像头时自己也在角上。
  const waitingVideo = !group && !answered && mine?.video ? mine : null;
  const mirror = live.frontCamera;
  const left = live.info ? seatsLeft(live.info) : 0;
  const canAdd = live.info ? live.info.maxParticipants > 2 : Boolean(groupName);

  const header = group
    ? { title: t("call.peopleCount", { count: seats.length + 1 }), subtitle: [groupName, status].filter(Boolean).join(" · ") }
    : otherVideo
      ? { title: other!.displayName, subtitle: status }
      : { title: kindText, subtitle: groupName };

  return (
    <View style={styles.screen}>
      {otherVideo ? <CallVideo tile={otherVideo} /> : waitingVideo ? <CallVideo tile={waitingVideo} mirror={mirror} /> : null}
      {waitingVideo ? <View style={styles.dim} /> : null}
      {otherVideo ? <Shades /> : null}

      <View style={[styles.fill, { paddingTop: insets.top, paddingBottom: bottomGap }]}>
        <TopBar
          left={<BarButton icon="arrow-collapse" label={t("call.actions.minimize")} onPress={minimizeCall} />}
          title={header.title}
          subtitle={header.subtitle}
          right={
            // 私聊打出来的电话最多两个人，没有加人。还没拿到通话信息时，私聊没有群名。
            canAdd ? (
              <BarButton
                icon="account-plus-outline"
                label={left > 0 ? t("call.actions.add") : t("call.actions.full")}
                disabled={left <= 0}
                onPress={() => {
                  if (!askUnlock()) onAdding(true);
                }}
              />
            ) : undefined
          }
        />

        {group ? (
          <Grid seats={seats} mine={mine} live={live} t={t} />
        ) : (
          <View style={styles.middle}>
            {otherVideo ? null : <Person person={other} status={status} t={t} />}
          </View>
        )}

        <Tips live={live} now={now} hasVideo={live.tiles.some((tile) => tile.video)} t={t} />
        <View style={styles.buttons}>
          <CallButton
            icon={live.muted ? "microphone-off" : "microphone"}
            label={t(live.muted ? "call.actions.muted" : "call.actions.mute")}
            active={live.muted}
            onPress={() => setCallMuted(!live.muted)}
          />
          <CallButton
            icon={live.cameraOn ? "video" : "video-off"}
            label={t(live.cameraOn ? "call.actions.cameraOff" : "call.actions.cameraOn")}
            active={!live.cameraOn}
            onPress={() => void setCallCamera(!live.cameraOn)}
          />
          <CallButton icon="camera-flip-outline" label={t("call.actions.flip")} disabled={!live.cameraOn} onPress={flipCallCamera} />
          <CallButton
            icon="volume-high"
            label={t("call.actions.speaker")}
            active={live.speaker}
            onPress={() => setSpeaker(!live.speaker)}
          />
          <CallButton
            tone="hangUp"
            icon="phone-hangup"
            label={t(live.outgoing && !answered ? "call.actions.cancel" : group ? "call.actions.leave" : "call.actions.hangUp")}
            onPress={hangUpCall}
          />
        </View>
      </View>

      {!group && !waitingVideo && mine?.video ? <SelfView tile={mine} mirror={mirror} /> : null}
      {adding && live.info ? (
        <AddPeopleSheet call={live.info} seats={seats} onDismiss={() => onAdding(false)} />
      ) : null}
    </View>
  );
}

// ---- 顶上和提示

function TopBar({ left, title, subtitle, right }: { left: ReactNode; title: string; subtitle: string; right?: ReactNode }) {
  return (
    <View style={styles.top}>
      {left}
      <View style={styles.heading}>
        <Text accessibilityRole="header" style={styles.title} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE}>{subtitle}</Text> : null}
      </View>
      {right ?? <View style={styles.barButton} />}
    </View>
  );
}

function BarButton({ icon, label, disabled = false, onPress }: { icon: IconName; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.barButton, pressed && styles.pressed, disabled && styles.disabled]}
    >
      <MaterialCommunityIcons name={icon} size={24} color={HB_COLORS.white} />
    </Pressable>
  );
}

/** 画面上面压着字的地方，上下各一道暗影，货架再亮也看得清。 */
function Shades() {
  return (
    <>
      <View style={styles.shadeTop} />
      <View style={styles.shadeBottom} />
    </>
  );
}

function Tips({ live, now, hasVideo, t }: { live: LiveCall; now: number; hasVideo: boolean; t: ChatTranslate }) {
  // 从进来那一刻算，看到一次就够了。
  const [openedAt] = useState(() => Date.now());
  const tips: { icon: IconName; color: string; text: string }[] = [];
  if (isLastMinute(live.info, now, live.clockOffset)) tips.push({ icon: "clock-alert-outline", color: CALL_COLORS.warning, text: t("call.tips.lastMinute") });
  if (live.weak) tips.push({ icon: "wifi-strength-1-alert", color: CALL_COLORS.warning, text: t(hasVideo ? "call.tips.weakVideo" : "call.tips.weak") });
  if (live.cellular && live.cameraOn && now - openedAt < CELLULAR_TIP_MS) {
    tips.push({ icon: "signal", color: CALL_COLORS.secondary, text: t("call.tips.cellular") });
  }
  return tips.length > 0 ? (
    <View style={styles.tips} pointerEvents="none" accessibilityLiveRegion="polite">
      {tips.map((tip) => (
        <View key={tip.icon} style={styles.tip}>
          <MaterialCommunityIcons name={tip.icon} size={18} color={tip.color} />
          <Text style={styles.tipText} maxFontSizeMultiplier={MAX_FONT_SCALE}>{tip.text}</Text>
        </View>
      ))}
    </View>
  ) : null;
}

// ---- 一对一

/** 没有画面时中间放头像、名字、状态。 */
function Person({ person, status, t }: { person: CallSeat<CallTile> | null; status: string; t: ChatTranslate }) {
  return (
    <View style={styles.person}>
      {person ? (
        <>
          <PersonAvatar userGuid={person.userGuid} name={person.displayName} size={96} />
          <Text style={styles.name} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE}>{person.displayName || t("unknownPerson")}</Text>
        </>
      ) : null}
      <Text style={styles.status} maxFontSizeMultiplier={MAX_FONT_SCALE}>{person?.noteKey ? t(person.noteKey) : status}</Text>
      {person?.tile?.micOff ? (
        <View style={styles.micOff}>
          <MaterialCommunityIcons name="microphone-off" size={16} color={CALL_COLORS.muted} />
          <Text style={styles.status} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t("call.actions.muted")}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** 自己的小画面，能拖走，不会盖住顶上和底下的按钮。 */
function SelfView({ tile, mirror }: { tile: CallTile; mirror: boolean }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const bottomGap = useBottomGap();
  const top = insets.top + TOP_BAR_HEIGHT + 8;
  const right = width - SELF_SIZE.width - 12;
  return (
    <Draggable
      range={{ left: 12, right, top, bottom: height - bottomGap - 112 - SELF_SIZE.height }}
      start={{ x: right, y: top }}
      style={styles.self}
    >
      <CallVideo tile={tile} mirror={mirror} front />
    </Draggable>
  );
}

// ---- 几个人一起

function Grid({ seats, mine, live, t }: { seats: CallSeat<CallTile>[]; mine: CallTile | null; live: LiveCall; t: ChatTranslate }) {
  const me: CallSeat<CallTile> = { userGuid: live.myGuid, displayName: t("call.me"), ringing: false, noteKey: null, tile: mine };
  return (
    <View style={styles.grid}>
      {rowsOf([...seats, me]).map((row) => (
        <View key={row[0].userGuid} style={styles.gridRow}>
          {row.map((seat) => {
            const isMe = seat === me;
            const micOff = isMe ? live.muted : seat.tile?.micOff === true;
            const note = seat.ringing
              ? t("call.status.ringingShort")
              : seat.noteKey
                ? t(seat.noteKey)
                : seat.tile || isMe
                  ? t("call.status.cameraOff")
                  : t("call.status.connecting");
            return (
              <View key={seat.userGuid} style={styles.tile}>
                {seat.tile?.video ? (
                  <CallVideo tile={seat.tile} mirror={isMe && live.frontCamera} />
                ) : (
                  <View style={styles.tileEmpty}>
                    <PersonAvatar userGuid={seat.userGuid} name={isMe ? mine?.name || t("call.me") : seat.displayName} mine={isMe} size={60} />
                    <View style={styles.tileNote}>
                      {seat.ringing ? <RingingDots /> : null}
                      <Text style={styles.tileNoteText} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE}>{note}</Text>
                    </View>
                  </View>
                )}
                {/* 没叫进来、还在响的人头像上没有名字，也要写。 */}
                <View style={styles.tileName}>
                  {seat.tile || isMe ? (
                    <MaterialCommunityIcons
                      name={micOff ? "microphone-off" : "microphone"}
                      size={14}
                      color={micOff ? CALL_COLORS.muted : HB_COLORS.white}
                    />
                  ) : null}
                  <Text style={styles.tileNameText} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE}>
                    {seat.displayName || t("unknownPerson")}
                  </Text>
                </View>
                {/* 蓝框单独一层盖在画面上面：安卓的画面会盖住这一格自己的边框。 */}
                {seat.tile?.speaking && !micOff ? <View style={styles.speaking} pointerEvents="none" /> : null}
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

// ---- 没接通

function OverView({ live, kindText, groupName, reason }: { live: LiveCall; kindText: string; groupName: string; reason: string }) {
  const { t } = useAppTranslation("chat");
  const insets = useSafeAreaInsets();
  const bottomGap = useBottomGap();
  const { call } = useCallActions();
  const { plan } = live;
  const name = plan ? titleOfPeople(t, plan.people, groupName) : groupName;
  const again = (kind: LiveCall["kind"]) => {
    dismissCall();
    if (plan) void call(kind, plan);
  };
  return (
    <View style={[styles.screen, styles.fill, { paddingTop: insets.top, paddingBottom: bottomGap }]}>
      <TopBar left={<BarButton icon="close" label={t("call.actions.close")} onPress={dismissCall} />} title={kindText} subtitle={groupName} />
      <View style={styles.middle}>
        <View style={styles.person}>
          {plan?.people[0] ? <PersonAvatar userGuid={plan.people[0].userGuid} name={plan.people[0].displayName} size={96} /> : null}
          <Text style={styles.name} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE}>{name}</Text>
          <Text style={styles.status} accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{reason}</Text>
        </View>
      </View>
      {plan ? (
        <View style={[styles.buttons, styles.overButtons]}>
          <CallButton
            icon="message-text-outline"
            label={t("call.actions.message")}
            onPress={() => {
              dismissCall();
              // 从群里打的就在那个群里，不再叠一页。
              router.navigate(buildChatRoomHref(plan.conversationId) as Href);
            }}
          />
          {live.kind === "video" ? <CallButton icon="phone" label={t("call.actions.voiceInstead")} onPress={() => again("voice")} /> : null}
          <CallButton tone="accept" icon={live.kind === "video" ? "video" : "phone"} label={t("call.actions.again")} onPress={() => again(live.kind)} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: CALL_COLORS.background },
  fill: { flex: 1 },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(16,24,40,0.62)" },
  shadeTop: { position: "absolute", top: 0, left: 0, right: 0, height: 180, backgroundImage: "linear-gradient(rgba(16,24,40,0.86), rgba(16,24,40,0.62) 55%, rgba(16,24,40,0))" },
  shadeBottom: { position: "absolute", bottom: 0, left: 0, right: 0, height: 230, backgroundImage: "linear-gradient(rgba(16,24,40,0), rgba(16,24,40,0.82))" },
  top: { flexDirection: "row", alignItems: "center", minHeight: TOP_BAR_HEIGHT, paddingHorizontal: 4 },
  barButton: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  heading: { flex: 1, minWidth: 0, alignItems: "center" },
  title: { fontSize: 16, lineHeight: 22, fontWeight: "700", color: HB_COLORS.white },
  subtitle: { fontSize: 13, lineHeight: 18, color: CALL_COLORS.secondary, fontVariant: ["tabular-nums"] },
  middle: { flex: 1, minHeight: 0 },
  // 头像放在中间偏上，视线正对着，也不会被底下的提示条挤到。
  person: { alignItems: "center", paddingTop: "18%", paddingHorizontal: 28 },
  name: { marginTop: 18, fontSize: 26, lineHeight: 34, fontWeight: "700", color: HB_COLORS.white, textAlign: "center" },
  status: { marginTop: 6, fontSize: 15, lineHeight: 22, color: CALL_COLORS.secondary, textAlign: "center", fontVariant: ["tabular-nums"] },
  micOff: { flexDirection: "row", alignItems: "baseline", gap: 4 },
  self: { ...SELF_SIZE, borderRadius: 14, borderWidth: 2, borderColor: "rgba(255,255,255,0.85)", backgroundColor: CALL_COLORS.tile },
  tips: { alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
  tip: { flexDirection: "row", alignItems: "center", gap: 8, maxWidth: "100%", paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10, backgroundColor: CALL_COLORS.tip },
  tipText: { flexShrink: 1, fontSize: 14, lineHeight: 20, color: HB_COLORS.white },
  buttons: { flexDirection: "row", justifyContent: "space-between", alignSelf: "center", width: "100%", maxWidth: 440, paddingTop: 12, paddingHorizontal: 12 },
  overButtons: { justifyContent: "space-evenly", paddingBottom: 24 },
  grid: { flex: 1, minHeight: 0, gap: 6, paddingHorizontal: 8, paddingVertical: 4 },
  gridRow: { flex: 1, minHeight: 0, flexDirection: "row", gap: 6 },
  tile: { flex: 1, minWidth: 0, borderRadius: 12, overflow: "hidden", backgroundColor: CALL_COLORS.tile },
  tileEmpty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingHorizontal: 8, paddingBottom: 16 },
  tileNote: { flexDirection: "row", alignItems: "center", gap: 6 },
  tileNoteText: { flexShrink: 1, fontSize: 13, lineHeight: 18, color: CALL_COLORS.secondary, textAlign: "center" },
  tileName: {
    position: "absolute",
    left: 6,
    bottom: 6,
    maxWidth: "92%",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 6,
    paddingRight: 8,
    paddingVertical: 3,
    borderRadius: 7,
    backgroundColor: CALL_COLORS.label,
  },
  tileNameText: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.white },
  speaking: { ...StyleSheet.absoluteFill, borderRadius: 12, borderWidth: 3, borderColor: CALL_COLORS.speaking },
  pressed: { opacity: 0.6 },
  disabled: { opacity: 0.4 },
});
