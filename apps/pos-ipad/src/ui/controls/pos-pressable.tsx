import { forwardRef, useCallback, useRef } from "react";
import {
  Platform,
  Pressable,
  type GestureResponderEvent,
  type PressableProps,
  type View,
} from "react-native";

import {
  type TouchSoundKind,
  usePosSound,
} from "@/ui/feedback/pos-sound-context";
import { usePosThemeVersion } from "@/ui/theme";

export type PosPressableProps = PressableProps &
  Readonly<{
    longPressSound?: TouchSoundKind | false;
    sound?: TouchSoundKind | false;
  }>;

/**
 * 安卓上按钮默认不参与键盘焦点。
 *
 * USB / 蓝牙 HID 扫码枪在系统眼里就是一把实体键盘。安卓收到实体按键时会退出触摸模式，
 * 把焦点交给某个「可聚焦」的控件；扫码末尾的回车（或 Tab）落到聚焦的按钮上就等于点了它
 * ——收银页扫码时会莫名其妙地触发焦点所在的按钮。iPadOS 没有这套键盘导航，所以只在安卓上关。
 * App 只靠触摸操作，关掉键盘焦点不影响点击，也不影响 TalkBack（无障碍焦点是另一套机制）。
 * 调用方显式传 focusable 时以调用方为准。
 */
export function androidKeyboardFocusableDefault(
  os: string = Platform.OS,
): false | undefined {
  return os === "android" ? false : undefined;
}

export const ANDROID_KEYBOARD_FOCUSABLE_DEFAULT = androidKeyboardFocusableDefault();

/** 为原生 Pressable 增加不中断业务回调的轻量触控音。 */
export const PosPressable = forwardRef<View, PosPressableProps>(
  function PosPressable(
    {
      disabled = false,
      focusable = ANDROID_KEYBOARD_FOCUSABLE_DEFAULT,
      longPressSound,
      onLongPress,
      onPress,
      onPressIn,
      sound = "tap",
      ...props
    },
    ref,
  ) {
    usePosThemeVersion();
    const { play } = usePosSound();
    const longPressTriggered = useRef(false);
    const handlesLongPress =
      typeof onLongPress === "function" || Boolean(longPressSound);

    const handlePressIn = useCallback(
      (event: GestureResponderEvent) => {
        longPressTriggered.current = false;
        onPressIn?.(event);
      },
      [onPressIn],
    );

    const handleLongPress = useCallback(
      (event: GestureResponderEvent) => {
        longPressTriggered.current = true;
        if (!disabled && longPressSound) play(longPressSound);
        onLongPress?.(event);
      },
      [disabled, longPressSound, onLongPress, play],
    );

    const handlePress = useCallback(
      (event: GestureResponderEvent) => {
        const shouldPlay = !disabled && !longPressTriggered.current && sound;
        longPressTriggered.current = false;
        if (shouldPlay) play(shouldPlay);
        // 不等待音频，确保任何业务导航或提交都有原有的响应时序。
        onPress?.(event);
      },
      [disabled, onPress, play, sound],
    );

    return (
      <Pressable
        {...props}
        disabled={disabled}
        focusable={focusable}
        onLongPress={handlesLongPress ? handleLongPress : undefined}
        onPress={handlePress}
        onPressIn={handlePressIn}
        ref={ref}
      />
    );
  },
);

PosPressable.displayName = "PosPressable";
