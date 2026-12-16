// 邮件 · 读信：发件人 / 收件人 / 时间 / 正文（纯文字）/ 附件，底部「回复 / 回复全部 / 转发 / 删除」。
// - 打开即标已读（服务端在取详情时打标记）。
// - 正文只显示文字：不加载网页、不加载外部图片，邮件里的追踪像素和脚本不会被执行。
// - 附件点一下下载并调起系统分享 / 预览（iOS 可直接预览 PDF，安卓交给系统应用）。
// - 正文上面能点「翻译成中文」（邮箱开放了翻译才有）；发件人、真实地址不翻，回复和转发引用的永远是原文。
// - 「删除」是移到邮箱的「已删除」文件夹（可恢复），不做永久删除。
import { useMemo, useState } from "react";
import { Alert, ScrollView, StyleSheet, View } from "react-native";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { Icon, Text } from "react-native-paper";
import { Pressable } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ActionButton, DeviceAgentHeader, DeviceAgentLoading, DeviceAgentMessage, SectionCard, deviceAgentStyles } from "@/modules/device-agent/ui";
import { useTranslateIntro } from "@/modules/chat/translate-views";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { downloadAndOpenMailAttachment, trashMailMessage } from "./api";
import { resolveMailErrorMessage } from "./errors";
import { useMailAccess, useMailAccounts, useMailDetail } from "./hooks";
import { displayMailSender, formatFileSize, formatMailAddress } from "./logic";
import { buildMailComposeHref, firstParam, mailKeys } from "./routes";
import { MailBodyCard } from "./translate-views";
import { targetOfMail } from "./translation";
import type { MailAttachment } from "./types";
import { useMailTranslation } from "./use-translate";

