// 策略编辑的填写类弹层：升级时间段、系统更新、单个数字、网址、丢失提示的电话与文字、电池阈值（一组一页）。
// 填错当场标红，「完成」点不了；规则都来自 policy-logic.ts，与提交前检查、主后台一致。
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { HelperText, TextInput } from "react-native-paper";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_SPACING } from "@/shared/theme/tokens";
import { CountedTextField } from "./lost-form";
import {
  cleanDeviceAgentLostPhone,
  DEVICE_AGENT_LOST_NOTICE_DEFAULTS,
  DEVICE_AGENT_LOST_NOTICE_LIMITS,
  DEVICE_AGENT_LOST_PHONE_MAX_LENGTH,
  isDeviceAgentLostPhone,
  normalizeDeviceAgentLostNoticeText,
  type DeviceAgentLostNoticeKind,
  type DeviceAgentLostNoticeText,
} from "./lost-notice";
import {
  getPolicyWindowLength,
  getPolicyWindowProblem,
  isValidPolicyStartUrl,
  validatePolicyBatteryThresholds,
} from "./policy-logic";
import {
  DEVICE_AGENT_BATTERY_THRESHOLD_DEFAULTS,
  DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS,
  DEVICE_AGENT_BATTERY_THRESHOLD_SPECS,
  DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES,
  DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES,
  DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES,
  DEVICE_AGENT_SYSTEM_UPDATE_TYPES,
  type DeviceAgentBatteryThresholdGroupKey,
} from "./policy-model";
import { formatPolicyLength } from "./policy-presentation";
import { parsePolicyInteger, PolicyFieldSheet, PolicyNumberField, PolicyOption, PolicyTimeStepper } from "./policy-sheet-parts";
import type {
  DeviceAgentBatteryThresholdKey,
  DeviceAgentBatteryThresholds,
  DeviceAgentSystemUpdatePolicy,
  DeviceAgentUpgradeWindowPolicy,
} from "./policy-types";
import { formatDeviceAgentMinutes } from "./logic";
import { ActionButton, DeviceAgentBanner, HintText } from "./ui";

/** 还没设过时间段时从这里开始调：05:00–08:00，平板多半开着、还没开始收银。 */
const DEFAULT_WINDOW = { startMinutes: 5 * 60, endMinutes: 8 * 60 };

