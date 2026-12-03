import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useCallback, useState } from "react";
import { Platform, View } from "react-native";

import {
  applySalesSearchKey,
  SalesSearchKeyboard,
  type SalesSearchKey,
  type SalesSearchKeyboardLabels,
} from "@/features/sales/ui/sales-search-keyboard";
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

const LABELS: Record<"zh" | "en", SalesSearchKeyboardLabels> = {
  en: {
    title: "On-screen keyboard",
    backspace: "Delete",
    space: "Space",
    clear: "Clear",
    search: "OK",
    close: "Hide",
    system: "System keyboard",
  },
  zh: {
    title: "应用内键盘",
    backspace: "删除",
    space: "空格",
    clear: "清空",
    search: "确定",
    close: "收起",
    system: "系统键盘",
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

export type PosManualKeyboardDockProps = Readonly<{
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
      <SalesSearchKeyboard
        disabled={disabled}
        labels={labels}
        onKeyPress={(key) => {
          switch (key.kind) {
            case "search":
              if (onSubmit) onSubmit();
              else onClose();
              return;
            case "close":
              onClose();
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
    </View>
  );
}

const styles = createPosStyles((colors) => ({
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
