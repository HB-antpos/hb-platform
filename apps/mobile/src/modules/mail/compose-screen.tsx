// 邮件 · 写信：新邮件 / 回复 / 回复全部 / 转发。
// - 发件邮箱固定为进来时选的那个（个人邮箱用本人姓名做发件人，分店邮箱只显示地址）。
// - 回复 / 转发从原信预填收件人、主题和引用原文；邮箱设置里的签名放在正文最前面。
// - 附件目前支持从相册选图（手机拍的发票 / 单据照片）；单封信合计不超过 20 MB。PDF 等文件附件需要另加系统文件选择器，后续再做。
// - 发送带 clientRequestId：一次填写只生成一个，失败重试沿用同一个，服务端据此不会重复发。
// - 填了内容以后，返回 / 侧滑离开都先确认一次；发送成功后直接返回。
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput as NativeTextInput, View } from "react-native";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Icon, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { ActionButton, DeviceAgentHeader, DeviceAgentLoading, DeviceAgentMessage, HintText, SectionCard, deviceAgentStyles } from "@/modules/device-agent/ui";
import { createRuntimeClientRequestIdHolder } from "@/modules/store-cash/client-request-id-runtime";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { useAuthStore } from "@/store/auth-store";
import { sendMail } from "./api";
import { isMailAuthFailed, resolveMailErrorMessage } from "./errors";
import { useMailAccess, useMailAccounts, useMailDetail } from "./hooks";
import {
  base64ByteLength,
  buildMailSubject,
  buildQuotedBody,
  buildReplyRecipients,
  formatFileSize,
  isMailDraftDirty,
  MAIL_MAX_ATTACHMENT_BYTES,
  MAIL_MAX_RECIPIENTS,
  MAIL_SUBJECT_MAX,
  parseRecipients,
} from "./logic";
import { firstParam, mailKeys } from "./routes";
import type { MailComposeMode, MailOutgoingAttachment } from "./types";

interface DraftAttachment extends MailOutgoingAttachment {
  key: string;
  sizeBytes: number;
}

const MODES: readonly MailComposeMode[] = ["new", "reply", "replyAll", "forward"];

