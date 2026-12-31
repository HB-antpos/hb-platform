// 「原始打卡 / 计入工时」共用部件：左边员工扫的卡只读，右边算工资用的时间可以改。
// 漏下班、缺勤、打卡异常三个审核详情，以及员工当天明细、工时明细都用这里的样式。
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Icon, Text, TextInput } from "react-native-paper";
import { toAttendanceDeviceLocalTime } from "@/modules/attendance/attendance-device-time";
import { formatHours } from "@/modules/attendance/payroll-hours";
import type { AttendanceApproval } from "@/modules/attendance/types";
import {
  clampWorkClock,
  type ApprovalResolvePreview,
  type AttendanceWorkTimeTrace,
  type WorkTimeDraft,
  type WorkTimeRow,
} from "@/modules/attendance/work-time-review";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { PunchTimeStepper } from "../AdjustmentFormControls";
import { DetailCard, PersonAvatar, TypeTag } from "../approvals/approval-ui";
import { useApprovalDateLabels } from "../approvals/use-approval-labels";
import { LeaveNotice } from "../leave/leave-ui";

const ACCENT = { background: "#EFF8FF", border: HB_COLORS.action } as const;
/** 与后端 REASON_TOO_LONG 一致。 */
const REASON_MAX_LENGTH = 400;

/** 详情页顶部的人员卡：头像、姓名、用工类型、日期和排班。 */
export function ApprovalPersonHeader({ approval, dateText }: { approval: AttendanceApproval; dateText?: string }) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const { weekdayDate } = useApprovalDateLabels();
  const schedule = approval.scheduleStartTime && approval.scheduleEndTime
    ? t("approvals.board.scheduleWindow", {
        start: approval.scheduleStartTime.slice(0, 5),
        end: approval.scheduleEndTime.slice(0, 5),
      })
    : undefined;
  return (
    <DetailCard>
      <View style={styles.person}>
        <PersonAvatar userGuid={approval.applicantUserGuid} name={approval.employeeName} size={44} />
        <View style={styles.personBody}>
          <View style={styles.inline}>
            <Text variant="titleMedium" style={styles.strong} numberOfLines={1}>{approval.employeeName}</Text>
            {approval.employmentType ? (
              <TypeTag label={t(`approvals.board.employmentTypes.${approval.employmentType}`, approval.employmentType)} />
            ) : null}
          </View>
          <Text variant="bodySmall" style={styles.muted}>
            {dateText ?? [weekdayDate(approval.workDate?.slice(0, 10)), schedule].filter(Boolean).join(" · ")}
          </Text>
        </View>
      </View>
    </DetailCard>
  );
}

/** 只读的一行原始打卡：「🔒 原始打卡 … 13:42 – 17:01」或红字「未打卡」。 */
export function RawPunchRow({ text }: { text?: string }) {
  const { t } = useAppTranslation(["attendance", "common"]);
  return (
    <View style={styles.rawRow}>
      <Icon source="lock-outline" size={16} color={HB_COLORS.textSecondary} />
      <Text variant="titleSmall" style={styles.rawTitle}>{t("workTime.raw")}</Text>
      <Text variant="bodyMedium" style={text ? styles.rawValue : styles.missing}>{text ?? t("workTime.notPunched")}</Text>
    </View>
  );
}

/** 计入工时的时间框；不能改的只显示文字。 */
export function TimeBox({ value, label, active, edited, onPress }: {
  value?: string;
  label: string;
  active?: boolean;
  /** 和原始打卡不同：蓝字。 */
  edited?: boolean;
  onPress?: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={`${label} ${value ?? "--:--"}`}
      accessibilityState={onPress ? { selected: Boolean(active) } : undefined}
      disabled={!onPress}
      onPress={onPress}
      style={[onPress ? styles.timeBox : null, active ? styles.timeBoxActive : null]}
    >
      <Text style={[styles.timeText, edited || active ? styles.timeEdited : null]}>{value ?? "--:--"}</Text>
    </Pressable>
  );
}