export function MailReadScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ accountId?: string | string[]; folder?: string | string[]; uid?: string | string[] }>();
  const accountId = firstParam(params.accountId);
  const folder = firstParam(params.folder) || "inbox";
  const uid = firstParam(params.uid);
  const { t, language } = useAppTranslation(["mail", "common"]);
  const access = useMailAccess();
  const account = (useMailAccounts(access.canView).data ?? []).find((item) => item.id === accountId);
  const detailQuery = useMailDetail(accountId, folder, uid, access.canView);
  const intro = useTranslateIntro("mail");
  const { translation, translator } = useMailTranslation({ accountId, folder, uid, subject: detailQuery.data?.subject ?? "" });
  const target = useMemo(
    () => (account?.canTranslate && detailQuery.data ? targetOfMail(detailQuery.data.text) : null),
    [account?.canTranslate, detailQuery.data],
  );
  const [busy, setBusy] = useState<string | null>(null);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/(shell)/mail" as Href);
  };

  const openAttachment = async (attachment: MailAttachment) => {
    setBusy(`att-${attachment.index}`);
    try {
      await downloadAndOpenMailAttachment(accountId, folder, uid, attachment);
    } catch (error) {
      Alert.alert(t("read.attachmentFailed"), resolveMailErrorMessage(error, { t, language, fallbackKey: "mail:read.attachmentFailed" }));
    } finally {
      setBusy(null);
    }
  };

  const confirmTrash = () => {
    Alert.alert(t("read.trashTitle"), t("read.trashMessage"), [
      { text: t("common:actions.cancel"), style: "cancel" },
      {
        text: t("read.trash"),
        style: "destructive",
        onPress: async () => {
          setBusy("trash");
          try {
            await trashMailMessage(accountId, folder, uid);
            await queryClient.invalidateQueries({ queryKey: mailKeys.lists(accountId) });
            goBack();
          } catch (error) {
            Alert.alert(t("read.trashFailed"), resolveMailErrorMessage(error, { t, language, fallbackKey: "mail:read.trashFailed" }));
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  };

  const header = <DeviceAgentHeader title={t("read.title")} subtitle={account?.address} onBack={goBack} />;
  if (!access.canView) {
    return <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>{header}<DeviceAgentMessage text={t("states.noPermission")} /></SafeAreaView>;
  }
  if (detailQuery.isPending) {
    return <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>{header}<DeviceAgentLoading /></SafeAreaView>;
  }
  if (detailQuery.isError || !detailQuery.data) {
    return (
      <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
        {header}
        <DeviceAgentMessage text={resolveMailErrorMessage(detailQuery.error, { t, language })} actionLabel={t("actions.retry")} onAction={() => void detailQuery.refetch()} />
      </SafeAreaView>
    );
  }

  const mail = detailQuery.data;
  const compose = (mode: "reply" | "replyAll" | "forward") =>
    router.push(buildMailComposeHref(accountId, mode, { folder, uid }) as Href);

  return (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
      {header}
      <ScrollView contentContainerStyle={styles.content}>
        <View>
          <Text style={styles.subject} selectable>{mail.subject || t("noSubject")}</Text>
          {target && translation?.subject ? <Text style={styles.subjectTranslated} selectable>{translation.subject}</Text> : null}
        </View>
        <SectionCard>
          <Text style={styles.from} selectable>{displayMailSender(mail.from, t("unknownSender"))}</Text>
          {/* 总是把真实发件地址完整显示出来，方便识别冒名的钓鱼邮件。 */}
          <Text style={styles.meta} selectable>{mail.from?.address ?? ""}</Text>
          {mail.to.length > 0 ? <Text style={styles.meta} selectable>{t("read.to")}: {mail.to.map(formatMailAddress).join(", ")}</Text> : null}
          {mail.cc.length > 0 ? <Text style={styles.meta} selectable>{t("read.cc")}: {mail.cc.map(formatMailAddress).join(", ")}</Text> : null}
          {mail.dateUtc ? <Text style={styles.meta}>{new Date(mail.dateUtc).toLocaleString()}</Text> : null}
        </SectionCard>
        <MailBodyCard
          text={mail.text}
          target={target}
          translation={translation}
          onTranslate={() => target && intro.ask(() => translator.start(mail.text, target))}
          onMore={translator.more}
          onRetry={translator.retry}
        />
        {mail.attachments.length > 0 ? (
          <SectionCard title={t("read.attachments", { count: mail.attachments.length })}>
            {mail.attachments.map((attachment) => (
              <Pressable
                key={attachment.index}
                accessibilityRole="button"
                disabled={busy !== null}
                onPress={() => void openAttachment(attachment)}
                style={styles.attachment}
              >
                <Icon source="paperclip" size={18} color={HB_COLORS.action} />
                <View style={styles.attachmentText}>
                  <Text style={styles.attachmentName} numberOfLines={1}>{attachment.fileName}</Text>
                  <Text style={styles.meta}>{attachment.sizeBytes > 0 ? formatFileSize(attachment.sizeBytes) : attachment.contentType}</Text>
                </View>
                <Text style={styles.attachmentAction}>{busy === `att-${attachment.index}` ? t("read.downloading") : t("read.open")}</Text>
              </Pressable>
            ))}
          </SectionCard>
        ) : null}
      </ScrollView>
      <View style={styles.bottomBar}>
        <View style={styles.bottomItem}><ActionButton label={t("read.reply")} icon="reply" variant="primary" onPress={() => compose("reply")} /></View>
        <View style={styles.bottomItem}><ActionButton label={t("read.replyAll")} icon="reply-all" variant="outline" onPress={() => compose("replyAll")} /></View>
        <View style={styles.bottomItem}><ActionButton label={t("read.forward")} icon="share" variant="outline" onPress={() => compose("forward")} /></View>
        <View style={styles.bottomItem}><ActionButton label={t("read.trash")} icon="delete-outline" variant="danger" loading={busy === "trash"} onPress={confirmTrash} /></View>
      </View>
      {intro.sheet}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  content: { padding: HB_SPACING.sm, gap: HB_SPACING.sm, paddingBottom: 140 },
  subject: { fontSize: 18, fontWeight: "700", color: HB_COLORS.textPrimary },
  subjectTranslated: { marginTop: 2, fontSize: 15, lineHeight: 22, color: HB_COLORS.textSecondary },
  from: { fontSize: 15, fontWeight: "600", color: HB_COLORS.textPrimary },
  meta: { fontSize: 12, color: HB_COLORS.textSecondary },
  attachment: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, paddingVertical: 6 },
  attachmentText: { flex: 1 },
  attachmentName: { fontSize: 14, color: HB_COLORS.textPrimary },
  attachmentAction: { fontSize: 13, color: HB_COLORS.action },
  bottomBar: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs, padding: HB_SPACING.sm, backgroundColor: HB_COLORS.background, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HB_COLORS.outlineMuted },
  bottomItem: { flexBasis: "47%", flexGrow: 1 },
});
