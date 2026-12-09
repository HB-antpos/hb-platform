// 收银屏消息 · 消息记录：「显示中 / 已结束」两个页签，卡片写发给哪家分店的哪些设备、正文前两行、图片缩略图和回执计数；
// 点卡片进详情（每台设备的回执）。有发送权限的账号底部固定一个「发新消息」。
// 回到本页（发完消息、看完详情）会重读列表；也可以下拉或点右上角刷新。
import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { CARD_STYLE } from "@/components/device-management/primitives";
import {
  ActionButton,
  DeviceAgentHeader,
  DeviceAgentLoading,
  DeviceAgentMessage,
  HintText,
  UnderlineTabs,
  deviceAgentStyles,
} from "@/modules/device-agent/ui";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { resolvePosMessageErrorMessage } from "./errors";
import { useMinuteNow, usePosMessageList, usePosMessagesAccess } from "./hooks";
import { buildPosMessageListTags, describePosMessageMoment, describePosMessageTarget } from "./logic";
import { buildPosMessageDetailHref, POS_MESSAGES_ROUTES, posMessageKeys } from "./routes";
import type { PosMessageListStatus, PosMessageSummary } from "./types";
import { PosMessageBottomBar, PosMessageTagRow, PosMessageThumbs, resolvePosMessageText, type PosMessageTranslate } from "./ui";

export function PosMessagesListScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t, language } = useAppTranslation(["posMessages", "common"]);
  const access = usePosMessagesAccess();
  const now = useMinuteNow();
  const [tab, setTab] = useState<PosMessageListStatus>("active");
  const [refreshing, setRefreshing] = useState(false);
  // 「显示中」一进来就读（页签上的数字要用）；「已结束」点开才读。
  const activeQuery = usePosMessageList("active", access.canView);
  const endedQuery = usePosMessageList("ended", access.canView && tab === "ended");
  const query = tab === "active" ? activeQuery : endedQuery;

  // 回到本页时重读两份列表（刚发的新消息、刚撤回的、店员刚确认的）；正在读的不打断。
  useFocusEffect(
    useCallback(() => {
      if (!access.canView) return;
      void queryClient.invalidateQueries({ queryKey: posMessageKeys.lists() }, { cancelRefetch: false });
    }, [access.canView, queryClient]),
  );

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/(shell)/workbench");
  };
  const refresh = async () => {
    setRefreshing(true);
    try {
      await queryClient.invalidateQueries({ queryKey: posMessageKeys.lists() });
    } finally {
      setRefreshing(false);
    }
  };

  // 翻页期间有新消息插进来时，同一条可能出现在相邻两页里，按消息编号去重。
  const items = useMemo(() => {
    const seen = new Set<string>();
    const merged: PosMessageSummary[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        merged.push(item);
      }
    }
    return merged;
  }, [query.data]);

  if (!access.canView) {
    return (
      <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
        <DeviceAgentHeader title={t("title")} onBack={goBack} />
        <DeviceAgentMessage text={t("states.notAllowed")} />
      </SafeAreaView>
    );
  }

  const activeTotal = activeQuery.data?.pages[0]?.total ?? 0;
  const tabs: { value: PosMessageListStatus; label: string }[] = [
    { value: "active", label: activeTotal > 0 ? t("tabs.activeCount", { count: activeTotal }) : t("tabs.active") },
    { value: "ended", label: t("tabs.ended") },
  ];

  let footer = null;
  if (query.isFetchingNextPage) footer = <ActivityIndicator size="small" color={HB_COLORS.action} style={styles.footer} />;
  else if (query.isFetchNextPageError) {
    footer = (
      <Pressable accessibilityRole="button" onPress={() => void query.fetchNextPage()} style={styles.footer}>
        <Text style={styles.footerError}>{t("states.loadMoreFailed")}</Text>
      </Pressable>
    );
  } else if (tab === "active" && items.length > 0) {
    footer = <View style={styles.hint}><HintText>{t("list.activeHint")}</HintText></View>;
  }

  return (
    // 没有发送权限时底部没有按钮栏，由 SafeAreaView 自己让出底部安全区。
    <SafeAreaView style={deviceAgentStyles.screen} edges={access.canSend ? ["top", "left", "right"] : ["top", "left", "right", "bottom"]}>
      <DeviceAgentHeader title={t("title")} onBack={goBack} onRefresh={() => void refresh()} refreshing={refreshing || query.isFetching} />
      <UnderlineTabs tabs={tabs} value={tab} onChange={setTab} />
      {query.isPending ? (
        <DeviceAgentLoading />
      ) : query.isError && items.length === 0 ? (
        <DeviceAgentMessage
          text={resolvePosMessageErrorMessage(query.error, { t, language })}
          actionLabel={t("common:actions.retry")}
          onAction={() => void query.refetch()}
        />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <MessageCard message={item} now={now} t={t} onPress={() => router.push(buildPosMessageDetailHref(item.id) as Href)} />
          )}
          contentContainerStyle={[deviceAgentStyles.scrollContent, items.length === 0 && styles.emptyContent]}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
          onEndReachedThreshold={0.4}
          onEndReached={() => {
            if (query.hasNextPage && !query.isFetchingNextPage && !query.isFetchNextPageError) void query.fetchNextPage();
          }}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>{t(tab === "active" ? "list.emptyActive" : "list.emptyEnded")}</Text>
              {tab === "active" ? <HintText>{t("list.activeHint")}</HintText> : null}
            </View>
          }
          ListFooterComponent={footer ?? undefined}
        />
      )}
      {access.canSend ? (
        <PosMessageBottomBar>
          <ActionButton label={t("list.compose")} icon="bullhorn-outline" variant="primary" onPress={() => router.push(POS_MESSAGES_ROUTES.compose as Href)} />
        </PosMessageBottomBar>
      ) : null}
    </SafeAreaView>
  );
}

