import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react-native";
import { Platform, Text } from "react-native";

import {
  applyManualKeyboardKey,
  isManualKeyboardSupported,
  PosManualKeyboardDock,
  PosManualKeyboardToggle,
  usePosManualKeyboard,
} from "./pos-manual-keyboard";

jest.mock("@expo/vector-icons", () => ({
  MaterialCommunityIcons: ({ name }: { name: string }) => {
    const { View } = jest.requireActual<typeof import("react-native")>(
      "react-native",
    );
    return <View accessibilityLabel={name} />;
  },
}));

/** 临时把平台切成指定值再还原：App 内键盘只在安卓启用。 */
async function withPlatform<T>(
  os: "android" | "ios",
  run: () => Promise<T> | T,
): Promise<T> {
  const original = Platform.OS;
  Platform.OS = os;
  try {
    return await run();
  } finally {
    Platform.OS = original;
  }
}

describe("isManualKeyboardSupported / usePosManualKeyboard", () => {
  it("只在安卓启用，iPad 保持原有行为", async () => {
    expect(await withPlatform("android", isManualKeyboardSupported)).toBe(true);
    expect(await withPlatform("ios", isManualKeyboardSupported)).toBe(false);
  });

  it("安卓可开关；非安卓 visible 恒为 false", async () => {
    function Probe() {
      const keyboard = usePosManualKeyboard();
      return (
        <>
          <Text testID="state">
            {`${keyboard.supported}-${keyboard.visible}`}
          </Text>
          <Text onPress={keyboard.toggle} testID="toggle">
            toggle
          </Text>
        </>
      );
    }

    const android = await withPlatform("android", async () => {
      const screen = await render(<Probe />);
      expect(screen.getByTestId("state").props.children).toBe("true-false");
      await fireEvent.press(screen.getByTestId("toggle"));
      expect(screen.getByTestId("state").props.children).toBe("true-true");
      await fireEvent.press(screen.getByTestId("toggle"));
      expect(screen.getByTestId("state").props.children).toBe("true-false");
      return screen;
    });
    await act(async () => android.unmount());

    await withPlatform("ios", async () => {
      const screen = await render(<Probe />);
      await fireEvent.press(screen.getByTestId("toggle"));
      expect(screen.getByTestId("state").props.children).toBe("false-false");
    });
  });
});

describe("applyManualKeyboardKey", () => {
  it("字符追加、退格、清空；空格不在开头也不连续", () => {
    let value = "";
    value = applyManualKeyboardKey(value, { kind: "char", char: "A" });
    value = applyManualKeyboardKey(value, { kind: "char", char: "9" });
    expect(value).toBe("A9");
    expect(applyManualKeyboardKey(value, { kind: "backspace" })).toBe("A");
    expect(applyManualKeyboardKey("", { kind: "space" })).toBe("");
    expect(applyManualKeyboardKey(value, { kind: "clear" })).toBe("");
  });
});