function WindowFields({
  start,
  end,
  minMinutes,
  note,
  onChange,
}: {
  start: number;
  end: number;
  minMinutes: number;
  note: string;
  onChange: (start: number, end: number) => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const problem = getPolicyWindowProblem(start, end, minMinutes);
  return (
    <>
      <PolicyTimeStepper label={t("windowSheet.start")} value={start} onChange={(value) => onChange(value, end)} />
      <PolicyTimeStepper label={t("windowSheet.end")} value={end} onChange={(value) => onChange(start, value)} />
      {problem ? (
        <DeviceAgentBanner tone="danger" title={t(`issues.${problem}`, { minutes: minMinutes })} lines={[note]} />
      ) : (
        <DeviceAgentBanner
          tone="info"
          title={t("windowSheet.summary", {
            start: formatDeviceAgentMinutes(start),
            end: formatDeviceAgentMinutes(end),
            length: formatPolicyLength(getPolicyWindowLength(start, end), t),
          })}
          lines={[note]}
        />
      )}
    </>
  );
}

// ───────────────────────── 升级时间段 ─────────────────────────

export function PolicyUpgradeWindowSheet({
  category,
  value,
  before,
  onDone,
  onDismiss,
}: {
  category: "cashier" | "rustdesk";
  value: DeviceAgentUpgradeWindowPolicy;
  /** 底稿里的时间段：关掉又打开时从它开始，不用重填。 */
  before: DeviceAgentUpgradeWindowPolicy;
  onDone: (value: DeviceAgentUpgradeWindowPolicy) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const [start, setStart] = useState(value.startMinutes ?? before.startMinutes ?? DEFAULT_WINDOW.startMinutes);
  const [end, setEnd] = useState(value.endMinutes ?? before.endMinutes ?? DEFAULT_WINDOW.endMinutes);
  return (
    <PolicyFieldSheet
      title={t("windowSheet.title")}
      subtitle={t(`categories.${category}`)}
      doneDisabled={getPolicyWindowProblem(start, end, DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES) !== null}
      onDone={() => onDone({ enabled: true, startMinutes: start, endMinutes: end })}
      onDismiss={onDismiss}
    >
      <WindowFields
        start={start}
        end={end}
        minMinutes={DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES}
        note={t("windowSheet.note", { minutes: DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES })}
        onChange={(nextStart, nextEnd) => {
          setStart(nextStart);
          setEnd(nextEnd);
        }}
      />
      <DeviceAgentBanner tone="warn" title={t("windowSheet.warnTitle")} lines={[t("windowSheet.warnContent")]} />
    </PolicyFieldSheet>
  );
}

// ───────────────────────── 系统更新 ─────────────────────────

export function PolicySystemUpdateSheet({
  value,
  before,
  onDone,
  onDismiss,
}: {
  value: DeviceAgentSystemUpdatePolicy;
  before: DeviceAgentSystemUpdatePolicy;
  onDone: (value: DeviceAgentSystemUpdatePolicy) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const [type, setType] = useState(value.type);
  const [start, setStart] = useState(value.startMinutes ?? before.startMinutes ?? DEFAULT_WINDOW.startMinutes);
  const [end, setEnd] = useState(value.endMinutes ?? before.endMinutes ?? DEFAULT_WINDOW.endMinutes);
  const windowed = type === "windowed";
  return (
    <PolicyFieldSheet
      title={t("sections.systemUpdate")}
      subtitle={t("categories.system")}
      doneDisabled={windowed && getPolicyWindowProblem(start, end, 0) !== null}
      onDone={() => onDone({ type, startMinutes: windowed ? start : null, endMinutes: windowed ? end : null })}
      onDismiss={onDismiss}
    >
      <View style={styles.options} accessibilityRole="radiogroup">
        {DEVICE_AGENT_SYSTEM_UPDATE_TYPES.map((option) => (
          <PolicyOption
            key={option}
            role="radio"
            selected={type === option}
            title={t(`options.systemUpdate.${option}`)}
            hint={t(`options.systemUpdateHint.${option}`)}
            badge={before.type === option ? t("tags.current") : null}
            onPress={() => setType(option)}
          />
        ))}
      </View>
      {windowed ? (
        <WindowFields
          start={start}
          end={end}
          minMinutes={0}
          note={t("windowSheet.updateNote")}
          onChange={(nextStart, nextEnd) => {
            setStart(nextStart);
            setEnd(nextEnd);
          }}
        />
      ) : null}
    </PolicyFieldSheet>
  );
}

// ───────────────────────── 单个数字 ─────────────────────────

const NUMBER_FIELDS = {
  "kiosk.enrollGraceMinutes": {
    category: "kiosk",
    max: DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES,
    step: 10,
    issue: "kioskGraceInvalid",
    note: "numberSheet.graceNote",
  },
  "battery.sampleIntervalMinutes": {
    category: "battery",
    max: DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES,
    step: 5,
    issue: "batterySampleIntervalInvalid",
    note: "numberSheet.sampleNote",
  },
} as const;

export type DeviceAgentPolicyNumberField = keyof typeof NUMBER_FIELDS;

export function PolicyNumberSheet({
  field,
  value,
  onDone,
  onDismiss,
}: {
  field: DeviceAgentPolicyNumberField;
  value: number;
  onDone: (value: number) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const spec = NUMBER_FIELDS[field];
  const [text, setText] = useState(String(value));
  const number = parsePolicyInteger(text);
  const invalid = Number.isNaN(number) || number > spec.max;
  return (
    <PolicyFieldSheet
      title={t(`items.${field}`)}
      subtitle={t(`categories.${spec.category}`)}
      doneDisabled={invalid}
      onDone={() => onDone(number)}
      onDismiss={onDismiss}
    >
      <PolicyNumberField
        label={t(`items.${field}`)}
        range={t("numberSheet.range", { min: 0, max: spec.max })}
        text={text}
        unit={t("units.minutes")}
        step={spec.step}
        min={0}
        max={spec.max}
        error={invalid ? t(`issues.${spec.issue}`, { value: spec.max }) : null}
        onChange={setText}
      />
      <HintText>{t(spec.note)}</HintText>
      <HintText>{t("numberSheet.tapToType")}</HintText>
    </PolicyFieldSheet>
  );
}

// ───────────────────────── 浏览器起始网址 ─────────────────────────

export function PolicyStartUrlSheet({
  value,
  onDone,
  onDismiss,
}: {
  value: string;
  onDone: (value: string) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const [text, setText] = useState(value);
  const url = text.trim();
  const invalid = Boolean(url) && !isValidPolicyStartUrl(url);
  return (
    <PolicyFieldSheet
      title={t("items.kiosk.browser.startUrl")}
      subtitle={t("categories.kiosk")}
      doneDisabled={invalid}
      onDone={() => onDone(url)}
      onDismiss={onDismiss}
    >
      <TextInput
        mode="outlined"
        label={t("urlSheet.label")}
        placeholder={t("urlSheet.placeholder")}
        value={text}
        onChangeText={setText}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        error={invalid}
      />
      {invalid ? <HelperText type="error" visible padding="none">{t("issues.kioskStartUrlInvalid")}</HelperText> : null}
      <HintText>{t("urlSheet.note")}</HintText>
    </PolicyFieldSheet>
  );
}

// ───────────────────────── 平板丢失时显示什么 ─────────────────────────

export function PolicyLostPhoneSheet({
  value,
  onDone,
  onDismiss,
}: {
  value: string;
  onDone: (value: string) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const [text, setText] = useState(value);
  const phone = cleanDeviceAgentLostPhone(text);
  const invalid = Boolean(phone) && !isDeviceAgentLostPhone(phone);
  return (
    <PolicyFieldSheet
      title={t("items.findDevice.lostNotice.contactPhone")}
      subtitle={t("groups.lostNotice.title")}
      doneDisabled={invalid}
      onDone={() => onDone(phone)}
      onDismiss={onDismiss}
    >
      <TextInput
        mode="outlined"
        label={t("items.findDevice.lostNotice.contactPhone")}
        placeholder="02 9000 0000"
        value={text}
        onChangeText={setText}
        keyboardType="phone-pad"
        autoComplete="off"
        maxLength={DEVICE_AGENT_LOST_PHONE_MAX_LENGTH}
        error={invalid}
      />
      {invalid ? <HelperText type="error" visible padding="none">{t("issues.lostNoticePhoneInvalid")}</HelperText> : null}
      <HintText>{t("lostSheet.phoneNote")}</HintText>
    </PolicyFieldSheet>
  );
}

/** 一套文字：中英标题 + 留言。中英同屏给捡到的人看，所以不管界面是什么语言，两种都要填。 */
export function PolicyLostTextSheet({
  kind,
  value,
  onDone,
  onDismiss,
}: {
  kind: DeviceAgentLostNoticeKind;
  value: DeviceAgentLostNoticeText;
  onDone: (value: DeviceAgentLostNoticeText) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const [texts, setTexts] = useState(value);
  const defaults = DEVICE_AGENT_LOST_NOTICE_DEFAULTS[kind];
  return (
    <PolicyFieldSheet
      title={t(`groups.lostNotice.${kind}`)}
      subtitle={t("groups.lostNotice.title")}
      // 留空的当场补成默认文字，草稿里看到的就是平板上会显示的。
      onDone={() => onDone(normalizeDeviceAgentLostNoticeText(texts, kind))}
      onDismiss={onDismiss}
    >
      <HintText>{t("lostSheet.textNote")}</HintText>
      {(["titleEn", "titleZh"] as const).map((field) => (
        <TextInput
          key={field}
          mode="outlined"
          label={t(`items.findDevice.lostNotice.${kind}.${field}`)}
          placeholder={defaults[field]}
          value={texts[field]}
          onChangeText={(text) => setTexts((current) => ({ ...current, [field]: text }))}
          maxLength={DEVICE_AGENT_LOST_NOTICE_LIMITS[field]}
        />
      ))}
      <CountedTextField
        label={t(`items.findDevice.lostNotice.${kind}.message`)}
        placeholder={defaults.message}
        value={texts.message}
        maxLength={DEVICE_AGENT_LOST_NOTICE_LIMITS.message}
        countText={t("lostSheet.count", { count: texts.message.trim().length, max: DEVICE_AGENT_LOST_NOTICE_LIMITS.message })}
        onChange={(message) => setTexts((current) => ({ ...current, message }))}
      />
      <ActionButton label={t("lostSheet.restore")} icon="restore" onPress={() => setTexts({ ...defaults })} />
    </PolicyFieldSheet>
  );
}

// ───────────────────────── 电池阈值（一组一页） ─────────────────────────

export function PolicyThresholdSheet({
  group,
  value,
  onDone,
  onDismiss,
}: {
  group: DeviceAgentBatteryThresholdGroupKey;
  value: DeviceAgentBatteryThresholds;
  onDone: (values: Partial<DeviceAgentBatteryThresholds>) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const fields = DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS.find((item) => item.key === group)?.fields ?? [];
  const textsOf = (source: Readonly<DeviceAgentBatteryThresholds>) =>
    Object.fromEntries(fields.map((field) => [field, String(source[field])])) as Partial<Record<DeviceAgentBatteryThresholdKey, string>>;
  const [texts, setTexts] = useState(() => textsOf(value));
  const parsed = Object.fromEntries(
    fields.map((field) => [field, parsePolicyInteger(texts[field] ?? "")]),
  ) as Partial<DeviceAgentBatteryThresholds>;
  // 只看这一组的问题；大小关系（告警不低于关注）都在组内，别组的旧问题不该挡住这里。
  const issues = validatePolicyBatteryThresholds({ ...value, ...parsed }).filter((issue) => fields.includes(issue.field));
  return (
    <PolicyFieldSheet
      title={t(`thresholdGroups.${group}.title`)}
      subtitle={t("thresholdSheet.subtitle")}
      doneDisabled={issues.length > 0}
      onDone={() => onDone(parsed)}
      onDismiss={onDismiss}
    >
      <HintText>{t(`thresholdGroups.${group}.note`)}</HintText>
      {fields.map((field) => {
        const spec = DEVICE_AGENT_BATTERY_THRESHOLD_SPECS[field];
        const issue = issues.find((item) => item.field === field);
        return (
          <PolicyNumberField
            key={field}
            label={t(`items.battery.thresholds.${field}`)}
            range={t("numberSheet.rangeDefault", { min: spec.min, max: spec.max, value: DEVICE_AGENT_BATTERY_THRESHOLD_DEFAULTS[field] })}
            text={texts[field] ?? ""}
            unit={t(`units.${spec.unit}`)}
            step={spec.step}
            min={spec.min}
            max={spec.max}
            error={issue ? t(`issues.${issue.code}`, issue.params) : null}
            onChange={(text) => setTexts((current) => ({ ...current, [field]: text }))}
          />
        );
      })}
      <HintText>{t("numberSheet.tapToType")}</HintText>
      <HintText>{t("hints.thresholds")}</HintText>
      <ActionButton
        label={t("thresholdSheet.restore")}
        icon="restore"
        onPress={() => setTexts(textsOf(DEVICE_AGENT_BATTERY_THRESHOLD_DEFAULTS))}
      />
    </PolicyFieldSheet>
  );
}

const styles = StyleSheet.create({
  options: { gap: HB_SPACING.xs },
});
