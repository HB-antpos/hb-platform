import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// 录入计入工时、补工时、迟到早退记录的真实渲染测试：真组件、真 react-query，只把 react-native / paper / 网络换成桩。
// 钉住：保存带当前预览版本号；原因必填；只传改过的时间；版本过期重新预览；没有权限不给改；补工时有别的待审时不能批准。
const zh = JSON.parse(readFileSync(resolve(__dirname, "../../../locales/zh/screens/attendance.json"), "utf8")) as Record<string, unknown>;
const t = (rawKey: string, fallbackOrOptions: string | Record<string, unknown> = {}): string => {
  const options = typeof fallbackOrOptions === "string" ? {} : fallbackOrOptions;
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
    Text: host("Text"), Button: host("Button"), IconButton: host("IconButton"), Icon: () => null, Card: host("Card"), Chip: host("Chip"),
    ActivityIndicator: host("ActivityIndicator"), Portal: host("View"), Snackbar: host("Snackbar"),
    TextInput: Object.assign(host("TextInput"), { Affix: () => null, Icon: () => null }),
  });
  mockModule("react-native-safe-area-context", { SafeAreaProvider: host("View"), SafeAreaView: host("View"), useSafeAreaInsets: () => ({ top: 0, bottom: 20, left: 0, right: 0 }) });
  mockModule("@expo/vector-icons", { MaterialCommunityIcons: () => null });
  mockModule("expo-secure-store", { getItemAsync: async () => null, setItemAsync: async () => undefined, deleteItemAsync: async () => undefined });
  // 头像照片要登录信息和接口，这里只看字母头像那一层。
  mockModule(require.resolve("../../../modules/employee-avatar/avatar-photo"), { AvatarPhoto: () => null });
  mockModule(require.resolve("../../../shared/i18n/use-app-translation"), {
    useAppTranslation: () => ({ t, language: "zh" }),
  });
  mockModule(require.resolve("../../ui/BusinessSheet"), { BusinessSheet: host("BusinessSheet") });

  // 网络桩：按后端契约返回；requests 记下所有写请求。
  const requests: { url: string; body: Record<string, any> }[] = [];
  const work = { start: "09:00:00", end: "17:30:00" };
  const punch = (guid: string, punchType: string, clock: string) => ({ punchGuid: guid, punchType, workDate: "2026-12-23", punchTimeLocal: `2026-12-23T${clock}:20`, status: "Normal" });
  let records: object[] = [];
  let weeks: Record<string, any>[] = [];
  let lateness: object = {};
  let failSaveWith: string | undefined;
  let revision = 1;
  mockModule(require.resolve("../../../shared/api/client"), {
    apiClient: {
      get: async (url: string) => ({ data: url.endsWith("/weekly-makeups") ? weeks : url.endsWith("/lateness-records") ? lateness : records }),
      post: async (url: string, body: Record<string, any>) => {
        requests.push({ url, body });
        if (url.endsWith("/preview")) {
          return { data: { previewRevision: `r${revision}`, scheduleGuid: "s1", paidMinutesBefore: 212, paidMinutesAfter: 479, makeupMinutesLost: 18 } };
        }
        if (failSaveWith) {
          const code = failSaveWith;
          failSaveWith = undefined;
          revision += 1;
          throw Object.assign(new Error(code), { response: { data: { errorCode: code } } });
        }
        return { data: {} };
      },
    },
  });

  const { createRoot } = await import("test-renderer");
  const { MissingClockOutDetail } = await import("../approvals/MissingClockOutDetail");
  const { NoShowDetail } = await import("../approvals/NoShowDetail");
  const { PunchReviewDetail } = await import("../approvals/PunchReviewDetail");
  const { WeeklyMakeupDetail } = await import("../approvals/WeeklyMakeupDetail");
  const { ApprovalCard } = await import("../approvals/ApprovalCard");
  const { WeeklyMakeupSheet } = await import("./WeeklyMakeupSheet");
  const { LatenessRecordsSheet } = await import("./LatenessRecordsSheet");
  const { ShiftEndedNotice } = await import("./ShiftEndedNotice");
  const settle = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
  // 输入防抖后才发预览；act 退出时才刷新状态，所以等完防抖还要再等一轮请求。
  const settleInput = async () => { await settle(350); await settle(); };
  const mount = async (element: React.ReactElement) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const root = createRoot();
    await act(async () => { root.render(React.createElement(QueryClientProvider, { client }, element)); });
    await settle();
    await settleInput();
    const container = root.container as unknown as { queryAll: (predicate: (node: Node) => boolean) => Node[] };
    const all = (type: string) => container.queryAll((node) => node.type === type);
    const button = (label: string) => {
      const found = all("Button").find((node) => textOf(node) === label);
      assert.ok(found, `找到按钮「${label}」，现有：${all("Button").map(textOf).join(" / ")}`);
      return found;
    };
    const press = (node: Node) => act(async () => { node.props.onPress(); });
    return {
      all,
      button,
      press,
      text: () => all("Text").map(textOf).join("\n"),
      buttons: () => all("Button").map(textOf),
      radio: (label: string) => {
        const found = all("Pressable").find((node) => node.props.accessibilityRole === "radio" && textOf(node).startsWith(label));
        assert.ok(found, `找到选项「${label}」`);
        return found;
      },
      input: (value: string) => act(async () => { all("TextInput")[0].props.onChangeText(value); }),
      unmount: () => act(async () => { root.unmount(); client.clear(); }),
    };
  };
  const writes = () => requests.filter((item) => !item.url.endsWith("/preview"));
  const reset = () => { requests.length = 0; };

  const approval = (extra: object): any => ({
    approvalGuid: "a1", sourceGuid: "s1", title: "", status: "Pending", storeCode: "1013", workDate: "2026-12-23",
    applicantUserGuid: "u1", employeeName: "Mia Chen", scheduleStartTime: "09:00", scheduleEndTime: "17:30", ...extra,
  });
  const messages: string[] = [];
  let closed = 0;
  const reviewed: string[] = [];
  const common = {
    storeCode: "1013", canReview: true, canAdjust: true, isBusy: false,
    onClose: () => { closed += 1; },
    onResolved: (message: string) => { messages.push(message); },
    onApprove: async () => { reviewed.push("approve"); },
    onReject: async () => { reviewed.push("reject"); },
  };
  const session = (segments: object[]) => ({
    scheduleGuid: "s1", storeCode: "1013", userGuid: "u1", workDate: "2026-12-23", startTime: work.start, endTime: work.end, status: "Active", segments,
  });

  // ───────── 漏下班：默认填排班结束；只传下班；原因必填；版本过期重新预览再保存 ─────────
  records = [session([
    { segmentNumber: 1, clockIn: punch("p1", "ClockIn", "08:58"), clockOut: punch("p2", "ClockOut", "13:02") },
    { segmentNumber: 2, clockIn: punch("p3", "ClockIn", "13:33") },
  ])];
  const missing = approval({ sourceType: "MissingClockOut", clockInTime: "13:33" });
  let view = await mount(React.createElement(MissingClockOutDetail, { ...common, approval: missing }));
  assert.deepEqual(requests.map((item) => item.body), [{ action: "SetWorkTime", clockOutTime: "17:30", reason: undefined }]);
  assert.match(view.text(), /未打卡/);
  assert.match(view.text(), /17:30 是排班结束时间，请核实后修改。 08:58 早于排班，从 09:00 算起。/);
  assert.match(view.text(), /3\.53 h → 7\.98 h/);
  assert.match(view.text(), /已批准的补工时 18 分钟会失效/);
  await view.press(view.button("按 17:30 计入工时"));
  assert.match(view.text(), /请填写原因/);
  assert.equal(writes().length, 0);
  await view.input(" 看过监控 ");
  failSaveWith = "RESOLVE_PREVIEW_STALE";
  await view.press(view.button("按 17:30 计入工时"));
  await settle();
  assert.match(view.text(), /已重新计算，请核对后再保存/);
  assert.equal(closed, 0, "版本过期时详情保持打开");
  await view.press(view.button("按 17:30 计入工时"));
  await settle();
  assert.deepEqual(writes().map((item) => item.body.previewRevision), ["r1", "r2"], "重新预览后用新版本保存");
  assert.equal(writes()[1].body.reason, "看过监控");
  assert.deepEqual([closed, messages.at(-1)], [1, "已保存计入工时"]);
  await view.unmount();

  // 没有录入权限：不预览，只能选「这段不计工时」，不带版本号；已被别人处理时关闭并提示。
  reset();
  view = await mount(React.createElement(MissingClockOutDetail, { ...common, canAdjust: false, approval: missing }));
  assert.equal(requests.length, 0);
  assert.equal(view.button("按 17:30 计入工时").props.disabled, true);
  await view.input("不清楚几点走");
  failSaveWith = "APPROVAL_ALREADY_REVIEWED";
  await view.press(view.button("这段不计工时"));
  await settle();
  assert.deepEqual(writes()[0].body, { action: "ExcludeSegment", reason: "不清楚几点走", previewRevision: undefined });
  assert.deepEqual([closed, messages.at(-1)], [2, "这条已经处理过了，列表已刷新"]);
  await view.unmount();

  // ───────── 缺勤：不预选；下班后扫过码的预填下班；转病假；临时员工没有转病假 ─────────
  reset();
  const noShow = approval({ sourceType: "NoShow", rejectedScanAtLocal: "2026-12-23T17:41:09" });
  view = await mount(React.createElement(NoShowDetail, { ...common, approval: noShow }));
  assert.match(view.text(), /17:41 扫过码，没有收卡/);
  assert.equal(view.button("确认缺勤").props.disabled, true, "没选之前不能提交");
  await view.press(view.radio("录入计入工时"));
  await settleInput();
  assert.deepEqual(requests.map((item) => item.body), [{ action: "SetWorkTime", clockInTime: "09:00", clockOutTime: "17:41", reason: undefined }]);
  assert.equal(view.button("按 09:00–17:41 计入工时").props.disabled, false);
  await view.press(view.radio("转病假"));
  assert.equal(view.all("Button").at(-1)?.props.disabled, true, "换了选项，旧预览不能拿来保存");
  await settleInput();
  await view.input("有医嘱");
  await view.press(view.button("转为病假 7.98 h"));
  await settle();
  assert.equal(writes()[0].body.action, "ConvertSickLeave");
  assert.equal(messages.at(-1), "已转为病假");
  await view.unmount();
  view = await mount(React.createElement(NoShowDetail, { ...common, approval: { ...noShow, employmentType: "Casual" } }));
  assert.throws(() => view.radio("转病假"));
  await view.press(view.radio("确认缺勤"));
  await view.press(view.button("确认缺勤"));
  assert.deepEqual(reviewed, ["approve"], "确认缺勤走原批准接口");
  await view.unmount();

  // ───────── 打卡异常：疑似漏打不预选；只传改过的上班；没有排班的仍是拒绝 / 批准 ─────────
  reset();
  records = [session([{ segmentNumber: 1, clockIn: punch("p1", "ClockIn", "13:42"), clockOut: punch("p2", "ClockOut", "17:01") }])];
  const late = approval({ sourceType: "Punch", punch: { ...punch("p1", "ClockIn", "13:42"), status: "Late", lateMinutes: 282, hasLocation: false, mayHaveMissedClockIn: true } });
  view = await mount(React.createElement(PunchReviewDetail, { ...common, processed: false, approval: late }));
  assert.match(view.text(), /13:42 才打上班卡，已过班次一半（13:15）/);
  assert.equal(view.button("按打卡计算").props.disabled, true);
  await view.press(view.radio("修改计入工时"));
  await settleInput();
  assert.deepEqual(requests.map((item) => item.body), [{ action: "SetWorkTime", clockInTime: "09:00", reason: undefined }]);
  assert.ok(view.button("按 09:00–17:01 计入工时"));
  await view.press(view.radio("按打卡计算"));
  await view.press(view.button("按打卡计算"));
  assert.deepEqual(reviewed, ["approve", "approve"]);
  await view.unmount();
  view = await mount(React.createElement(PunchReviewDetail, { ...common, processed: false, approval: { ...late, scheduleStartTime: undefined, scheduleEndTime: undefined, punch: { ...late.punch, status: "NoSchedule", mayHaveMissedClockIn: false } } }));
  assert.equal(view.buttons().length, 2);
  await view.unmount();

  // ───────── 补工时：有别的待审时不能批准；「不补」走原拒绝 ─────────
  const day = (extra: object) => ({ scheduleGuid: "d1", workDate: "2026-12-15", scheduleStart: "10:00", scheduleEnd: "16:00", rawPunches: [{ punchGuid: "x", punchType: "ClockIn", time: "10:18" }, { punchGuid: "y", punchType: "ClockOut", time: "16:02" }], isCompleted: true, ...extra });
  weeks = [{
    approvalGuid: "MK", storeCode: "1013", userGuid: "u1", weekStart: "2026-12-14", status: "Pending", shortMinutes: 58, availableMinutes: 82, makeupMinutes: 58,
    paidMinutesBefore: 1622, paidMinutesAfter: 1680, blockers: [],
    days: [day({ lateMinutes: 18, shortMinutes: 18 }), day({ scheduleGuid: "d2", earlyLeaveMinutes: 40, shortMinutes: 40, earlyArrivalMinutes: 47, lateDepartureMinutes: 35, availableMinutes: 82, usedByOvertimeMinutes: 30 })],
  }];
  const makeup = approval({ approvalGuid: "mk", sourceType: "WeeklyMakeup", workDate: "2026-12-14", makeupWeekStart: "2026-12-14", makeupMinutes: 58 });
  view = await mount(React.createElement(WeeklyMakeupDetail, { ...common, approval: makeup }));
  assert.match(view.text(), /迟到 18 \+ 早退 40/);
  assert.match(view.text(), /82 大于 58，可以补/);
  assert.match(view.text(), /30 分钟已算加班，没有计入/);
  assert.match(view.text(), /27\.03 h → 28 h/);
  assert.equal(view.button("批准补 58 分钟").props.disabled, false);
  await view.press(view.button("不补，按打卡计算"));
  assert.equal(reviewed.at(-1), "reject");
  await view.unmount();
  weeks = [{ ...weeks[0], blockers: [{ approvalGuid: "b1", sourceType: "NoShow", workDate: "2026-12-17" }] }];
  view = await mount(React.createElement(WeeklyMakeupDetail, { ...common, approval: makeup }));
  assert.match(view.text(), /处理完才能批准：周四 12-17 缺勤/);
  assert.equal(view.button("批准补 58 分钟").props.disabled, true);
  await view.unmount();

  // ───────── 员工看进度：还差多少；员工没有「重新审核」，店长传了才有 ─────────
  weeks = [{ ...weeks[0], status: "InProgress", availableMinutes: 25, makeupMinutes: 0, blockers: [] }];
  view = await mount(React.createElement(WeeklyMakeupSheet, { weekStart: "2026-12-14", title: "本周补工时", onDismiss: () => undefined }));
  assert.match(view.text(), /还要多做 34 分钟以上/);
  assert.deepEqual(view.buttons(), []);
  await view.unmount();
  weeks = [{ ...weeks[0], status: "Approved", availableMinutes: 82, makeupMinutes: 58, reviewedByName: "Grace Lee" }];
  const reopened: string[] = [];
  view = await mount(React.createElement(WeeklyMakeupSheet, { weekStart: "2026-12-14", title: "整周补工时", scope: { storeCode: "1013", userGuid: "u1" }, onReopen: (guid: string) => { reopened.push(guid); }, onDismiss: () => undefined }));
  assert.match(view.text(), /Grace Lee 已批准补 58 分钟/);
  await view.press(view.button("重新审核"));
  assert.deepEqual(reopened, ["MK"]);
  await view.unmount();

  // ───────── 迟到早退记录：次数、经常标签、处理结果；小迟到不写处理结果 ─────────
  lateness = {
    fromDate: "2026-11-30", toDate: "2026-12-27", frequentMinorCount: 3,
    weeks: [{ storeCode: "1013", userGuid: "u1", weekStart: "2026-12-14", lateCount: 1, lateMinutes: 18, minorLateCount: 3, minorLateMinutes: 9, isFrequentMinorLate: true }],
    records: [
      { recordGuid: "r1", workDate: "2026-12-15", scheduleStart: "10:00", scheduleEnd: "16:00", punchTime: "10:18", minutes: 18, outcome: "MadeUp" },
      { recordGuid: "r2", workDate: "2026-12-16", scheduleStart: "10:00", scheduleEnd: "16:00", punchTime: "10:03", minutes: 3, isMinor: true, outcome: "ByPunch" },
    ],
  };
  view = await mount(React.createElement(LatenessRecordsSheet, { onDismiss: () => undefined }));
  assert.match(view.text(), /经常小迟到/);
  assert.match(view.text(), /已补工时/);
  assert.doesNotMatch(view.text(), /按打卡计算/);
  assert.match(view.text(), /一周满 3 次标「经常」/);
  await view.unmount();

  // ───────── 扫码被拒 ─────────
  view = await mount(React.createElement(ShiftEndedNotice, { info: { schedule: "09:00–15:00", scannedAt: "15:34" }, onClose: () => undefined }));
  assert.match(view.text(), /这个班已经结束，不能打卡/);
  assert.match(view.text(), /等店长处理/);
  await view.unmount();

  // ───────── 列表卡片：待审写动作提示，已处理写结果 ─────────
  const card = (item: object, processed = false) => React.createElement(ApprovalCard, {
    item: item as any, submittedLabel: "刚刚", isSelf: false, canReview: true, canReviewSelf: false, isBusy: false, processed,
    onOpenDetail: () => undefined, onOpenPunchDetail: () => undefined, onApprove: common.onApprove, onReject: common.onReject,
  });
  for (const [item, line, hint] of [
    [missing, /最后上班卡 13:33，没有下班卡/, /录入计入工时的下班时间/],
    [noShow, /下班后才扫码（17:41），没有收卡/, /确认缺勤、录入计入工时或转病假/],
    [late, /13:42 才打上班卡，可能漏打/, /按打卡计算或修改计入工时/],
    [makeup, /整周迟到、早退 58 分钟，可以补上/, /批准或不补/],
  ] as [object, RegExp, RegExp][]) {
    view = await mount(card(item));
    assert.match(view.text(), line);
    assert.match(view.text(), hint);
    assert.deepEqual(view.buttons(), [], "要进详情的卡片不放一键按钮");
    await view.unmount();
  }
  view = await mount(card({ ...noShow, status: "Rejected", resolution: "NotAbsent" }, true));
  assert.match(view.text(), /不是缺勤/);
  assert.doesNotMatch(view.text(), /已确认缺勤|已拒绝/);
  await view.unmount();

  console.log("work-time-render.test.ts: ok");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
