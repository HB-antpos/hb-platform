import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { ActivityIndicator, Icon, Text } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { formatDateTime } from "@/modules/app-downloads/copy";
import {
  Panel,
  PrimaryButton,
  SecondaryButton,
  SectionHeader,
  TextLink,
  ui,
} from "@/modules/app-downloads/ui";
import { listSeparator, quoteName } from "@/shared/i18n/punctuation";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { getStoreLabel, getWpfRulePreemptedDevices } from "./logic";
import type {
  WpfDeviceSummary,
  WpfUpdateRule,
  WpfUpdateRuleStats,
} from "./types";

/**
 * 推送规则（只读）：手机上只看不改，新增、修改、删除都在 Web 后台做。
 * 列表顺序就是匹配顺序：指定机器 → 指定分店，下面紧跟默认策略卡。
 */

const BRAND_SOFT = "#EEF4FF";
const ICON_MUTED = "#667085";

type RuleTagKind = "devices" | "stores" | "neutral";

/** 规则类型 / 「默认」/「只读」用的描边小标签。 */
export function RuleTag({ kind, label }: { kind: RuleTagKind; label: string }) {
  return (
    <View style={[styles.tag, tagTone[kind].box]}>
      <Text style={[styles.tagLabel, tagTone[kind].text]}>{label}</Text>
    </View>
  );
}

/** 蓝色提示胶囊（版本卡上的「规则在用」）；公共 Pill 没有这个色调，只在本页用。 */
export function InfoPill({ label }: { label: string }) {
  return (
    <View style={styles.infoPill}>
      <Text style={styles.infoPillLabel}>{label}</Text>
    </View>
  );
}

