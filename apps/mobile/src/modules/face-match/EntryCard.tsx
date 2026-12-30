// 名单条目卡片：头像缩略图、事件类别、证据编号、生效门店、状态、批准进度、到期日、即将到期 / 可续期标记。
// 条目里没有姓名与事件细节。左上角的头像是第 1 张参考照片的 128px 缩略图：卡片自己不取图、不渲染 Image，
// 只把父组件算好的显示状态交给 CaptureThumb（来源是内存里的 data URI，受「眼睛」开关与离开页面 / 切后台的清空逻辑控制）。
// 原图仍然只在点「查看照片（N 张）」或点头像后，由父组件挂载 EntryPhotosModal 逐张按需读取（每读一张服务端写审计）。
import { Pressable, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import type { ThumbDisplay } from "./capture-logic";
import { CaptureThumb } from "./CaptureThumb";
import {
  ENTRY_STATUS_LABEL_KEYS,
  canViewEntryPhotos,
  entryStatusTone,
  formatApprovalProgress,
  incidentCategoryLabelKey,
  isEntryInRenewalGrace,
  isRenewPrimary,
  summarizeStoreScope,
  type EntryActionAccess,
} from "./entries-logic";
import { formatLocalDate } from "./dates";
import { FaceCard, MONO, Tag } from "./ui";
import type { FaceUnwelcomeEntry } from "./types";

export function EntryCard({
  entry,
  actions,
  busy,
  thumb,
  onApprove,
  onRenew,
  onDispute,
  onWithdraw,
  onViewPhotos,
}: {
  entry: FaceUnwelcomeEntry;
  actions: EntryActionAccess;
  busy: boolean;
  /** 头像位显示什么（缩略图 / 骨架 / 占位 / 已删除），由列表按缩略图加载状态与「眼睛」开关算好。 */
  thumb: ThumbDisplay;
  onApprove: () => void;
  onRenew: () => void;
  onDispute: () => void;
  onWithdraw: () => void;
  /** 打开「查看照片」弹框（只在 canViewEntryPhotos 为真时显示按钮、头像才可点）。 */
  onViewPhotos: () => void;
}) {
  const { t } = useAppTranslation("faceMatch");
  const categoryKey = incidentCategoryLabelKey(entry.incidentCategory);
  const statusKey = ENTRY_STATUS_LABEL_KEYS[entry.status];
  const scope = summarizeStoreScope(entry.storeScope);
  const hasActions = actions.approve || actions.renew || actions.dispute || actions.withdraw;
  const showPhotos = canViewEntryPhotos(entry);
  const avatar = <CaptureThumb display={thumb} hit={false} />;
  return (
    <FaceCard>
      <View style={styles.head}>
        {/* 照片能看时头像可点（与下面的「查看照片」按钮同一个入口）；看不了时只是占位，不响应点击。 */}
        {showPhotos ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("unwelcome.photos.view", { total: entry.photoCount })}
            hitSlop={4}
            onPress={onViewPhotos}
          >
            {avatar}
          </Pressable>
        ) : (
          avatar
        )}
        <View style={styles.headText}>
          <View style={styles.titleRow}>
            <Text style={styles.category} numberOfLines={2}>
              {categoryKey ? t(categoryKey) : entry.incidentCategoryName}
            </Text>
            <Tag label={statusKey ? t(statusKey) : entry.statusName} tone={entryStatusTone(entry.status)} />
          </View>
          {entry.categoryNote ? (
            <Text style={styles.note} numberOfLines={2}>
              {entry.categoryNote}
            </Text>
          ) : null}
          <Text style={styles.line}>
            <Text style={styles.label}>{t("unwelcome.fields.evidenceRef")}</Text>
            <Text style={MONO}>{`  ${entry.evidenceRef}`}</Text>
          </Text>
        </View>
      </View>
      <View style={styles.tags}>
        {scope.visible.map((code) => (
          <Tag key={code} label={code} />
        ))}
        {scope.extra > 0 ? <Tag label={`+${scope.extra}`} /> : null}
      </View>
      <View style={styles.meta}>
        <Text style={[styles.metaText, MONO]}>{`${t("unwelcome.fields.approvals")} ${formatApprovalProgress(entry)}`}</Text>
        <Text style={[styles.metaText, MONO]}>{`${t("unwelcome.fields.expiresAt")} ${formatLocalDate(entry.expiresAtUtc)}`}</Text>
      </View>
      <View style={styles.tags}>
        {entry.expiringSoon ? <Tag tone="warning" icon="clock-alert-outline" label={t("unwelcome.expiringSoon", { days: entry.daysToExpiry })} /> : null}
        {/* 已到期、参考照片还留着：写明留到哪天，过了这天只能重新提交。 */}
        {isEntryInRenewalGrace(entry) ? (
          <Tag tone="warning" icon="history" label={t("unwelcome.renewableUntil", { date: formatLocalDate(entry.renewableUntilUtc) })} />
        ) : null}
        {/* 状态是已生效，但自建识别服务用不了这组照片：实际认不出这个人，不能只显示「已生效」。 */}
        {entry.localPhotosUnusable ? <Tag tone="danger" icon="account-alert-outline" label={t("unwelcome.localPhotosUnusable")} /> : null}
        {/* 条目已失效但腾讯云侧人员 / 参考照片还没删干净：提示后台仍在清理（不是已经删除完毕）。 */}
        {entry.cleanupPending ? <Tag tone="info" icon="broom" label={t("unwelcome.cleanupPending")} /> : null}
      </View>
      <Text style={styles.submitted} numberOfLines={1}>
        {t("unwelcome.fields.submittedBy", { name: entry.submittedByName || "-", time: formatLocalDate(entry.submittedAtUtc) })}
      </Text>
      {entry.disputeNote ? (
        <Text style={styles.dispute} numberOfLines={2}>
          {t("unwelcome.fields.disputeNoteLine", { note: entry.disputeNote })}
        </Text>
      ) : null}
      {/* 批准人批准前最需要看照片：放在操作按钮行之前，用描边按钮（比「批准」的实心按钮弱一档）。 */}
      {showPhotos ? (
        <Button mode="outlined" compact icon="image-multiple-outline" style={styles.photos} onPress={onViewPhotos}>
          {t("unwelcome.photos.view", { total: entry.photoCount })}
        </Button>
      ) : null}
      {hasActions ? (
        <View style={styles.actions}>
          {actions.approve ? (
            <Button mode="contained" compact disabled={busy} onPress={onApprove}>
              {t("unwelcome.actions.approve")}
            </Button>
          ) : null}
          {actions.renew ? (
            <Button mode={isRenewPrimary(entry) ? "contained" : "text"} compact disabled={busy} onPress={onRenew}>
              {t("unwelcome.actions.renew")}
            </Button>
          ) : null}
          {actions.dispute ? (
            <Button mode="text" compact disabled={busy} onPress={onDispute}>
              {t("unwelcome.actions.dispute")}
            </Button>
          ) : null}
          {actions.withdraw ? (
            <Button mode="text" compact textColor={HB_COLORS.danger} disabled={busy} onPress={onWithdraw}>
              {t("unwelcome.actions.withdraw")}
            </Button>
          ) : null}
        </View>
      ) : null}
    </FaceCard>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.sm },
  // minWidth: 0 让右侧文字列在窄屏上收缩换行，而不是把头像挤出卡片。
  headText: { flex: 1, minWidth: 0, gap: HB_SPACING.xs },
  titleRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: HB_SPACING.xs },
  category: { flex: 1, fontSize: 15, fontWeight: "700", color: HB_COLORS.textPrimary },
  note: { fontSize: 13, color: HB_COLORS.textSecondary },
  line: { fontSize: 13, color: HB_COLORS.textPrimary },
  label: { color: HB_COLORS.textSecondary },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  meta: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.sm },
  metaText: { fontSize: 13, color: HB_COLORS.textPrimary },
  submitted: { fontSize: 12, color: HB_COLORS.textSecondary },
  dispute: { fontSize: 12, color: HB_COLORS.textSecondary },
  photos: { alignSelf: "flex-start", marginTop: HB_SPACING.xxs },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: HB_SPACING.xxs, marginTop: HB_SPACING.xxs },
});