/** 对照表：左原始打卡、右计入工时。renderWork 可把右侧换成能点的时间框。 */
export function WorkTimeTable({ rows, renderWork }: {
  rows: WorkTimeRow[];
  renderWork?: (row: WorkTimeRow, index: number) => ReactNode;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const raw = (value?: string) => (
    <Text style={value ? styles.rawValue : styles.missing}>{value ?? t("workTime.notPunched")}</Text>
  );
  return (
    <View style={styles.table}>
      <View style={styles.tableRow}>
        <View style={[styles.cell, styles.rawCell]}>
          <Icon source="lock-outline" size={14} color={HB_COLORS.textSecondary} />
          <Text variant="labelLarge" style={styles.muted}>{t("workTime.raw")}</Text>
        </View>
        <View style={[styles.cell, styles.workCell]}>
          {renderWork ? <Icon source="pencil-outline" size={14} color={HB_COLORS.textPrimary} /> : null}
          <Text variant="labelLarge" style={styles.strong}>{t("workTime.counted")}</Text>
        </View>
      </View>
      {rows.map((row, index) => (
        <View key={index} style={[styles.tableRow, styles.tableDivider]}>
          <View style={[styles.cell, styles.rawCell]}>
            {raw(row.rawIn)}
            <Text style={styles.rawValue}>–</Text>
            {raw(row.rawOut)}
          </View>
          <View style={[styles.cell, styles.workCell]}>
            {renderWork ? renderWork(row, index) : row.workIn && row.workOut ? (
              <>
                <Text style={[styles.timeText, row.isInEdited ? styles.timeEdited : null]}>{row.workIn}</Text>
                <Text style={styles.timeText}>–</Text>
                <Text style={[styles.timeText, row.isOutEdited ? styles.timeEdited : null]}>{row.workOut}</Text>
              </>
            ) : (
              <Text style={styles.muted}>{t("workTime.notCounted")}</Text>
            )}
          </View>
        </View>
      ))}
    </View>
  );
}

export type WorkTimeSide = "clockIn" | "clockOut";

/** 选中的那一侧用步进器微调；计入工时只能落在排班当天，拨过头就停在边界。 */
export function WorkTimeStepper({ workDate, draft, side, fallback, onChange }: {
  workDate: string;
  draft: WorkTimeDraft;
  side: WorkTimeSide;
  /** 这一侧还没有时间时从哪里开始拨。 */
  fallback?: string;
  onChange: (draft: WorkTimeDraft) => void;
}) {
  return (
    <PunchTimeStepper
      value={`${workDate}T${draft[side] ?? fallback ?? "09:00"}`}
      workDate={workDate}
      onChange={(value) => onChange({ ...draft, [side]: clampWorkClock(value, workDate) })}
    />
  );
}

/** 上班 / 下班两个大时间框，点哪个调哪个。 */
export function WorkTimeInputs({ workDate, draft, scheduleEnd, initialSide = "clockIn", disabled, onChange }: {
  workDate: string;
  draft: WorkTimeDraft;
  scheduleEnd?: string;
  initialSide?: WorkTimeSide;
  disabled?: boolean;
  onChange: (draft: WorkTimeDraft) => void;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const [side, setSide] = useState<WorkTimeSide>(initialSide);
  return (
    <View style={styles.inputs}>
      <View style={styles.inputRow}>
        {(["clockIn", "clockOut"] as const).map((key) => {
          const label = t(key === "clockIn" ? "workTime.clockIn" : "workTime.clockOut");
          return (
            <View key={key} style={styles.inputColumn}>
              <Text variant="bodySmall" style={styles.muted}>{label}</Text>
              <TimeBox
                value={draft[key]}
                label={label}
                active={side === key}
                onPress={disabled ? undefined : () => {
                  setSide(key);
                  // 还没有下班时间（班还开着）时，点一下先带出排班结束时间。
                  if (key === "clockOut" && !draft.clockOut && scheduleEnd) onChange({ ...draft, clockOut: scheduleEnd });
                }}
              />
            </View>
          );
        })}
      </View>
      {disabled ? null : (
        <WorkTimeStepper workDate={workDate} draft={draft} side={side} fallback={scheduleEnd} onChange={onChange} />
      )}
    </View>
  );
}

/** 单选卡：选中时蓝框浅蓝底，并展开里面的内容。 */
export function OptionCard({ title, description, selected, disabled, onSelect, children }: {
  title: string;
  description?: string;
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
  children?: ReactNode;
}) {
  return (
    <View style={[styles.option, selected ? styles.optionSelected : null, disabled ? styles.optionDisabled : null]}>
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ checked: selected, disabled }}
        disabled={disabled}
        onPress={onSelect}
        style={styles.optionHead}
      >
        <Icon
          source={selected ? "radiobox-marked" : "radiobox-blank"}
          size={22}
          color={selected ? HB_COLORS.action : HB_COLORS.textSecondary}
        />
        <View style={styles.personBody}>
          <Text variant="titleSmall" style={styles.strong}>{title}</Text>
          {description ? <Text variant="bodySmall" style={styles.muted}>{description}</Text> : null}
        </View>
      </Pressable>
      {selected ? children : null}
    </View>
  );
}

