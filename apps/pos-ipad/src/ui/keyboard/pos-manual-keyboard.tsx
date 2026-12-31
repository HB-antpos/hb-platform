import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useCallback, useState } from "react";
import { Platform, View } from "react-native";

import {
  SalesNumberKeypad,
  type SalesNumberKey,
} from "@/features/sales/ui/sales-number-keypad";
import {
  applySalesSearchKey,
  SalesSearchKeyboard,
  type SalesSearchKey,
  type SalesSearchKeyboardLabels,
} from "@/features/sales/ui/sales-search-keyboard";
import { PosButton } from "@/ui/controls/pos-button";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { createPosStyles, posColors, usePosThemeVersion } from "@/ui/theme";

/**
 * 安卓平板的「App 内键盘」。
 *
 * 为什么需要：USB / 蓝牙扫码枪在安卓上是「实体键盘」。系统一旦检测到实体键盘，输入法就整体不弹软键盘
 * （即使 App 显式请求也一样，除非用户在系统设置里打开「实体键盘时显示屏幕键盘」），收银员插着枪就没法手输。
 * 键盘面板直接改页面自己的状态、完全不经过系统输入法，所以插着枪也能用。
 *
 * 只在安卓启用：iPad 行为保持原状（见 isManualKeyboardSupported）。
 */
export function isManualKeyboardSupported(): boolean {
  return Platform.OS === "android";
}

/** 页面里输入框的最大长度；条码、券码、单号都远小于此，只是防止长按误触撑爆。 */
export const MANUAL_KEYBOARD_MAX_LENGTH = 80;

/** 键盘上会改变文本的按键（搜索 / 收起 / 系统键盘由界面层分发，不走这里）。 */
export type ManualKeyboardEditKey = SalesSearchKey;

/** 套用一次按键，返回新文本。条码类输入不允许空格开头或连续空格，规则同收银搜索键盘。 */
export function applyManualKeyboardKey(
  value: string,
  key: ManualKeyboardEditKey,
): string {
  return applySalesSearchKey(value, key);
}

type ManualKeyboardLabels = SalesSearchKeyboardLabels &
  Readonly<{ letters: string; numbers: string }>;

const LABELS: Record<"zh" | "en", ManualKeyboardLabels> = {
  en: {
    title: "On-screen keyboard",
    backspace: "Delete",
    space: "Space",
    clear: "Clear",
    search: "OK",
    close: "Hide",
    system: "System keyboard",
    letters: "Switch to letters",
    numbers: "Switch to numbers",
  },
  zh: {
    title: "应用内键盘",
    backspace: "删除",
    space: "空格",
    clear: "清空",
    search: "确定",
    close: "收起",
    system: "系统键盘",
    letters: "切换到字母键盘",
    numbers: "切换到数字键盘",
  },
};

/** 开关状态：只在安卓可用，其它平台 visible 恒为 false。 */
export function usePosManualKeyboard(): Readonly<{
  supported: boolean;
  visible: boolean;
  open(): void;
  close(): void;
  toggle(): void;
}> {
  const supported = isManualKeyboardSupported();
  const [visible, setVisible] = useState(false);
  const open = useCallback(() => setVisible(true), []);
  const close = useCallback(() => setVisible(false), []);
  const toggle = useCallback(() => setVisible((current) => !current), []);
  return {
    supported,
    visible: supported && visible,
    open,
    close,
    toggle,
  };
}

export type PosManualKeyboardToggleProps = Readonly<{
  /** 键盘当前正对着这个输入框。 */
  active?: boolean;
  disabled?: boolean;
  locale: "zh" | "en";
  onPress(): void;
  testID: string;
}>;

/** 放在输入框右侧的键盘图标键（44pt 触控区）；点击开关 App 内键盘。 */
export function PosManualKeyboardToggle({
  active = false,
  disabled = false,
  locale,
  onPress,
  testID,
}: PosManualKeyboardToggleProps) {
  usePosThemeVersion();
  return (
    <PosPressable
      accessibilityLabel={LABELS[locale].title}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      hitSlop={6}
      onPress={onPress}
      sound="navigate"
      style={styles.toggle}
      testID={testID}
    >
      <MaterialCommunityIcons
        accessible={false}
        color={
          disabled
            ? posColors.disabledInk
            : active
              ? posColors.accent
              : posColors.mutedInk
        }
        name="keyboard-outline"
        size={26}
      />
    </PosPressable>
  );
}

/** full：字母数字全键盘；number：大号数字键盘，可用「ABC」「123」互相切换。 */
export type PosManualKeyboardLayout = "full" | "number";

/** 整数数字键盘上的键换成全键盘的同一套按键，页面只需处理一种输入。 */
function toManualKeyboardKey(key: SalesNumberKey): ManualKeyboardEditKey {
  return key === "clear" || key === "backspace"
    ? { kind: key }
    : { kind: "char", char: key };
}