/** 机器短名：「分店代码 · 机器号」，都没有时退回登记号。 */
export function getRuleDeviceLabel(device: WpfDeviceSummary) {
  return [
    device.storeCode,
    device.systemDeviceNumber || `#${device.deviceRegistrationId}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 规则范围的一行摘要：分店规则列分店，机器规则列机器。 */
export function getRuleScopeText(rule: WpfUpdateRule) {
  const labels =
    rule.targetScope === "devices"
      ? rule.targetDeviceSummaries.map(getRuleDeviceLabel)
      : rule.targetStoreSummaries.map(getStoreLabel);
  return labels.join(listSeparator()) || "-";
}

/**
 * 命中统计：「N 台」加到位 / 待升级 / 待降级 / 没上报几项，为 0 的项不显示（到位始终显示）。
 * stats 为 null 表示后台读不到机器名单，明说读不到，不显示成 0 台。
 */
export function WpfStatsSummary({
  stats,
}: {
  stats: WpfUpdateRuleStats | null;
}) {
  const { t } = useAppTranslation("wpfVersions");
  if (!stats) return <Text style={ui.muted}>{t("stats.unavailable")}</Text>;
  const parts = [
    { key: "latest", count: stats.latest, color: "#12B76A", always: true },
    { key: "behind", count: stats.behind, color: "#F79009", always: false },
    { key: "ahead", count: stats.ahead, color: "#F04438", always: false },
    {
      key: "unreported",
      count: stats.unreported,
      color: "#98A2B3",
      always: false,
    },
  ].filter((part) => part.count > 0 || (part.always && stats.total > 0));
  return (
    <View style={styles.statRow}>
      <Text style={styles.statTotal}>
        {t("stats.total", { count: stats.total })}
      </Text>
      {parts.map((part) => (
        <View key={part.key} style={styles.statPart}>
          <View style={[styles.statDot, { backgroundColor: part.color }]} />
          <Text style={styles.statText}>
            {t(`stats.${part.key}`, { count: part.count })}
          </Text>
        </View>
      ))}
    </View>
  );
}

function RuleCard({
  rule,
  onPress,
}: {
  rule: WpfUpdateRule;
  onPress: () => void;
}) {
  const { t } = useAppTranslation("wpfVersions");
  return (
    <Panel>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("rules.openDetail", { name: rule.name })}
        onPress={onPress}
        style={({ pressed }) => [styles.ruleCard, pressed && styles.pressed]}
      >
        <View style={ui.headRow}>
          <RuleTag
            kind={rule.targetScope}
            label={
              rule.targetScope === "devices"
                ? t("rules.deviceTag")
                : t("rules.storeTag")
            }
          />
          <Text numberOfLines={1} style={[ui.cardTitle, ui.flexText]}>
            {rule.name}
          </Text>
          <Icon source="chevron-right" size={20} color={ICON_MUTED} />
        </View>
        <View style={styles.factRow}>
          <View style={styles.fact}>
            <Text style={ui.caption}>{t("targetVersion")}</Text>
            <Text style={styles.factValue}>{rule.targetVersion || "-"}</Text>
          </View>
          <View style={styles.fact}>
            <Text style={ui.caption}>{t("rules.minimumShort")}</Text>
            <Text style={styles.factValue}>
              {rule.minimumSupportedVersion || "-"}
            </Text>
          </View>
          <View style={styles.fact}>
            <Text style={ui.caption}>{t("forceUpdate")}</Text>
            <Text
              style={[
                styles.factValue,
                rule.forceUpdate && styles.factValueDanger,
              ]}
            >
              {rule.forceUpdate ? t("yes") : t("no")}
            </Text>
          </View>
        </View>
        <View style={styles.lineRow}>
          <Text style={styles.lineLabel}>{t("rules.scope")}</Text>
          <Text numberOfLines={2} style={[styles.lineValue, ui.flexText]}>
            {getRuleScopeText(rule)}
          </Text>
        </View>
        <View style={styles.lineRow}>
          <Text style={styles.lineLabel}>{t("rules.hit")}</Text>
          <View style={ui.flexText}>
            <WpfStatsSummary stats={rule.stats} />
          </View>
        </View>
      </Pressable>
    </Panel>
  );
}

export function WpfRulesSection({
  rules,
  loaded,
  error,
  onRetry,
  onOpenRule,
  onOpenWeb,
}: {
  /** 已按匹配顺序排好：指定机器在前、指定分店在后。 */
  rules: readonly WpfUpdateRule[];
  /** 规则是否已读到（读到 0 条也算）；没读到且没报错时显示读取中。 */
  loaded: boolean;
  error: string;
  onRetry: () => void;
  onOpenRule: (rule: WpfUpdateRule) => void;
  /** 没有可用的 Web 地址时不显示入口。 */
  onOpenWeb?: () => void;
}) {
  const { t } = useAppTranslation("wpfVersions");
  const webLink = onOpenWeb ? (
    <TextLink
      icon="open-in-new"
      label={t("rules.openWeb")}
      onPress={onOpenWeb}
    />
  ) : null;
  return (
    <View style={styles.section}>
      <SectionHeader
        title={
          rules.length
            ? t("rules.titleCount", { count: rules.length })
            : t("rules.title")
        }
        action={<RuleTag kind="neutral" label={t("rules.readOnly")} />}
      />
      {error ? (
        <Panel>
          <View style={ui.cardBody}>
            <Text style={ui.error}>{error}</Text>
            <TextLink icon="refresh" label={t("refresh")} onPress={onRetry} />
          </View>
        </Panel>
      ) : !loaded ? (
        <ActivityIndicator color={HB_COLORS.action} style={styles.loader} />
      ) : rules.length === 0 ? (
        <Panel dashed>
          <View style={styles.emptyBody}>
            <Text style={styles.emptyTitle}>{t("rules.emptyTitle")}</Text>
            <Text style={ui.muted}>{t("rules.emptyBody")}</Text>
            {webLink ? <View style={styles.emptyLink}>{webLink}</View> : null}
          </View>
        </Panel>
      ) : (
        <>
          <View style={styles.orderHint}>
            <Text style={ui.caption}>{t("rules.orderHint")}</Text>
            <View style={styles.orderSteps}>
              {[
                t("rules.orderDevice"),
                t("rules.orderStore"),
                t("rules.orderDefault"),
              ].map((step, index) => (
                <View key={step} style={styles.orderStep}>
                  {index > 0 ? (
                    <Icon source="arrow-right" size={14} color={ICON_MUTED} />
                  ) : null}
                  <View style={styles.orderChip}>
                    <Text style={styles.orderChipLabel}>{step}</Text>
                  </View>
                </View>
              ))}
            </View>
          </View>
          {rules.map((rule) => (
            <RuleCard
              key={rule.id}
              rule={rule}
              onPress={() => onOpenRule(rule)}
            />
          ))}
          <View style={styles.footer}>
            <Text style={[ui.caption, ui.flexText]}>
              {t("rules.readOnlyHint")}
            </Text>
            {webLink}
          </View>
        </>
      )}
    </View>
  );
}

function DetailRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <View style={ui.flexText}>{children}</View>
    </View>
  );
}

export function WpfRuleDetailSheet({
  rule,
  rules,
  channelLabel,
  onDismiss,
  onOpenWeb,
}: {
  /** null 时弹层关闭。 */
  rule: WpfUpdateRule | null;
  /** 同通道全部规则，用来说明「这家店有机器被机器规则先命中」。 */
  rules: readonly WpfUpdateRule[];
  channelLabel: string;
  onDismiss: () => void;
  onOpenWeb?: () => void;
}) {
  const { t } = useAppTranslation("wpfVersions");
  const preempted = rule ? getWpfRulePreemptedDevices(rule, rules) : [];
  const targets = rule
    ? rule.targetScope === "devices"
      ? rule.targetDeviceSummaries.map((device) =>
          [getRuleDeviceLabel(device), device.storeName, device.remarks]
            .filter(Boolean)
            .join(" · "),
        )
      : rule.targetStoreSummaries.map(getStoreLabel)
    : [];
  return (
    <BusinessSheet
      visible={Boolean(rule)}
      title={rule?.name ?? ""}
      subtitle={t("rules.detailSubtitle", {
        channel: channelLabel,
        kind:
          rule?.targetScope === "devices"
            ? t("rules.deviceRule")
            : t("rules.storeRule"),
      })}
      onDismiss={onDismiss}
      footer={
        <View style={styles.sheetButtons}>
          {onOpenWeb ? (
            <SecondaryButton
              label={t("rules.openWeb")}
              icon="open-in-new"
              onPress={onOpenWeb}
              style={ui.flexText}
            />
          ) : null}
          <PrimaryButton
            label={t("rules.gotIt")}
            onPress={onDismiss}
            style={ui.flexText}
          />
        </View>
      }
    >
      {rule ? (
        <View>
          <DetailRow label={t("targetVersion")}>
            <Text style={styles.detailStrong}>{rule.targetVersion || "-"}</Text>
          </DetailRow>
          <DetailRow label={t("minimumVersion")}>
            <Text style={ui.body}>{rule.minimumSupportedVersion || "-"}</Text>
          </DetailRow>
          <DetailRow label={t("forceUpdate")}>
            <Text style={ui.body}>{rule.forceUpdate ? t("yes") : t("no")}</Text>
          </DetailRow>
          <DetailRow
            label={
              rule.targetScope === "devices"
                ? t("rules.targetDevices")
                : t("rules.targetStores")
            }
          >
            {targets.length ? (
              targets.map((target) => (
                <Text key={target} style={ui.body}>
                  {target}
                </Text>
              ))
            ) : (
              <Text style={ui.body}>-</Text>
            )}
          </DetailRow>
          <DetailRow label={t("hitDevices")}>
            <WpfStatsSummary stats={rule.stats} />
            {preempted.length ? (
              <Text style={[ui.caption, styles.detailNote]}>
                {t("rules.preempted", {
                  count: preempted.length,
                  devices: preempted
                    .map((item) =>
                      t("rules.preemptedItem", {
                        device:
                          item.device.systemDeviceNumber ||
                          `#${item.device.deviceRegistrationId}`,
                        rule: quoteName(item.ruleName),
                      }),
                    )
                    .join(listSeparator()),
                })}
              </Text>
            ) : null}
          </DetailRow>
          <DetailRow label={t("rules.updated")}>
            <Text style={ui.body}>
              {[formatDateTime(rule.updatedAt), rule.updatedBy]
                .filter(Boolean)
                .join(" · ") || "-"}
            </Text>
          </DetailRow>
          <View style={styles.editNote}>
            <Text style={styles.editNoteText}>{t("rules.editOnWeb")}</Text>
          </View>
        </View>
      ) : null}
    </BusinessSheet>
  );
}