export function ReasonCard({ value, required = true, placeholder, error, disabled, onChange }: {
  value: string;
  required?: boolean;
  placeholder?: string;
  error?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  return (
    <DetailCard title={t(required ? "workTime.reasonRequired" : "workTime.reasonOptional")}>
      <TextInput
        mode="outlined"
        dense
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        error={Boolean(error)}
        disabled={disabled}
        maxLength={REASON_MAX_LENGTH}
        style={styles.reason}
      />
      {error ? <Text variant="bodySmall" style={styles.missing}>{error}</Text> : null}
    </DetailCard>
  );
}

export function hoursText(minutes: number) {
  return `${formatHours(minutes / 60)} h`;
}

/** 计薪工时：现在 → 保存后。 */
export function PaidHoursCard({ label, before, after }: { label: string; before?: number; after?: number }) {
  return (
    <DetailCard>
      <View style={styles.paidRow}>
        <Text variant="bodyMedium" style={styles.strong}>{label}</Text>
        <Text variant="bodyMedium" style={styles.paidBefore}>
          {before !== undefined ? `${hoursText(before)} → ` : ""}
          <Text variant="bodyMedium" style={styles.paidAfter}>{after !== undefined ? hoursText(after) : "--"}</Text>
        </Text>
      </View>
    </DetailCard>
  );
}

/** 保存会让已批准的补工时失效时的提醒；没影响就不显示。 */
export function MakeupLostNotice({ preview }: { preview?: Pick<ApprovalResolvePreview, "makeupMinutesLost"> }) {
  const { t } = useAppTranslation(["attendance", "common"]);
  return preview && preview.makeupMinutesLost > 0
    ? <LeaveNotice tone="warning" text={t("workTime.makeupLost", { minutes: preview.makeupMinutesLost })} />
    : null;
}

/** 店长改了什么、为什么、谁改的：每处修改一段；「这段不计」单独写。 */
export function WorkTimeEditNotes({ trace }: { trace: AttendanceWorkTimeTrace }) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const line = (label: string, value: string) => (
    <View style={styles.noteRow}>
      <Text variant="bodySmall" style={styles.muted}>{label}</Text>
      <Text variant="bodySmall" style={styles.noteValue}>{value}</Text>
    </View>
  );
  return (
    <View style={styles.notes}>
      {trace.edits.length ? <Text variant="titleSmall" style={styles.strong}>{t("workTime.editedTitle")}</Text> : null}
      {trace.edits.map((edit, index) => (
        <View key={`${edit.punchType}-${edit.time}-${index}`} style={styles.note}>
          {line(
            t(edit.punchType === "ClockOut" ? "workTime.clockOutTime" : "workTime.clockInTime"),
            `${edit.originalTime ?? t("workTime.notPunched")} → ${edit.time}`,
          )}
          {edit.reason ? line(t("workTime.reason"), edit.reason) : null}
          {edit.byName || edit.at
            ? line(
                t("workTime.handledBy"),
                [edit.byName, toAttendanceDeviceLocalTime(edit.at).slice(5, 16).replace("T", " ")].filter(Boolean).join(" · "),
              )
            : null}
        </View>
      ))}
      {trace.isSegmentExcluded ? (
        <View style={styles.note}>
          <Text variant="bodySmall" style={styles.missing}>{t("workTime.segmentExcluded")}</Text>
          {trace.excludedReason ? line(t("workTime.reason"), trace.excludedReason) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  cell: { alignItems: "center", flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 6, minHeight: 44, paddingHorizontal: HB_SPACING.sm, paddingVertical: 8 },
  inline: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 6 },
  inputColumn: { flex: 1, gap: 4 },
  inputRow: { flexDirection: "row", gap: HB_SPACING.sm },
  inputs: { gap: HB_SPACING.sm },
  missing: { color: HB_COLORS.danger, fontWeight: "600" },
  muted: { color: HB_COLORS.textSecondary },
  note: { gap: 4 },
  noteRow: { flexDirection: "row", gap: HB_SPACING.sm, justifyContent: "space-between" },
  noteValue: { color: HB_COLORS.textPrimary, flex: 1, fontVariant: ["tabular-nums"], textAlign: "right" },
  notes: { gap: HB_SPACING.xs },
  option: {
    backgroundColor: HB_COLORS.white,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
    borderWidth: 1.5,
    gap: HB_SPACING.sm,
    padding: HB_SPACING.sm,
  },
  optionDisabled: { opacity: 0.55 },
  optionHead: { alignItems: "flex-start", flexDirection: "row", gap: HB_SPACING.xs, minHeight: 44 },
  optionSelected: { backgroundColor: ACCENT.background, borderColor: ACCENT.border },
  paidAfter: { color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"], fontWeight: "700" },
  paidBefore: { color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  paidRow: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.xs, justifyContent: "space-between" },
  person: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.sm },
  personBody: { flex: 1, gap: 2, minWidth: 0 },
  rawCell: { backgroundColor: HB_COLORS.surfaceMuted },
  rawRow: {
    alignItems: "center",
    backgroundColor: HB_COLORS.surfaceMuted,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 6,
    padding: HB_SPACING.sm,
  },
  rawTitle: { color: HB_COLORS.textSecondary, flex: 1 },
  rawValue: { color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  reason: { backgroundColor: HB_COLORS.white },
  strong: { color: HB_COLORS.textPrimary, fontWeight: "600" },
  table: {
    backgroundColor: HB_COLORS.white,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
    borderWidth: 1,
    overflow: "hidden",
  },
  tableDivider: { borderTopColor: HB_COLORS.outlineMuted, borderTopWidth: 1 },
  tableRow: { flexDirection: "row" },
  timeBox: {
    alignItems: "center",
    backgroundColor: HB_COLORS.white,
    borderColor: HB_COLORS.outline,
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 10,
  },
  timeBoxActive: { backgroundColor: ACCENT.background, borderColor: ACCENT.border, borderWidth: 1.5 },
  timeEdited: { color: HB_COLORS.action },
  timeText: { color: HB_COLORS.textPrimary, fontSize: 15, fontVariant: ["tabular-nums"], fontWeight: "600" },
  workCell: { borderLeftColor: HB_COLORS.outlineMuted, borderLeftWidth: 1 },
});
