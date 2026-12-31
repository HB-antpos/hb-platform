// 策略编辑的选择类弹层：选门店、选收银版本、系统设置、保留的系统界面、只读名单、远程拍照说明。
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, TextInput as NativeTextInput, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Icon, Text } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { DEVICE_AGENT_CASHIER_PACKAGE, findDeviceAgentApp } from "./logic";
import { useDeviceAgentPolicyEditor } from "./policy-draft";
import { countPolicyTabletsByStore, getPolicyScopeCoverage } from "./policy-impact";
import { normalizePolicyStoreCode } from "./policy-logic";
import { DEVICE_AGENT_KIOSK_SYSTEM_UI, DEVICE_AGENT_KIOSK_SYSTEM_UI_NEEDS_HOME } from "./policy-model";
import { formatPolicyVersionCode } from "./policy-presentation";
import { PolicyFieldSheet, PolicyOption } from "./policy-sheet-parts";
import type {
  DeviceAgentKioskSettingsAccess,
  DeviceAgentKioskSystemUi,
  DeviceAgentPolicyCategory,
} from "./policy-types";
import { formatDeviceAgentDate } from "./presentation";
import { ActionButton, DeviceAgentBanner, deviceAgentStyles, HintText } from "./ui";

// ───────────────────────── 选门店 ─────────────────────────

interface StoreChoice {
  key: string;
  code: string;
  name: string;
  tablets: number;
}