export type PosManualKeyboardDockProps = Readonly<{
  /** 每次打开时先显示哪种布局；默认 full，且不显示切换键（原有页面不变）。 */
  defaultLayout?: PosManualKeyboardLayout;
  disabled?: boolean;
  /**
   * 放在带内边距的全屏遮罩（弹窗背景）里时用：面板左右和底部向外抵消这么多内边距，贴满屏幕底部。
   * 页面本身没有内边距时不用传。
   */
  bleed?: number;
  /** 「确定」键文案，默认「确定 / OK」；条码框可传「登录」等。 */
  submitLabel?: string;
  locale: "zh" | "en";
  onClose(): void;
  onEditKey(key: ManualKeyboardEditKey): void;
  /** 点「确定」；不传则「确定」只收起键盘。 */
  onSubmit?(): void;
  testID?: string;
}>;

/**
 * 页面底部的键盘面板。放在页面的普通流里（不用绝对定位，也不用 Modal）：
 * 上面的内容区域用 flex: 1 的 ScrollView，面板出现时内容自动收窄、仍可滚动，
 * 不会盖住输入框；也不抢第一响应者，扫码枪照常可用。
 */
export function PosManualKeyboardDock({
  defaultLayout = "full",
  disabled = false,
  bleed = 0,
  locale,
  onClose,
  onEditKey,
  onSubmit,
  submitLabel,
  testID = "pos-manual-keyboard",
}: PosManualKeyboardDockProps) {
  usePosThemeVersion();
  const base = LABELS[locale];
  const labels = submitLabel ? { ...base, search: submitLabel } : base;
  const [layout, setLayout] = useState(defaultLayout);
  const submit = onSubmit ?? onClose;
  return (
    <View
      style={[
        styles.dock,
        bleed > 0 && {
          alignSelf: "stretch",
          marginBottom: -bleed,
          marginHorizontal: -bleed,
          marginTop: 12,
          width: undefined,
        },
      ]}
      testID={`${testID}-dock`}
    >
      {layout === "number" ? (
        <View accessibilityLabel={labels.title} style={styles.numberLayout}>
          <View style={styles.numberKeys}>
            <SalesNumberKeypad
              disabled={disabled}
              labels={{
                backspace: labels.backspace,
                clear: labels.clear,
                // 整数键盘不显示小数与快捷尾数键，这三项用不到。
                decimal: "",
                quick50: "",
                quick99: "",
              }}
              mode="integer"
              onKeyPress={(key) => onEditKey(toManualKeyboardKey(key))}
              testIDPrefix={testID}
            />
          </View>
          <View style={styles.numberSide}>
            <PosButton
              accessibilityLabel={labels.letters}
              disabled={disabled}
              label="ABC"
              onPress={() => setLayout("full")}
              size="medium"
              sound="navigate"
              style={styles.sideKey}
              testID={`${testID}-key-letters`}
              tone="quiet"
            />
            <PosButton
              disabled={disabled}
              label={labels.close}
              onPress={onClose}
              size="medium"
              sound="navigate"
              style={styles.sideKey}
              testID={`${testID}-key-close`}
              tone="quiet"
            />
            <PosButton
              disabled={disabled}
              label={labels.search}
              onPress={submit}
              size="medium"
              style={styles.sideSubmitKey}
              testID={`${testID}-key-search`}
              tone="primary"
            />
          </View>
        </View>
      ) : (
        <SalesSearchKeyboard
          disabled={disabled}
          labels={labels}
          {...(defaultLayout === "number"
            ? { numbersKeyLabel: labels.numbers }
            : {})}
          onKeyPress={(key) => {
            switch (key.kind) {
              case "search":
                submit();
                return;
              case "close":
                onClose();
                return;
              case "numbers":
                setLayout("number");
                return;
              case "system":
                // showSystemKey=false，正常到不了这里；防御性忽略。
                return;
              default:
                onEditKey(key);
            }
          }}
          showSystemKey={false}
          testIDPrefix={testID}
        />
      )}
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  // 限宽居中：整行铺满时数字键太宽，连按时手指要横跨半个屏幕。
  numberLayout: {
    alignSelf: "center",
    flexDirection: "row",
    gap: 8,
    maxWidth: 680,
    width: "100%",
  },
  numberKeys: { flex: 3, minWidth: 0 },
  numberSide: { flex: 1, gap: 8, minWidth: 0 },
  sideKey: { flex: 1 },
  sideSubmitKey: { flex: 2 },
  toggle: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    minWidth: 44,
  },
  dock: {
    backgroundColor: colors.canvas,
    borderTopColor: colors.border,
    borderTopWidth: 1,
    paddingBottom: 16,
    paddingHorizontal: 16,
    paddingTop: 12,
    width: "100%",
  },
}));
