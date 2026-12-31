import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { DEVICE_AGENT_LOST_NOTICE_DEFAULTS } from "./lost-notice";

// 策略里「平板丢失时显示什么」两个弹层的真实渲染测试：只把 react-native / paper / 弹层外壳换成宿主桩，文案用真的中英语言包（缺键就抛错）。
// 钉住：电话填错点不了「完成」、空着可以；文字留空的当场补成默认；「恢复默认文字」把三项都换回去。
type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));

async function run() {
  Object.assign(globalThis, { __DEV__: false, IS_REACT_ACT_ENVIRONMENT: true, React });
  const mockModule = (name: string, exports: object) => {
    const filename = require.resolve(name);
    const module = new Module(filename);
    module.filename = filename;
    module.loaded = true;
    module.exports = exports;
    require.cache[filename] = module;
  };
  const rendererReactFilename = require.resolve("react", { paths: [require.resolve("test-renderer")] });
  if (rendererReactFilename !== require.resolve("react")) mockModule(rendererReactFilename, React);
  const host = (type: string) => {
    const Stub = (props: Record<string, unknown>) => React.createElement(type, props);
    Stub.displayName = type;
    return Stub;
  };

  let language = "zh";
  const t = (key: string, options: Record<string, unknown> = {}): string => {
    const file = resolve(__dirname, `../../locales/${language}/screens/deviceAgentPolicy.json`);
    const value = key.split(".").reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      JSON.parse(readFileSync(file, "utf8")),
    );
    if (typeof value !== "string") throw new Error(`${language} 语言包缺少键：${key}`);
    return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ""));
  };
  mockModule("react-native", {
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    Platform: { OS: "ios", select: (values: Record<string, unknown>) => values.ios ?? values.default },
    View: host("View"), Pressable: host("Pressable"), ScrollView: host("ScrollView"), ActivityIndicator: host("ActivityIndicator"),
  });
  mockModule("react-native-paper", {
    Text: host("Text"), Icon: host("Icon"), IconButton: host("IconButton"), Button: host("Button"), TextInput: host("TextInput"), HelperText: host("Text"),
  });
  mockModule(require.resolve("../../shared/i18n/use-app-translation"), { useAppTranslation: () => ({ t, language }) });
  mockModule(require.resolve("../../components/ui/BusinessSheet"), {
    BusinessSheet: ({ title, children, footer }: { title: string; children: React.ReactNode; footer?: React.ReactNode }) =>
      React.createElement("Sheet", { title }, children, footer),
  });

  const { createRoot } = await import("test-renderer");
  const { PolicyLostPhoneSheet, PolicyLostTextSheet } = await import("./policy-value-sheets");

  async function mount(element: React.ReactElement) {
    const root = createRoot();
    await act(async () => { root.render(element); });
    const container = root.container as unknown as { queryAll: (predicate: (node: Node) => boolean) => Node[] };
    const all = (type: string) => container.queryAll((node) => node.type === type);
    const button = (label: string) => {
      const node = all("Pressable").find((item) => textOf(item) === label);
      assert.ok(node, `找不到「${label}」，现有：${all("Pressable").map(textOf).join(" | ")}`);
      return node;
    };
    const input = (label: string) => {
      const node = all("TextInput").find((item) => (item.props.label ?? item.props.accessibilityLabel) === label);
      assert.ok(node, `找不到输入框「${label}」`);
      return node;
    };
    return {
      title: () => all("Sheet")[0].props.title as string,
      texts: () => all("Text").map(textOf),
      button,
      value: (label: string) => input(label).props.value as string,
      press: async (label: string) => { await act(async () => { button(label).props.onPress(); }); },
      type: async (label: string, value: string) => { await act(async () => { input(label).props.onChangeText(value); }); },
      unmount: async () => { await act(async () => { root.unmount(); }); },
    };
  }

  // ───────── 默认电话 ─────────
  {
    const done: string[] = [];
    const view = await mount(React.createElement(PolicyLostPhoneSheet, { value: "", onDone: (value) => done.push(value), onDismiss: () => undefined }));
    assert.equal(view.title(), "默认联系电话");
    assert.ok(!view.button("完成").props.disabled, "电话可以空着");
    await view.type("默认联系电话", "12345");
    assert.equal(view.button("完成").props.disabled, true);
    assert.ok(view.texts().some((text) => text.startsWith("电话格式不对")));
    await view.type("默认联系电话", " 1300 123 456 ");
    await view.press("完成");
    assert.deepEqual(done, ["1300 123 456"], "从通讯录复制来的特殊空格换成普通空格");
    await view.unmount();
  }

  // ───────── 两套文字 ─────────
  {
    const done: object[] = [];
    const value = { titleEn: "Found me?", titleZh: "捡到请来电", message: "Call us" };
    const view = await mount(React.createElement(PolicyLostTextSheet, { kind: "notReturned", value, onDone: (next) => done.push(next), onDismiss: () => undefined }));
    assert.equal(view.title(), "员工未归还");
    assert.deepEqual([view.value("英文标题"), view.value("中文标题"), view.value("留言")], ["Found me?", "捡到请来电", "Call us"]);
    await view.type("中文标题", "  ");
    await view.press("完成");
    assert.deepEqual(done.at(-1), { ...value, titleZh: DEVICE_AGENT_LOST_NOTICE_DEFAULTS.notReturned.titleZh }, "留空的补成这一套的默认文字");
    await view.press("恢复默认文字");
    await view.press("完成");
    assert.deepEqual(done.at(-1), DEVICE_AGENT_LOST_NOTICE_DEFAULTS.notReturned);
    await view.unmount();
  }

  // ───────── 英文界面也不缺文案 ─────────
  language = "en";
  for (const kind of ["lost", "notReturned"] as const) {
    const view = await mount(React.createElement(PolicyLostTextSheet, {
      kind, value: { ...DEVICE_AGENT_LOST_NOTICE_DEFAULTS[kind] }, onDone: () => undefined, onDismiss: () => undefined,
    }));
    assert.equal(view.value("Chinese title"), DEVICE_AGENT_LOST_NOTICE_DEFAULTS[kind].titleZh, "英文界面照样能改中文标题");
    await view.unmount();
  }

  console.log("device-agent policy-lost-sheets-render ok");
}

void run().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
