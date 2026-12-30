import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { useContext } from "react";
import { Text } from "react-native";
import {
  SafeAreaInsetsContext,
  type Edge,
} from "react-native-safe-area-context";

import {
  SystemTaskbarProvider,
  useStableSafeAreaProps,
  useSystemTaskbarHidden,
} from "./system-taskbar";

import type { RemoteAssistInstalledStatus } from "@/features/remote-assist/remote-assist-service";

type NativeStub = Readonly<{
  getClientStatus(): Promise<Partial<RemoteAssistInstalledStatus>>;
}>;
let mockNativeModule: NativeStub | null = null;
jest.mock("@/features/remote-assist/remote-assist-native", () => ({
  loadRemoteAssistNativeModule: () => mockNativeModule,
}));

beforeEach(() => {
  mockNativeModule = null;
});

const EDGES: readonly Edge[] = ["left", "right", "bottom"];

type Probe = Readonly<{
  hidden: boolean;
  bottom: number | undefined;
  safeArea: ReturnType<typeof useStableSafeAreaProps>;
}>;

let probe: Probe;
function ProbeView() {
  probe = {
    bottom: useContext(SafeAreaInsetsContext)?.bottom,
    hidden: useSystemTaskbarHidden(),
    safeArea: useStableSafeAreaProps(EDGES),
  };
  return <Text>probe</Text>;
}

function tree(bottom: number, readManaged?: () => Promise<boolean>) {
  return (
    <SafeAreaInsetsContext.Provider
      value={{ bottom, left: 0, right: 0, top: 24 }}
    >
      <SystemTaskbarProvider {...(readManaged ? { readManaged } : {})}>
        <ProbeView />
      </SystemTaskbarProvider>
    </SafeAreaInsetsContext.Provider>
  );
}

const managed = () => Promise.resolve(true);
const unmanaged = () => Promise.resolve(false);

const UNTOUCHED = { edges: EDGES, reservedStyle: null };
const reserved = (height: number) => ({
  edges: { bottom: "maximum", left: "additive", right: "additive" },
  reservedStyle: { paddingBottom: height },
});

test("受管平板 + 手势导航：藏栏，栏藏着、露着时页面下边距都不变", async () => {
  // 联想真机的手势条约 15dp。
  const screen = await render(tree(15, managed));
  expect(probe).toEqual({ bottom: 15, hidden: true, safeArea: reserved(15) });

  // 栏藏起来后系统报 0：仍按 15 留位置。
  await screen.rerender(tree(0, managed));
  expect(probe).toEqual({ bottom: 15, hidden: true, safeArea: reserved(15) });

  // 弹软键盘、切后台时这条栏短暂回来，版面不能跳。
  await screen.rerender(tree(15, managed));
  expect(probe).toEqual({ bottom: 15, hidden: true, safeArea: reserved(15) });
  await screen.unmount();
});

test("没有设备管家、读取失败：完全不动系统栏和安全区", async () => {
  for (const readManaged of [
    unmanaged,
    () => Promise.reject(new Error("native-failed")),
  ]) {
    const screen = await render(tree(32, readManaged));
    expect(probe).toEqual({ bottom: 32, hidden: false, safeArea: UNTOUCHED });
    // 原样返回传入的边，SafeAreaView 的属性引用都不变。
    expect(probe.safeArea.edges).toBe(EDGES);

    await screen.rerender(tree(0, readManaged));
    expect(probe).toEqual({ bottom: 0, hidden: false, safeArea: UNTOUCHED });
    await screen.unmount();
  }
});

test("三键导航不藏：返回和最近任务按钮就在这条栏上", async () => {
  for (const height of [48, 56]) {
    const screen = await render(tree(height, managed));
    expect(probe).toEqual({
      bottom: height,
      hidden: false,
      safeArea: UNTOUCHED,
    });
    await screen.unmount();
  }
});

test("运行中改成三键导航：系统报出新高度后把栏还回来，改回手势再藏", async () => {
  const screen = await render(tree(15, managed));
  await screen.rerender(tree(0, managed));
  expect(probe.hidden).toBe(true);

  await screen.rerender(tree(56, managed));
  expect(probe).toEqual({ bottom: 56, hidden: false, safeArea: UNTOUCHED });

  await screen.rerender(tree(15, managed));
  expect(probe).toEqual({ bottom: 15, hidden: true, safeArea: reserved(15) });
  await screen.unmount();
});

test("热更新重载后栏本来就藏着（一开始就报 0）：继续藏，露出来时补记高度", async () => {
  const screen = await render(tree(0, managed));
  expect(probe).toEqual({ bottom: 0, hidden: true, safeArea: UNTOUCHED });

  await screen.rerender(tree(15, managed));
  await screen.rerender(tree(0, managed));
  expect(probe).toEqual({ bottom: 15, hidden: true, safeArea: reserved(15) });
  await screen.unmount();
});

test("默认问原生模块：只有明确回「由设备管家管理」才藏；iPad 与旧安卓包照旧", async () => {
  const cases: readonly (readonly [NativeStub | null, boolean])[] = [
    // iPad、没有远程协助模块的旧包。
    [null, false],
    // vc22 以前的安卓包不回这个字段。
    [{ getClientStatus: () => Promise.resolve({ installed: true }) }, false],
    [
      {
        getClientStatus: () => Promise.resolve({ managedByDeviceAgent: false }),
      },
      false,
    ],
    [
      { getClientStatus: () => Promise.resolve({ managedByDeviceAgent: true }) },
      true,
    ],
  ];
  for (const [nativeModule, expected] of cases) {
    mockNativeModule = nativeModule;
    const screen = await render(tree(15));
    await act(async () => undefined);
    expect(probe.hidden).toBe(expected);
    await screen.unmount();
  }
});
