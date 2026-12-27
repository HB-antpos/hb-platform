// 审核一张头像：看半身大图，确认是本人，再通过或退回。
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { ActivityIndicator, Button, Icon, Text, TextInput } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { EmptyState } from "@/components/ui/EmptyState";
import { AdminScreen } from "@/modules/identity-admin/ui";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { employeeAvatarApi } from "./api";
import { avatarThumbnails } from "./avatar-photo";
import { avatarErrorCode, avatarErrorKey } from "./errors";
import { useAvatarDates, useAvatarReview, useAvatarReviewer, useRefreshReviews } from "./hooks";
import { useLeaveReviews } from "./review-list-screen";
import { normalizeSubmissionId } from "./routes";
import { AVATAR_REJECT_REASONS, type AvatarRejectReason, type AvatarReviewItem } from "./types";
import { Card, CheckLine, HalfBodyPhoto, Notice, SmallPreviews, styles } from "./ui";

const REJECT_NOTE_MAX = 300;

export function AvatarReviewDetailScreen() {
  const { t } = useAppTranslation(["employeeAvatar", "common"]);
  const id = normalizeSubmissionId(useLocalSearchParams<{ id?: string }>().id);
  const { allowed } = useAvatarReviewer();
  const onBack = useLeaveReviews();
  const { data, error, refetch } = useAvatarReview(id);
  if (allowed && data) return <Review key={data.id} item={data} onBack={onBack} onReload={() => void refetch()} />;
  const gone = !id || avatarErrorCode(error) === "AVATAR_NOT_FOUND";
  return (
    <AdminScreen title={t("review.detailTitle")} onBack={onBack}>
      {!allowed ? (
        <EmptyState title={t("errors.AVATAR_FORBIDDEN")} />
      ) : gone ? (
        <EmptyState title={t("errors.AVATAR_NOT_FOUND")} />
      ) : error ? (
        <EmptyState title={t(avatarErrorKey(error))} actionLabel={t("common:actions.retry")} onAction={() => void refetch()} />
      ) : (
        <ActivityIndicator style={local.loading} />
      )}
    </AdminScreen>
  );
}

const CONFIRM_POINTS = ["isThem", "recent", "notRephoto"] as const;

