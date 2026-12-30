import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import type { DeviceAgentAccess } from "./access";
import { normalizeDeviceAgentDevice } from "./api";
import { deviceAgentKeys } from "./routes";
import type { DeviceAgentDevice } from "./types";

// 丢失模式界面的真实渲染测试：真组件 + 真 hooks + 真规范化，只把 react-native / paper 换成宿主桩、把网络客户端换成记录请求的假客户端。
// 钉住：没权限不请求；标记前先检查、没填全不提交；「知道了」「续期」的提交内容；PIN 点了才取、进后台就从界面上消失。
const DEVICE_ID = "0123456789abcdef0123456789abcdef";
const zh = JSON.parse(readFileSync(resolve(__dirname, "../../locales/zh/screens/deviceAgent.json"), "utf8")) as Record<string, unknown>;
const t = (key: string, options: Record<string, unknown> = {}): string => {
  const value = key.replace(/^deviceAgent:/, "").split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], zh);
  if (typeof value !== "string") throw new Error(`中文语言包缺少键：${key}`);
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ""));
};

type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));
type AlertButton = { text: string; onPress?: () => void };

const agoUtc = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const summary = {
  caseId: 42, status: "OPEN", reasonCode: "STOLEN", markedAtUtc: agoUtc(600), pinAppliedAtUtc: agoUtc(590), lockedAtUtc: agoUtc(590),
  lastContactAtUtc: agoUtc(3), lastReconnectAtUtc: agoUtc(5), reconnectUnacknowledged: true, autoPhoto: true, autoPhotoUntilUtc: agoUtc(-600),
};
const lostCase = {
  ...summary, deviceId: DEVICE_ID, storeCode: "1042", contactPhone: "02 9000 0000", message: "请联系我们", rev: 1, trackLocation: true, pinAvailable: true,
  reconnectCount: 2, markedBy: "sean",
  agent: { state: "ACTIVE", caseId: 42, rev: 1, userUnlocked: true, pinApplied: true, lockInfoApplied: true, service: "RUNNING", intervalSeconds: 120, queued: 0, reportedAtUtc: agoUtc(1) },
  events: [{ id: 1, eventType: "RECONNECTED", actor: "system", detail: "OFFLINE_MINUTES:95", atUtc: agoUtc(5) }],
};
const precheck: Record<string, unknown> = {
  canMarkLost: true, unavailableReason: null, canSetPin: false, lastContactAtUtc: agoUtc(1), network: "STORE", likelyInUse: true,
  autoPhotoAvailable: true, confirmCodeSource: "SERIAL",
};
const NO_ACCESS: DeviceAgentAccess = {
  canView: true, canViewLocation: false, canFindDevice: false, canResetLockPassword: false, canCreateUnlockCode: false,
  canCreateEnrollmentToken: false, canSetKioskOverride: false, canEditPolicy: false, canTakePhoto: false, canViewPhoto: false, canManageLost: false, canViewLostPin: false,
};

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

  const alerts: { title: string; message: string; buttons: AlertButton[] }[] = [];
  const appStateListeners = new Set<(state: string) => void>();
  mockModule("react-native", {
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    Platform: { OS: "ios", select: (values: Record<string, unknown>) => values.ios ?? values.default },
    Alert: { alert: (title: string, message: string, buttons: AlertButton[]) => alerts.push({ title, message, buttons }) },
    AppState: {
      addEventListener: (_: string, listener: (state: string) => void) => {
        appStateListeners.add(listener);
        return { remove: () => appStateListeners.delete(listener) };
      },
    },
    View: host("View"), Pressable: host("Pressable"), ScrollView: host("ScrollView"), ActivityIndicator: host("ActivityIndicator"),
  });
  mockModule("react-native-paper", {
    Text: host("Text"), Icon: host("Icon"), IconButton: host("IconButton"), Button: host("Button"), TextInput: host("TextInput"), HelperText: host("Text"),
  });
  mockModule("expo-linking", { openURL: async () => undefined, canOpenURL: async () => true });
  mockModule(require.resolve("../../shared/i18n/use-app-translation"), { useAppTranslation: () => ({ t, language: "zh" }) });
  mockModule(require.resolve("../../store/auth-store"), { useAuthStore: () => null });
  mockModule(require.resolve("../../components/ui/BusinessSheet"), {
    BusinessSheet: ({ visible, title, children }: { visible: boolean; title: string; children: React.ReactNode }) =>
      visible ? React.createElement("Sheet", { title }, children) : null,
  });

  // 假客户端：按「方法 路径」给响应，记下每个请求
  const requests: { key: string; body?: unknown }[] = [];
  const base = "/device-agent/admin";
  const responses: Record<string, unknown> = {
    [`GET ${base}/devices`]: [],
    [`GET ${base}/devices/${DEVICE_ID}/lost-precheck`]: precheck,
    [`POST ${base}/devices/${DEVICE_ID}/lost`]: lostCase,
    [`GET ${base}/lost-cases/42`]: lostCase,
    [`GET ${base}/lost-cases/42/locations`]: { caseId: 42, items: [], truncated: false },
    [`POST ${base}/lost-cases/42/pin`]: { pin: "48302917", pinAppliedAtUtc: null },
    [`POST ${base}/lost-cases/42/acknowledge`]: { ...lostCase, reconnectUnacknowledged: false },
    [`POST ${base}/lost-cases/42/auto-photo`]: lostCase,
    [`POST ${base}/lost-cases/42/found`]: { ...lostCase, status: "RELEASING" },
    [`POST ${base}/lost-cases/42/force-close`]: { ...lostCase, status: "CLOSED", pinAvailable: false },
  };
  const respond = async (method: string, path: string, body?: unknown) => {
    const key = `${method} ${path}`;
    requests.push(body === undefined ? { key } : { key, body });
    if (!(key in responses)) throw new Error(`没有桩响应：${key}`);
    return { data: responses[key] };
  };
  mockModule(require.resolve("../../shared/api/client"), {
    apiClient: {
      get: (path: string) => respond("GET", path),
      post: (path: string, body?: unknown) => respond("POST", path, body),
    },
  });

  const { createRoot } = await import("test-renderer");
  const { LostCaseSection, MarkLostSection } = await import("./lost-section");

  const flush = async () => {
    for (let index = 0; index < 8; index += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  };
  const keys = (method = "") => requests.map((item) => item.key).filter((key) => key.startsWith(method));
  async function mount(kind: "mark" | "case", device: DeviceAgentDevice, access: Partial<DeviceAgentAccess>) {
    requests.length = 0;
    alerts.length = 0;
    const messages: string[] = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(deviceAgentKeys.devices(), [device]);
    const root = createRoot();
    const props = { device, access: { ...NO_ACCESS, ...access }, t: t as never, onMessage: (message: string) => messages.push(message) };
    await act(async () => {
      root.render(React.createElement(
        QueryClientProvider,
        { client },
        kind === "mark"
          ? React.createElement(MarkLostSection, props)
          : React.createElement(LostCaseSection, { ...props, summary: device.lostCase!, now: Date.now() }),
      ));
    });
    await flush();
    const container = root.container as unknown as { queryAll: (predicate: (node: Node) => boolean) => Node[] };
    const all = (type: string) => container.queryAll((node) => node.type === type);
    const texts = () => all("Text").map(textOf);
    const find = (label: string) => all("Pressable").find((node) => node.props.accessibilityLabel === label || textOf(node).startsWith(label));
    return {
      client,
      messages,
      texts,
      sheets: () => all("Sheet").map((node) => node.props.title as string),
      has: (label: string) => Boolean(find(label)),
      button: (label: string) => {
        const node = find(label);
        assert.ok(node, `找不到「${label}」，现有：${all("Pressable").map(textOf).join(" | ")}`);
        return node;
      },
      press: async (label: string, last = false) => {
        const matches = all("Pressable").filter((node) => node.props.accessibilityLabel === label || textOf(node).startsWith(label));
        const node = last ? matches.at(-1) : matches[0];
        assert.ok(node, `找不到「${label}」`);
        assert.ok(!node.props.disabled, `「${label}」点不了`);
        await act(async () => { node.props.onPress(); });
        await flush();
      },
      type: async (label: string, value: string) => {
        const node = all("TextInput").find((item) => item.props.accessibilityLabel === label);
        assert.ok(node, `找不到输入框「${label}」`);
        await act(async () => { node.props.onChangeText(value); });
      },
      value: (label: string) => all("TextInput").find((item) => item.props.accessibilityLabel === label)?.props.value,
      unmount: async () => {
        await act(async () => { root.unmount(); });
        client.clear();
      },
    };
  }
  const device = (overrides: Record<string, unknown> = {}) =>
    normalizeDeviceAgentDevice({ deviceId: DEVICE_ID, storeCode: "1042", serialNumber: "HA2PLL59", canMarkLost: true, lastHeartbeatAtUtc: agoUtc(1), ...overrides });

  // ───────── 标记入口 ─────────
  {
    const noPermission = await mount("mark", device(), { canViewLostPin: true });
    assert.equal(noPermission.has("标记丢失"), false, "没有丢失模式权限不显示入口");
    await noPermission.unmount();
    const revoked = await mount("mark", device({ revokedAtUtc: agoUtc(1) }), { canManageLost: true });
    assert.equal(revoked.has("标记丢失"), false, "已吊销不显示入口");
    await revoked.unmount();
    const old = await mount("mark", device({ canMarkLost: false, lostUnavailableReason: "NOT_SUPPORTED" }), { canManageLost: true });
    assert.equal(old.button("标记丢失").props.disabled, true);
    assert.ok(old.texts().includes("平板上的管家版本太旧，还不支持丢失模式。"), "置灰时写明原因");
    await old.unmount();
  }

  // ───────── 标记：先检查，红字与多勾的一项，没填全不提交 ─────────
  {
    const view = await mount("mark", device(), { canManageLost: true, canTakePhoto: true });
    assert.deepEqual(keys(), [], "没点开不检查");
    await view.press("标记丢失");
    assert.deepEqual(view.sheets(), ["标记丢失"]);
    assert.deepEqual(keys(), [`GET ${base}/devices/${DEVICE_ID}/lost-precheck`]);
    assert.ok(view.texts().includes("这台平板此刻在门店网络上，很可能正在使用。"));
    assert.ok(view.texts().includes("这台平板设不了锁屏 PIN，标记后只能定位，锁不住。"));

    await view.press("标记丢失", true);
    assert.deepEqual(keys("POST"), [], "没填全不提交");
    for (const text of ["请选一个理由", "请填联系电话", "后 4 位不对，请核对是不是这台平板", "平板很可能正在使用，请先勾选上面这一句", "请先勾选上面这一句"]) {
      assert.ok(view.texts().includes(text), `要指出：${text}`);
    }

    // 先勾自动拍照，再改成「员工未归还」：自动拍照置灰，提交时也不带
    await view.press("疑似被盗");
    await view.press("重新联网后自动拍照");
    await view.press("我确认这台平板很可能已不在员工手里");
    await view.press("员工未归还");
    assert.equal(view.button("重新联网后自动拍照").props.disabled, true);
    assert.ok(view.texts().includes("这台平板设不了锁屏 PIN，「员工未归还」又不定位：标记后既锁不住，也找不到位置。"));
    await view.type("联系电话", "0412 345 678");
    await view.type("输入序列号后 4 位", "ll59");
    await view.press("我已和门店确认过");
    await view.press("我知道平板会立刻锁上");
    await view.press("标记丢失", true);
    const posted = requests.find((item) => item.key.startsWith("POST"));
    assert.equal(posted?.key, `POST ${base}/devices/${DEVICE_ID}/lost`);
    const body = posted?.body as Record<string, unknown>;
    assert.deepEqual(
      [body.reasonCode, body.contactPhone, body.autoPhoto, body.acknowledgedAutoPhoto, body.serialLast4, body.acknowledged, body.acknowledgedInStore],
      ["NOT_RETURNED", "0412 345 678", false, false, "LL59", true, true],
    );
    assert.ok(String(body.message).startsWith("This tablet belongs to the store."), "主后台没给文字时，也按理由用默认留言");
    assert.deepEqual(view.sheets(), [], "标记成功先关弹层");
    assert.deepEqual(view.messages, ["已标记丢失，等平板确认"]);
    await view.unmount();
  }

  // ───────── 标记：按策略预填电话和留言，人改过的不动 ─────────
  {
    precheck.notice = {
      contactPhone: "1300 123 456",
      lost: { titleEn: "Lost", titleZh: "丢失", message: "报失留言" },
      notReturned: { titleEn: "Return me", titleZh: "请归还", message: "归还留言" },
    };
    const view = await mount("mark", device(), { canManageLost: true });
    await view.press("标记丢失");
    assert.deepEqual([view.value("联系电话"), view.value("锁屏留言")], ["1300 123 456", "报失留言"]);
    await view.press("员工未归还");
    assert.equal(view.value("锁屏留言"), "归还留言", "没改过的留言跟着理由换");
    assert.ok(view.texts().some((text) => text.includes("大标题是「Return me」「请归还」")), "写明平板上的大标题");
    await view.type("锁屏留言", "自己写的");
    await view.type("联系电话", "");
    await view.press("疑似被盗");
    assert.deepEqual([view.value("联系电话"), view.value("锁屏留言")], ["", "自己写的"], "改过、清空过的不再预填");
    await view.unmount();
    delete precheck.notice;
  }

  // ───────── 案件：只能看状态的人不请求案件、轨迹、PIN ─────────
  const lostDevice = device({ canMarkLost: false, lostCase: summary });
  {
    const view = await mount("case", lostDevice, {});
    assert.deepEqual(keys(), [], "没有权限一个请求都不发");
    assert.ok(view.texts().includes("平板重新联网了"), "能看查找设备的人都看得到丢失状态");
    assert.ok(view.texts().includes("你的账号没有「丢失模式（受管平板）」权限，只能看到状态。"));
    for (const label of ["知道了", "看解锁 PIN", "已找回", "改留言和电话", "看轨迹", "自动拍照续期"]) assert.equal(view.has(label), false, `不该有「${label}」`);
    await view.unmount();
  }

  // ───────── 案件：知道了、续期先确认、轨迹点开才取、时间线 ─────────
  {
    const view = await mount("case", lostDevice, { canManageLost: true, canTakePhoto: true, canViewLocation: true });
    assert.deepEqual(keys(), [`GET ${base}/lost-cases/42`], "进页面只取案件");
    assert.equal(view.has("看解锁 PIN"), false, "能标记不等于能看 PIN");
    assert.ok(view.texts().includes("02 9000 0000") && view.texts().includes("请联系我们"));
    await view.press("看轨迹");
    assert.ok(keys().includes(`GET ${base}/lost-cases/42/locations`));
    assert.ok(view.texts().includes("标记后还没有位置记录"));
    await view.press("看时间线（1）");
    assert.ok(view.texts().includes("断开了 95 分钟"));

    await view.press("自动拍照续期");
    assert.equal(keys("POST").length, 0, "续期先弹确认，不直接提交");
    assert.equal(alerts[0].message, "我确认这台平板很可能已不在员工手里，自动拍照只用于找回它。");
    await act(async () => { alerts[0].buttons.at(-1)?.onPress?.(); });
    await flush();
    assert.deepEqual(requests.find((item) => item.key.endsWith("/auto-photo"))?.body, { action: "extend", acknowledged: true });

    await view.press("知道了");
    assert.ok(keys("POST").includes(`POST ${base}/lost-cases/42/acknowledge`));
    assert.deepEqual(view.messages, ["已续期 72 小时", "已记下，列表不再标红"]);

    await view.press("已找回");
    await view.press("解除丢失模式");
    assert.ok(view.texts().includes("请选一个理由"));
    await view.press("误标");
    await view.press("解除丢失模式");
    assert.deepEqual(requests.find((item) => item.key.endsWith("/found"))?.body, { reasonCode: "MISTAKEN", note: null });
    assert.equal(view.messages.at(-1), "已提交，平板联网后解除");
    await view.unmount();
  }

  // ───────── 等平板确认：只剩强制结案，要写原因并勾一次；丢失中没有这个按钮 ─────────
  {
    const open = await mount("case", lostDevice, { canManageLost: true });
    assert.equal(open.has("强制结案"), false, "丢失中要先点「已找回」");
    await open.unmount();

    const caseKey = `GET ${base}/lost-cases/42`;
    responses[caseKey] = { ...lostCase, status: "RELEASING" };
    const releasing = device({ canMarkLost: false, lostCase: { ...summary, status: "RELEASING" } });
    const readonly = await mount("case", releasing, {});
    assert.equal(readonly.has("强制结案"), false, "没有丢失模式权限看不到");
    await readonly.unmount();

    const view = await mount("case", releasing, { canManageLost: true });
    for (const label of ["已找回", "改留言和电话"]) assert.equal(view.has(label), false, `不该有「${label}」`);
    await view.press("强制结案");
    assert.deepEqual(view.sheets(), ["强制结案？"]);
    assert.ok(view.texts().some((text) => text.startsWith("结案会删掉解锁 PIN")), "先说清楚 PIN 会没");
    await view.press("强制结案", true);
    assert.ok(view.texts().includes("请写明为什么不等平板确认") && view.texts().includes("请先勾选上面这一句"));
    assert.equal(keys("POST").length, 0, "没填全不提交");
    await view.type("为什么不等平板确认", " 已吊销 ");
    await view.press("平板已经解锁，或者不再需要解锁");
    await view.press("强制结案", true);
    assert.deepEqual(requests.find((item) => item.key.endsWith("/force-close"))?.body, { note: "已吊销", acknowledged: true });
    assert.deepEqual(view.messages, ["已强制结案"]);
    assert.equal(view.client.getQueryData<DeviceAgentDevice[]>(deviceAgentKeys.devices())?.[0]?.lostCase ?? null, null, "列表立刻不再显示丢失");
    await view.unmount();
    responses[caseKey] = lostCase;
  }

  // ───────── 自动拍照：没有 TakePhoto 也能停止、不能续期；已经停了的两个都没有 ─────────
  {
    const view = await mount("case", lostDevice, { canManageLost: true });
    assert.equal(view.has("自动拍照续期"), false, "续期要有拍照权限");
    await view.press("停止自动拍照");
    assert.equal(keys("POST").length, 0, "停止也先弹确认");
    await act(async () => { alerts[0].buttons.at(-1)?.onPress?.(); });
    await flush();
    assert.deepEqual(requests.find((item) => item.key.endsWith("/auto-photo"))?.body, { action: "stop", acknowledged: false });
    assert.deepEqual(view.messages, ["已停止自动拍照"]);
    await view.unmount();

    const caseKey = `GET ${base}/lost-cases/42`;
    responses[caseKey] = { ...lostCase, autoPhoto: false };
    const stopped = await mount("case", lostDevice, { canManageLost: true });
    assert.equal(stopped.has("停止自动拍照") || stopped.has("自动拍照续期"), false, "已停止、又没有拍照权限：没有按钮");
    await stopped.unmount();
    const canResume = await mount("case", lostDevice, { canManageLost: true, canTakePhoto: true });
    assert.equal(canResume.has("停止自动拍照"), false);
    assert.equal(canResume.has("自动拍照续期"), true, "停了还能续期");
    await canResume.unmount();
    responses[caseKey] = lostCase;
  }

  // ───────── 解锁 PIN：点了才取；进后台立刻从界面消失；不进查询缓存 ─────────
  {
    const view = await mount("case", lostDevice, { canViewLostPin: true });
    const pinKey = `POST ${base}/lost-cases/42/pin`;
    await view.press("看解锁 PIN");
    assert.deepEqual(view.sheets(), ["解锁 PIN"]);
    assert.equal(keys().includes(pinKey), false, "打开弹层不等于看 PIN");
    await view.press("显示 PIN");
    assert.deepEqual(keys().filter((key) => key === pinKey).length, 1);
    const shown = () => view.texts().some((text) => text.replace(/\s/g, "").includes("48302917"));
    assert.equal(shown(), true);
    assert.ok(view.texts().includes("平板还没回报设上这个 PIN，可能还不能用。"));
    assert.equal(JSON.stringify(view.client.getQueryCache().getAll().map((query) => query.state)).includes("48302917"), false, "PIN 不进查询缓存");
    assert.equal(appStateListeners.size, 1);
    await act(async () => { appStateListeners.forEach((listener) => listener("inactive")); });
    assert.equal(shown(), false, "进后台立刻清");
    assert.ok(view.texts().includes("PIN 已隐藏。"));
    await view.press("再看一次");
    assert.equal(keys().filter((key) => key === pinKey).length, 2, "再看重新向主后台要（再记一条）");
    await view.unmount();
    assert.equal(appStateListeners.size, 0, "离开页面不留监听");
  }

  console.log("device-agent lost-section-render ok");
}

void run().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
