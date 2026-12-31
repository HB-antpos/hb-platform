import assert from "node:assert/strict";
import {
  NOTIFICATION_TYPE_DEVICE_AGENT_PHOTO_UPLOADED,
  NOTIFICATION_TYPE_FACE_UNWELCOME_HIT,
  applyMarkAllRead,
  applyMarkRead,
  currentUnreadCount,
  describeNotificationTime,
  isHighPriority,
  isUnread,
  mergeNotificationPages,
  resolveNotificationTarget,
  type NotificationInfiniteData,
  type NotificationTargetAccess,
} from "./logic";
import { buildDeviceAgentDetailHref, buildDeviceAgentListHref, parseDeviceAgentDetailTab } from "../device-agent/routes";
import { buildFaceHubRoute, parseFaceHubParams } from "../navigation/face-hub";
import { buildPosMessageDetailHref, POS_MESSAGE_NOTIFICATION_TYPE_ACKNOWLEDGED } from "../pos-messages/routes";
import type { NotificationItem, NotificationPage } from "./types";

const item = (id: string, patch: Partial<NotificationItem> = {}): NotificationItem => ({
  id,
  type: "system.test",
  priority: 0,
  title: `T${id}`,
  body: `B${id}`,
  data: {},
  storeCode: null,
  createdAtUtc: "2026-10-14T01:00:00Z",
  readAtUtc: null,
  ...patch,
});

const page = (items: NotificationItem[], unreadCount: number, nextCursor: string | null = null): NotificationPage => ({ items, nextCursor, unreadCount });

// ───────── 已读 / 优先级 ─────────
assert.equal(isUnread(item("a")), true);
assert.equal(isUnread(item("a", { readAtUtc: "2026-10-14T02:00:00Z" })), false);
assert.equal(isHighPriority(item("a", { priority: 1 })), true);
assert.equal(isHighPriority(item("a", { priority: 0 })), false);

