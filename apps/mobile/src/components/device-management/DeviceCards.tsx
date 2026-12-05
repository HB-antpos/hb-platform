import { memo, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Button, Icon, IconButton, Text } from "react-native-paper";
import { CARD_STYLE, formatAgeText, getDeviceSystemLabel, KeyValueGrid, StatusTag, VersionBlock, type Translate } from "@/components/device-management/primitives";
import {
  getDeviceRouteState,
  getUptimeParts,
  isDeviceRuntimeOnline,
  isHandheldLikeSystem,
  isRustDeskVersionOutdated,
  shouldWarnLongUptime,
  supportsTransactionGate,
  type PosApiEntryMode,
} from "@/modules/device-management/runtime-presentation";
import { getDeviceStatusKey, type DeviceStatusKey } from "@/modules/device-management/status";
import type { AppDeviceStatus, DeviceManagementDevice } from "@/modules/device-management/types";
import { getAppVersionBadge, getRegisteredVersionBadge } from "@/modules/device-management/version-state";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";

const STATUS_TONES: Record<DeviceStatusKey, "ok" | "warn" | "info" | "muted" | "danger"> = {
  active: "ok",
  disabled: "danger",
  locked: "info",
  pendingConfirmation: "warn",
  unregistered: "muted",
};

function getUpdateTail(updateId?: string | null) {
  const value = updateId?.trim();
  if (!value) return null;
  return value.length <= 10 ? value : `...${value.slice(-10)}`;
}

function formatDateTime(value: string | undefined | null, locale: string) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(parsed);
}

/** 「详情」折叠行：展开后显示低频字段，默认收起让列表更紧凑。 */
function ExpandToggle({ expanded, onPress, t }: { expanded: boolean; onPress: () => void; t: Translate }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={onPress}
      hitSlop={8}
      style={styles.toggle}
    >
      <Icon source={expanded ? "chevron-up" : "chevron-down"} size={18} color={HB_COLORS.textSecondary} />
      <Text style={styles.toggleText}>{t("deviceManagement:card.details")}</Text>
    </Pressable>
  );
}

/** 标题下的分店行：带门店图标，名称过长时单行截断。 */
function StoreLine({ label }: { label: string }) {
  return (
    <View style={styles.storeLine}>
      <Icon source="store-outline" size={14} color={HB_COLORS.textSecondary} />
      <Text style={styles.subtitle} numberOfLines={1}>{label}</Text>
    </View>
  );
}

/** 「时间 · 操作人」：两者都有才拼，缺哪个就只显示另一个。 */
function joinAudit(time: string | null, person?: string | null) {
  return [time, person?.trim()].filter(Boolean).join(" · ") || null;
}

function getRouteModeLabel(mode: PosApiEntryMode, t: Translate) {
  if (mode === "aws") return t("deviceManagement:route.modes.aws");
  if (mode === "direct") return t("deviceManagement:route.modes.direct");
  return t("deviceManagement:route.modes.edge");
}

function formatUptime(seconds: number | null | undefined, t: Translate) {
  const parts = getUptimeParts(seconds);
  if (!parts) return null;
  if (parts.unit === "days") return t("deviceManagement:uptime.days", { n: parts.count });
  if (parts.unit === "hours") return t("deviceManagement:uptime.hours", { n: parts.count });
  return t("deviceManagement:uptime.minutes", { n: parts.count });
}

function getUpdateSourceLabel(source: string | null | undefined, t: Translate) {
  const normalized = source?.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === "ota") return t("deviceManagement:updateSources.ota");
  if (normalized === "embedded") return t("deviceManagement:updateSources.embedded");
  if (normalized === "unknown") return t("deviceManagement:updateSources.unknown");
  // 后端以后新增的来源值原样显示，不吞掉。
  return source?.trim() ?? null;
}

function DetailList({ rows }: { rows: { label: string; value: string | null | undefined }[] }) {
  const visible = rows.filter((row) => row.value);
  if (visible.length === 0) return null;
  return (
    <View style={styles.details}>
      {visible.map((row) => (
        <View key={row.label} style={styles.detailRow}>
          <Text style={styles.detailLabel}>{row.label}</Text>
          <Text style={styles.detailValue} selectable>{row.value}</Text>
        </View>
      ))}
    </View>
  );
}

