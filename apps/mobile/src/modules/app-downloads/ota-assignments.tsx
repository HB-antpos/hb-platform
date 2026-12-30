import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Chip, Icon, Text } from "react-native-paper";
import { MonthDatePicker } from "@/components/attendance/MonthDatePicker";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { sortStoresByName } from "@/shared/utils/name-sort";
import { appDownloadsApi } from "./api";
import { fmt, formatUtcDateTime, type Copy } from "./copy";
import {
  assignmentFormFrom,
  buildCreateAssignmentRequest,
  buildToggleEnabledRequest,
  buildUpdateAssignmentRequest,
  classifyAssignmentError,
  describeAssignmentTarget,
  filterAssignableReleases,
  formatLocalDateTimeInput,
  formatPosOtaReleaseLabel,
  shiftExpiryTime,
  shouldCloseSheetAfterAssignmentError,
  shouldReloadAfterAssignmentError,
  sortAssignments,
  splitExpiryInput,
  validateAssignmentForm,
  withExpiryDate,
  type AssignmentErrorKind,
} from "./ota-assignments-logic";
import { otaAssignmentsQueryKey } from "./section-data";
import { TargetDeviceList, useTargetDevices } from "./target-device-picker";
import type {
  IpadOtaAssignment,
  IpadOtaAssignmentForm,
  IpadOtaRelease,
  IpadOtaTargetDevice,
  PosOtaPlatform,
  StoreOption,
} from "./types";
import {
  FooterLinks,
  InfoNote,
  KeyValueList,
  LabeledInput,
  Panel,
  Pill,
  PrimaryButton,
  RadioCard,
  SectionHeader,
  SegmentedControl,
  SwitchField,
  TextLink,
  ui,
} from "./ui";

const RELEASE_PREVIEW_COUNT = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

type SheetState =
  | { mode: "create" }
  | {
      mode: "edit";
      assignment: IpadOtaAssignment;
      /** 打开时先显示在弹层里的提示（如「已过期，先改到期时间」）；弹层之上页面级提示看不到。 */
      hint?: string;
    }
  | null;

interface SubmitResult {
  ok: boolean;
  message: string;
  /** 表单里的版本已失效（冲突 / 已删除）：关掉弹层，提示改由页面给出。 */
  close?: boolean;
}

/** 后端时间是 UTC 且可能不带 Z：先按 UTC 解析再显示成本地时间。 */
function platformLabel(platform: PosOtaPlatform, copy: Copy) {
  return platform === "android"
    ? copy.platforms.androidPad
    : copy.platforms.ipad;
}

const EXPIRY_STEPS = [
  { key: "hourMinus", delta: -60 },
  { key: "minuteMinus", delta: -5 },
  { key: "minutePlus", delta: 5 },
  { key: "hourPlus", delta: 60 },
] as const;

/**
 * 到期时间选择：点字段展开日历定日期，下面的步进定时分。
 * 日历内嵌在弹层里展开——外层 BusinessSheet 已经是原生 Modal，再叠一层 Modal 容易互相遮挡。
 * 值仍是本地时区的 YYYY-MM-DD HH:mm 文本（留空 = 长期有效），校验和请求体构造沿用原逻辑。
 */