export function MailComposeScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ accountId?: string | string[]; mode?: string | string[]; folder?: string | string[]; uid?: string | string[] }>();
  const accountId = firstParam(params.accountId);
  const modeParam = firstParam(params.mode) as MailComposeMode;
  const mode: MailComposeMode = MODES.includes(modeParam) ? modeParam : "new";
  const folder = firstParam(params.folder) || "inbox";
  const uid = firstParam(params.uid);
  const { t, language } = useAppTranslation(["mail", "common"]);
  const access = useMailAccess();
  const account = (useMailAccounts(access.canView).data ?? []).find((item) => item.id === accountId);
  // 回复 / 转发要先拿到原信（通常已在读信页缓存里）。
  const sourceQuery = useMailDetail(accountId, folder, uid, access.canView && mode !== "new");
  const requestIdRef = useRef(createRuntimeClientRequestIdHolder());

  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [prefilled, setPrefilled] = useState(false);
  const [baselineBody, setBaselineBody] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 预填：新邮件只放签名；回复 / 转发等原信到了再填一次（只填一次，之后用户改什么都不再覆盖）。
  useEffect(() => {
    if (prefilled || !account) return;
    if (mode === "new") {
      const text = buildQuotedBody({ from: null, to: [], dateUtc: null, subject: "", text: "" }, "new", account.signature);
      setBody(text);
      setBaselineBody(text);
      setPrefilled(true);
      return;
    }
    const source = sourceQuery.data;
    if (!source) return;
    const recipients = buildReplyRecipients(source, account.address, mode);
    setTo(recipients.to.join(", "));
    if (recipients.cc.length > 0) {
      setCc(recipients.cc.join(", "));
      setShowCc(true);
    }
    setSubject(buildMailSubject(source.subject, mode));
    const text = buildQuotedBody(source, mode, account.signature);
    setBody(text);
    setBaselineBody(text);
    setPrefilled(true);
  }, [account, mode, prefilled, sourceQuery.data]);

  const totalBytes = useMemo(() => attachments.reduce((sum, item) => sum + item.sizeBytes, 0), [attachments]);
  const dirty = !sent && isMailDraftDirty({ to, cc, subject, body, attachmentCount: attachments.length }, baselineBody);
  useComposeLeaveGuard(dirty, t);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/(shell)/mail" as never);
  };

  const pickPhotos = async () => {
    try {
      const ImagePicker = await import("expo-image-picker");
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: true,
        selectionLimit: 5,
        base64: true,
        quality: 0.8,
      });
      if (result.canceled) return;
      const next: DraftAttachment[] = [];
      let running = totalBytes;
      for (const asset of result.assets) {
        if (!asset.base64) continue;
        const size = base64ByteLength(asset.base64);
        if (running + size > MAIL_MAX_ATTACHMENT_BYTES) {
          Alert.alert(t("compose.tooLargeTitle"), t("compose.tooLarge", { max: formatFileSize(MAIL_MAX_ATTACHMENT_BYTES) }));
          break;
        }
        running += size;
        const extension = asset.mimeType === "image/png" ? "png" : "jpg";
        next.push({
          key: `${Date.now()}-${next.length}-${attachments.length}`,
          fileName: asset.fileName || `photo-${attachments.length + next.length + 1}.${extension}`,
          contentType: asset.mimeType || "image/jpeg",
          contentBase64: asset.base64,
          sizeBytes: size,
        });
      }
      if (next.length > 0) setAttachments((current) => [...current, ...next]);
    } catch (pickError) {
      setError(resolveMailErrorMessage(pickError, { t, language, fallbackKey: "mail:compose.pickFailed" }));
    }
  };

  const submit = async () => {
    if (!account) return;
    const toList = parseRecipients(to);
    const ccList = parseRecipients(cc);
    if (toList.invalid.length > 0 || ccList.invalid.length > 0) {
      setError(t("compose.invalidRecipients", { list: [...toList.invalid, ...ccList.invalid].join(", ") }));
      return;
    }
    if (toList.valid.length === 0) {
      setError(t("compose.noRecipient"));
      return;
    }
    if (toList.valid.length + ccList.valid.length > MAIL_MAX_RECIPIENTS) {
      setError(t("compose.tooManyRecipients", { max: MAIL_MAX_RECIPIENTS }));
      return;
    }
    if (subject.trim().length > MAIL_SUBJECT_MAX) {
      setError(t("compose.subjectTooLong", { max: MAIL_SUBJECT_MAX }));
      return;
    }
    if (!subject.trim() && !body.trim()) {
      setError(t("compose.empty"));
      return;
    }

    setSending(true);
    setError(null);
    try {
      await sendMail({
        accountId: account.id,
        clientRequestId: requestIdRef.current.current(),
        to: toList.valid,
        cc: ccList.valid,
        subject: subject.trim(),
        text: body,
        inReplyToMessageId: mode === "reply" || mode === "replyAll" ? sourceQuery.data?.messageId ?? null : null,
        attachments: attachments.map(({ fileName, contentType, contentBase64 }) => ({ fileName, contentType, contentBase64 })),
      });
      requestIdRef.current.rotate();
      setSent(true);
      void queryClient.invalidateQueries({ queryKey: mailKeys.lists(account.id) });
      void queryClient.invalidateQueries({ queryKey: mailKeys.folders(account.id) });
      Alert.alert(t("compose.sentTitle"), t("compose.sentMessage"));
      // 等 sent 生效、离开守卫放开后再返回。
      setTimeout(goBack, 50);
    } catch (sendError) {
      setError(
        isMailAuthFailed(sendError)
          ? t("compose.authFailed")
          : resolveMailErrorMessage(sendError, { t, language, fallbackKey: "mail:compose.sendFailed" }),
      );
    } finally {
      setSending(false);
    }
  };

  const header = <DeviceAgentHeader title={t(`compose.title.${mode}`)} onBack={goBack} />;
  if (!access.canView) {
    return <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>{header}<DeviceAgentMessage text={t("states.noPermission")} /></SafeAreaView>;
  }
  if (!account) {
    return <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>{header}<DeviceAgentLoading /></SafeAreaView>;
  }
  if (mode !== "new" && sourceQuery.isError) {
    return (
      <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
        {header}
        <DeviceAgentMessage text={resolveMailErrorMessage(sourceQuery.error, { t, language })} actionLabel={t("actions.retry")} onAction={() => void sourceQuery.refetch()} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
      {header}
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <SectionCard padded={false}>
            <Row label={t("compose.from")}><Text style={styles.fromText} numberOfLines={1}>{account.address}</Text></Row>
            <Row label={t("compose.to")}>
              <NativeTextInput value={to} onChangeText={setTo} style={styles.input} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" multiline />
              {!showCc ? <Pressable accessibilityRole="button" onPress={() => setShowCc(true)}><Text style={styles.link}>{t("compose.addCc")}</Text></Pressable> : null}
            </Row>
            {showCc ? (
              <Row label={t("compose.cc")}>
                <NativeTextInput value={cc} onChangeText={setCc} style={styles.input} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" multiline />
              </Row>
            ) : null}
            <Row label={t("compose.subject")} last>
              <NativeTextInput value={subject} onChangeText={setSubject} style={styles.input} />
            </Row>
          </SectionCard>
          <SectionCard padded={false}>
            <NativeTextInput
              value={body}
              onChangeText={setBody}
              style={styles.bodyInput}
              multiline
              textAlignVertical="top"
              placeholder={t("compose.bodyPlaceholder")}
              placeholderTextColor={HB_COLORS.textSecondary}
            />
          </SectionCard>
          <SectionCard title={t("compose.attachments")}>
            {attachments.map((item) => (
              <View key={item.key} style={styles.attachment}>
                <Icon source="image-outline" size={18} color={HB_COLORS.action} />
                <Text style={styles.attachmentName} numberOfLines={1}>{item.fileName}</Text>
                <Text style={styles.meta}>{formatFileSize(item.sizeBytes)}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={t("compose.removeAttachment")} onPress={() => setAttachments((current) => current.filter((x) => x.key !== item.key))}>
                  <Icon source="close-circle-outline" size={20} color={HB_COLORS.textSecondary} />
                </Pressable>
              </View>
            ))}
            <ActionButton label={t("compose.addPhoto")} icon="image-plus" variant="outline" disabled={sending} onPress={() => void pickPhotos()} />
            <HintText>{t("compose.attachmentHint", { used: formatFileSize(totalBytes), max: formatFileSize(MAIL_MAX_ATTACHMENT_BYTES) })}</HintText>
          </SectionCard>
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </ScrollView>
        <View style={styles.bottomBar}>
          <ActionButton label={t("compose.send")} icon="send" variant="primary" loading={sending} onPress={() => void submit()} />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Row({ label, children, last }: { label: string; children: React.ReactNode; last?: boolean }) {
  return (
    <View style={[styles.row, !last && styles.rowBorder]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <View style={styles.rowBody}>{children}</View>
    </View>
  );
}

/**
 * 写了内容以后离开页面（返回键、侧滑、底部导航）先确认一次。与收银屏消息写消息页同一做法：
 * 确认放弃后把被拦下的导航动作重新发出去；登出、换账号时不拦。
 */
function useComposeLeaveGuard(dirty: boolean, t: (key: string) => string) {
  const navigation = useNavigation();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const [released, setReleased] = useState(false);
  const guarded = isAuthenticated && dirty && !released;
  const pendingActionRef = useRef<Parameters<typeof navigation.dispatch>[0] | null>(null);

  useEffect(() => {
    if (guarded) return;
    const action = pendingActionRef.current;
    if (action) {
      pendingActionRef.current = null;
      navigation.dispatch({ ...action, source: action.source });
    }
  }, [guarded, navigation]);

  usePreventRemove(guarded, ({ data }) => {
    Alert.alert(t("compose.leaveTitle"), t("compose.leaveContent"), [
      { text: t("compose.leaveStay"), style: "cancel" },
      {
        text: t("compose.leaveConfirm"),
        style: "destructive",
        onPress: () => {
          pendingActionRef.current = data.action;
          setReleased(true);
        },
      },
    ]);
  });
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: HB_SPACING.sm, gap: HB_SPACING.sm, paddingBottom: HB_SPACING.xl },
  row: { flexDirection: "row", alignItems: "flex-start", paddingHorizontal: HB_SPACING.sm, paddingVertical: 6, gap: HB_SPACING.xs },
  rowBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: HB_COLORS.outlineMuted },
  rowLabel: { width: 52, fontSize: 13, color: HB_COLORS.textSecondary, paddingTop: 10 },
  rowBody: { flex: 1, flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  fromText: { flex: 1, fontSize: 14, color: HB_COLORS.textPrimary, paddingVertical: 10 },
  input: { flex: 1, minHeight: 40, fontSize: 15, color: HB_COLORS.textPrimary },
  link: { fontSize: 13, color: HB_COLORS.action },
  bodyInput: { minHeight: 220, padding: HB_SPACING.sm, fontSize: 15, lineHeight: 22, color: HB_COLORS.textPrimary, borderRadius: HB_RADIUS.surface },
  attachment: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  attachmentName: { flex: 1, fontSize: 14, color: HB_COLORS.textPrimary },
  meta: { fontSize: 12, color: HB_COLORS.textSecondary },
  error: { color: HB_COLORS.danger, fontSize: 13, paddingHorizontal: HB_SPACING.xs },
  bottomBar: { padding: HB_SPACING.sm, backgroundColor: HB_COLORS.background, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HB_COLORS.outlineMuted },
});
