// 点击推送的去向映射：全部分支。
import assert from "node:assert/strict";
import { buildFaceHubRoute, parseFaceHubParams, resolveFaceHubActiveTab, type FaceHubTabKey } from "../navigation/face-hub";
import { resolveNotificationTarget } from "../notifications/logic";
import {
  FACE_HIT_PUSH_PARAMS,
  PUSH_TYPE_FACE_UNWELCOME_EXPIRING,
  PUSH_TYPE_FACE_UNWELCOME_HIT,
  resolvePushTarget,
} from "./push-routing";

const INBOX = { kind: "notifications" } as const;
const HIT_PARAMS = { tab: "hits", hitStatus: "unread", sub: "review" } as const;

// 疑似命中 → 「命中」页签 · 未读命中（推送只发给持 Notify 的人，一定有命中页签；万一没有，退回「名单」页签 · 命中复核）
assert.deepEqual(resolvePushTarget("face.unwelcome-hit", { notificationId: "n1", type: "face.unwelcome-hit" }), {
  kind: "face-hub",
  params: HIT_PARAMS,
});
assert.deepEqual(FACE_HIT_PUSH_PARAMS, HIT_PARAMS);
assert.notEqual(FACE_HIT_PUSH_PARAMS.tab, "list", "不能再直接落到「命中复核 · 待复核」：高相似度命中被自动确认后那里是空的");
assert.equal(PUSH_TYPE_FACE_UNWELCOME_HIT, "face.unwelcome-hit", "与后端 AppNotificationTypes.FaceUnwelcomeHit 一致");
assert.equal(PUSH_TYPE_FACE_UNWELCOME_EXPIRING, "face.unwelcome-expiring", "与后端 AppNotificationTypes.FaceUnwelcomeExpiring 一致");

// 名单条目将到期 → 「名单」页签 · 名单条目
assert.deepEqual(resolvePushTarget("face.unwelcome-expiring", {}), { kind: "face-hub", params: { tab: "list", sub: "entries" } });

// 其它 face.*（含将来新增）→ 合并入口，不指定页签（由合并页按各页签权限退回第一个可见页签）
assert.deepEqual(resolvePushTarget("face.something-new", {}), { kind: "face-hub", params: {} });
assert.deepEqual(resolvePushTarget("face.", {}), { kind: "face-hub", params: {} });

// 前后空白容忍
assert.deepEqual(resolvePushTarget("  face.unwelcome-hit  ", {}), { kind: "face-hub", params: HIT_PARAMS });

// 其它类型 → 通知收件箱
for (const type of ["approval.submitted", "approval.decided", "store.price_updates", "container.new_products", "system.test", "unknown.type"]) {
  assert.deepEqual(resolvePushTarget(type, { notificationId: "n1", type }), INBOX, `${type} 落到收件箱`);
}
// 前缀只认 "face."：不是 face 开头 / 只是包含 face 的类型不进合并页
assert.deepEqual(resolvePushTarget("interface.changed", {}), INBOX);
assert.deepEqual(resolvePushTarget("faces.x", {}), INBOX);

// 未知 / 缺字段 → 通知收件箱
for (const type of [undefined, null, "", "   ", 42, {}, [], true]) {
  assert.deepEqual(resolvePushTarget(type, undefined), INBOX, `type=${JSON.stringify(type)} 落到收件箱`);
}
assert.deepEqual(resolvePushTarget("approval.decided"), INBOX, "data 省略也可以");
assert.deepEqual(resolvePushTarget("approval.decided", null), INBOX);

// 路由目标能被合并页接受：生成的路由经 parseFaceHubParams 往返不丢参数
{
  const target = resolvePushTarget("face.unwelcome-hit", {});
  assert.equal(target.kind, "face-hub");
  if (target.kind === "face-hub") {
    const route = buildFaceHubRoute(target.params);
    assert.equal(route.pathname, "/(shell)/face-hub");
    assert.deepEqual(route.params, HIT_PARAMS);
    assert.deepEqual(parseFaceHubParams(route.params), target.params);
    // 没有「命中」页签权限时，合并页的既有逻辑退回第一个可见页签（这里不重复做权限判断）
    assert.equal(resolveFaceHubActiveTab(["hits"], target.params.tab), "hits");
    assert.equal(resolveFaceHubActiveTab(["hits", "capture", "list"], target.params.tab), "hits");
    assert.equal(resolveFaceHubActiveTab(["list"], target.params.tab), "list");
    assert.equal(resolveFaceHubActiveTab([], target.params.tab), null);
  }
}