function MessageCard({ message, now, t, onPress }: { message: PosMessageSummary; now: Date; t: PosMessageTranslate; onPress: () => void }) {
  const target = resolvePosMessageText(t, describePosMessageTarget(message));
  const sentAt = describePosMessageMoment(message.createdAtUtc, now);
  const sentAtText = sentAt ? resolvePosMessageText(t, sentAt) : "";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${message.storeName} ${target} ${sentAtText} ${message.body}`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.cardTop}>
        <Text style={styles.cardTarget} numberOfLines={1}>
          <Text style={styles.cardStore}>{message.storeName}</Text>
          {` · ${target}`}
        </Text>
        {sentAtText ? <Text style={styles.cardTime}>{sentAtText}</Text> : null}
      </View>
      <Text style={styles.cardBody} numberOfLines={2}>{message.body}</Text>
      <PosMessageThumbs images={message.images} size="small" imageLabel={(index) => t("images.label", { index: index + 1 })} />
      <PosMessageTagRow tags={buildPosMessageListTags(message, now)} t={t} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  card: { ...CARD_STYLE, paddingVertical: HB_SPACING.sm, gap: HB_SPACING.xs },
  cardTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: HB_SPACING.xs },
  cardTarget: { flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  cardStore: { fontWeight: "700", color: HB_COLORS.textPrimary },
  cardTime: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  cardBody: { fontSize: 15, lineHeight: 22, color: HB_COLORS.textPrimary },
  hint: { paddingHorizontal: HB_SPACING.xxs },
  footer: { paddingVertical: HB_SPACING.sm, alignItems: "center" },
  footerError: { fontSize: 13, color: HB_COLORS.danger },
  emptyContent: { flexGrow: 1 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: HB_SPACING.xs, padding: HB_SPACING.lg },
  emptyTitle: { fontSize: 14, lineHeight: 21, color: HB_COLORS.textPrimary, textAlign: "center" },
});
