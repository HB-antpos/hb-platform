import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { normalizeDeviceAgentDevice } from "./api";

// 收银端 ID 的真实渲染测试：真的列表页、真的「状态」页签、真的「设备管理」页，只把 react-native / paper / 路由换成桩、把取数 hooks 换成造的数据。
// 钉住：卡片上写什么、按收银端 ID 能搜到；详情点 ID 打开「设备管理」，那一页清掉旧筛选只按这个 ID 查，用完把参数去掉。
const zh = (screen: string) => JSON.parse(readFileSync(resolve(__dirname, `../../locales/zh/screens/${screen}.json`), "utf8")) as Record<string, unknown>;
const messages: Record<string, Record<string, unknown>> = { deviceAgent: zh("deviceAgent"), deviceManagement: zh("deviceManagement") };
const translator = (namespace: string) => (key: string, options: Record<string, unknown> = {}): string => {
  const [scope, path] = key.includes(":") ? key.split(":") : [namespace, key];
  if (scope === "common") return key;
  const read = (name: string) => name.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages[scope]);
  const value = read(path) ?? read(`${path}_other`); // 带数量的文案只有复数键
  if (typeof value !== "string") throw new Error(`中文语言包缺少键：${key}`);
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ""));
};
const t = translator("deviceAgent");

type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));
const agoUtc = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const device = (deviceId: string, register: Record<string, unknown> | null, overrides: Record<string, unknown> = {}) =>
  normalizeDeviceAgentDevice({
    deviceId, storeCode: "1042", serialNumber: `SN-${deviceId}`, manufacturer: "LENOVO", lastHeartbeatAtUtc: agoUtc(1), isDeviceOwner: true,
    cashierRegister: register, ...overrides,
  });