// ───────── 点击去向：疑似命中进「人脸比对」合并页，其余未知类型只标已读 ─────────
const ALL_ACCESS: NotificationTargetAccess = { canViewHits: true, canViewList: true, canOpenDeviceAgent: true };
assert.equal(NOTIFICATION_TYPE_FACE_UNWELCOME_HIT, "face.unwelcome-hit");
const hit = { type: "face.unwelcome-hit" };
assert.deepEqual(
  resolveNotificationTarget(hit, ALL_ACCESS),
  { kind: "route", routeName: "face-hub", params: { tab: "hits", hitStatus: "unread" } },
  "能看命中流：进命中页签并只看未读",
);
assert.deepEqual(
  resolveNotificationTarget(hit, { canViewHits: true, canViewList: false, canOpenDeviceAgent: false }),
  { kind: "route", routeName: "face-hub", params: { tab: "hits", hitStatus: "unread" } },
  "只有命中页签（只读看命中 / 收通知的店员）同样进命中页签",
);
assert.deepEqual(
  resolveNotificationTarget(hit, { canViewHits: false, canViewList: true, canOpenDeviceAgent: false }),
  { kind: "route", routeName: "face-hub", params: { tab: "list", sub: "review" } },
  "没有命中页签（兜底）：进名单页签的命中复核",
);
assert.deepEqual(
  resolveNotificationTarget(hit, { canViewHits: false, canViewList: false, canOpenDeviceAgent: false }),
  { kind: "none" },
  "两个页签都打不开的账号不跳转",
);
assert.deepEqual(
  resolveNotificationTarget(hit, { canViewHits: false, canViewList: false, canOpenDeviceAgent: true }),
  { kind: "none" },
  "能进设备管家不影响疑似命中的去向",
);
{
  // 疑似命中通知即使带了 deviceId 也不会被当成设备管家通知
  const withDevice = { ...hit, data: { deviceId: "0123456789abcdef0123456789abcdef" } };
  assert.deepEqual(resolveNotificationTarget(withDevice, ALL_ACCESS), resolveNotificationTarget(hit, ALL_ACCESS));
}
for (const type of [
  "system.test",
  "face.unwelcome-expiring",
  "approval.submitted",
  "",
  "FACE.UNWELCOME-HIT",
  "face.unwelcome-hit.v2",
  "device-agent.something-new",
  "device-agent.photo-uploaded.v2",
  "DEVICE-AGENT.PHOTO-UPLOADED",
  "device-agent.lost",
  "device-agent.lost-reconnected.v2",
  "seasonal-card.task.v2",
  "DEVICE-AGENT.LOST-RECONNECTED",
]) {
  assert.deepEqual(
    resolveNotificationTarget({ type, data: { deviceId: "0123456789abcdef0123456789abcdef" } }, ALL_ACCESS),
    { kind: "none" },
    `${type || "(空)"} 按未知类型兜底`,
  );
}
// 员工头像：待审的直接打开那一张，审核结果去个人信息页
{
  const submissionId = "0f8fad5b-d9cb-469f-a165-70867728950e";
  assert.deepEqual(resolveNotificationTarget({ type: "approval.avatar-submitted", data: { submissionId } }, ALL_ACCESS), {
    kind: "route",
    routeName: "employee-avatar",
    params: { href: `/(shell)/employee-avatar-review/${submissionId}` },
  });
  assert.deepEqual(resolveNotificationTarget({ type: "approval.avatar-decided", data: { submissionId } }, ALL_ACCESS), {
    kind: "route",
    routeName: "employee-avatar",
    params: { href: "/(shell)/employee-profile" },
  });
}
// 贺卡填报任务：进贺卡页，一条通知只说一家店时停在那家店
assert.deepEqual(resolveNotificationTarget({ type: "seasonal-card.task", data: { taskGuid: "t", storeCode: "1013" } }, ALL_ACCESS), {
  kind: "route",
  routeName: "seasonal-cards",
  params: { href: "/(shell)/seasonal-cards?storeCode=1013" },
});
assert.deepEqual(resolveNotificationTarget({ type: "seasonal-card.task" }, ALL_ACCESS), {
  kind: "route",
  routeName: "seasonal-cards",
  params: { href: "/(shell)/seasonal-cards" },
});
// 设备管家电池通知：能进设备管家才跳转；进不了只标已读
{
  const deviceId = "0f3c2a9b8d7e6f5a4b3c2d1e0f9a8b7c";
  const canOpen: NotificationTargetAccess = { canViewHits: false, canViewList: false, canOpenDeviceAgent: true };
  assert.deepEqual(
    resolveNotificationTarget(item("x", { type: "device-agent.battery-alert", data: { deviceId, storeCode: "1042", alertType: "OVERHEAT" } }), canOpen),
    { kind: "route", routeName: "device-agent-detail", params: { deviceId, tab: "battery" } },
    "电池告警：进这台平板详情的「电池」页签",
  );
  assert.deepEqual(
    resolveNotificationTarget(item("x", { type: "device-agent.battery-alert", data: { deviceId: ` ${deviceId.toUpperCase()} ` } }), canOpen),
    { kind: "route", routeName: "device-agent-detail", params: { deviceId, tab: "battery" } },
    "设备编号与拍照通知同一口径：去空白、转小写",
  );
  for (const bad of ["NOT-A-DEVICE", "", deviceId.slice(1), "../../x"]) {
    assert.deepEqual(
      resolveNotificationTarget(item("x", { type: "device-agent.battery-alert", data: { deviceId: bad } }), canOpen),
      { kind: "route", routeName: "device-agent-list", params: {} },
      `deviceId=${JSON.stringify(bad)} 不合法：进设备管家列表`,
    );
  }
  assert.deepEqual(
    resolveNotificationTarget({ type: "device-agent.battery-alert" }, canOpen),
    { kind: "route", routeName: "device-agent-list", params: {} },
    "没有 data 也能判定",
  );
  assert.deepEqual(
    resolveNotificationTarget(item("x", { type: "device-agent.battery-daily", data: { date: "2026-12-06" } }), canOpen),
    { kind: "route", routeName: "device-agent-list", params: { filter: "battery" } },
    "每日汇总：进设备管家列表并只看电池异常",
  );
  assert.deepEqual(
    resolveNotificationTarget(item("x", { type: "device-agent.battery-daily", data: { deviceId } }), canOpen),
    { kind: "route", routeName: "device-agent-list", params: { filter: "battery" } },
    "每日汇总不看 deviceId",
  );
  for (const type of ["device-agent.battery-alert", "device-agent.battery-daily"]) {
    assert.deepEqual(
      resolveNotificationTarget(item("x", { type, data: { deviceId } }), { canViewHits: true, canViewList: true, canOpenDeviceAgent: false }),
      { kind: "none" },
      `${type}：进不了设备管家只标已读`,
    );
  }
  // 两种目标拼出来的地址与详情页 / 列表页能解析的参数一致
  const alertTarget = resolveNotificationTarget(item("x", { type: "device-agent.battery-alert", data: { deviceId } }), canOpen);
  assert.ok(alertTarget.kind === "route" && alertTarget.routeName === "device-agent-detail");
  if (alertTarget.kind === "route" && alertTarget.routeName === "device-agent-detail") {
    assert.equal(buildDeviceAgentDetailHref(alertTarget.params.deviceId, alertTarget.params.tab), `/device-agent/detail?deviceId=${deviceId}&tab=battery`);
    assert.equal(parseDeviceAgentDetailTab(alertTarget.params.tab), "battery");
  }
  const dailyTarget = resolveNotificationTarget(item("x", { type: "device-agent.battery-daily" }), canOpen);
  assert.ok(dailyTarget.kind === "route" && dailyTarget.routeName === "device-agent-list");
  if (dailyTarget.kind === "route" && dailyTarget.routeName === "device-agent-list") {
    assert.equal(buildDeviceAgentListHref(dailyTarget.params.filter), "/device-agent?filter=battery");
  }
}
// 跳转参数能被合并页原样解析（页签 / 筛选 / 状态都在白名单内）
{
  const target = resolveNotificationTarget(hit, ALL_ACCESS);
  assert.equal(target.kind, "route");
  if (target.kind === "route" && target.routeName === "face-hub") {
    assert.deepEqual(parseFaceHubParams(target.params), target.params);
    assert.deepEqual(buildFaceHubRoute(target.params), {
      pathname: "/(shell)/face-hub",
      params: { tab: "hits", hitStatus: "unread" },
    });
  } else {
    assert.fail("疑似命中必须进 face-hub");
  }
}

