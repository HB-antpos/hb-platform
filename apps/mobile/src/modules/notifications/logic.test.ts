import assert from "node:assert/strict";
import {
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
} from "./logic";
import { buildFaceHubRoute, parseFaceHubParams } from "../navigation/face-hub";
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
assert.equal(NOTIFICATION_TYPE_FACE_UNWELCOME_HIT, "face.unwelcome-hit");
const hit = { type: "face.unwelcome-hit" };
assert.deepEqual(
  resolveNotificationTarget(hit, { canViewHits: true, canViewList: true }),
  { kind: "route", routeName: "face-hub", params: { tab: "hits", hitStatus: "unread" } },
  "能看命中流：进命中页签并只看未读",
);
assert.deepEqual(
  resolveNotificationTarget(hit, { canViewHits: true, canViewList: false }),
  { kind: "route", routeName: "face-hub", params: { tab: "hits", hitStatus: "unread" } },
  "只有命中页签（只读看命中 / 收通知的店员）同样进命中页签",
);
assert.deepEqual(
  resolveNotificationTarget(hit, { canViewHits: false, canViewList: true }),
  { kind: "route", routeName: "face-hub", params: { tab: "list", sub: "review" } },
  "没有命中页签（兜底）：进名单页签的命中复核",
);
assert.deepEqual(resolveNotificationTarget(hit, { canViewHits: false, canViewList: false }), { kind: "none" }, "两个页签都打不开的账号不跳转");
for (const type of ["system.test", "face.unwelcome-expiring", "approval.submitted", "", "FACE.UNWELCOME-HIT", "face.unwelcome-hit.v2"]) {
  assert.deepEqual(resolveNotificationTarget({ type }, { canViewHits: true, canViewList: true }), { kind: "none" }, `${type || "(空)"} 按未知类型兜底`);
}
// 设备管家电池通知：能看设备管家（DeviceRegistration.View）才跳转，落点与点推送一致；不能看只标已读
{
  const deviceId = "0f3c2a9b8d7e6f5a4b3c2d1e0f9a8b7c";
  const canView = { canViewHits: false, canViewList: false, canViewDeviceAgent: true };
  assert.deepEqual(
    resolveNotificationTarget(item("x", { type: "device-agent.battery-alert", data: { deviceId, storeCode: "1042", alertType: "OVERHEAT" } }), canView),
    { kind: "device-agent", href: `/device-agent/detail?deviceId=${deviceId}&tab=battery` },
    "电池告警：进这台平板详情的「电池」页签",
  );
  assert.deepEqual(
    resolveNotificationTarget(item("x", { type: "device-agent.battery-alert", data: { deviceId: "NOT-A-DEVICE" } }), canView),
    { kind: "device-agent", href: "/device-agent" },
    "deviceId 不合法：进设备管家列表",
  );
  assert.deepEqual(
    resolveNotificationTarget({ type: "device-agent.battery-alert" }, canView),
    { kind: "device-agent", href: "/device-agent" },
    "没有 data 也能判定",
  );
  assert.deepEqual(
    resolveNotificationTarget(item("x", { type: "device-agent.battery-daily", data: { date: "2026-12-06" } }), canView),
    { kind: "device-agent", href: "/device-agent?filter=battery" },
    "每日汇总：进设备管家列表并只看电池异常",
  );
  for (const type of ["device-agent.battery-alert", "device-agent.battery-daily"]) {
    assert.deepEqual(
      resolveNotificationTarget(item("x", { type, data: { deviceId } }), { canViewHits: true, canViewList: true, canViewDeviceAgent: false }),
      { kind: "none" },
      `${type}：没有设备管家查看权限只标已读`,
    );
    assert.deepEqual(
      resolveNotificationTarget(item("x", { type, data: { deviceId } }), { canViewHits: true, canViewList: true }),
      { kind: "none" },
      `${type}：没给设备管家权限按不能看`,
    );
  }
  assert.deepEqual(resolveNotificationTarget({ type: "device-agent.unknown" }, canView), { kind: "none" }, "不认识的设备管家类型按未知类型兜底");
}
// 跳转参数能被合并页原样解析（页签 / 筛选 / 状态都在白名单内）
{
  const target = resolveNotificationTarget(hit, { canViewHits: true, canViewList: true });
  assert.equal(target.kind, "route");
  if (target.kind === "route") {
    assert.deepEqual(parseFaceHubParams(target.params), target.params);
    assert.deepEqual(buildFaceHubRoute(target.params), {
      pathname: "/(shell)/face-hub",
      params: { tab: "hits", hitStatus: "unread" },
    });
  }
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
