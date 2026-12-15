// 置顶的界面：聊天页顶上的那一条（群公告和置顶消息合在一起），和点开以后的列表。
// 显示什么、一共几条在 pins.ts 里算，这里只管画。
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { localImageUri } from "./attachment-files";
import { readAttachment } from "./attachments";
import { useAttachmentUrl } from "./hooks";
import { describePin, describePinnedBy, describePinSummary, type PinBar } from "./pins";
import type { ConversationDetail, PinnedMessage } from "./types";
import { CHAT_COLORS, ChatTag } from "./ui";

/**
 * 聊天页顶上的那一条。左边点一下：是置顶消息就跳过去，是群公告就打开列表；
 * 合计不止一条时右边写「共 N 条」，点它看全部。
 * joined：上面还有排班那一行，两行摞在同一张卡片里（卡片由聊天页画），这里只留一条分隔线。
 */
export function PinBarView({ bar, joined = false, onOpen, onList }: {
  bar: PinBar;
  joined?: boolean;
  onOpen: () => void;
  onList: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const many = bar.total > 1;
  return (
    <View style={joined ? styles.barJoined : styles.bar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={bar.text}
        accessibilityHint={bar.kind === "pin" ? t("pins.open") : undefined}
        onPress={onOpen}
        style={({ pressed }) => [styles.barMain, pressed && styles.pressed]}
      >
        <MaterialCommunityIcons name={bar.kind === "pin" ? "pin" : "bullhorn-outline"} size={18} color={HB_COLORS.warning} />
        <Text style={styles.barText} numberOfLines={1}>{bar.text}</Text>
        {many ? null : <MaterialCommunityIcons name="chevron-right" size={18} color={HB_COLORS.textSecondary} />}
      </Pressable>
      {many ? (
        <Pressable
          accessibilityRole="button"
          hitSlop={6}
          onPress={onList}
          style={({ pressed }) => [styles.barCount, pressed && styles.pressed]}
        >
          <Text style={styles.barCountText}>{t("pins.count", { count: bar.total })}</Text>
          <MaterialCommunityIcons name="chevron-down" size={18} color={HB_COLORS.action} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** 群公告排最前，其余按置顶时间新的在上（服务端已经排好）。 */
export function PinListSheet({ detail, myGuid, warning, busy, onOpen, onUnpin, onReadNotice, onEditNotice, onDismiss }: {
  detail: ConversationDetail;
  myGuid: string;
  /** 要在最上面提醒的一句话：想再置顶一条但已经满了，或者刚才没取消成（页面上的提示会被弹层挡住）。 */
  warning: string | null;
  /** 正在取消置顶，按钮先不能点。 */
  busy: boolean;
  onOpen: (seq: number) => void;
  onUnpin: (seq: number) => void;
  onReadNotice: () => void;
  onEditNotice: () => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const { notice, pins, permissions } = detail;
  const now = new Date();
  return (
    <BusinessSheet
      visible
      title={t("pins.title", { count: pins.length + (notice ? 1 : 0) })}
      subtitle={describePinSummary(t, detail)}
      onDismiss={onDismiss}
    >
      {warning ? (
        <View style={styles.warning} accessibilityRole="alert">
          <MaterialCommunityIcons name="alert-circle-outline" size={18} color={HB_COLORS.warning} />
          <Text style={styles.warningText}>{warning}</Text>
        </View>
      ) : null}
      {notice ? (
        <View style={styles.row}>
          <Pressable
            accessibilityRole="button"
            onPress={onReadNotice}
            style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}
          >
            <View style={styles.rowIcon}>
              <MaterialCommunityIcons name="bullhorn-outline" size={20} color={HB_COLORS.warning} />
            </View>
            <View style={styles.rowBody}>
              <Text style={styles.rowText} numberOfLines={3}>{notice}</Text>
              <View style={styles.rowMeta}>
                <ChatTag tone="notice" label={t("room.notice")} />
              </View>
            </View>
          </Pressable>
          {permissions.canManage ? <RowButton label={t("pins.edit")} onPress={onEditNotice} /> : null}
        </View>
      ) : null}
      {pins.map((pin, index) => (
        <View key={pin.message.id} style={[styles.row, (index > 0 || Boolean(notice)) && styles.divider]}>
          <Pressable
            accessibilityRole="button"
            accessibilityHint={t("pins.open")}
            onPress={() => onOpen(pin.message.seq)}
            style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}
          >
            <PinIcon pin={pin} />
            <View style={styles.rowBody}>
              <Text style={styles.rowText} numberOfLines={3}>{describePin(t, pin, myGuid)}</Text>
              <Text style={styles.rowHint} numberOfLines={1}>{describePinnedBy(t, pin, now)}</Text>
            </View>
          </Pressable>
          {permissions.canPin ? (
            <RowButton label={t("pins.unpin")} disabled={busy} onPress={() => onUnpin(pin.message.seq)} />
          ) : null}
        </View>
      ))}
    </BusinessSheet>
  );
}

function RowButton({ label, disabled = false, onPress }: { label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [styles.rowButton, (pressed || disabled) && styles.pressed]}
    >
      <Text style={styles.rowButtonText}>{label}</Text>
    </Pressable>
  );
}

/** 图片消息带一张小图，别的是图钉。图还没取到、取不到时也用图钉，不占着转圈。 */
function PinIcon({ pin }: { pin: PinnedMessage }) {
  const attachment = pin.message.kind === "image" ? readAttachment(pin.message.payload) : null;
  const local = attachment ? localImageUri(attachment.attachmentId) : null;
  const remote = useAttachmentUrl(attachment?.attachmentId ?? "", Boolean(attachment) && !local);
  const uri = local ?? remote.data ?? null;
  return (
    <View style={styles.rowIcon}>
      {uri ? (
        <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessible={false} />
      ) : (
        <MaterialCommunityIcons name="pin" size={20} color={HB_COLORS.warning} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 40,
    marginHorizontal: HB_SPACING.sm,
    marginBottom: 6,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
  },
  barJoined: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 40,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HB_COLORS.outline,
  },
  barMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, minHeight: 40, paddingHorizontal: 10 },
  barText: { flex: 1, fontSize: 14, lineHeight: 20, color: HB_COLORS.textPrimary },
  barCount: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    minHeight: 24,
    paddingLeft: 10,
    paddingRight: 6,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: HB_COLORS.outline,
  },
  barCountText: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.action },
  warning: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 40,
    paddingHorizontal: 10,
    borderRadius: HB_RADIUS.control,
    backgroundColor: CHAT_COLORS.noticeBackground,
  },
  warningText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.warning },
  row: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  divider: { paddingTop: HB_SPACING.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HB_COLORS.outlineMuted },
  rowMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.sm },
  rowIcon: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: HB_RADIUS.control,
    overflow: "hidden",
    backgroundColor: CHAT_COLORS.noticeBackground,
  },
  rowBody: { flex: 1, minWidth: 0, gap: 4 },
  rowText: { fontSize: 15, lineHeight: 21, color: HB_COLORS.textPrimary },
  rowMeta: { flexDirection: "row" },
  rowHint: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  rowButton: { minHeight: 44, justifyContent: "center", paddingLeft: HB_SPACING.xs },
  rowButtonText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
  pressed: { opacity: 0.6 },
});