const ok = { deviceCode: "POS_1042_0713", state: "OK", storeCode: "1042", online: true, reportedAtUtc: agoUtc(10) };
const mismatch = { deviceCode: "POS_1017_0211", state: "STORE_MISMATCH", needsAttention: true, storeCode: "1017" };
const tooOld = { state: "APP_TOO_OLD", installedAppVersionCode: 20, minimumAppVersionCode: 22 };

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
  type ListProps = { data: unknown[]; renderItem: (info: { item: unknown }) => React.ReactNode; ListHeaderComponent?: React.ReactNode; ListEmptyComponent?: React.ReactNode };
  const FlatList = ({ data, renderItem, ListHeaderComponent, ListEmptyComponent }: ListProps) =>
    React.createElement(React.Fragment, null, ListHeaderComponent, data.length
      ? data.map((item, index) => React.createElement(React.Fragment, { key: index }, renderItem({ item })))
      : ListEmptyComponent);
  mockModule("react-native", {
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    Platform: { OS: "ios", select: (values: Record<string, unknown>) => values.ios ?? values.default },
    Alert: { alert: nothing },
    FlatList, RefreshControl: nothing, View: host("View"), Pressable: host("Pressable"), ScrollView: host("ScrollView"), TextInput: host("TextInput"),
    ActivityIndicator: nothing,
  });
  mockModule("react-native-paper", {
    Text: host("Text"), Icon: nothing, IconButton: nothing, Button: nothing, ActivityIndicator: nothing, Snackbar: nothing, SegmentedButtons: nothing,
    Searchbar: host("Searchbar"), TextInput: host("TextInput"), HelperText: host("Text"),
  });
  mockModule("react-native-safe-area-context", { SafeAreaView: host("View") });

  // 路由桩：记下跳转地址；setParams 像真的一样改当前参数
  const pushed: string[] = [];
  let params: Record<string, string | undefined> = {};
  const router = {
    push: (href: string) => pushed.push(href),
    setParams: (next: Record<string, string | undefined>) => { params = { ...params, ...next }; },
    canGoBack: () => true, back: nothing, replace: nothing,
  };
  mockModule("expo-router", { useRouter: () => router, useLocalSearchParams: () => params });
  mockModule(require.resolve("../../shared/i18n/use-app-translation"), {
    useAppTranslation: (namespace: string | string[]) => ({ t: translator(Array.isArray(namespace) ? namespace[0] : namespace), language: "zh" }),
  });
  mockModule(require.resolve("../../components/ui/BusinessSheet"), { BusinessSheet: nothing });

  const devices = [
    device("ok", ok),
    device("mismatch", mismatch, { storeCode: "1028" }),
    device("old-app", tooOld),
    device("old-server", null),
    device("revoked", { deviceCode: "POS_1042_0047", state: "REVOKED" }, { revokedAtUtc: agoUtc(5) }),
  ];
  mockModule(require.resolve("./hooks"), {
    useDeviceAgentAccess: () => ({ canView: true }),
    useDeviceAgentDevices: () => ({ data: devices }),
    useMinuteClock: () => Date.now(),
  });
  // 列表顶部的「策略」入口与这里无关
  mockModule(require.resolve("./policy-hooks"), { useDeviceAgentPolicy: () => ({ data: null }) });
  mockModule(require.resolve("./policy-entry"), { DeviceAgentPolicyEntry: nothing });

  const { createRoot } = await import("test-renderer");
  const mount = async (element: React.ReactElement) => {
    const root = createRoot();
    await act(async () => { root.render(element); });
    const container = root.container as unknown as { queryAll: (predicate: (node: Node) => boolean) => Node[] };
    const all = (type: string) => container.queryAll((node) => node.type === type);
    return {
      all,
      texts: () => all("Text").map(textOf),
      rerender: async (next: React.ReactElement) => { await act(async () => { root.render(next); }); },
      unmount: async () => { await act(async () => { root.unmount(); }); },
    };
  };

  // ───────── 列表卡片与搜索 ─────────
  {
    const { DeviceAgentListScreen } = await import("./list-screen");
    const view = await mount(React.createElement(DeviceAgentListScreen));
    const cards = () => view.all("Pressable").filter((node) => textOf(node).includes("序列号")).map((node) => ({ text: textOf(node), label: node.props.accessibilityLabel as string }));
    const [first, second, third, fourth, last] = cards();
    assert.ok(first.text.indexOf("POS_1042_0713收银在线") < first.text.indexOf("序列号"), "收银端排在序列号上面");
    assert.ok(first.text.includes("POS_1042_0713收银在线"));
    assert.ok(first.label.includes("POS_1042_0713 收银在线"), "读屏也念收银端 ID");
    assert.ok(second.text.includes("POS_1017_0211收银端门店不一致"));
    assert.ok(second.text.includes("需处理"), "收银端登记有问题，这台算需处理");
    assert.ok(third.text.includes("收银端还没报上来") && !third.text.includes("需处理"), "没报上来不算需处理");
    assert.ok(!fourth.text.includes("收银端"), "旧版主后台没有这一项：不显示");
    assert.ok(last.text.includes("POS_1042_0047吊销前最后一次报的"));

    const search = view.all("TextInput")[0];
    assert.equal(search.props.placeholder, "搜收银端 ID 或序列号");
    await act(async () => { search.props.onChangeText("pos_1017"); });
    assert.deepEqual(cards().map((card) => card.text.includes("POS_1017_0211")), [true]);
    await act(async () => { view.all("TextInput")[0].props.onChangeText("sn-old-app"); });
    assert.deepEqual(cards().map((card) => card.text.includes("SN-old-app")), [true], "序列号照样能搜");
    await view.unmount();
  }

  // ───────── 详情「状态」页签 ─────────
  const { StatusTab } = await import("./status-tab");
  const statusTab = (index: number) => React.createElement(StatusTab, { device: devices[index], policyVersion: null, now: Date.now(), t: t as never });
  {
    const view = await mount(statusTab(0));
    const texts = view.texts();
    assert.ok(texts.indexOf("收银端 ID") >= 0 && texts.indexOf("收银端 ID") < texts.indexOf("门店"), "收银端 ID 是第一行");
    assert.ok(texts.includes("收银在线，登记已启用"));
    assert.ok(texts.some((text) => /^收银 App .+ 报给管家$/.test(text)));
    const link = view.all("Pressable").find((node) => node.props.accessibilityRole === "link");
    assert.ok(link);
    await act(async () => { link.props.onPress(); });
    assert.deepEqual(pushed, ["/device-management?keyword=POS_1042_0713"]);

    await view.rerender(statusTab(1));
    assert.ok(view.texts().includes("收银端登记在 1017 店，平板在管家里是 1028 店。哪边错了就改哪边：平板去网页端「改门店」，收银端在收银 App 里换店。"));
    await view.rerender(statusTab(2));
    assert.ok(view.texts().includes("还没报上来。收银 App 现在是 20，22 起才会报。"));
    assert.equal(view.all("Pressable").length, 0, "没有 ID 就没有可点的");
    await view.rerender(statusTab(4));
    assert.ok(view.texts().includes("POS_1042_0047"));
    assert.equal(view.all("Pressable").length, 0, "已吊销的只是历史，不能点");
    await view.unmount();
  }

  // ───────── 「设备管理」页：按带来的 ID 查，清掉旧筛选，用完去掉参数 ─────────
  {
    const queries: Record<string, unknown>[] = [];
    const idle = { data: undefined, isLoading: false, isFetching: false, isError: false, refetch: async () => undefined };
    mockModule(require.resolve("../device-management/hooks"), {
      useDeviceManagementDevices: (query: Record<string, unknown>, enabled: boolean) => {
        if (enabled) queries.push(query);
        return idle;
      },
      useAppDeviceStatuses: () => idle, useAppDeviceStatusSummary: () => idle, useAppVersionDistribution: () => idle, useDeviceVersionSummary: () => idle,
      usePendingDeviceCount: () => ({ data: 2 }), usePosApiEntryPreferredModes: () => idle,
      useDeviceManagementMutations: () => ({ activateMutation: {}, disableMutation: {}, lockMutation: {} }),
    });
    mockModule(require.resolve("../shop/use-stores"), { useStores: () => ({ stores: [], isLoading: false }) });
    const access = { canViewDeviceRegistration: true, canManageDeviceRegistration: false, hasPermission: () => true };
    mockModule(require.resolve("../../store/auth-store"), { useAuthStore: (selector: (state: object) => unknown) => selector({ access, user: null }) });
    mockModule(require.resolve("../device-management/admin-sheets"), { ActivationCodePanel: nothing, DeviceEditSheet: nothing, EmergencyLoginSheet: nothing });
    mockModule(require.resolve("../device-management/pos-api-entry-panel"), { PosApiEntryPanel: nothing });
    mockModule(require.resolve("../device-management/pos-api-entry-usage-panel"), { PosApiEntryUsagePanel: nothing });
    mockModule(require.resolve("../app-downloads/ui"), { TerminalNav: host("TerminalNav") });
    mockModule(require.resolve("../../components/ui/StorePickerModal"), { StorePickerModal: nothing });
    mockModule(require.resolve("../../components/ui/EmptyState"), { EmptyState: nothing });
    mockModule(require.resolve("../../components/device-management/DeviceCards"), { AppDeviceCard: nothing, RegisteredDeviceCard: nothing });
    mockModule(require.resolve("../../components/device-management/DeviceFilterSheets"), { AppFilterSheet: nothing, RegisteredFilterSheet: nothing, VersionPickerSheet: nothing });
    mockModule(require.resolve("../../components/device-management/VersionDistribution"), { AppVersionDistributionCard: nothing, RegisteredVersionDistribution: nothing });
    const { default: DeviceManagementScreen } = await import("../../../app/(shell)/device-management");
    const linkTo = (href: string) => { params = Object.fromEntries(new URL(href, "app://x").searchParams); };
    const screen = () => React.createElement(DeviceManagementScreen);

    linkTo(pushed[0]);
    const view = await mount(screen());
    const keyword = () => [queries.at(-1)?.keyword, view.all("Searchbar")[0]?.props.value];
    assert.deepEqual(keyword(), ["POS_1042_0713", "POS_1042_0713"]);
    assert.equal(params.keyword, undefined, "用完就把参数去掉");

    // 之后自己改搜索词、加筛选、切页签：不会被带来的 ID 盖回去
    await act(async () => { view.all("Searchbar")[0].props.onClearIconPress(); });
    await act(async () => { view.all("Pressable").find((node) => textOf(node) === t("deviceManagement:messages.pendingBannerAction"))?.props.onPress(); });
    assert.equal(queries.at(-1)?.keyword, undefined);
    assert.notEqual(queries.at(-1)?.status, undefined, "已按待确认筛");
    await act(async () => { view.all("TerminalNav")[0].props.onChange("appUsage"); });

    // 页面还开着，又点同一个 ID：照样切回设备注册、清掉待确认筛选、按 ID 查
    linkTo(pushed[0]);
    await view.rerender(screen());
    assert.deepEqual(keyword(), ["POS_1042_0713", "POS_1042_0713"]);
    assert.equal(queries.at(-1)?.status, undefined, "旧筛选要清掉，否则可能搜不到");
    assert.equal(params.keyword, undefined);
    await view.unmount();
  }

  console.log("device-agent register-render ok");
}

void run().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
