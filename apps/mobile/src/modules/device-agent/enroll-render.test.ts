import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";

// 开通新平板的真实渲染测试：真的开通页、真的设备管家小组件，只把 react-native / paper / 路由 / 接口换成桩。
// 钉住：没选门店不能生成；失败保留已填内容；结果分两个页签、两种二维码；复制 / 分享只给开通码文字；
// 返回先问一次、「完成」直接走；到期盖遮罩并能按同样设置再生成；服务器没放安装包只剩一种；没有权限进不来。
const zh = JSON.parse(readFileSync(resolve(__dirname, "../../locales/zh/screens/deviceAgent.json"), "utf8")) as Record<string, unknown>;
const t = (key: string, options: Record<string, unknown> = {}): string => {
  const [scope, path] = key.includes(":") ? key.split(":") : ["deviceAgent", key];
  if (scope === "common") return key;
  const value = path.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], zh);
  if (typeof value !== "string") throw new Error(`中文语言包缺少键：${key}`);
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ""));
};

type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));

const PAYLOAD = "{\"android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME\":\"vip.hotbargain.agent/.AdminReceiver\"}";
const STORES = [
  { storeCode: "1012", storeName: "Glendale" },
  { storeCode: "1013", storeName: "Kotara" },
];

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
  const nothing = () => null;

  // 弹窗、分享、复制都记下来
  const alerts: { title: string; message: string; buttons: { text: string; onPress?: () => void }[] }[] = [];
  const shared: { title?: string; message: string }[] = [];
  const copied: string[] = [];
  mockModule("react-native", {
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1, absoluteFill: {} },
    Platform: { OS: "ios", select: (values: Record<string, unknown>) => values.ios ?? values.default },
    Alert: { alert: (title: string, message: string, buttons: (typeof alerts)[number]["buttons"]) => alerts.push({ title, message, buttons }) },
    Share: { share: async (content: { title?: string; message: string }) => { shared.push(content); return { action: "sharedAction" }; } },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    View: host("View"), Pressable: host("Pressable"), ScrollView: host("ScrollView"), TextInput: host("TextInput"),
    KeyboardAvoidingView: host("View"), ActivityIndicator: host("ActivityIndicator"),
  });
  mockModule("react-native-paper", { Text: host("Text"), Icon: nothing, IconButton: host("IconButton"), Button: host("Button") });
  mockModule("react-native-safe-area-context", { SafeAreaView: host("View"), useSafeAreaInsets: () => ({ top: 0, bottom: 20, left: 0, right: 0 }) });
  mockModule("react-native-qrcode-svg", { __esModule: true, default: host("QRCode") });
  mockModule("expo-clipboard", { setStringAsync: async (value: string) => { copied.push(value); return true; } });

  // 路由桩：记下返回与离开时继续发出的动作；离开守卫记下最新的开关和回调
  let backs = 0;
  const dispatched: Record<string, unknown>[] = [];
  const router = { canGoBack: () => true, back: () => { backs += 1; }, replace: nothing, push: nothing };
  const navigation = { dispatch: (action: Record<string, unknown>) => dispatched.push(action) };
  type Guard = { prevent: boolean; callback: (event: { data: { action: Record<string, unknown> } }) => void };
  // 用 as 声明：回调里才赋值，避免 TS 把它收窄成 null
  let guard = null as Guard | null;
  mockModule("expo-router", { useRouter: () => router, useNavigation: () => navigation });
  mockModule("expo-router/react-navigation", {
    usePreventRemove: (prevent: boolean, callback: Guard["callback"]) => { guard = { prevent, callback }; },
  });
  mockModule(require.resolve("../../shared/i18n/use-app-translation"), {
    // 顶栏用 common 命名空间（返回、刷新）：原样返回键名
    useAppTranslation: (namespace: string | string[]) => {
      const first = Array.isArray(namespace) ? namespace[0] : namespace;
      return { t: first === "common" ? (key: string) => key : t, language: "zh" };
    },
  });
  mockModule(require.resolve("../../store/auth-store"), {
    useAuthStore: (selector: (state: { isAuthenticated: boolean }) => unknown) => selector({ isAuthenticated: true }),
  });
  mockModule(require.resolve("../../components/ui/BusinessSheet"), {
    BusinessSheet: ({ visible, title, children }: { visible: boolean; title: string; children: React.ReactNode }) =>
      (visible ? React.createElement("Sheet", { title }, children) : null),
  });

  let access = { canView: true, canCreateEnrollmentToken: true };
  let clock = Date.parse("2026-12-09T06:00:00Z");
  mockModule(require.resolve("./hooks"), { useDeviceAgentAccess: () => access, useMinuteClock: () => clock });
  mockModule(require.resolve("./policy-hooks"), {
    useDeviceAgentStores: () => ({ data: STORES, isLoading: false, isError: false, refetch: async () => undefined }),
  });
  const awake: boolean[] = [];
  mockModule(require.resolve("./screen-awake"), { useDeviceAgentScreenAwake: (active: boolean) => { awake.push(active); } });
  // 接口桩：按顺序给出结果（Error 当作失败抛出）
  const requests: Record<string, unknown>[] = [];
  const responses: unknown[] = [];
  mockModule(require.resolve("./api"), {
    createDeviceAgentEnrollmentToken: async (request: Record<string, unknown>) => {
      requests.push(request);
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  });
  const token = (value: string, provisioningQrPayload: string | null = PAYLOAD) =>
    ({ token: value, storeCode: "1013", expiresAtUtc: "2026-12-12T06:00:00Z", provisioningQrPayload });

  const { createRoot } = await import("test-renderer");
  const { DeviceAgentEnrollScreen } = await import("./enroll-screen");
  const mount = async () => {
    const root = createRoot();
    await act(async () => { root.render(React.createElement(DeviceAgentEnrollScreen)); });
    const container = root.container as unknown as { queryAll: (predicate: (node: Node) => boolean) => Node[] };
    const all = (type: string) => container.queryAll((node) => node.type === type);
    const button = (label: string) => {
      const found = container.queryAll((node) => node.type === "Pressable" && node.props.accessibilityLabel === label);
      assert.equal(found.length, 1, `找到按钮「${label}」`);
      return found[0];
    };
    return {
      all,
      button,
      text: () => all("Text").map(textOf).join("\n"),
      press: async (node: Node) => { await act(async () => { await node.props.onPress(); }); },
      rerender: async () => { await act(async () => { root.render(React.createElement(DeviceAgentEnrollScreen)); }); },
      unmount: async () => { await act(async () => { root.unmount(); }); },
    };
  };
  const fillAndCreate = async (view: Awaited<ReturnType<typeof mount>>) => {
    await view.press(view.all("Pressable").find((node) => String(node.props.accessibilityLabel).startsWith("门店，"))!);
    await act(async () => { view.all("TextInput").find((node) => node.props.placeholder === "搜门店名称或编号")!.props.onChangeText("KOT"); });
    const rows = view.all("Sheet")[0] ? view.all("Pressable").filter((node) => node.props.accessibilityRole === "radio" && /\d{4}$/.test(node.props.accessibilityLabel)) : [];
    assert.deepEqual(rows.map((node) => node.props.accessibilityLabel), ["Kotara 1013"], "门店按名称搜（不分大小写）");
    await view.press(rows[0]);
    assert.equal(view.all("Sheet").length, 0, "选完门店弹层收起");
    await view.press(view.all("Pressable").find((node) => node.props.accessibilityRole === "radio" && textOf(node) === "3 天")!);
    await act(async () => { view.all("TextInput").find((node) => node.props.accessibilityLabel === "备注（选填）")!.props.onChangeText(" 前台 2 号 "); });
    await view.press(view.button("生成开通码"));
  };

  // ───────── 没有权限：页面直接说明，不给填写 ─────────
  {
    access = { canView: true, canCreateEnrollmentToken: false };
    const view = await mount();
    assert.ok(view.text().includes("你的账号没有「设备管理」权限，不能生成开通码。"));
    assert.equal(view.all("TextInput").length, 0);
    await view.unmount();
    access = { canView: true, canCreateEnrollmentToken: true };
  }

  // ───────── 填写 → 失败保留内容 → 再点成功 → 结果页 ─────────
  {
    const view = await mount();
    assert.equal(view.button("生成开通码").props.disabled, true, "没选门店不能生成");
    assert.ok(view.text().includes("生成后，这部手机上会显示二维码"));

    responses.push(Object.assign(new Error("boom"), { response: { data: { errorCode: "DEVICE_AGENT_STORE_NOT_FOUND" } } }));
    await fillAndCreate(view);
    assert.deepEqual(requests.at(-1), { storeCode: "1013", validMinutes: 4320, note: "前台 2 号" }, "门店、有效期、去空白的备注");
    assert.ok(view.text().includes(t("errors.DEVICE_AGENT_STORE_NOT_FOUND")), "认得的错误码用本地文案");
    assert.ok(view.text().includes("填的内容都还在"));
    assert.ok(view.text().includes("Kotara (1013)"), "失败后门店还在");
    assert.equal(guard?.prevent, false, "还没生成时离开不用问");

    responses.push(token("ABCDE-FGHJK-LMNPQ-RSTUV"));
    await view.press(view.button("生成开通码"));
    assert.equal(requests.length, 2);
    const text = view.text();
    assert.ok(text.includes("开通码已生成"));
    assert.ok(text.includes("Kotara (1013) · 前台 2 号"), "页头写门店与备注");
    assert.equal(awake.at(-1), true, "结果页保持常亮");
    const tabs = view.all("Pressable").filter((node) => node.props.accessibilityRole === "tab");
    assert.deepEqual(tabs.map((node) => [textOf(node), node.props.accessibilityState.selected]), [
      ["全新 / 恢复出厂的平板", true],
      ["已装好管家的平板", false],
    ], "两个页签，默认全新平板");
    let qr = view.all("QRCode");
    assert.deepEqual(qr.map((node) => [node.props.value, node.props.ecl]), [[PAYLOAD, "L"]], "大码用纠错 L");
    assert.equal(qr[0].props.size, 320, "390 宽的手机上铺满到 320");
    assert.ok(text.includes("一次") && text.includes("前有效"));
    assert.ok(!text.includes("ABCDE-FGHJK-LMNPQ-RSTUV"), "大码页签不显示明文");

    await view.press(tabs[1]);
    qr = view.all("QRCode");
    assert.deepEqual(qr.map((node) => [node.props.value, node.props.ecl, node.props.size]), [["ABCDE-FGHJK-LMNPQ-RSTUV", "M", 176]]);
    assert.ok(view.text().includes("ABCDE-FGHJK-LMNPQ-RSTUV"));
    await view.press(view.button("复制"));
    assert.deepEqual(copied, ["ABCDE-FGHJK-LMNPQ-RSTUV"]);
    view.button("已复制");
    await view.press(view.button("分享"));
    assert.equal(shared.length, 1);
    assert.ok(shared[0].message.includes("ABCDE-FGHJK-LMNPQ-RSTUV") && shared[0].message.includes("Kotara (1013)"));
    assert.ok(!shared[0].message.includes("PROVISIONING"), "只分享开通码文字，不带大码内容");

    // 返回 / 侧滑：先问；选「留在这里」什么都不发生，选「离开」才继续原来的动作（带回 source）
    assert.equal(guard?.prevent, true);
    await act(async () => { guard!.callback({ data: { action: { type: "GO_BACK", source: "enroll-key" } } }); });
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].title, "开通码只显示这一次");
    assert.ok(alerts[0].message.includes("离开后就看不到了"));
    assert.deepEqual(alerts[0].buttons.map((item) => item.text), ["留在这里", "离开"]);
    assert.equal(dispatched.length, 0);
    await act(async () => { alerts[0].buttons[1].onPress!(); });
    assert.deepEqual(dispatched, [{ type: "GO_BACK", source: "enroll-key" }]);
    assert.equal(guard?.prevent, false);
    await view.unmount();
  }

  // ───────── 「完成」直接关，不再问 ─────────
  {
    alerts.length = 0;
    const view = await mount();
    responses.push(token("BCDEF-GHJKL-MNPQR-STUVW"));
    await fillAndCreate(view);
    const before = backs;
    await view.press(view.all("Pressable").find((node) => textOf(node) === "完成")!);
    assert.equal(backs, before + 1, "「完成」直接返回");
    assert.equal(alerts.length, 0, "「完成」不弹确认");
    assert.equal(guard?.prevent, false);
    await view.unmount();
  }

  // ───────── 到期：盖遮罩，按同样设置再生成 ─────────
  {
    const view = await mount();
    responses.push(token("CDEFG-HJKLM-NPQRS-TUVWX"));
    await fillAndCreate(view);
    clock = Date.parse("2026-12-12T06:00:00Z");
    await view.rerender();
    assert.ok(view.text().includes("开通码已过期"));
    responses.push(token("DEFGH-JKLMN-PQRST-UVWXY", null));
    await view.press(view.button("按同样设置再生成"));
    assert.deepEqual(requests.at(-1), { storeCode: "1013", validMinutes: 4320, note: "前台 2 号" }, "同样的门店、有效期、备注");
    clock = Date.parse("2026-12-09T06:00:00Z");
    await view.rerender();
    const text = view.text();
    assert.ok(!text.includes("开通码已过期"));
    // 新码没有大码（服务器刚撤了安装包）：不显示页签，只剩已装好管家这一种，并说明原因
    assert.equal(view.all("Pressable").filter((node) => node.props.accessibilityRole === "tab").length, 0);
    assert.ok(text.includes("全新的平板暂时不能扫码开通"));
    assert.deepEqual(view.all("QRCode").map((node) => [node.props.value, node.props.ecl]), [["DEFGH-JKLMN-PQRST-UVWXY", "M"]]);
    view.button("复制");
    await view.unmount();
  }
}

run().then(
  () => console.log("device-agent enroll-render ok"),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
