import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// 创建加班的真实渲染测试：真页面、真 react-query，只把 react-native / paper / 路由 / 网络换成桩。
// 钉住：超上限不发预览；原因必填；提交带当前预览版本号；保存后变成详情；撤销要二次确认；锁定和无权限没有按钮。
const zh = JSON.parse(readFileSync(resolve(__dirname, "../../../locales/zh/screens/attendance.json"), "utf8")) as Record<string, unknown>;
const t = (rawKey: string, options: Record<string, unknown> = {}): string => {
  if (rawKey.startsWith("common:")) return rawKey;
  const key = rawKey.replace("attendance:", "");
  const value = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], zh);
  if (typeof value !== "string") throw new Error(`中文语言包缺少键：${rawKey}`);
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ""));
};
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
  const rendererReact = require.resolve("react", { paths: [require.resolve("test-renderer")] });
  if (rendererReact !== require.resolve("react")) mockModule(rendererReact, React);
  const host = (type: string) => {
    const Stub = (props: Record<string, unknown>) => React.createElement(type, props);
    Stub.displayName = type;
    return Stub;
  };
  const alerts: { text: string; onPress?: () => void }[][] = [];
  mockModule("react-native", {
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1, absoluteFill: {}, absoluteFillObject: {} },
    Platform: { OS: "ios", select: (values: Record<string, unknown>) => values.ios ?? values.default },
    Alert: { alert: (_title: string, _message: string, buttons: (typeof alerts)[number]) => alerts.push(buttons) },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    View: host("View"), Pressable: host("Pressable"), ScrollView: host("ScrollView"), Modal: host("Modal"),
    KeyboardAvoidingView: host("View"), Image: host("Image"),
    Keyboard: { addListener: () => ({ remove: () => undefined }) },
  });
  mockModule("react-native-paper", {
    Text: host("Text"), Button: host("Button"), IconButton: host("IconButton"), Icon: () => null, Chip: host("Chip"),
    ActivityIndicator: host("ActivityIndicator"), Portal: host("View"), Snackbar: host("Snackbar"),
    TextInput: Object.assign(host("TextInput"), { Affix: () => null, Icon: () => null }),
  });
  mockModule("react-native-safe-area-context", { SafeAreaView: host("View"), useSafeAreaInsets: () => ({ top: 0, bottom: 20, left: 0, right: 0 }) });
  mockModule("@expo/vector-icons", { MaterialCommunityIcons: () => null });
  let backs = 0;
  const pushed: { pathname: string; params: Record<string, string> }[] = [];
  let params: Record<string, string> = {};
  mockModule("expo-router", {
    useRouter: () => ({ canGoBack: () => true, back: () => { backs += 1; }, replace: () => null, push: (target: (typeof pushed)[number]) => pushed.push(target) }),
    useLocalSearchParams: () => params,
  });
  mockModule(require.resolve("../../../shared/i18n/use-app-translation"), {
    // 返回按钮用 common 命名空间：原样返回键名。
    useAppTranslation: (namespace: string | string[]) => ({ t: namespace === "common" ? (key: string) => key : t, language: "zh" }),
  });
  mockModule(require.resolve("../../ui/BusinessSheet"), { BusinessSheet: () => null });
  let canReviewAttendance = true;
  mockModule(require.resolve("../../../store/auth-store"), {
    useAuthStore: (selector: (state: object) => unknown) => selector({ isAuthenticated: true, access: { canReviewAttendance } }),
  });

  // 网络桩：一个班次，按后端契约返回；requests 记下所有写请求。
  const newShift = (): Record<string, any> => ({
    scheduleGuid: "s1", storeCode: "1042", userGuid: "u1", userName: "Sarah Kim", workDate: "2026-12-21",
    scheduleStart: "09:00", scheduleEnd: "17:00",
    segments: [{ start: "08:50", end: "13:00" }, { start: "13:30", end: "17:35" }],
    outsideScheduleMinutes: 45, earlyOutsideMinutes: 10, lateOutsideMinutes: 35, overtimeMinutes: 0, paidMinutes: 450,
    canCreateOvertime: true, suggestOvertime: true, isPeriodLocked: false, overtimes: [],
  });
  let shift = newShift();
  const plain = { ...newShift(), scheduleGuid: "s2", outsideScheduleMinutes: 0, earlyOutsideMinutes: 0, lateOutsideMinutes: 0, suggestOvertime: false };
  const requests: { url: string; body: Record<string, any> }[] = [];
  mockModule(require.resolve("../../../shared/api/client"), {
    apiClient: {
      get: async (_url: string, { params: query }: { params: Record<string, string> }) =>
        ({ data: [shift, plain].filter((item) => !query.scheduleGuid || item.scheduleGuid === query.scheduleGuid) }),
      post: async (url: string, body: Record<string, any>) => {
        requests.push({ url, body });
        if (url.endsWith("/preview")) {
          return { data: { previewRevision: `r-${body.minutes}`, minutes: body.minutes, outsideScheduleMinutes: 45, maxMinutes: 240, paidMinutesBefore: 450, paidMinutesAfter: 450 + body.minutes, exceedsPunch: body.minutes > 45, requiresApproval: false } };
        }
        if (url.endsWith("/revoke")) return { data: true };
        const saved = { approvalGuid: "a1", minutes: body.minutes, status: "Approved", reason: body.reason, createdByName: "Mia", createdAt: "2026-12-22T01:00:00Z", isManagerCreated: true };
        shift = { ...shift, suggestOvertime: false, overtimeMinutes: body.minutes, paidMinutes: 450 + body.minutes, overtimes: [saved] };
        return { data: saved };
      },
    },
  });

  const { createRoot } = await import("test-renderer");
  const { ManagerOvertimeScreen } = await import("./ManagerOvertimeScreen");
  const { OvertimeShiftPickerScreen } = await import("./OvertimeShiftPickerScreen");
  const settle = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
  // 输入防抖后才发预览；act 退出时才刷新状态，所以等完防抖还要再等一轮请求。
  const settleInput = async () => { await settle(350); await settle(); };
  const mount = async (Screen: React.ComponentType) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const root = createRoot();
    await act(async () => { root.render(React.createElement(QueryClientProvider, { client }, React.createElement(Screen))); });
    await settle();
    const container = root.container as unknown as { queryAll: (predicate: (node: Node) => boolean) => Node[] };
    const all = (type: string) => container.queryAll((node) => node.type === type);
    return {
      all,
      text: () => all("Text").map(textOf).join("\n"),
      buttons: () => all("Button").map(textOf),
      button: (label: string) => {
        const found = all("Button").find((node) => textOf(node) === label);
        assert.ok(found, `找到按钮「${label}」，现有：${all("Button").map(textOf).join(" / ")}`);
        return found;
      },
      input: (index: number, value: string) => act(async () => { all("TextInput")[index].props.onChangeText(value); }),
      press: (node: Node) => act(async () => { node.props.onPress(); }),
      unmount: () => act(async () => { root.unmount(); client.clear(); }),
    };
  };

  // ───────── 选班次：默认只列超出排班的；选员工后没超出的也列 ─────────
  params = { storeCode: "1042", storeName: "Test Store" };
  let view = await mount(OvertimeShiftPickerScreen);
  const rows = () => view.all("Pressable").filter((node) => textOf(node).includes("排班 09:00"));
  assert.equal(rows().length, 1);
  assert.match(textOf(rows()[0]), /超出排班 45 分钟，不计薪/);
  await view.press(view.all("Pressable").find((node) => textOf(node) === "Sarah Kim")!);
  assert.equal(rows().length, 2);
  await view.press(rows()[1]);
  assert.deepEqual(pushed[0], { pathname: "/(shell)/attendance-overtime", params: { storeCode: "1042", scheduleGuid: "s2", storeName: "Test Store" } });
  await view.unmount();

  // ───────── 创建：默认带打卡超出的分钟；超上限不发预览、不能提交 ─────────
  params = { storeCode: "1042", scheduleGuid: "s1" };
  view = await mount(ManagerOvertimeScreen);
  await settle();
  assert.deepEqual(requests.map((item) => item.body.minutes), [45]);
  assert.match(view.text(), /橙色是超出排班的部分：早到 10 分钟 · 晚走 35 分钟，没有计薪/);
  assert.match(view.text(), /合计 45 分钟/, "早到、晚走之外还能按合计填");
  assert.match(view.text(), /7\.5 h → 8\.25 h/);
  await view.input(0, "4");
  await view.input(1, "1");
  await settleInput();
  assert.equal(requests.length, 1, "4 小时 1 分钟超上限，不发预览");
  assert.match(view.text(), /请填 1 分钟到 4 小时/);
  assert.equal(view.button("创建加班").props.disabled, true);

  // ───────── 可以比打卡多，只提示；分钟刚改、预览没回来时不能提交；原因必填 ─────────
  await view.input(0, "1");
  await view.input(1, "7");
  assert.equal(view.button("创建加班 1 小时 7 分钟").props.disabled, true, "预览没算完不能提交");
  await settleInput();
  assert.match(view.text(), /打卡只超出排班 45 分钟，填的加班比打卡多/);
  await view.press(view.button("创建加班 1 小时 7 分钟"));
  assert.match(view.text(), /请填写加班原因/);
  assert.equal(requests.filter((item) => item.url.endsWith("/overtime")).length, 0);
  await view.input(2, " 收货 ");
  await view.press(view.button("创建加班 1 小时 7 分钟"));
  await settle();
  const saves = requests.filter((item) => item.url.endsWith("/overtime"));
  assert.deepEqual(saves.map((item) => item.body), [{ scheduleGuid: "s1", minutes: 67, reason: "收货", replaceApprovalGuid: undefined, previewRevision: "r-67" }]);

  // ───────── 保存后就是详情；修改带被替换的那条；撤销先确认再返回 ─────────
  assert.match(view.text(), /已生效/);
  assert.match(view.text(), /已算加班 67 分钟/);
  await view.press(view.button("修改"));
  await settle();
  assert.equal(requests.at(-1)?.body.replaceApprovalGuid, "a1");
  assert.ok(view.button("保存为 1 小时 7 分钟"));
  await view.press(view.all("IconButton")[0]);
  await view.press(view.button("撤销加班"));
  assert.equal(requests.some((item) => item.url.endsWith("/revoke")), false, "没确认前不撤销");
  await act(async () => { alerts[0][1].onPress?.(); });
  await settle();
  assert.deepEqual(requests.find((item) => item.url.endsWith("/revoke"))?.body, { approvalGuid: "a1" });
  assert.equal(backs, 1);
  await view.unmount();

  // ───────── 周期锁定：看得到加班，没有修改 / 撤销 ─────────
  shift = { ...shift, canCreateOvertime: false, isPeriodLocked: true };
  view = await mount(ManagerOvertimeScreen);
  assert.match(view.text(), /这个周期已锁定/);
  assert.deepEqual(view.buttons(), []);
  await view.unmount();

  // ───────── 没有权限：只有说明 ─────────
  canReviewAttendance = false;
  view = await mount(ManagerOvertimeScreen);
  assert.match(view.text(), /没有创建加班的权限/);
  await view.unmount();

  console.log("manager-overtime-render.test.ts: ok");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