const tagTone = {
  devices: StyleSheet.create({
    box: { backgroundColor: "#F4F3FF", borderColor: "#D9D6FE" },
    text: { color: "#6941C6" },
  }),
  stores: StyleSheet.create({
    box: { backgroundColor: BRAND_SOFT, borderColor: "#B2CCFF" },
    text: { color: HB_COLORS.action },
  }),
  neutral: StyleSheet.create({
    box: {
      backgroundColor: HB_COLORS.surfaceMuted,
      borderColor: HB_COLORS.outline,
    },
    text: { color: HB_COLORS.textSecondary },
  }),
};

const styles = StyleSheet.create({
  section: { gap: HB_SPACING.sm },
  loader: { marginVertical: HB_SPACING.lg },
  tag: {
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 6,
    borderWidth: 1,
    flexShrink: 0,
  },
  tagLabel: { fontSize: 12, lineHeight: 18, fontWeight: "600" },
  infoPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    flexShrink: 0,
    backgroundColor: BRAND_SOFT,
  },
  infoPillLabel: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "600",
    color: HB_COLORS.action,
  },
  orderHint: { gap: 6 },
  orderSteps: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  orderStep: { flexDirection: "row", alignItems: "center", gap: 6 },
  orderChip: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
  },
  orderChipLabel: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "600",
    color: "#344054",
  },
  ruleCard: {
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: 14,
    gap: 10,
  },
  pressed: { backgroundColor: HB_COLORS.surfaceMuted },
  factRow: { flexDirection: "row" },
  fact: { flex: 1, gap: 4, paddingRight: HB_SPACING.xs },
  factValue: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  factValueDanger: { color: HB_COLORS.danger },
  lineRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  lineLabel: {
    fontSize: 13,
    lineHeight: 20,
    color: HB_COLORS.textSecondary,
  },
  lineValue: {
    fontSize: 13,
    lineHeight: 20,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
  },
  statRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: HB_SPACING.xs,
    rowGap: 2,
  },
  statTotal: {
    fontSize: 13,
    lineHeight: 20,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  statPart: { flexDirection: "row", alignItems: "center", gap: 4 },
  statDot: { width: 6, height: 6, borderRadius: 3 },
  statText: {
    fontSize: 13,
    lineHeight: 20,
    color: HB_COLORS.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
  },
  emptyBody: { padding: HB_SPACING.md, gap: 6 },
  emptyTitle: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
  },
  emptyLink: { flexDirection: "row", justifyContent: "flex-end" },
  sheetButtons: { flexDirection: "row", gap: HB_SPACING.sm },
  detailRow: {
    flexDirection: "row",
    gap: HB_SPACING.sm,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
  detailLabel: {
    width: 96,
    fontSize: 14,
    lineHeight: 20,
    color: HB_COLORS.textSecondary,
  },
  detailStrong: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "700",
    color: HB_COLORS.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  detailNote: { marginTop: 4 },
  editNote: {
    marginTop: HB_SPACING.sm,
    paddingHorizontal: HB_SPACING.sm,
    paddingVertical: 10,
    borderRadius: HB_RADIUS.control,
    backgroundColor: BRAND_SOFT,
  },
  editNoteText: { fontSize: 13, lineHeight: 20, color: HB_COLORS.action },
});