export function PolicyStoresSheet({
  title,
  category,
  value,
  before,
  onDone,
  onDismiss,
}: {
  title: string;
  category: DeviceAgentPolicyCategory;
  value: string[];
  /** 底稿里的名单：标「新增」、写「原来几家几台」。 */
  before: string[];
  onDone: (storeCodes: string[]) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const { devices, stores, storesFailed } = useDeviceAgentPolicyEditor();
  const [selected, setSelected] = useState(() => new Set(value.map(normalizePolicyStoreCode).filter(Boolean)));
  const [keyword, setKeyword] = useState("");

  // 门店名单读不到，或策略里留着已经停用的门店：有平板的、已选的照样列出来，不会选了看不见。
  const choices = useMemo(() => {
    const tabletCounts = countPolicyTabletsByStore(devices ?? []);
    const byKey = new Map<string, StoreChoice>();
    const add = (code: string, name: string) => {
      const key = normalizePolicyStoreCode(code);
      if (key && !byKey.has(key)) byKey.set(key, { key, code: code.trim(), name, tablets: tabletCounts.get(key) ?? 0 });
    };
    stores.forEach((store) => add(store.code, store.name));
    (devices ?? []).forEach((device) => add(device.storeCode, ""));
    [...value, ...before].forEach((code) => add(code, ""));
    return [...byKey.values()].sort((left, right) => (left.name || left.code).localeCompare(right.name || right.code));
  }, [stores, devices, value, before]);

  const beforeKeys = useMemo(() => new Set(before.map(normalizePolicyStoreCode)), [before]);
  const query = keyword.trim().toLowerCase();
  const matched = query
    ? choices.filter((choice) => choice.code.toLowerCase().includes(query) || choice.name.toLowerCase().includes(query))
    : choices;
  const withTablets = matched.filter((choice) => choice.tablets > 0);
  const others = matched.filter((choice) => choice.tablets === 0);
  // 没有平板的门店默认收起；里面有已选的就先展开，免得选了却看不见。
  const [othersOpen, setOthersOpen] = useState(() => choices.some((choice) => choice.tablets === 0 && selected.has(choice.key)));

  const toggle = (key: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const selectedCodes = choices.filter((choice) => selected.has(choice.key)).map((choice) => choice.code);
  const coverage = getPolicyScopeCoverage({ allStores: false, storeCodes: selectedCodes }, devices ?? []);
  const beforeCoverage = getPolicyScopeCoverage({ allStores: false, storeCodes: before }, devices ?? []);
  const changed = selected.size !== beforeKeys.size || [...selected].some((key) => !beforeKeys.has(key));

  const finish = () => {
    // 原来就有的保持原来的写法和顺序，新选的接在后面。
    const kept = value.filter((code) => selected.has(normalizePolicyStoreCode(code)));
    const keptKeys = new Set(kept.map(normalizePolicyStoreCode));
    onDone([...kept, ...choices.filter((choice) => selected.has(choice.key) && !keptKeys.has(choice.key)).map((choice) => choice.code)]);
  };

  const renderChoice = (choice: StoreChoice) => {
    const isSelected = selected.has(choice.key);
    const isNew = isSelected && !beforeKeys.has(choice.key);
    const meta = choice.tablets > 0 ? t("storeSheet.tablets", { code: choice.code, count: choice.tablets }) : choice.code;
    return (
      <Pressable
        key={choice.key}
        accessibilityRole="checkbox"
        accessibilityLabel={[choice.name, meta, isNew ? t("tags.added") : null].filter(Boolean).join("，")}
        accessibilityState={{ checked: isSelected }}
        onPress={() => toggle(choice.key)}
        style={({ pressed }) => [styles.store, pressed && styles.pressed]}
      >
        <Text style={[styles.storeName, isSelected && styles.storeNameSelected]} numberOfLines={1}>{choice.name || choice.code}</Text>
        {isNew ? <Text style={styles.newBadge}>{t("tags.added")}</Text> : null}
        <View style={styles.flex} />
        {choice.name || choice.tablets > 0 ? <Text style={styles.storeMeta}>{meta}</Text> : null}
        <Icon
          source={isSelected ? "checkbox-marked" : "checkbox-blank-outline"}
          size={22}
          color={isSelected ? HB_COLORS.action : HB_COLORS.textSecondary}
        />
      </Pressable>
    );
  };

  return (
    <PolicyFieldSheet
      title={title}
      subtitle={t("storeSheet.subtitle", { category: t(`categories.${category}`) })}
      onDone={finish}
      onDismiss={onDismiss}
    >
      <View style={styles.search}>
        <Icon source="magnify" size={18} color={HB_COLORS.textSecondary} />
        <NativeTextInput
          value={keyword}
          onChangeText={setKeyword}
          placeholder={t("storeSheet.search")}
          placeholderTextColor={HB_COLORS.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          accessibilityLabel={t("storeSheet.search")}
          style={styles.searchInput}
        />
      </View>
      <DeviceAgentBanner
        tone="info"
        title={t("storeSheet.selected", { stores: coverage.stores, tablets: coverage.tablets })}
        lines={[changed ? t("storeSheet.before", { stores: beforeCoverage.stores, tablets: beforeCoverage.tablets }) : null]}
      />
      {storesFailed ? <HintText tone="warn">{t("storeSheet.loadFailed")}</HintText> : null}
      {withTablets.length > 0 ? (
        <View>
          <Text style={styles.groupTitle}>{t("storeSheet.withTablets", { count: withTablets.length })}</Text>
          {withTablets.map(renderChoice)}
        </View>
      ) : null}
      {others.length > 0 ? (
        <View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: othersOpen || Boolean(query) }}
            onPress={() => setOthersOpen((open) => !open)}
            style={({ pressed }) => [styles.store, pressed && styles.pressed]}
          >
            <Text style={[styles.groupTitle, styles.flex]}>{t("storeSheet.others")}</Text>
            {query ? null : <Icon source={othersOpen ? "chevron-up" : "chevron-down"} size={22} color={HB_COLORS.textSecondary} />}
          </Pressable>
          {othersOpen || query ? others.map(renderChoice) : null}
        </View>
      ) : null}
      {matched.length === 0 ? <Text style={styles.empty}>{t("storeSheet.noResult")}</Text> : null}
    </PolicyFieldSheet>
  );
}

// ───────────────────────── 收银 App 版本 ─────────────────────────

export function PolicyVersionSheet({
  field,
  value,
  before,
  onDone,
  onDismiss,
}: {
  field: "targetVersionCode" | "pilotVersionCode";
  value: number | null;
  before: number | null;
  onDone: (versionCode: number | null) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const { draft, devices } = useDeviceAgentPolicyEditor();
  const [selected, setSelected] = useState(value);
  const builds = draft?.latest.availableCashierBuilds ?? [];
  const inUse = useMemo(() => {
    const counts = new Map<number, number>();
    for (const device of devices ?? []) {
      const code = findDeviceAgentApp(device, DEVICE_AGENT_CASHIER_PACKAGE)?.installedVersionCode;
      if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    return counts;
  }, [devices]);
  // 策略里填着、发布中心却没有的版本也要列出来，不然看不出现在选的是哪个。
  const codes = [...new Set([...builds.map((build) => build.versionCode), value, before].filter((code): code is number => code !== null))]
    .sort((left, right) => right - left);

  const hintFor = (code: number) => {
    const build = builds.find((item) => item.versionCode === code);
    return [
      build ? (build.completedAtUtc ? t("versionSheet.builtOn", { date: formatDeviceAgentDate(build.completedAtUtc) }) : null) : t("versionSheet.missing"),
      inUse.get(code) ? t("versionSheet.inUse", { count: inUse.get(code) }) : null,
      before !== null && code < before ? t("versionSheet.lower") : null,
    ].filter(Boolean).join(" · ");
  };

  return (
    <PolicyFieldSheet
      title={t(`items.cashier.${field}`)}
      subtitle={t("versionSheet.subtitle")}
      onDone={() => onDone(selected)}
      onDismiss={onDismiss}
    >
      <View style={styles.options} accessibilityRole="radiogroup">
        {codes.map((code) => (
          <PolicyOption
            key={code}
            role="radio"
            selected={selected === code}
            title={formatPolicyVersionCode(code, builds, t)}
            badge={before === code ? t("tags.current") : null}
            hint={hintFor(code)}
            onPress={() => setSelected(code)}
          />
        ))}
        <PolicyOption
          role="radio"
          selected={selected === null}
          title={t("versionSheet.none")}
          badge={before === null ? t("tags.current") : null}
          hint={t(field === "targetVersionCode" ? "versionSheet.noneTarget" : "versionSheet.nonePilot")}
          onPress={() => setSelected(null)}
        />
      </View>
      {builds.length === 0 ? <HintText tone="warn">{t("versionSheet.empty")}</HintText> : null}
      <HintText>{t("versionSheet.note")}</HintText>
    </PolicyFieldSheet>
  );
}

// ───────────────────────── 锁机：系统设置、系统界面 ─────────────────────────

const SETTINGS_ACCESS: DeviceAgentKioskSettingsAccess[] = ["full", "none"];

export function PolicySettingsAccessSheet({
  value,
  before,
  onDone,
  onDismiss,
}: {
  value: DeviceAgentKioskSettingsAccess;
  before: DeviceAgentKioskSettingsAccess;
  onDone: (value: DeviceAgentKioskSettingsAccess) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const [selected, setSelected] = useState(value);
  return (
    <PolicyFieldSheet
      title={t("items.kiosk.settingsAccess")}
      subtitle={t("categories.kiosk")}
      onDone={() => onDone(selected)}
      onDismiss={onDismiss}
    >
      <View style={styles.options} accessibilityRole="radiogroup">
        {SETTINGS_ACCESS.map((option) => (
          <PolicyOption
            key={option}
            role="radio"
            selected={selected === option}
            title={t(`options.settingsAccess.${option}`)}
            hint={t(`options.settingsAccessHint.${option}`)}
            badge={before === option ? t("tags.current") : null}
            onPress={() => setSelected(option)}
          />
        ))}
      </View>
    </PolicyFieldSheet>
  );
}

export function PolicySystemUiSheet({
  value,
  settingsAccess,
  onDone,
  onDismiss,
}: {
  value: DeviceAgentKioskSystemUi[];
  settingsAccess: DeviceAgentKioskSettingsAccess;
  onDone: (value: DeviceAgentKioskSystemUi[]) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const [selected, setSelected] = useState(() => new Set(value));
  // 「最近任务」「通知」离不开主屏键（安卓接口的要求）：勾上时一起勾主屏键，去掉主屏键时一起去掉它们。
  const toggle = (item: DeviceAgentKioskSystemUi) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.delete(item)) {
        if (item === "home") DEVICE_AGENT_KIOSK_SYSTEM_UI_NEEDS_HOME.forEach((dependent) => next.delete(dependent));
      } else {
        next.add(item);
        if (DEVICE_AGENT_KIOSK_SYSTEM_UI_NEEDS_HOME.includes(item)) next.add("home");
      }
      return next;
    });
  return (
    <PolicyFieldSheet
      title={t("items.kiosk.systemUi")}
      subtitle={t("categories.kiosk")}
      onDone={() => onDone(DEVICE_AGENT_KIOSK_SYSTEM_UI.filter((item) => selected.has(item)))}
      onDismiss={onDismiss}
    >
      <View style={styles.options}>
        {DEVICE_AGENT_KIOSK_SYSTEM_UI.map((item) => (
          <PolicyOption
            key={item}
            role="checkbox"
            selected={selected.has(item)}
            title={t(`options.systemUi.${item}`)}
            hint={t(`options.systemUiHint.${item}`)}
            onPress={() => toggle(item)}
          />
        ))}
      </View>
      {settingsAccess === "full" && !selected.has("home") ? <HintText tone="danger">{t("issues.kioskSettingsNeedsHome")}</HintText> : null}
    </PolicyFieldSheet>
  );
}

// ───────────────────────── 只读名单 ─────────────────────────

export function PolicyReadOnlySheet({
  title,
  sections,
  onDismiss,
}: {
  title: string;
  sections: { label: string | null; items: string[] }[];
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  return (
    <BusinessSheet
      visible
      title={title}
      subtitle={t("readOnlySheet.subtitle")}
      onDismiss={onDismiss}
      footer={<ActionButton label={t("sheet.gotIt")} onPress={onDismiss} />}
    >
      {sections.map((section) => (
        <View key={section.label ?? title} style={styles.readOnlySection}>
          {section.label ? <Text style={styles.groupTitle}>{section.label}</Text> : null}
          {section.items.length === 0 ? (
            <Text style={styles.storeMeta}>{t("readOnlySheet.none")}</Text>
          ) : (
            section.items.map((item) => <Text key={item} selectable style={[styles.code, deviceAgentStyles.mono]}>{item}</Text>)
          )}
        </View>
      ))}
    </BusinessSheet>
  );
}

// ───────────────────────── 远程拍照：打开前要做什么 ─────────────────────────

const PHOTO_STEPS = ["legal", "notice", "sign", "privacy"] as const;
const PHOTO_NOTICE_DAYS = 14;

/** 手机上不能打开远程拍照：要先法务确认、提前至少 14 天书面告知员工。这里只说明要做什么，没有任何「打开」的按钮。 */
export function PolicyPhotoGuideSheet({ onDismiss }: { onDismiss: () => void }) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const earliest = new Date();
  earliest.setDate(earliest.getDate() + PHOTO_NOTICE_DAYS);
  const earliestTitle = t("photoGuide.earliest", { date: formatDeviceAgentDate(earliest.getTime()) });

  const copy = async () => {
    const text = [
      t("photoGuide.warnTitle"),
      ...PHOTO_STEPS.map((step, index) => `${index + 1}. ${t(`photoGuide.steps.${step}`)}\n   ${t(`photoGuide.steps.${step}Hint`)}`),
      earliestTitle,
    ].join("\n");
    try {
      await Clipboard.setStringAsync(text);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  return (
    <BusinessSheet
      visible
      title={t("photoGuide.title")}
      subtitle={t("photoGuide.subtitle")}
      onDismiss={onDismiss}
      footer={(
        <View style={deviceAgentStyles.buttonRow}>
          <View style={deviceAgentStyles.buttonCell}>
            <ActionButton
              label={t(copyState === "copied" ? "photoGuide.copied" : "photoGuide.copy")}
              icon={copyState === "copied" ? "check" : "content-copy"}
              onPress={() => void copy()}
            />
          </View>
          <View style={deviceAgentStyles.buttonCell}>
            <ActionButton label={t("sheet.gotIt")} variant="primary" onPress={onDismiss} />
          </View>
        </View>
      )}
    >
      <DeviceAgentBanner tone="warn" title={t("photoGuide.warnTitle")} lines={[t("photoGuide.warnContent")]} />
      {PHOTO_STEPS.map((step, index) => (
        <View key={step} style={styles.step}>
          <Text style={styles.stepNumber}>{index + 1}</Text>
          <View style={styles.flex}>
            <Text style={styles.stepTitle}>{t(`photoGuide.steps.${step}`)}</Text>
            <Text style={styles.storeMeta}>{t(`photoGuide.steps.${step}Hint`)}</Text>
          </View>
        </View>
      ))}
      <DeviceAgentBanner tone="info" title={earliestTitle} lines={[t("photoGuide.earliestHint")]} />
      {copyState === "failed" ? <HintText tone="danger">{t("photoGuide.copyFailed")}</HintText> : null}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  flex: { flex: 1, minWidth: 0 },
  options: { gap: HB_SPACING.xs },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    height: 44,
    paddingHorizontal: HB_SPACING.sm,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
  },
  searchInput: { flex: 1, height: 44, paddingVertical: 0, fontSize: 15, color: HB_COLORS.textPrimary },
  groupTitle: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.textSecondary },
  store: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 48,
    borderBottomWidth: 1,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
  storeName: { flexShrink: 1, fontSize: 15, lineHeight: 21, color: HB_COLORS.textPrimary },
  storeNameSelected: { color: HB_COLORS.action, fontWeight: "600" },
  newBadge: {
    paddingHorizontal: 7,
    borderRadius: 999,
    overflow: "hidden",
    fontSize: 11.5,
    lineHeight: 18,
    fontWeight: "600",
    color: HB_COLORS.action,
    backgroundColor: "#EAF2FF",
  },
  storeMeta: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  empty: { paddingVertical: HB_SPACING.lg, textAlign: "center", fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  readOnlySection: { gap: HB_SPACING.xxs },
  code: { fontSize: 13, lineHeight: 20, color: HB_COLORS.textPrimary },
  step: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.sm },
  stepNumber: {
    width: 24,
    height: 24,
    borderRadius: 12,
    overflow: "hidden",
    textAlign: "center",
    fontSize: 13,
    lineHeight: 24,
    fontWeight: "700",
    color: HB_COLORS.action,
    backgroundColor: "#EAF2FF",
  },
  stepTitle: { fontSize: 15, lineHeight: 22, fontWeight: "600", color: HB_COLORS.textPrimary },
});