function ExpiryField({
  value,
  onChange,
  open,
  onToggle,
  disabled,
  text,
}: {
  value: string;
  onChange: (value: string) => void;
  open: boolean;
  onToggle: () => void;
  disabled: boolean;
  text: Copy["assignments"]["form"];
}) {
  const parts = splitExpiryInput(value);
  const display = parts
    ? `${parts.date} ${parts.time}`
    : text.expiresPresets.none;
  const renderStep = (step: (typeof EXPIRY_STEPS)[number]) => (
    <Pressable
      key={step.key}
      accessibilityRole="button"
      accessibilityLabel={text.expiresSteps[step.key]}
      disabled={disabled}
      onPress={() => onChange(shiftExpiryTime(value, step.delta))}
      style={({ pressed }) => [styles.expiryStep, pressed && styles.pressed]}
    >
      <Text style={styles.expiryStepText}>{text.expiresSteps[step.key]}</Text>
    </Pressable>
  );
  return (
    <View style={styles.expiry}>
      <Text style={styles.fieldLabel}>{text.expiresAt}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${text.expiresAt} ${display}`}
        accessibilityState={{ expanded: open, disabled }}
        disabled={disabled}
        onPress={onToggle}
        style={({ pressed }) => [
          styles.expiryField,
          open && styles.expiryFieldOpen,
          pressed && styles.pressed,
        ]}
      >
        <Icon
          source="calendar-clock"
          size={18}
          color={HB_COLORS.textSecondary}
        />
        <Text
          style={[styles.expiryValue, !parts && styles.expiryValueEmpty]}
          numberOfLines={1}
        >
          {display}
        </Text>
        <Icon
          source={open ? "chevron-up" : "chevron-down"}
          size={20}
          color={HB_COLORS.textSecondary}
        />
      </Pressable>
      {open ? (
        <View style={styles.expiryPanel}>
          <MonthDatePicker
            allowEmpty
            value={parts?.date ?? ""}
            disabled={disabled}
            onChange={(date) => onChange(withExpiryDate(value, date))}
          />
          {parts ? (
            <View style={styles.expiryTimeRow}>
              {EXPIRY_STEPS.slice(0, 2).map(renderStep)}
              <Text style={styles.expiryTime} accessibilityLiveRegion="polite">
                {parts.time}
              </Text>
              {EXPIRY_STEPS.slice(2).map(renderStep)}
            </View>
          ) : (
            <Text style={ui.caption}>{text.expiresPickDate}</Text>
          )}
        </View>
      ) : null}
      <Text style={ui.caption}>{text.expiresAtHelp}</Text>
    </View>
  );
}

/** 新建 / 编辑覆盖的弹层。目标创建后不可改，编辑时只读展示。 */
function AssignmentFormSheet({
  state,
  onDismiss,
  platform,
  releases,
  stores,
  baselineRuntimeVersion,
  copy,
  onSubmit,
}: {
  state: SheetState;
  onDismiss: () => void;
  platform: PosOtaPlatform;
  releases: IpadOtaRelease[];
  stores: StoreOption[];
  baselineRuntimeVersion: string | null;
  copy: Copy;
  onSubmit: (form: IpadOtaAssignmentForm) => Promise<SubmitResult>;
}) {
  const visible = state !== null;
  const editing = state?.mode === "edit" ? state.assignment : null;
  const text = copy.assignments.form;
  const [form, setForm] = useState<IpadOtaAssignmentForm>(() =>
    assignmentFormFrom(null),
  );
  const [device, setDevice] = useState<IpadOtaTargetDevice | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [expiryOpen, setExpiryOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // 每次打开都从权威数据重建表单。
  useEffect(() => {
    if (!visible) return;
    setForm(assignmentFormFrom(editing, releases));
    setDevice(null);
    setShowAll(false);
    setExpiryOpen(false);
    setError(state?.mode === "edit" ? (state.hint ?? "") : "");
    // 只在打开 / 换编辑对象时重置；releases 在弹层打开期间变化不应冲掉正在填的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, editing?.id, editing?.policyVersion]);

  const pickingDevice = visible && !editing && form.targetType === "device";
  const devices = useTargetDevices(
    platform,
    form.storeGuid || null,
    pickingDevice,
  );
  const sortedStores = useMemo(() => sortStoresByName(stores), [stores]);
  const options = useMemo(
    () =>
      filterAssignableReleases(
        releases,
        baselineRuntimeVersion,
        form.releaseId,
      ),
    [releases, baselineRuntimeVersion, form.releaseId],
  );
  // 折叠时也要让已选中的发布留在可见范围内。
  const visibleOptions = showAll
    ? options
    : options.filter(
        (item, index) =>
          index < RELEASE_PREVIEW_COUNT || item.id === form.releaseId,
      );
  const patch = (value: Partial<IpadOtaAssignmentForm>) =>
    setForm((old) => ({ ...old, ...value }));
  const presets: { key: keyof typeof text.expiresPresets; days: number }[] = [
    { key: "none", days: 0 },
    { key: "day", days: 1 },
    { key: "week", days: 7 },
    { key: "month", days: 30 },
  ];

  const submit = async () => {
    const validation = validateAssignmentForm(
      form,
      editing ? "edit" : "create",
      Date.now(),
    );
    if (validation) {
      setError(copy.assignments.validation[validation]);
      return;
    }
    setError("");
    setBusy(true);
    const result = await onSubmit(form);
    setBusy(false);
    if (result.ok || result.close) onDismiss();
    else setError(result.message);
  };

  return (
    <BusinessSheet
      visible={visible}
      title={editing ? text.editTitle : text.createTitle}
      subtitle={platformLabel(platform, copy)}
      onDismiss={onDismiss}
      dismissable={!busy}
      footer={
        <PrimaryButton
          label={text.save}
          onPress={() => void submit()}
          loading={busy}
        />
      }
    >
      {editing ? (
        <View style={styles.group}>
          <Panel>
            <View style={ui.cardBody}>
              <KeyValueList
                rows={[
                  {
                    label: text.target,
                    value: describeAssignmentTarget(
                      editing,
                      copy.assignments.unknownStore,
                    ),
                    strong: true,
                  },
                  {
                    label: text.targetType,
                    value: copy.assignments.targetType[editing.targetType],
                  },
                ]}
              />
            </View>
          </Panel>
          <Text style={ui.caption}>{text.targetImmutable}</Text>
        </View>
      ) : (
        <View style={styles.group}>
          <Text style={styles.groupTitle}>{text.targetType}</Text>
          <SegmentedControl
            options={[
              { value: "store", label: text.targetTypeStore },
              { value: "device", label: text.targetTypeDevice },
            ]}
            value={form.targetType}
            onChange={(targetType) => {
              // 换类型时清掉另一种类型留下的目标，避免把筛选用的分店当成目标提交。
              patch({ targetType, storeGuid: "", deviceRegistrationId: null });
              setDevice(null);
            }}
            disabled={busy}
          />
          <Text style={styles.fieldLabel}>
            {form.targetType === "store" ? text.store : text.deviceStore}
          </Text>
          <View style={styles.chips}>
            {form.targetType === "device" ? (
              <Chip
                selected={!form.storeGuid}
                showSelectedCheck
                onPress={() => patch({ storeGuid: "" })}
                style={styles.chip}
              >
                {text.allStores}
              </Chip>
            ) : null}
            {sortedStores.map((store) => (
              <Chip
                key={store.storeGuid}
                selected={form.storeGuid === store.storeGuid}
                showSelectedCheck
                onPress={() => patch({ storeGuid: store.storeGuid })}
                style={styles.chip}
              >
                {store.storeCode} · {store.storeName}
              </Chip>
            ))}
          </View>
          {form.targetType === "device" ? (
            <>
              <Text style={ui.caption}>
                {fmt(text.deviceStoreHelp, {
                  platform: platformLabel(platform, copy),
                })}
              </Text>
              <Text style={styles.fieldLabel}>
                {text.device}
                {device
                  ? `${copy.summary.colon}${[device.systemDeviceNumber, device.storeName ?? device.storeCode].filter(Boolean).join(" · ")}`
                  : ""}
              </Text>
              <TargetDeviceList
                devices={devices}
                isSelected={(id) => form.deviceRegistrationId === id}
                onPress={(item) => {
                  setDevice(item);
                  patch({ deviceRegistrationId: item.deviceRegistrationId });
                }}
                copy={copy}
                disabled={busy}
              />
            </>
          ) : null}
        </View>
      )}

      <View accessibilityRole="radiogroup" style={styles.group}>
        <SectionHeader title={text.release} />
        <Text style={ui.caption}>
          {baselineRuntimeVersion
            ? fmt(text.releaseRuntimeHint, { runtime: baselineRuntimeVersion })
            : text.releaseRuntimeUnknown}
        </Text>
        {visibleOptions.length ? (
          visibleOptions.map((release) => (
            <RadioCard
              key={release.id}
              selected={form.releaseId === release.id}
              disabled={busy}
              onPress={() => patch({ releaseId: release.id })}
              title={formatPosOtaReleaseLabel(release)}
              meta={formatUtcDateTime(release.publishedAtUtc)}
              badge={
                release.isRollback ? (
                  <Pill label={copy.ota.rollback} tone="warning" />
                ) : null
              }
            />
          ))
        ) : (
          <Text style={ui.muted}>{copy.assignments.noReleases}</Text>
        )}
        {options.length > visibleOptions.length ? (
          <TextLink
            icon="chevron-down"
            label={`${copy.actions.more} (${options.length - visibleOptions.length})`}
            onPress={() => setShowAll(true)}
          />
        ) : null}
      </View>

      <Panel style={styles.switchPanel}>
        <SwitchField
          label={text.forceUpdate}
          hint={text.forceUpdateHint}
          value={form.forceUpdate}
          onChange={(forceUpdate) => patch({ forceUpdate })}
          disabled={busy}
          warning
        />
        <SwitchField
          label={text.enabled}
          hint={text.enabledHint}
          value={form.enabled}
          onChange={(enabled) => patch({ enabled })}
          disabled={busy}
          divider
        />
      </Panel>

      <LabeledInput
        label={text.releaseMessage}
        value={form.releaseMessage}
        onChangeText={(releaseMessage) => patch({ releaseMessage })}
        placeholder={text.releaseMessagePlaceholder}
        multiline
      />
      <LabeledInput
        label={text.note}
        value={form.note}
        onChangeText={(note) => patch({ note })}
        placeholder={text.notePlaceholder}
      />
      <View style={styles.group}>
        <ExpiryField
          value={form.expiresAt}
          onChange={(expiresAt) => patch({ expiresAt })}
          open={expiryOpen}
          onToggle={() => setExpiryOpen((old) => !old)}
          disabled={busy}
          text={text}
        />
        {/* 常用时长：点一下直接填好，仍可在上面的日历和时间里微调。 */}
        <View style={styles.chips}>
          {presets.map((preset) => (
            <Chip
              key={preset.key}
              compact
              disabled={busy}
              onPress={() =>
                patch({
                  expiresAt: preset.days
                    ? formatLocalDateTimeInput(
                        new Date(Date.now() + preset.days * DAY_MS),
                      )
                    : "",
                })
              }
              style={styles.chip}
            >
              {text.expiresPresets[preset.key]}
            </Chip>
          ))}
        </View>
      </View>
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </BusinessSheet>
  );
}

/**
 * 大屏收银 OTA 的分店 / 设备覆盖（指派）：iPad 与安卓平板共用，按 platform 隔离。
 * 列表用卡片；新建 / 编辑走弹层；删除与启停在页面上二次确认（此时没有弹层打开，系统确认框不会丢）。
 */
export function OtaAssignmentsSection({
  platform,
  releases,
  stores,
  baselineRuntimeVersion,
  copy,
  disabled,
  notify,
}: {
  platform: PosOtaPlatform;
  releases: IpadOtaRelease[];
  stores: StoreOption[];
  baselineRuntimeVersion: string | null;
  copy: Copy;
  disabled?: boolean;
  notify: (message: string) => void;
}) {
  const text = copy.assignments;
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: otaAssignmentsQueryKey(platform),
    queryFn: () => appDownloadsApi.getIpadOtaAssignments(platform),
  });
  const [sheet, setSheet] = useState<SheetState>(null);
  const [busy, setBusy] = useState(false);
  const locked = disabled || busy;
  const assignments = useMemo(
    () => sortAssignments(query.data ?? []),
    [query.data],
  );

  /** 把写入失败翻译成提示；本地列表已过期的几类错误先重拉权威状态（不自动重放写入）。 */
  const resolveError = async (
    error: unknown,
    fallback: string,
  ): Promise<{ kind: AssignmentErrorKind; message: string }> => {
    const kind = classifyAssignmentError(error);
    if (kind === "unknown")
      return { kind, message: `${fallback}: ${String(error)}` };
    let message: string = text.message[kind];
    if (shouldReloadAfterAssignmentError(kind)) {
      const result = await query.refetch();
      if (result.isError && kind === "versionConflict")
        message = text.message.versionConflictReloadFailed;
    }
    return { kind, message };
  };

  const submit = async (form: IpadOtaAssignmentForm): Promise<SubmitResult> => {
    if (!sheet) return { ok: false, message: "" };
    try {
      if (sheet.mode === "create")
        await appDownloadsApi.createIpadOtaAssignment(
          buildCreateAssignmentRequest(form),
        );
      else
        await appDownloadsApi.updateIpadOtaAssignment(
          sheet.assignment.id,
          buildUpdateAssignmentRequest(form, sheet.assignment.policyVersion),
        );
    } catch (error) {
      const { kind, message } = await resolveError(
        error,
        text.message.saveFailed,
      );
      if (shouldCloseSheetAfterAssignmentError(kind)) {
        notify(message);
        return { ok: false, message, close: true };
      }
      return { ok: false, message };
    }
    notify(
      sheet.mode === "create"
        ? text.message.createSuccess
        : text.message.updateSuccess,
    );
    await query.refetch();
    return { ok: true, message: "" };
  };

  /** 启停 / 删除：同一时刻只跑一个写入，结束后一律以服务端列表为准。 */
  const run = async (
    execute: () => Promise<void>,
    success: string,
    fallback: string,
  ) => {
    if (busy) return;
    // 请求在途时用户可能切到另一个平台（本组件实例被复用，query 随之指向新平台的列表），
    // 所以按发起时的平台失效缓存：仍在当前页就立即重拉，已切走则标记过期、切回来时再拉。
    const queryKey = otaAssignmentsQueryKey(platform);
    setBusy(true);
    try {
      await execute();
      notify(success);
      await queryClient.invalidateQueries({ queryKey });
    } catch (error) {
      notify((await resolveError(error, fallback)).message);
    } finally {
      setBusy(false);
    }
  };

  const confirm = (
    title: string,
    description: string,
    actionLabel: string,
    destructive: boolean,
    onConfirm: () => void,
  ) =>
    Alert.alert(title, description, [
      { text: text.cancel, style: "cancel" },
      {
        text: actionLabel,
        style: destructive ? "destructive" : "default",
        onPress: onConfirm,
      },
    ]);

  const toggle = (assignment: IpadOtaAssignment) => {
    const target = describeAssignmentTarget(assignment, text.unknownStore);
    const enabling = !assignment.enabled;
    // 已过期的覆盖直接启用会被后端拒绝：带去编辑页先改到期时间。
    if (enabling && assignment.isExpired) {
      setSheet({ mode: "edit", assignment, hint: text.expiredEnableHint });
      return;
    }
    confirm(
      enabling ? text.enableConfirmTitle : text.disableConfirmTitle,
      fmt(
        enabling
          ? text.enableConfirmDescription
          : text.disableConfirmDescription,
        { target },
      ),
      enabling ? text.enable : text.disable,
      false,
      () =>
        void run(
          async () => {
            await appDownloadsApi.updateIpadOtaAssignment(
              assignment.id,
              buildToggleEnabledRequest(assignment, enabling),
            );
          },
          enabling
            ? text.message.toggleEnabledSuccess
            : text.message.toggleDisabledSuccess,
          text.message.saveFailed,
        ),
    );
  };

  const remove = (assignment: IpadOtaAssignment) =>
    confirm(
      text.deleteConfirmTitle,
      fmt(text.deleteConfirmDescription, {
        target: describeAssignmentTarget(assignment, text.unknownStore),
      }),
      text.delete,
      true,
      () =>
        void run(
          () =>
            appDownloadsApi.deleteIpadOtaAssignment(
              assignment.id,
              assignment.policyVersion,
            ),
          text.message.deleteSuccess,
          text.message.deleteFailed,
        ),
    );

  const guard = (action: () => void) => () => {
    if (!locked) action();
  };

  return (
    <View style={styles.section}>
      <SectionHeader
        title={text.title}
        action={
          <TextLink
            icon="plus"
            label={text.add}
            onPress={() => setSheet({ mode: "create" })}
            disabled={locked || !releases.length || !query.data}
          />
        }
      />
      <InfoNote>{text.description}</InfoNote>
      {!releases.length ? (
        <Text style={ui.muted}>{text.noReleases}</Text>
      ) : null}
      {query.isLoading ? (
        <ActivityIndicator color={HB_COLORS.action} style={styles.loading} />
      ) : query.isError && !query.data ? (
        <Panel>
          <View style={ui.cardBody}>
            <Text style={ui.error}>
              {text.loadFailed}: {String(query.error)}
            </Text>
            <TextLink
              icon="refresh"
              label={copy.actions.retry}
              onPress={() => void query.refetch()}
            />
          </View>
        </Panel>
      ) : assignments.length ? (
        assignments.map((assignment) => (
          <Panel key={assignment.id}>
            <View style={ui.cardBody}>
              <View style={ui.headRow}>
                <Text style={[ui.cardTitle, ui.flexText]}>
                  {describeAssignmentTarget(assignment, text.unknownStore)}
                </Text>
                <Pill label={text.targetType[assignment.targetType]} />
                {assignment.isExpired ? (
                  <Pill label={text.expired} tone="warning" />
                ) : (
                  <Pill
                    label={assignment.enabled ? text.enabled : text.disabled}
                    tone={assignment.enabled ? "success" : "neutral"}
                  />
                )}
              </View>
              <KeyValueList
                rows={[
                  {
                    label: text.rows.release,
                    value: assignment.release
                      ? formatPosOtaReleaseLabel(assignment.release)
                      : fmt(text.releaseMissing, {
                          id: assignment.releaseId.slice(0, 8),
                        }),
                    strong: Boolean(assignment.release),
                    muted: !assignment.release,
                  },
                  {
                    label: text.rows.mode,
                    value: assignment.forceUpdate
                      ? text.forceYes
                      : text.forceNo,
                  },
                  {
                    label: text.rows.expiresAt,
                    value: assignment.expiresAtUtc
                      ? formatUtcDateTime(assignment.expiresAtUtc)
                      : text.noExpiry,
                  },
                  ...(assignment.releaseMessage
                    ? [
                        {
                          label: text.rows.message,
                          value: assignment.releaseMessage,
                        },
                      ]
                    : []),
                  ...(assignment.note
                    ? [{ label: text.rows.note, value: assignment.note }]
                    : []),
                  ...(assignment.updatedAt
                    ? [
                        {
                          label: text.rows.updated,
                          value: `${assignment.updatedBy ?? "—"} · ${formatUtcDateTime(assignment.updatedAt)}`,
                        },
                      ]
                    : []),
                ]}
              />
            </View>
            <FooterLinks
              items={[
                {
                  icon: "pencil-outline",
                  label: text.edit,
                  onPress: guard(() => setSheet({ mode: "edit", assignment })),
                },
                {
                  icon: assignment.enabled
                    ? "pause-circle-outline"
                    : "play-circle-outline",
                  label: assignment.enabled ? text.disable : text.enable,
                  onPress: guard(() => toggle(assignment)),
                },
                {
                  icon: "trash-can-outline",
                  label: text.delete,
                  onPress: guard(() => remove(assignment)),
                },
              ]}
            />
          </Panel>
        ))
      ) : (
        <Text style={ui.muted}>{text.empty}</Text>
      )}
      <AssignmentFormSheet
        state={sheet}
        onDismiss={() => setSheet(null)}
        platform={platform}
        releases={releases}
        stores={stores}
        baselineRuntimeVersion={baselineRuntimeVersion}
        copy={copy}
        onSubmit={submit}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: HB_SPACING.sm },
  group: { gap: HB_SPACING.xs },
  groupTitle: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
    color: HB_COLORS.textPrimary,
  },
  fieldLabel: {
    fontSize: 13,
    lineHeight: 20,
    fontWeight: "600",
    color: HB_COLORS.textSecondary,
  },
  switchPanel: { paddingHorizontal: HB_SPACING.md },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  pressed: { opacity: 0.7 },
  expiry: { gap: 6 },
  expiryField: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 48,
    paddingHorizontal: HB_SPACING.sm,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  expiryFieldOpen: { borderColor: HB_COLORS.action },
  expiryValue: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    color: HB_COLORS.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  expiryValueEmpty: { color: HB_COLORS.textSecondary },
  expiryPanel: { gap: HB_SPACING.sm },
  expiryTimeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: HB_SPACING.xs,
  },
  expiryTime: {
    minWidth: 72,
    textAlign: "center",
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "700",
    color: HB_COLORS.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  expiryStep: {
    minHeight: 44,
    minWidth: 56,
    paddingHorizontal: HB_SPACING.xs,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  expiryStepText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    color: HB_COLORS.action,
  },
  chip: { backgroundColor: HB_COLORS.white },
  loading: { marginVertical: HB_SPACING.sm },
});
