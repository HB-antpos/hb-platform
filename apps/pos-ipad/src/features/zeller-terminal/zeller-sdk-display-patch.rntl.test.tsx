/* eslint-disable @typescript-eslint/no-require-imports -- 需要按安装路径动态加载 SDK 产物与 Babel */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react-native";
import { useEffect, type ComponentType, type ReactNode } from "react";
import { Platform, StyleSheet, View, type ViewStyle } from "react-native";

jest.mock("@react-native-community/blur", () => {
  const react = jest.requireActual<typeof import("react")>("react");
  return {
    BlurView: (props: Record<string, unknown>) => react.createElement("ZellerBlurView", props),
  };
});

type DisplayState = Readonly<{ $type?: string; display?: Readonly<{ $type: string }> }>;
type DisplayModule = Readonly<{
  Display: ComponentType<{ state: DisplayState | null | undefined; children: ReactNode }>;
}>;

// SDK 的 exports 只开放入口，这里按安装路径直接取弹层组件，渲染的就是打过补丁的那份代码。
const sdkRoot = dirname(require.resolve("@zeller-public/payments-sdk-react-native/package.json"));

/** Metro 实际打包的是 ESM 产物（lib/module）；Jest 不能直接 require ESM，转成 CommonJS 再执行。 */
function loadEsm(path: string): Record<string, unknown> {
  const babel = require("@babel/core") as {
    transformSync(code: string, options: object): { code: string };
  };
  const { code } = babel.transformSync(readFileSync(path, "utf8"), {
    babelrc: false,
    configFile: false,
    plugins: [require.resolve("@babel/plugin-transform-modules-commonjs")],
  });
  const exports: Record<string, unknown> = {};
  const load = (id: string): unknown =>
    id.startsWith(".") ? loadEsm(join(dirname(path), id)) : require(id);
  new Function("require", "exports", code)(load, exports);
  return exports;
}

const ENTRIES: readonly (readonly [string, DisplayModule])[] = [
  [
    "lib/module（打包实际使用）",
    loadEsm(join(sdkRoot, "lib/module/provider/display.js")) as DisplayModule,
  ],
  ["lib/commonjs", require(join(sdkRoot, "lib/commonjs/provider/display.js")) as DisplayModule],
];

const DIM_COLOR = "rgba(0, 0, 0, 0.55)";

const HIDDEN_STATES: readonly (DisplayState | null | undefined)[] = [
  undefined,
  null,
  { $type: "Ready", display: { $type: "Hidden" } },
];
const VISIBLE_STATES: readonly DisplayState[] = [
  { $type: "Pending", display: { $type: "Window" } },
  { $type: "Pending", display: { $type: "Fullscreen" } },
];

type JsonNode = Readonly<{
  type: string;
  props: Readonly<{ style?: unknown; testID?: string }>;
  children: readonly (JsonNode | string)[] | null;
}>;

/** 摊平渲染结果里的所有原生节点。 */
function allNodes(tree: unknown): JsonNode[] {
  if (!tree || typeof tree === "string") return [];
  if (Array.isArray(tree)) return tree.flatMap(allNodes);
  const node = tree as JsonNode;
  return [node, ...allNodes(node.children ?? [])];
}

function overlaysOf(tree: unknown) {
  const nodes = allNodes(tree);
  return {
    blur: nodes.filter((node) => node.type === "ZellerBlurView").length,
    dim: nodes.filter(
      (node) =>
        (StyleSheet.flatten(node.props.style as ViewStyle) as ViewStyle | undefined)
          ?.backgroundColor === DIM_COLOR,
    ).length,
    webView: nodes.filter((node) => node.props.testID === "zeller-webview").length,
  };
}

const lifecycle = { mounted: 0, unmounted: 0 };

/** 代替 SDK 里放 WebView 的子节点：重新挂载会丢掉支付会话，这里数挂载次数。 */
function WebViewStandIn() {
  useEffect(() => {
    lifecycle.mounted += 1;
    return () => {
      lifecycle.unmounted += 1;
    };
  }, []);
  return <View testID="zeller-webview" />;
}

afterEach(() => {
  jest.restoreAllMocks();
  lifecycle.mounted = 0;
  lifecycle.unmounted = 0;
});

const CASES = ENTRIES.flatMap(([entry, { Display }]) =>
  (["ios", "android"] as const).map((os) => [os, entry, Display] as const),
);

describe.each(CASES)("Zeller SDK 弹层遮罩补丁（%s，%s）", (os, _entry, Display) => {
  const element = (state: DisplayState | null | undefined) => (
    <Display state={state}>
      <WebViewStandIn />
    </Display>
  );

  it("弹层没显示时不挂任何遮罩，但 WebView 仍在", async () => {
    jest.replaceProperty(Platform, "OS", os);
    for (const state of HIDDEN_STATES) {
      const screen = await render(element(state));
      expect(overlaysOf(screen.toJSON())).toEqual({ blur: 0, dim: 0, webView: 1 });
      await screen.unmount();
    }
  });

  it("弹层显示时：iPad 用原生模糊，安卓只用静态半透明层", async () => {
    jest.replaceProperty(Platform, "OS", os);
    const expected = os === "ios" ? { blur: 1, dim: 0 } : { blur: 0, dim: 1 };
    for (const state of VISIBLE_STATES) {
      const screen = await render(element(state));
      expect(overlaysOf(screen.toJSON())).toEqual({ ...expected, webView: 1 });
      await screen.unmount();
    }
  });

  it("隐藏与显示来回切换时 WebView 只挂载一次", async () => {
    jest.replaceProperty(Platform, "OS", os);
    const screen = await render(element(undefined));
    for (const state of [VISIBLE_STATES[0], HIDDEN_STATES[2], VISIBLE_STATES[1], HIDDEN_STATES[2]]) {
      await screen.rerender(element(state));
    }
    expect(lifecycle).toEqual({ mounted: 1, unmounted: 0 });
    expect(overlaysOf(screen.toJSON())).toEqual({ blur: 0, dim: 0, webView: 1 });
  });
});