export interface RegisteredDeviceCardProps {
  item: DeviceManagementDevice;
  title: string;
  /** 分店名称 · 代码，由页面统一算好（含本地分店列表兜底）。 */
  storeLabel: string;
  t: Translate;
  language: string;
  canManage: boolean;
  busy: boolean;
  hasRegistrationId: boolean;
  /** 远程维护当前下发的 RustDesk 版本；设备的远程版本低于它时标橙。 */
  rustDeskLatestVersion?: string | null;
  /** 所属分店的收银入口首选；设备实际入口与它不同且在线时显示「回退中」。 */
  preferredEntry?: PosApiEntryMode;
  onEdit: () => void;
  onMore: () => void;
}

export const RegisteredDeviceCard = memo(function RegisteredDeviceCard({
  item,
  title,
  storeLabel,
  t,
  language,
  canManage,
  busy,
  hasRegistrationId,
  rustDeskLatestVersion,
  preferredEntry,
  onEdit,
  onMore,
}: RegisteredDeviceCardProps) {
  const [expanded, setExpanded] = useState(false);
  const statusKey = getDeviceStatusKey(item.status);
  const system = [getDeviceSystemLabel(item.deviceSystem || item.platform, t), item.deviceType].filter(Boolean).join(" · ");
  const age = formatAgeText(item.lastHeartbeatAt, t);
  // 库里的「是否在线」只在心跳时写入，断电后会一直停在 true，所以还要看最后心跳够不够新（与 Web 同口径）。
  const online = isDeviceRuntimeOnline(item);
  const onlineText = online ? t("deviceManagement:appUsage.online") : t("deviceManagement:appUsage.offline");
  const badge = getRegisteredVersionBadge(item);
  const showVersion = Boolean(item.appVersion || badge);
  // 收银员只对在线设备有意义：离线设备留着的是上次登录的人。
  const cashier = online && item.currentCashierName ? item.currentCashierName : null;
  const transactionSupported = supportsTransactionGate(item.deviceSystem, item.deviceType);
  const isWindows = item.deviceSystem?.trim().toLowerCase() === "windows";
  const rustDeskOutdated = isRustDeskVersionOutdated(item.rustDeskClientVersion, rustDeskLatestVersion);
  const route = getDeviceRouteState(item, preferredEntry, online);
  const longUptime = shouldWarnLongUptime(item.status, item.systemUptimeSeconds);
  const uptimeText = formatUptime(item.systemUptimeSeconds, t);

  const gridItems: { label: string; value: ReactNode }[] = [
    { label: t("deviceManagement:card.cashier"), value: cashier ?? t("deviceManagement:card.notSignedIn") },
    {
      label: t("deviceManagement:card.transaction"),
      value: !transactionSupported
        ? t("deviceManagement:card.notApplicable")
        : item.allowTransactions
          ? t("deviceManagement:fields.transactionAllowed")
          : t("deviceManagement:fields.transactionBlocked"),
    },
  ];
  // 远程版本：Windows 收银机一律显示（没装就写「未安装」）；其他系统只有真的上报了才显示。
  if (isWindows || item.rustDeskClientVersion) {
    gridItems.push({
      label: t("deviceManagement:card.remoteVersion"),
      value: item.rustDeskClientVersion ? (
        <Text style={rustDeskOutdated ? styles.warnText : undefined}>
          {rustDeskOutdated
            ? t("deviceManagement:card.remoteOutdated", { version: item.rustDeskClientVersion, latest: rustDeskLatestVersion ?? "" })
            : item.rustDeskClientVersion}
        </Text>
      ) : (
        <Text style={styles.faintText}>{t("deviceManagement:card.remoteNotInstalled")}</Text>
      ),
    });
  }
  // 线路：没有入口记录（从未请求 / 记录过期）时不占格子。
  if (route.kind !== "unknown") {
    gridItems.push({
      label: t("deviceManagement:route.label"),
      value:
        route.kind === "fallback" ? (
          <Text style={styles.warnText}>
            {t("deviceManagement:route.fallback", { route: getRouteModeLabel(route.actual, t) })}
            <Text style={styles.routeHint}>{`\n${t("deviceManagement:route.preferred", { route: getRouteModeLabel(route.preferred, t) })}`}</Text>
          </Text>
        ) : route.kind === "unsupported" ? (
          <Text>
            {getRouteModeLabel(route.actual, t)}
            <Text style={styles.routeHint}>{`\n${t("deviceManagement:route.unsupported")}`}</Text>
          </Text>
        ) : (
          getRouteModeLabel(route.actual, t)
        ),
    });
  }

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.titleWrap}>
          <Text style={styles.title} numberOfLines={1}>{title}</Text>
          <StoreLine label={storeLabel} />
        </View>
        <StatusTag tone={STATUS_TONES[statusKey]} label={t(`deviceManagement:statuses.${statusKey}`)} />
      </View>

      <View style={styles.metaLine}>
        {system ? (
          <>
            <Icon source={isHandheldLikeSystem(item.deviceSystem) ? "cellphone" : "monitor"} size={14} color={HB_COLORS.textSecondary} />
            <Text style={styles.metaText}>{system}</Text>
            <Text style={styles.metaDivider}>|</Text>
          </>
        ) : null}
        <View style={[styles.dot, !online && styles.dotOff]} />
        <Text style={styles.metaText}>
          {item.lastHeartbeatAt ? (age ? `${onlineText} · ${age}` : onlineText) : t("deviceManagement:card.neverReported")}
        </Text>
        {longUptime ? (
          <StatusTag tone="warn" icon="restart" label={t("deviceManagement:uptime.listLong", { n: getUptimeParts(item.systemUptimeSeconds)?.count ?? 0 })} />
        ) : null}
      </View>

      {showVersion ? (
        <VersionBlock label={t("deviceManagement:card.currentVersion")} version={item.appVersion} badge={badge} t={t} />
      ) : null}

      <KeyValueGrid items={gridItems} />

      {expanded ? (
        <DetailList
          rows={[
            // 硬件 ID 给完整值：排障时要拿去和服务器日志、激活记录逐字对。
            { label: t("deviceManagement:fields.hardwareId"), value: item.hardwareId?.trim() || null },
            { label: t("deviceManagement:fields.lastHeartbeat"), value: formatDateTime(item.lastHeartbeatAt, language) },
            { label: t("deviceManagement:card.cashierLoginAt"), value: cashier ? formatDateTime(item.cashierLoginAt, language) : null },
            {
              label: t("deviceManagement:card.uptime"),
              value: uptimeText && longUptime ? `${uptimeText} · ${t("deviceManagement:uptime.restartRecommended")}` : uptimeText,
            },
            { label: t("deviceManagement:card.clientMemory"), value: item.processWorkingSetMb != null ? `${item.processWorkingSetMb} MB` : null },
            { label: t("deviceManagement:card.clientHandles"), value: item.processHandleCount != null ? String(item.processHandleCount) : null },
            { label: t("deviceManagement:fields.remark"), value: item.remark },
            { label: t("deviceManagement:card.updatedAt"), value: joinAudit(formatDateTime(item.updatedAt, language), item.lastModifiedBy) },
            { label: t("deviceManagement:card.createdAt"), value: joinAudit(formatDateTime(item.createdAt, language), item.createdBy) },
          ]}
        />
      ) : null}

      <View style={styles.footer}>
        <ExpandToggle expanded={expanded} onPress={() => setExpanded((value) => !value)} t={t} />
        {canManage ? (
          <View style={styles.actions}>
            <Button compact mode="outlined" icon="pencil-outline" disabled={!hasRegistrationId} onPress={onEdit} style={styles.actionButton}>
              {t("deviceManagement:actions.edit")}
            </Button>
            <IconButton
              mode="outlined"
              icon="dots-horizontal"
              size={20}
              disabled={busy || !hasRegistrationId}
              accessibilityLabel={t("deviceManagement:actions.more")}
              onPress={onMore}
              style={styles.moreButton}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
});

export interface AppDeviceCardProps {
  item: AppDeviceStatus;
  title: string;
  /** 分店名称 · 代码，由页面统一算好（含本地分店列表兜底）。 */
  storeLabel: string;
  t: Translate;
  language: string;
}

export const AppDeviceCard = memo(function AppDeviceCard({ item, title, storeLabel, t, language }: AppDeviceCardProps) {
  const [expanded, setExpanded] = useState(false);
  const system = getDeviceSystemLabel(item.deviceSystem || item.platform, t) ?? t("common:na");
  const user = item.lastSeenUserFullName || item.lastSeenUsername || t("deviceManagement:appUsage.noRecentUser");
  const age = formatAgeText(item.lastSeenAtUtc, t);
  const badge = getAppVersionBadge(item);
  const updateTail = getUpdateTail(item.updateId);

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.titleWrap}>
          <Text style={styles.title} numberOfLines={1}>{title}</Text>
          <StoreLine label={storeLabel} />
          <View style={styles.metaLine}>
            <Text style={styles.subtitle} numberOfLines={1}>{system}</Text>
            <Text style={styles.metaDivider}>|</Text>
            <Icon source="account-outline" size={14} color={HB_COLORS.textSecondary} />
            <Text style={[styles.subtitle, styles.userText]} numberOfLines={1}>{user}</Text>
          </View>
        </View>
        <StatusTag
          tone={item.isOnline ? "ok" : "muted"}
          label={item.isOnline ? t("deviceManagement:appUsage.online") : t("deviceManagement:appUsage.offline")}
        />
      </View>

      <VersionBlock
        label={t("deviceManagement:card.appVersion")}
        version={item.appVersion}
        build={item.appBuildVersion}
        badge={badge}
        t={t}
      />

      <KeyValueGrid
        items={[
          {
            label: t("deviceManagement:card.runtimeChannel"),
            value: [item.runtimeVersion, item.channel].filter(Boolean).join(" · ") || t("common:na"),
          },
          { label: t("deviceManagement:card.updateId"), value: updateTail || t("common:na"), mono: true },
        ]}
      />

      {expanded ? (
        <DetailList
          rows={[
            { label: t("deviceManagement:fields.hardwareId"), value: item.hardwareId?.trim() || null },
            { label: t("deviceManagement:card.authMode"), value: item.lastAuthMode },
            { label: t("deviceManagement:card.updateSource"), value: getUpdateSourceLabel(item.updateSource, t) },
            // 卡片上的热更新 ID 只显示尾号，这里给完整值方便和发布记录核对。
            { label: t("deviceManagement:card.updateId"), value: item.updateId?.trim() || null },
            { label: t("deviceManagement:card.lastSeenAt"), value: formatDateTime(item.lastSeenAtUtc, language) },
          ]}
        />
      ) : null}

      <View style={styles.footer}>
        <View style={styles.seenWrap}>
          <Icon source="clock-outline" size={16} color={HB_COLORS.textSecondary} />
          <Text style={styles.metaText}>{age ?? t("common:na")}</Text>
        </View>
        <ExpandToggle expanded={expanded} onPress={() => setExpanded((value) => !value)} t={t} />
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  card: { ...CARD_STYLE },
  header: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: HB_SPACING.sm },
  titleWrap: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 16, lineHeight: 22, fontWeight: "700", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  subtitle: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary, flexShrink: 1 },
  userText: { flexShrink: 1 },
  storeLine: { flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0 },
  metaLine: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  metaText: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  metaDivider: { fontSize: 12, color: HB_COLORS.outline },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: HB_COLORS.success },
  dotOff: { backgroundColor: HB_COLORS.outline },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: HB_SPACING.sm, paddingTop: HB_SPACING.xs, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HB_COLORS.outlineMuted },
  toggle: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44 },
  toggleText: { fontSize: 13, color: HB_COLORS.textSecondary },
  seenWrap: { flexDirection: "row", alignItems: "center", gap: 6 },
  actions: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  actionButton: { borderRadius: 8 },
  moreButton: { margin: 0, borderRadius: 8, borderColor: HB_COLORS.outline },
  details: { gap: 6, paddingTop: 2 },
  detailRow: { flexDirection: "row", gap: HB_SPACING.sm },
  detailLabel: { width: 76, fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  detailValue: { flex: 1, fontSize: 12, lineHeight: 18, color: HB_COLORS.textPrimary },
  warnText: { color: HB_COLORS.warning },
  faintText: { color: HB_COLORS.textSecondary, fontWeight: "400" },
  routeHint: { fontSize: 11, lineHeight: 16, fontWeight: "400", color: HB_COLORS.textSecondary },
});
