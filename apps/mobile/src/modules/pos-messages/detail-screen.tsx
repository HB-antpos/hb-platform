// 收银屏消息 · 消息详情：正文、图片和每台设备的回执（送达时间、确认人、确认时间、中途收起次数）。
// 消息没结束时，页面聚焦期间每 15 秒自动刷新一次（见 hooks.ts 的 usePosMessageDetail）；也可以下拉或点右上角刷新。
// 底部：「撤回消息」（服务端说能撤回才显示，点了先确认）和「再发一次」（带着原内容进写消息页，图片不带）。
import { useRef, useState, type ReactNode } from "react";
import { Alert, Platform, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
// SDK 54：useIsFocused 从 @react-navigation/native 引入（expo-router 6 不转出它，与本线人脸比对、拣货页面一致）。
import { useIsFocused } from "@react-navigation/native";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { Icon, Snackbar, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusTag, TONE_COLORS } from "@/components/device-management/primitives";
import {
  ActionButton,
  DeviceAgentHeader,
  DeviceAgentLoading,
  DeviceAgentMessage,
  SectionCard,
  deviceAgentStyles,
} from "@/modules/device-agent/ui";
import { ImageViewerModal } from "@/modules/store-cash/ImageViewerModal";
import { clauseSeparator } from "@/shared/i18n/punctuation";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { resolvePosMessageErrorMessage } from "./errors";
import { useMinuteNow, usePosMessageDetail, usePosMessagesAccess, useRevokePosMessage } from "./hooks";
import {
  buildPosMessageDetailChips,
  describePosMessageReceipt,
  describePosMessageSubtitle,
  describePosMessageSystem,
  findPosMessagePeerAckTime,
  getPosMessageReceiptSummaryTag,
  renderPosMessageText,
} from "./logic";
import { buildPosMessageComposeHref, firstParam, normalizePosMessageId, POS_MESSAGES_ROUTES } from "./routes";
import type { PosMessageDetail, PosMessageReceipt } from "./types";
import { PosMessageBottomBar, PosMessageTagRow, PosMessageThumbs, resolvePosMessageText, type PosMessageTranslate } from "./ui";

export function PosMessageDetailScreen() {
  const router = useRouter();
  const { t, language } = useAppTranslation(["posMessages", "common"]);
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  // 编号来自路由参数（推送、通知都会带），按不可信输入校验；不是合法编号就不请求。
  const messageId = normalizePosMessageId(firstParam(params.id));
  const access = usePosMessagesAccess();
  const focused = useIsFocused();
  const now = useMinuteNow();
  const detailQuery = usePosMessageDetail(messageId, { enabled: access.canView, focused });
  const revoke = useRevokePosMessage(messageId ?? "");
  const [refreshing, setRefreshing] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [snack, setSnack] = useState("");
  // 图片地址是短时效签名地址：过期加载不出来时重读详情换一批新地址。
  // 30 秒内只重读一次：图片本身坏了（不是地址过期）时不会「加载失败 → 重读 → 再失败」地连着请求。
  const lastImageReloadRef = useRef(0);
  const reloadImages = () => {
    const nowMs = Date.now();
    if (nowMs - lastImageReloadRef.current < 30_000) return;
    lastImageReloadRef.current = nowMs;
    void detailQuery.refetch();
  };

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(POS_MESSAGES_ROUTES.home as Href);
  };
  const refresh = async () => {
    setRefreshing(true);
    try {
      await detailQuery.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  const detail = detailQuery.data ?? null;

  const confirmRevoke = () => {
    Alert.alert(t("detail.revokeTitle"), t("detail.revokeContent"), [
      { text: t("common:actions.cancel"), style: "cancel" },
      {
        text: t("detail.revokeConfirm"),
        style: "destructive",
        onPress: () => {
          revoke.mutate(undefined, {
            onSuccess: () => setSnack(t("detail.revoked")),
            onError: (error) => setSnack(resolvePosMessageErrorMessage(error, { t, language, fallbackKey: "posMessages:detail.revokeFailed" })),
          });
        },
      },
    ]);
  };

  const header = (
    <DeviceAgentHeader
      title={t("detail.title")}
      subtitle={detail ? resolvePosMessageText(t, describePosMessageSubtitle(detail, now)) : null}
      onBack={goBack}
      onRefresh={detail ? () => void refresh() : undefined}
      refreshing={refreshing || detailQuery.isFetching}
    />
  );
  const plain = (body: ReactNode) => (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
      {header}
      {body}
    </SafeAreaView>
  );

  if (!access.canView) return plain(<DeviceAgentMessage text={t("states.notAllowed")} />);
  if (!messageId) return plain(<DeviceAgentMessage text={t("detail.notFound")} />);
  if (detailQuery.isPending) return plain(<DeviceAgentLoading />);
  if (!detail) {
    return plain(
      <DeviceAgentMessage
        text={resolvePosMessageErrorMessage(detailQuery.error, { t, language })}
        actionLabel={t("common:actions.retry")}
        onAction={() => void detailQuery.refetch()}
      />,
    );
  }

  const canRevoke = access.canSend && detail.canRevoke;
  const hasBar = access.canSend;
  const peerAckedAtUtc = findPosMessagePeerAckTime(detail.receipts);
  const summaryTag = getPosMessageReceiptSummaryTag(detail);

  return (
    <SafeAreaView style={deviceAgentStyles.screen} edges={hasBar ? ["top", "left", "right"] : ["top", "left", "right", "bottom"]}>
      {header}
      <ScrollView
        contentContainerStyle={deviceAgentStyles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      >
        <SectionCard>
          <PosMessageTagRow tags={buildPosMessageDetailChips(detail, now)} t={t} />
          <Text style={styles.body} selectable>{detail.body}</Text>
          <PosMessageThumbs
            images={detail.images}
            size="large"
            imageLabel={(index) => t("images.label", { index: index + 1 })}
            onOpen={setViewerIndex}
            onError={reloadImages}
          />
          {detail.senderName ? <Text style={styles.sender}>{t("detail.sender", { name: detail.senderName })}</Text> : null}
        </SectionCard>

        <SectionCard
          title={t("detail.receipts")}
          right={<StatusTag tone={summaryTag.tone} label={renderPosMessageText(t, summaryTag.text)} icon={summaryTag.icon} />}
          padded={false}
        >
          {detail.receipts.length === 0 ? (
            <Text style={styles.noReceipts}>{t("detail.noReceipts")}</Text>
          ) : (
            <View style={styles.receipts}>
              {detail.receipts.map((receipt, index) => (
                <ReceiptRow
                  key={receipt.deviceCode}
                  receipt={receipt}
                  detail={detail}
                  peerAckedAtUtc={peerAckedAtUtc}
                  now={now}
                  t={t}
                  language={language}
                  first={index === 0}
                />
              ))}
            </View>
          )}
        </SectionCard>
      </ScrollView>

      {hasBar ? (
        <PosMessageBottomBar>
          <View style={deviceAgentStyles.buttonRow}>
            {canRevoke ? (
              <View style={deviceAgentStyles.buttonCell}>
                <ActionButton label={t("detail.revoke")} variant="danger" loading={revoke.isPending} onPress={confirmRevoke} />
              </View>
            ) : null}
            <View style={deviceAgentStyles.buttonCell}>
              <ActionButton
                label={t("detail.resend")}
                accessibilityHint={t("detail.resendHint")}
                disabled={revoke.isPending}
                onPress={() => router.push(buildPosMessageComposeHref(detail.id) as Href)}
              />
            </View>
          </View>
        </PosMessageBottomBar>
      ) : null}

      <ImageViewerModal
        visible={viewerIndex !== null}
        images={detail.images.map((image) => ({ key: image.id, uri: image.url }))}
        initialIndex={viewerIndex ?? 0}
        onClose={() => setViewerIndex(null)}
        onImageError={reloadImages}
      />
      <Snackbar visible={Boolean(snack)} onDismiss={() => setSnack("")} duration={3000}>
        {snack}
      </Snackbar>
    </SafeAreaView>
  );
}

const HEADLINE_COLORS = {
  ok: HB_COLORS.success,
  warn: HB_COLORS.warning,
  muted: HB_COLORS.textSecondary,
} as const;

function ReceiptRow({
  receipt,
  detail,
  peerAckedAtUtc,
  now,
  t,
  language,
  first,
}: {
  receipt: PosMessageReceipt;
  detail: PosMessageDetail;
  peerAckedAtUtc: string | null;
  now: Date;
  t: PosMessageTranslate;
  language: string;
  first: boolean;
}) {
  const view = describePosMessageReceipt(receipt, { status: detail.status, peerAckedAtUtc }, now);
  const colors = TONE_COLORS[view.tone];
  const system = describePosMessageSystem(receipt.deviceSystem);
  const headline = renderPosMessageText(t, view.headline);
  // 第二行的几个短句按界面语言用逗号连起来（中文「，」，英文「, 」）。
  const details = view.details.map((part) => renderPosMessageText(t, part)).join(clauseSeparator(language));
  return (
    <View style={[styles.receipt, !first && styles.receiptBorder]} accessible accessibilityLabel={`${receipt.deviceCode} ${headline} ${details}`}>
      <View style={[styles.receiptIcon, { backgroundColor: colors.bg }]}>
        <Icon source={view.icon} size={18} color={colors.fg} />
      </View>
      <View style={styles.receiptText}>
        <Text numberOfLines={1}>
          <Text style={styles.deviceCode}>{receipt.deviceCode}</Text>
          {system ? <Text style={styles.system}>{`  ${resolvePosMessageText(t, system)}`}</Text> : null}
        </Text>
        <Text style={[styles.headline, { color: HEADLINE_COLORS[view.headlineTone] }]}>{headline}</Text>
        {details ? <Text style={styles.details}>{details}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 15.5, lineHeight: 23, color: HB_COLORS.textPrimary },
  sender: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  receipts: { paddingHorizontal: HB_SPACING.md, paddingBottom: HB_SPACING.xxs },
  noReceipts: { padding: HB_SPACING.md, fontSize: 13.5, lineHeight: 20, color: HB_COLORS.textSecondary },
  receipt: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 11 },
  receiptBorder: { borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  receiptIcon: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  receiptText: { flex: 1, minWidth: 0 },
  deviceCode: {
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    fontSize: 14.5,
    lineHeight: 20,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
  },
  system: { fontSize: 12.5, lineHeight: 20, color: HB_COLORS.textSecondary },
  headline: { marginTop: 3, fontSize: 13.5, lineHeight: 19, fontWeight: "600" },
  details: { marginTop: 2, fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
});