// 推送与通知收件箱点同一条疑似命中通知：各权限组合下最终落点必须一致（push 不看权限，靠合并页的页签回退达成）
{
  const pushTarget = resolvePushTarget("face.unwelcome-hit", {});
  assert.equal(pushTarget.kind, "face-hub");
  if (pushTarget.kind === "face-hub") {
    const combos = [
      { canViewHits: true, canViewList: true },
      { canViewHits: true, canViewList: false },
      { canViewHits: false, canViewList: true },
    ];
    for (const access of combos) {
      const visibleTabs: FaceHubTabKey[] = [];
      if (access.canViewHits) visibleTabs.push("hits");
      if (access.canViewList) visibleTabs.push("list");
      const inboxTarget = resolveNotificationTarget({ type: "face.unwelcome-hit" }, access);
      assert.equal(inboxTarget.kind, "route");
      if (inboxTarget.kind !== "route") continue;
      const label = JSON.stringify(access);
      const pushTab = resolveFaceHubActiveTab(visibleTabs, pushTarget.params.tab);
      assert.equal(pushTab, inboxTarget.params.tab, `${label}：推送与收件箱落在同一个一级页签`);
      if (pushTab === "hits") {
        assert.equal(pushTarget.params.hitStatus, inboxTarget.params.hitStatus, `${label}：同一个命中状态`);
      } else {
        assert.equal(pushTarget.params.sub, inboxTarget.params.sub, `${label}：名单页签里同一个二级分段`);
      }
    }
  }
}

// ───────── 设备管家电池告警 / 每日汇总 ─────────
{
  const deviceId = "0f3c2a9b8d7e6f5a4b3c2d1e0f9a8b7c";
  const detail = { kind: "device-agent", href: `/device-agent/detail?deviceId=${deviceId}&tab=battery` } as const;
  const list = { kind: "device-agent", href: "/device-agent" } as const;
  const batteryList = { kind: "device-agent", href: "/device-agent?filter=battery" } as const;

  // 电池告警：合法 deviceId（32 位小写十六进制）→ 这台平板详情的「电池」页签
  assert.deepEqual(
    resolvePushTarget("device-agent.battery-alert", { notificationId: "n1", type: "device-agent.battery-alert", deviceId, storeCode: "1042", alertType: "OVERHEAT" }),
    detail,
  );
  assert.deepEqual(resolvePushTarget("  device-agent.battery-alert ", { deviceId }), detail, "前后空白容忍");
  // 没有 / 不合法的 deviceId → 设备管家列表（不把可疑值拼进路由）
  for (const data of [undefined, null, {}, { deviceId: deviceId.toUpperCase() }, { deviceId: "a/b" }, { deviceId: 42 }, { deviceId: `${deviceId}&tab=lock` }]) {
    assert.deepEqual(resolvePushTarget("device-agent.battery-alert", data), list, `data=${JSON.stringify(data)} 进列表`);
  }
  // 每日汇总 → 设备管家列表 · 只看电池异常
  assert.deepEqual(resolvePushTarget("device-agent.battery-daily", { notificationId: "n2", type: "device-agent.battery-daily", date: "2026-12-06" }), batteryList);
  assert.deepEqual(resolvePushTarget("device-agent.battery-daily"), batteryList, "data 省略也可以");
  // 其它 device-agent.* 不认识：照旧进收件箱
  assert.deepEqual(resolvePushTarget("device-agent.something-new", { deviceId }), INBOX);

  // 推送与收件箱点同一条：能看设备管家时落点一致；不能看时收件箱只标已读，推送交给目标页显示「没有权限」
  const cases: { type: string; data: Record<string, string> }[] = [
    { type: "device-agent.battery-alert", data: { deviceId, storeCode: "1042", alertType: "OVERHEAT" } },
    { type: "device-agent.battery-alert", data: { storeCode: "1042" } },
    { type: "device-agent.battery-daily", data: { date: "2026-12-06" } },
  ];
  for (const { type, data } of cases) {
    const pushTarget = resolvePushTarget(type, data);
    assert.equal(pushTarget.kind, "device-agent");
    const inboxTarget = resolveNotificationTarget({ type, data }, { canViewHits: false, canViewList: false, canViewDeviceAgent: true });
    assert.equal(inboxTarget.kind, "device-agent");
    if (pushTarget.kind === "device-agent" && inboxTarget.kind === "device-agent") {
      assert.equal(pushTarget.href, inboxTarget.href, `${type}：推送与收件箱同一落点`);
    }
    assert.deepEqual(resolveNotificationTarget({ type, data }, { canViewHits: true, canViewList: true, canViewDeviceAgent: false }), { kind: "none" });
  }
}

console.log("push-routing.test.ts: ok");
