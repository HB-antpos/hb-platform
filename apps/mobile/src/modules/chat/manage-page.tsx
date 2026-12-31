// 新建群聊、群聊信息、成员、拉人这四页共用的部分：外框、底部按钮、提交时的等待和提示。
import { useCallback, useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Platform, StyleSheet, View } from "react-native";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { Button, Snackbar } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { isDirect } from "./direct";
import { chatErrorKey, isConversationGone } from "./errors";
import { useChatAccess, useConversationDetail, useMyGuid } from "./hooks";
import { CHAT_ROUTES, normalizeConversationId } from "./routes";
import type { ConversationDetail } from "./types";
import { ChatHeader, ChatPage } from "./ui";

export function useGoBack() {
  const router = useRouter();
  return useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(CHAT_ROUTES.list as Href);
  }, [router]);
}

/** 带群编号的页面：先确认能用群聊、群还在，再画内容。换群或换账号时整页重来。 */
export function ConversationPage({ title, subtitle, closes, right, children }: {
  title: string;
  subtitle?: (detail: ConversationDetail) => string;
  closes?: boolean;
  right?: (detail: ConversationDetail) => ReactNode;
  children: (detail: ConversationDetail) => ReactNode;
}) {
  const { t } = useAppTranslation("chat");
  const allowed = useChatAccess();
  const myGuid = useMyGuid();
  const conversationId = normalizeConversationId(useLocalSearchParams<{ id?: string }>().id);
  return allowed && conversationId ? (
    <LoadedPage key={`${myGuid}:${conversationId}`} conversationId={conversationId} title={title} subtitle={subtitle} closes={closes} right={right}>
      {children}
    </LoadedPage>
  ) : (
    <PlainPage title={title}>
      <EmptyState title={allowed ? t("room.gone") : t("notAllowed")} />
    </PlainPage>
  );
}

function LoadedPage({ conversationId, title, subtitle, closes, right, children }: Parameters<typeof ConversationPage>[0] & { conversationId: string }) {
  const { t } = useAppTranslation(["chat", "common"]);
  const { data, error, refetch } = useConversationDetail(conversationId);
  if (isConversationGone(error)) {
    return (
      <PlainPage title={title}>
        <EmptyState title={t("room.gone")} description={t(isDirect(data?.conversation) ? "direct.goneHint" : "room.goneHint")} />
      </PlainPage>
    );
  }
  return (
    <PlainPage title={title} subtitle={data && subtitle?.(data)} closes={closes} right={data && right?.(data)}>
      {data ? (
        children(data)
      ) : error ? (
        <EmptyState
          title={t("info.loadFailed")}
          description={t(chatErrorKey(error))}
          actionLabel={t("common:actions.retry")}
          onAction={() => void refetch()}
        />
      ) : null}
    </PlainPage>
  );
}

export function PlainPage({ title, subtitle, closes, right, children }: {
  title: string;
  subtitle?: string;
  closes?: boolean;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <ChatPage>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ChatHeader title={title} subtitle={subtitle} closes={closes} onBack={useGoBack()} right={right} />
        {children}
      </KeyboardAvoidingView>
    </ChatPage>
  );
}

/** 同一时间只跑一个操作；失败时按错误码提示。返回的 toast 放在页面最后。 */
export function useAction() {
  const { t } = useAppTranslation("chat");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const run = async (action: () => Promise<void>, onError?: (error: unknown) => boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      // onError 返回 true 表示已经处理了，不再提示。
      if (!onError?.(error)) setMessage(t(chatErrorKey(error)));
    } finally {
      setBusy(false);
    }
  };
  const toast = <Snackbar visible={Boolean(message)} duration={3000} onDismiss={() => setMessage("")}>{message}</Snackbar>;
  return { busy, run, toast };
}

export function FooterButton({ label, disabled, busy, onPress }: { label: string; disabled: boolean; busy: boolean; onPress: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, HB_SPACING.sm) }]}>
      <Button mode="contained" disabled={disabled || busy} loading={busy} onPress={onPress} contentStyle={styles.footerButton}>{label}</Button>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  footer: {
    paddingTop: HB_SPACING.sm,
    paddingHorizontal: HB_SPACING.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.surface,
  },
  footerButton: { minHeight: 46 },
});