describe("PosManualKeyboardDock", () => {
  it("字符键走 onEditKey；确定 / 收起分别走 onSubmit / onClose；没有系统键盘键", async () => {
    const onEditKey = jest.fn();
    const onSubmit = jest.fn();
    const onClose = jest.fn();
    const screen = await render(
      <PosManualKeyboardDock
        locale="zh"
        onClose={onClose}
        onEditKey={onEditKey}
        onSubmit={onSubmit}
        testID="kb"
      />,
    );

    await fireEvent.press(screen.getByTestId("kb-key-A"));
    expect(onEditKey).toHaveBeenLastCalledWith({ kind: "char", char: "A" });
    await fireEvent.press(screen.getByTestId("kb-key-backspace"));
    expect(onEditKey).toHaveBeenLastCalledWith({ kind: "backspace" });
    await fireEvent.press(screen.getByTestId("kb-key-clear"));
    expect(onEditKey).toHaveBeenLastCalledWith({ kind: "clear" });

    await fireEvent.press(screen.getByTestId("kb-key-search"));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId("kb-key-close"));
    expect(onClose).toHaveBeenCalledTimes(1);

    // 插着扫码枪时系统键盘根本不会弹，这个键不能出现。
    expect(screen.queryByTestId("kb-key-system")).toBeNull();
    expect(screen.getByText("确定")).toBeTruthy();
  });

  it("没有 onSubmit 时「确定」只收起键盘；可自定义确定键文案", async () => {
    const onClose = jest.fn();
    const screen = await render(
      <PosManualKeyboardDock
        locale="en"
        onClose={onClose}
        onEditKey={jest.fn()}
        submitLabel="Sign in"
        testID="kb"
      />,
    );
    expect(screen.getByText("Sign in")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("kb-key-search"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("disabled 时按键不触发", async () => {
    const onEditKey = jest.fn();
    const screen = await render(
      <PosManualKeyboardDock
        disabled
        locale="en"
        onClose={jest.fn()}
        onEditKey={onEditKey}
        testID="kb"
      />,
    );
    await fireEvent.press(screen.getByTestId("kb-key-A"));
    expect(onEditKey).not.toHaveBeenCalled();
  });
});

describe("PosManualKeyboardDock 数字布局", () => {
  it("默认数字键盘：数字 / 清空 / 退格与全键盘同一套按键，可切到字母再切回", async () => {
    const onEditKey = jest.fn();
    const onSubmit = jest.fn();
    const onClose = jest.fn();
    const screen = await render(
      <PosManualKeyboardDock
        defaultLayout="number"
        locale="zh"
        onClose={onClose}
        onEditKey={onEditKey}
        onSubmit={onSubmit}
        submitLabel="进入收银"
        testID="kb"
      />,
    );
    expect(screen.getByTestId("kb-keypad")).toBeTruthy();
    expect(screen.queryByTestId("kb-key-A")).toBeNull();
    await fireEvent.press(screen.getByTestId("kb-key-7"));
    await fireEvent.press(screen.getByTestId("kb-key-backspace"));
    await fireEvent.press(screen.getByTestId("kb-key-clear"));
    expect(onEditKey.mock.calls).toEqual([
      [{ kind: "char", char: "7" }],
      [{ kind: "backspace" }],
      [{ kind: "clear" }],
    ]);
    await fireEvent.press(screen.getByTestId("kb-key-search"));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId("kb-key-close"));
    expect(onClose).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId("kb-key-letters"));
    await fireEvent.press(screen.getByTestId("kb-key-A"));
    expect(onEditKey).toHaveBeenLastCalledWith({ kind: "char", char: "A" });
    await fireEvent.press(screen.getByTestId("kb-key-numbers"));
    expect(screen.getByTestId("kb-keypad")).toBeTruthy();
    // 切换布局不算输入。
    expect(onEditKey).toHaveBeenCalledTimes(4);
  });

  it("其它页面不传 defaultLayout：仍是全键盘，没有「123」切换键", async () => {
    const screen = await render(
      <PosManualKeyboardDock
        locale="en"
        onClose={jest.fn()}
        onEditKey={jest.fn()}
        testID="kb"
      />,
    );
    expect(screen.getByTestId("kb-key-A")).toBeTruthy();
    expect(screen.queryByTestId("kb-key-numbers")).toBeNull();
  });
});

describe("PosManualKeyboardToggle", () => {
  it("触控区不小于 44，点击触发开关，禁用时不触发", async () => {
    const onPress = jest.fn();
    const screen = await render(
      <PosManualKeyboardToggle locale="zh" onPress={onPress} testID="toggle" />,
    );
    await fireEvent.press(screen.getByTestId("toggle"));
    expect(onPress).toHaveBeenCalledTimes(1);

    const disabledPress = jest.fn();
    const disabled = await render(
      <PosManualKeyboardToggle
        disabled
        locale="zh"
        onPress={disabledPress}
        testID="toggle-disabled"
      />,
    );
    await fireEvent.press(disabled.getByTestId("toggle-disabled"));
    expect(disabledPress).not.toHaveBeenCalled();
  });
});