// ───────── 点击去向：丢失模式三种通知 → 设备管家该平板详情的「查找设备」页签 ─────────
for (const type of ["device-agent.lost-locked", "device-agent.lost-reconnected", "device-agent.lost-photo-uploaded"]) {
  const deviceId = "0123456789abcdef0123456789abcdef";
  const canOpen: NotificationTargetAccess = { canViewHits: false, canViewList: false, canOpenDeviceAgent: true };
  const expected = { kind: "route", routeName: "device-agent-detail", params: { deviceId, tab: "find" } };
  assert.deepEqual(resolveNotificationTarget({ type, data: { deviceId, caseId: "42", commandId: "7" } }, canOpen), expected, `${type} 进查找设备页签`);
  assert.deepEqual(resolveNotificationTarget({ type, data: { deviceId: ` ${deviceId.toUpperCase()} ` } }, canOpen), expected, "设备编号规范化后再用");
  const badData: (Record<string, string> | undefined)[] = [undefined, {}, { caseId: "42" }, { deviceId: "../x" }, { deviceId: deviceId.slice(1) }];
  for (const data of badData) {
    assert.deepEqual(resolveNotificationTarget({ type, data }, canOpen), { kind: "none" }, `${type} data=${JSON.stringify(data)} 不跳转`);
  }
  assert.deepEqual(
    resolveNotificationTarget({ type, data: { deviceId } }, { canViewHits: true, canViewList: true, canOpenDeviceAgent: false }),
    { kind: "none" },
    "进不了设备管家只标已读",
  );
}

