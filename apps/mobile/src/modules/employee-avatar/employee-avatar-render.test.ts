import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AvatarCheck, AvatarReviewItem, MyAvatar } from "./types";

// 拍半身照、我的头像、审核头像的真实渲染测试：真组件、真 react-query，只把 react-native / 相机 / 网络 / 导航换成桩。
// 钉住：没过检查不能提交，连续三次才出现「交给店长看」；照片没显示出来不能通过；没选原因不能退回；别人先审了要重新取。
const zh = JSON.parse(readFileSync(resolve(__dirname, "../../locales/zh/screens/employeeAvatar.json"), "utf8")) as Record<string, unknown>;
const t = (key: string, options: Record<string, unknown> = {}): string => {
  if (key.startsWith("common:")) return key;
  const value = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], zh);
  if (typeof value !== "string") throw new Error(`中文语言包缺少键：${key}`);
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ""));
};
type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));
const SUBMISSION = "0f8fad5b-d9cb-469f-a165-70867728950e";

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
  const visits: string[] = [];
  mockModule("react-native", {
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1, absoluteFill: {} },
    Platform: { OS: "ios", select: (values: Record<string, unknown>) => values.ios ?? values.default },
    Alert: { alert: (_title: string, _message: string, buttons: (typeof alerts)[number]) => alerts.push(buttons) },
    Linking: { openSettings: () => undefined },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    View: host("View"), Pressable: host("Pressable"), ScrollView: host("ScrollView"), KeyboardAvoidingView: host("View"), Image: host("Image"),
  });
  mockModule("react-native-paper", {
    Text: host("Text"), Button: host("Button"), IconButton: host("IconButton"), Icon: () => null, TouchableRipple: host("Pressable"),
    ActivityIndicator: host("ActivityIndicator"), Snackbar: () => null, TextInput: Object.assign(host("TextInput"), { Icon: () => null }),
  });
  mockModule("react-native-safe-area-context", { SafeAreaView: host("View") });
  mockModule("expo-status-bar", { StatusBar: () => null });
  const CameraView = React.forwardRef((props: { onCameraReady: () => void }, ref) => {
    React.useImperativeHandle(ref, () => ({ takePictureAsync: async () => ({ uri: "file://shot.jpg" }) }), []);
    return React.createElement("Camera", props);
  });
  CameraView.displayName = "CameraView";
  mockModule("expo-camera", {
    useCameraPermissions: () => [{ granted: true, canAskAgain: true }, async () => undefined],
    CameraView,
  });
  const router = { canGoBack: () => true, back: () => visits.push("back"), push: (href: string) => visits.push(href), replace: (href: string) => visits.push(href), dismissTo: (href: string) => visits.push(href) };
  mockModule("expo-router", { useRouter: () => router, useLocalSearchParams: () => ({ id: SUBMISSION }), useFocusEffect: () => undefined });
  mockModule(require.resolve("../../shared/i18n/use-app-translation"), { useAppTranslation: () => ({ t, language: "zh" }) });
  mockModule(require.resolve("../../components/ui/BusinessSheet"), {
    BusinessSheet: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => React.createElement("Sheet", null, children, footer),
  });
  mockModule(require.resolve("../../components/ui/EmptyState"), { EmptyState: ({ title }: { title: string }) => React.createElement("Text", null, title) });
  mockModule(require.resolve("../people/ui"), {
    PEOPLE_TONES: new Proxy({}, { get: () => ({ fg: "#000", bg: "#fff" }) }),
    PeopleTag: ({ label }: { label: string }) => React.createElement("Text", null, label),
  });
  mockModule(require.resolve("./review-list-screen"), { useLeaveReviews: () => router.back });
  mockModule(require.resolve("./illustrations"), { Example: () => null, Viewfinder: () => null, EXAMPLES: {} });
  mockModule(require.resolve("./photo"), { prepareCapturedPhoto: async () => ({ previewUri: "file://shot.jpg", bytes: new ArrayBuffer(2) }) });
  const refreshed: string[][] = [];
  mockModule(require.resolve("./avatar-photo"), { avatarThumbnails: { refresh: (...args: string[]) => refreshed.push(args) }, AvatarPhoto: () => null });
  const stored = new Map<string, string>();
  mockModule(require.resolve("../../shared/storage/async-storage"), {
    AppAsyncStorage: { getString: async (key: string) => stored.get(key) ?? null, setString: async (key: string, value: string) => void stored.set(key, value) },
  });
  const session = { isAuthenticated: true, sessionKind: "account", user: { userGUID: "me" }, access: { hasPermission: () => true }, iosReviewOfflineGuardActive: false };
  mockModule(require.resolve("../../store/auth-store"), { useAuthStore: (select: (state: typeof session) => unknown) => select(session) });
  mockModule(require.resolve("../identity-admin/user-hooks"), { useIdentitySession: () => ({ allowed: true, actorKey: "me" }) });

  const none: MyAvatar = {
    enabled: true, status: "None", dueAt: "2020-01-10T00:00:00Z", hasCurrent: false, currentThumbUrl: null, currentPhotoUrl: null,
    pendingPhotoUrl: null, submittedAt: null, decidedAt: null, decidedByName: null, rejectReason: null, rejectNote: null,
  };
  const waiting: MyAvatar = { ...none, status: "Pending", pendingPhotoUrl: "https://example.test/p.jpg", submittedAt: "2026-12-26T00:00:00Z" };
  let mine = none;
  let check: AvatarCheck = { passed: false, autoChecked: true, issues: ["TooFar"], thumbUri: null };
  let review: AvatarReviewItem = {
    id: SUBMISSION, userGuid: "amy", name: "Amy", storeNames: ["TestStore"], status: "Pending", submittedAt: "2026-12-26T00:00:00Z",
    autoChecked: true, checkIssues: [], thumbUrl: "https://example.test/t.jpg", photoUrl: "https://example.test/p.jpg", currentPhotoUrl: null,
  };
  const calls: unknown[][] = [];
  let failWith: string | null = null;
  const decide = async (...args: unknown[]) => {
    calls.push(args);
    if (failWith) throw Object.assign(new Error(failWith), { response: { data: { errorCode: failWith } } });
  };
  mockModule(require.resolve("./api"), {
    employeeAvatarApi: {
      getMine: async () => mine,
      check: async () => check,
      submit: async (_photo: unknown, forceReview: boolean) => { calls.push(["submit", forceReview]); return waiting; },
      withdraw: async () => { calls.push(["withdraw"]); return none; },
      removeCurrent: async () => { calls.push(["remove"]); return none; },
      getReview: async () => review,
      approve: (id: string) => decide("approve", id),
      reject: (...args: unknown[]) => decide("reject", ...args),
    },
  });

  const { createRoot } = await import("test-renderer");
  const { EmployeeAvatarCaptureScreen } = await import("./capture-screen");
  const { AvatarReminderCard } = await import("./reminder-card");
  const { MyAvatarCard } = await import("./my-avatar-card");
  const { AvatarReviewDetailScreen } = await import("./review-detail-screen");

  const flush = () => act(async () => { for (let index = 0; index < 5; index += 1) await new Promise((done) => setTimeout(done, 0)); });
  const mount = async (element: React.ReactElement) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const root = createRoot({ textComponentTypes: ["Text", "Button"] } as never);
    await act(async () => root.render(React.createElement(QueryClientProvider, { client }, element)));
    await flush();
    const all = () => {
      const found: Node[] = [];
      const walk = (node: Node | string) => {
        if (typeof node === "string") return;
        found.push(node);
        node.children.forEach(walk);
      };
      walk(root.container as unknown as Node);
      return found;
    };
    const text = () => textOf(root.container as unknown as Node);
    const button = (label: string) => all().find((node) => ["Button", "Pressable"].includes(node.type) && (textOf(node) === label || node.props.accessibilityLabel === label));
    const press = async (label: string) => {
      const target = button(label);
      assert.ok(target, `找不到按钮：${label}\n${text()}`);
      assert.ok(!target.props.disabled, `按钮不能点：${label}`);
      await act(async () => target.props.onPress());
      await flush();
    };
    return { all, text, button, press, unmount: () => act(async () => root.unmount()) };
  };

  // 过期的提醒一直在，不能收起
  const reminder = await mount(React.createElement(AvatarReminderCard));
  assert.match(reminder.text(), /还没有本人半身照/);
  assert.equal(reminder.button("明天再提醒"), undefined);
  await reminder.press("现在拍");
  assert.equal(visits.pop(), "/(shell)/employee-avatar");
  await reminder.unmount();

  // 拍摄：先看要求 → 拍 → 没过不能提交，第三次才能直接交给店长
  const capture = await mount(React.createElement(EmployeeAvatarCaptureScreen));
  assert.match(capture.text(), /不会拿去做人脸比对/);
  await capture.press("打开相机");
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await act(async () => capture.all().find((node) => node.type === "Camera")!.props.onCameraReady());
    await capture.press("拍照");
    assert.match(capture.text(), /离得太远/);
    assert.equal(capture.button("提交审核"), undefined);
    assert.equal(Boolean(capture.button("一直不通过？直接交给店长看")), attempt === 3);
    if (attempt < 3) await capture.press("重拍");
  }
  await capture.press("一直不通过？直接交给店长看");
  assert.deepEqual(calls.pop(), ["submit", true]);
  assert.equal(visits.pop(), "/(shell)/employee-profile");
  await capture.unmount();

  // 看过要求的下次直接进相机；通过了就能正常提交
  check = { passed: true, autoChecked: true, issues: [], thumbUri: "data:image/jpeg;base64,AAA" };
  const again = await mount(React.createElement(EmployeeAvatarCaptureScreen));
  await act(async () => again.all().find((node) => node.type === "Camera")!.props.onCameraReady());
  await again.press("拍照");
  assert.match(again.text(), /自动检查通过/);
  await again.press("提交审核");
  assert.deepEqual(calls.pop(), ["submit", false]);
  await again.unmount();

  // 我的头像：审核中能撤回，要先确认；被退回写明原因和留言
  const card = await mount(React.createElement(MyAvatarCard, { mine: waiting }));
  await card.press("撤回");
  assert.equal(calls.length, 0, "确认之前不发请求");
  await act(async () => alerts.pop()!.at(-1)!.onPress!());
  await flush();
  assert.deepEqual(calls.pop(), ["withdraw"]);
  await card.unmount();
  const returned = await mount(React.createElement(MyAvatarCard, { mine: { ...none, status: "Rejected", rejectReason: "FaceCovered", rejectNote: "请摘下墨镜", decidedByName: "Olivia" } }));
  assert.match(returned.text(), /遮住了脸.*Olivia.*请摘下墨镜/);
  assert.equal(returned.button("撤下头像"), undefined);
  await returned.unmount();
  // 换的那张被退回，同事还看得到旧的：旧的仍然能撤下
  const replaced = await mount(React.createElement(MyAvatarCard, { mine: { ...none, status: "Rejected", rejectReason: "Other", hasCurrent: true, currentPhotoUrl: "https://example.test/c.jpg" } }));
  await replaced.press("撤下头像");
  await act(async () => alerts.pop()!.at(-1)!.onPress!());
  await flush();
  assert.deepEqual(calls.pop(), ["remove"]);
  await replaced.unmount();
  mine = { ...none, enabled: false };
  const closed = await mount(React.createElement(EmployeeAvatarCaptureScreen));
  assert.match(closed.text(), /还没对你开放/);
  await closed.unmount();

  // 审核：照片没显示出来不能通过
  const detail = await mount(React.createElement(AvatarReviewDetailScreen));
  const image = () => detail.all().find((node) => node.type === "Image")!;
  assert.equal(detail.button("通过")!.props.disabled, true, "还在加载时也不能通过");
  await act(async () => image().props.onLoad());
  assert.equal(detail.button("通过")!.props.disabled, false);
  await act(async () => image().props.onError());
  assert.equal(detail.button("通过")!.props.disabled, true);
  await detail.press("照片没显示出来，重新加载");
  await act(async () => image().props.onLoad());
  // 别人先审了：提示并重新取，按钮消失
  failWith = "AVATAR_CONFLICT";
  review = { ...review, status: "Approved" };
  await detail.press("通过");
  assert.deepEqual(calls.pop(), ["approve", SUBMISSION]);
  assert.match(detail.text(), /已经处理过/);
  assert.equal(detail.button("通过"), undefined);
  await detail.unmount();

  // 退回：没选原因不能退回；成功后刷新这个人的小头像并回到列表
  failWith = null;
  review = { ...review, status: "Pending" };
  visits.length = 0;
  const rejecting = await mount(React.createElement(AvatarReviewDetailScreen));
  await rejecting.press("退回");
  assert.equal(rejecting.button("退回并通知")!.props.disabled, true);
  await rejecting.press("不是本人");
  await rejecting.press("退回并通知");
  assert.deepEqual(calls.pop(), ["reject", SUBMISSION, "NotSelf", ""]);
  assert.deepEqual(refreshed.at(-1), ["me", "amy"]);
  assert.deepEqual(visits, ["back"]);
  await rejecting.unmount();
}

void run().then(
  () => console.log("employee-avatar-render.test: ok"),
  (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  },
);