function Review({ item, onBack, onReload }: { item: AvatarReviewItem; onBack: () => void; onReload: () => void }) {
  const { t } = useAppTranslation("employeeAvatar");
  const dates = useAvatarDates();
  const refresh = useRefreshReviews();
  const { actorKey } = useAvatarReviewer();
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // 照片没显示出来就不让通过：没看清就点了等于没审。
  const [photo, setPhoto] = useState<"loading" | "shown" | "failed">("loading");
  const [reloads, setReloads] = useState(0);

  const decide = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      avatarThumbnails.refresh(actorKey, item.userGuid);
      void refresh();
      onBack();
    } catch (reason) {
      setRejecting(false);
      setError(reason);
      setBusy(false);
      // 别人先审了，或本人换了新的：重新取，按钮会跟着消失。
      if (avatarErrorCode(reason) === "AVATAR_CONFLICT") onReload();
    }
  };

  const pending = item.status === "Pending";
  const photoOk = item.photoUrl !== null && photo === "shown";
  return (
    <AdminScreen
      title={t("review.detailTitle")}
      onBack={onBack}
      footer={
        pending ? (
          <View style={styles.footer}>
            <Button mode="outlined" textColor={HB_COLORS.danger} style={styles.button} disabled={busy} onPress={() => setRejecting(true)}>{t("review.reject")}</Button>
            <Button mode="contained" style={styles.mainButton} loading={busy} disabled={busy || !photoOk} onPress={() => void decide(() => employeeAvatarApi.approve(item.id))}>
              {t("review.approve")}
            </Button>
          </View>
        ) : undefined
      }
    >
      <ScrollView contentContainerStyle={styles.page}>
        {error ? <Notice tone="red" icon="alert-circle-outline" title={t(avatarErrorKey(error))} /> : null}
        {!pending ? <Notice tone="blue" icon="information-outline" title={t("review.alreadyDecided")} /> : null}
        <Card title={item.name}>
          <Text style={styles.hint}>
            {[item.storeNames.join(", "), t("review.submittedAt", { time: dates.time(item.submittedAt) })].filter(Boolean).join(" · ")}
          </Text>
        </Card>
        <Card>
          <View style={styles.row}>
            <HalfBodyPhoto
              key={reloads}
              uri={item.photoUrl}
              width={210}
              label={t("photoOf", { name: item.name })}
              onLoad={() => setPhoto("shown")}
              onError={() => setPhoto("failed")}
            />
            <SmallPreviews uri={item.thumbUrl} roundLabel={t("confirm.inLists")} squareLabel={t("confirm.inChat")} />
          </View>
          {photo === "failed" ? (
            <Button
              mode="text"
              icon="refresh"
              onPress={() => {
                setPhoto("loading");
                setReloads((count) => count + 1);
                onReload();
              }}
            >
              {t("review.reloadPhoto")}
            </Button>
          ) : null}
        </Card>
        {item.currentPhotoUrl && pending ? (
          <Card title={t("review.inUse")}>
            <HalfBodyPhoto uri={item.currentPhotoUrl} width={96} label={t("review.inUse")} />
          </Card>
        ) : null}
        {item.checkIssues.length > 0 ? (
          <Notice tone="amber" icon="alert-outline" title={t("review.checkFailedTitle")} body={item.checkIssues.map((issue) => t(`issues.${issue}.title`)).join("; ")} />
        ) : null}
        {pending ? (
          <Card title={t("review.confirmTitle")}>
            {CONFIRM_POINTS.map((point) => <CheckLine key={point} kind="confirm" text={t(`review.confirm.${point}`)} />)}
            {item.checkIssues.length === 0 ? <Text style={styles.hint}>{t(item.autoChecked ? "review.autoChecked" : "review.notCheckedHint")}</Text> : null}
          </Card>
        ) : null}
      </ScrollView>
      {rejecting ? (
        <RejectSheet name={item.name} busy={busy} onDismiss={() => setRejecting(false)} onReject={(reason, note) => void decide(() => employeeAvatarApi.reject(item.id, reason, note))} />
      ) : null}
    </AdminScreen>
  );
}

function RejectSheet({ name, busy, onDismiss, onReject }: {
  name: string;
  busy: boolean;
  onDismiss: () => void;
  onReject: (reason: AvatarRejectReason, note: string) => void;
}) {
  const { t } = useAppTranslation("employeeAvatar");
  const [reason, setReason] = useState<AvatarRejectReason | null>(null);
  const [note, setNote] = useState("");
  return (
    <BusinessSheet
      visible
      keepBelowStatusBar
      title={t("reject.title")}
      subtitle={t("reject.subtitle", { name })}
      dismissable={!busy}
      onDismiss={onDismiss}
      footer={
        <Button mode="contained" buttonColor={HB_COLORS.danger} loading={busy} disabled={busy || !reason} onPress={() => reason && onReject(reason, note)}>
          {t("reject.submit")}
        </Button>
      }
    >
      <View accessibilityRole="radiogroup">
        {AVATAR_REJECT_REASONS.map((item) => {
          const selected = item === reason;
          return (
            <Pressable key={item} accessibilityRole="radio" accessibilityState={{ checked: selected }} style={local.reason} onPress={() => setReason(item)}>
              <Icon source={selected ? "radiobox-marked" : "radiobox-blank"} size={22} color={selected ? HB_COLORS.action : HB_COLORS.textSecondary} />
              <Text style={[styles.checkText, selected && local.selected]}>{t(`rejectReasons.${item}`)}</Text>
            </Pressable>
          );
        })}
      </View>
      <TextInput mode="outlined" dense multiline maxLength={REJECT_NOTE_MAX} label={t("reject.note")} value={note} onChangeText={setNote} />
    </BusinessSheet>
  );
}

const local = StyleSheet.create({
  loading: { marginTop: HB_SPACING.xl },
  reason: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.sm, minHeight: 46 },
  selected: { color: HB_COLORS.action, fontWeight: "700" },
});