// ───────── 点击去向：远程拍照已传回照片 → 设备管家该平板详情的「查找设备」页签 ─────────
assert.equal(NOTIFICATION_TYPE_DEVICE_AGENT_PHOTO_UPLOADED, "device-agent.photo-uploaded", "与后端 AppNotificationTypes.DeviceAgentPhotoUploaded 一致");
{
  const DEVICE_ID = "0123456789abcdef0123456789abcdef";
  const photo = (data: Record<string, string> | undefined) => ({ type: "device-agent.photo-uploaded", data });
  const DEVICE_ONLY: NotificationTargetAccess = { canViewHits: false, canViewList: false, canOpenDeviceAgent: true };

  // 正常跳转：带上 commandId 等其它字段也只取 deviceId
  const target = resolveNotificationTarget(photo({ deviceId: DEVICE_ID, commandId: "123" }), DEVICE_ONLY);
  assert.deepEqual(
    target,
    { kind: "route", routeName: "device-agent-detail", params: { deviceId: DEVICE_ID, tab: "find" } },
    "能进设备管家：进该平板详情的查找设备页签",
  );
  assert.deepEqual(resolveNotificationTarget(photo({ deviceId: DEVICE_ID }), ALL_ACCESS), target, "人脸权限不影响设备管家通知的去向");
  // 首尾空白、大写十六进制按主后台口径规范化（主后台查询前也是 Trim + ToLowerInvariant）
  assert.deepEqual(
    resolveNotificationTarget(photo({ deviceId: `  ${DEVICE_ID.toUpperCase()}\n` }), DEVICE_ONLY),
    target,
    "设备编号去空白并转小写后再用",
  );
  // 路由能被详情页原样接受：地址带 deviceId 与 tab，tab 解析回来还是查找设备
  if (target.kind === "route" && target.routeName === "device-agent-detail") {
    assert.equal(buildDeviceAgentDetailHref(target.params.deviceId, target.params.tab), `/device-agent/detail?deviceId=${DEVICE_ID}&tab=find`);
    assert.equal(parseDeviceAgentDetailTab(target.params.tab), "find");
  } else {
    assert.fail("远程拍照通知必须进设备管家详情");
  }

  // deviceId 缺失或不合法：只标已读，不跳转（不把可疑内容拼进路由）
  const invalidData: (Record<string, string> | undefined)[] = [
    undefined,
    {},
    { commandId: "123" },
    { deviceId: "" },
    { deviceId: "   " },
    { deviceId: DEVICE_ID.slice(1) },
    { deviceId: `${DEVICE_ID}0` },
    { deviceId: "0123456789abcdef0123456789abcdeg" },
    { deviceId: "01234567-89ab-cdef-0123-456789abcdef" },
    { deviceId: "../../notifications" },
    { deviceId: `${DEVICE_ID.slice(0, 31)}/` },
    { deviceId: `${DEVICE_ID}&tab=lock` },
    { deviceId: "HB-1042-0001" },
  ];
  for (const data of invalidData) {
    assert.deepEqual(resolveNotificationTarget(photo(data), DEVICE_ONLY), { kind: "none" }, `data=${JSON.stringify(data)} 不跳转`);
  }

  // 当前账号进不了设备管家（权限被收回 / 换了账号）：不跳转
  assert.deepEqual(
    resolveNotificationTarget(photo({ deviceId: DEVICE_ID }), { canViewHits: true, canViewList: true, canOpenDeviceAgent: false }),
    { kind: "none" },
    "没有进设备管家的权限不跳转",
  );
}

// ───────── 已读状态写回缓存 ─────────
{
  const data: NotificationInfiniteData = {
    pages: [page([item("a"), item("b", { readAtUtc: "2026-10-13T00:00:00Z" })], 3, "c2"), page([item("c")], 3)],
    pageParams: [null, "c2"],
  };
  const next = applyMarkRead(data, ["a", "b", "zzz"], 2, "2026-10-14T05:00:00Z")!;
  assert.equal(next.pages[0].items[0].readAtUtc, "2026-10-14T05:00:00Z", "未读的被标成已读");
  assert.equal(next.pages[0].items[1].readAtUtc, "2026-10-13T00:00:00Z", "已读的保留原已读时间");
  assert.equal(next.pages[1].items[0].readAtUtc, null, "没点的不变");
  assert.deepEqual(next.pages.map((p) => p.unreadCount), [2, 2], "每页的未读总数以服务端返回为准");
  assert.deepEqual(next.pageParams, [null, "c2"]);
  assert.equal(data.pages[0].items[0].readAtUtc, null, "不修改原缓存对象");
  assert.equal(applyMarkRead(undefined, ["a"], 0, "x"), undefined);

  const all = applyMarkAllRead(data, 0, "2026-10-14T06:00:00Z")!;
  assert.deepEqual(all.pages.flatMap((p) => p.items.map((i) => i.readAtUtc)), ["2026-10-14T06:00:00Z", "2026-10-13T00:00:00Z", "2026-10-14T06:00:00Z"]);
  assert.deepEqual(all.pages.map((p) => p.unreadCount), [0, 0]);
  assert.equal(applyMarkAllRead(undefined, 0, "x"), undefined);
}

// ───────── 分页合并去重 / 未读数 ─────────
assert.deepEqual(mergeNotificationPages([page([item("a"), item("b")], 0), page([item("b"), item("c")], 0)]).map((i) => i.id), ["a", "b", "c"]);
assert.equal(currentUnreadCount(undefined), 0);
assert.equal(currentUnreadCount([]), 0);
assert.equal(currentUnreadCount([page([], 6), page([], 4)]), 6, "以最新一页的服务端未读总数为准");

// ───────── 收银屏消息被确认：能进收银屏消息才跳；编号合法进详情，否则进消息记录 ─────────
{
  const messageId = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const type = POS_MESSAGE_NOTIFICATION_TYPE_ACKNOWLEDGED;
  assert.equal(type, "pos-message.acknowledged");
  const canOpen: NotificationTargetAccess = { canViewHits: false, canViewList: false, canOpenDeviceAgent: false, canOpenPosMessages: true };
  const detail = { kind: "route", routeName: "pos-message-detail", params: { messageId } } as const;
  assert.deepEqual(
    resolveNotificationTarget(item("x", { type, data: { messageId, storeCode: "1013", deviceCode: "POS_1013_0256" } }), canOpen),
    detail,
  );
  assert.deepEqual(resolveNotificationTarget(item("x", { type, data: { messageId: ` ${messageId.toUpperCase()} ` } }), canOpen), detail, "编号去空白、转小写");
  assert.deepEqual(resolveNotificationTarget(item("x", { type, data: { messageId } }), { ...ALL_ACCESS, canOpenPosMessages: true }), detail, "别的权限不影响去向");
  // 编号缺失或不合法：不拼进路由，落到消息记录
  // data 的类型声明是字符串字典，但内容来自服务端：数字、缺字段也要走到「不合法」这条路上。
  for (const bad of [undefined, "", 42, "../x", messageId.replace(/-/g, ""), `${messageId}/revoke`]) {
    assert.deepEqual(
      resolveNotificationTarget({ type, data: { messageId: bad } as unknown as Record<string, string> }, canOpen),
      { kind: "route", routeName: "pos-messages-list", params: {} },
      `messageId=${JSON.stringify(bad)} 落到消息记录`,
    );
  }
  assert.deepEqual(resolveNotificationTarget({ type }, canOpen), { kind: "route", routeName: "pos-messages-list", params: {} }, "没有 data 也不抛错");
  // 进不了收银屏消息（没有 PosMessages.View，或旧调用方没传这一项）：只标已读、不跳转
  assert.deepEqual(resolveNotificationTarget(item("x", { type, data: { messageId } }), { ...ALL_ACCESS, canOpenPosMessages: false }), { kind: "none" });
  assert.deepEqual(resolveNotificationTarget(item("x", { type, data: { messageId } }), ALL_ACCESS), { kind: "none" }, "不传 canOpenPosMessages 按不能进处理");
  // 只认这一个类型
  assert.deepEqual(resolveNotificationTarget(item("x", { type: "pos-message.something-new", data: { messageId } }), canOpen), { kind: "none" });
  if (detail.kind === "route") assert.equal(buildPosMessageDetailHref(detail.params.messageId), `/pos-messages/detail?id=${messageId}`);
}

// ───────── 时间：当天 HH:mm、昨天、更早 MM-dd、跨年带年份 ─────────
{
  const now = new Date(2026, 9, 14, 12, 0, 0);
  assert.deepEqual(describeNotificationTime(new Date(2026, 9, 14, 9, 21, 5).toISOString(), now), { kind: "time", text: "09:21" });
  assert.deepEqual(describeNotificationTime(new Date(2026, 9, 13, 23, 59, 0).toISOString(), now), { kind: "yesterday" });
  assert.deepEqual(describeNotificationTime(new Date(2026, 9, 1, 8, 0, 0).toISOString(), now), { kind: "date", text: "10-01" });
  assert.deepEqual(describeNotificationTime(new Date(2025, 11, 31, 8, 0, 0).toISOString(), now), { kind: "date", text: "2025-12-31" });
  assert.equal(describeNotificationTime("", now), null);
  assert.equal(describeNotificationTime("bad", now), null);
  // 跨月边界：11 月 1 日的「昨天」是 10 月 31 日
  assert.deepEqual(describeNotificationTime(new Date(2026, 9, 31, 20, 0, 0).toISOString(), new Date(2026, 10, 1, 7, 0, 0)), { kind: "yesterday" });
}

console.log("logic.test.ts: ok");
