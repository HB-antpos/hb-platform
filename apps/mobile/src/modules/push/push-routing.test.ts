// 点击推送的去向映射：全部分支。
import assert from "node:assert/strict";
import { buildFaceHubRoute, parseFaceHubParams, resolveFaceHubActiveTab, type FaceHubTabKey } from "../navigation/face-hub";
import { buildDeviceAgentDetailHref, buildDeviceAgentListHref } from "../device-agent/routes";
import { resolveNotificationTarget } from "../notifications/logic";
import { buildPosMessageDetailHref, POS_MESSAGES_ROUTES } from "../pos-messages/routes";
import {
  FACE_HIT_PUSH_PARAMS,
  PUSH_TYPE_DEVICE_AGENT_PREFIX,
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
// 员工头像：锁屏推送的 data 里没有照片编号，待审去列表，结果去个人信息页
assert.deepEqual(resolvePushTarget("approval.avatar-submitted", { notificationId: "n1" }), { kind: "employee-avatar", href: "/(shell)/employee-avatar-review" });
assert.deepEqual(resolvePushTarget("approval.avatar-decided", {}), { kind: "employee-avatar", href: "/(shell)/employee-profile" });
// 前缀只认 "face."：不是 face 开头 / 只是包含 face 的类型不进合并页
assert.deepEqual(resolvePushTarget("interface.changed", {}), INBOX);
assert.deepEqual(resolvePushTarget("faces.x", {}), INBOX);

// 其它设备管家类（device-agent.*，推送敏感前缀；电池两类除外，见下方）→ 通知收件箱：推送 data 只有 notificationId 与 type，没有 deviceId
assert.equal(PUSH_TYPE_DEVICE_AGENT_PREFIX, "device-agent.", "与后端 ExpoPushOptions.DefaultSensitiveTypePrefixes 里的前缀一致");
for (const type of ["device-agent.photo-uploaded", "device-agent.something-new", "device-agent.", "  device-agent.photo-uploaded  "]) {
  assert.deepEqual(resolvePushTarget(type, { notificationId: "n1", type }), INBOX, `${type} 落到收件箱`);
}
// 丢失模式三种也是敏感类型：推送一律落到收件箱（多带了 deviceId 也不跳），在收件箱里点同一条才进该平板详情
for (const type of ["device-agent.lost-locked", "device-agent.lost-reconnected", "device-agent.lost-photo-uploaded"]) {
  const data = { deviceId: "0123456789abcdef0123456789abcdef", caseId: "42" };
  assert.deepEqual(resolvePushTarget(type, { notificationId: "n1", type }), INBOX, `${type} 落到收件箱`);
  assert.deepEqual(resolvePushTarget(type, { notificationId: "n1", type, ...data }), INBOX, `${type} 带了 deviceId 也落到收件箱`);
  assert.deepEqual(
    resolveNotificationTarget({ type, data }, { canViewHits: false, canViewList: false, canOpenDeviceAgent: true }),
    { kind: "route", routeName: "device-agent-detail", params: { deviceId: data.deviceId, tab: "find" } },
  );
}
assert.deepEqual(
  resolvePushTarget("device-agent.photo-uploaded", { notificationId: "n1", type: "device-agent.photo-uploaded", deviceId: "0123456789abcdef0123456789abcdef" }),
  INBOX,
  "远程拍照属于监控类信息：即使推送 data 里多带了 deviceId 也不在推送这层跳，权限判断在收件箱那边",
);
{
  // 推送落到收件箱后，用户在收件箱里点同一条通知（站内通知的 data 带 deviceId）才进该平板详情
  const inboxTarget = resolveNotificationTarget(
    { type: "device-agent.photo-uploaded", data: { deviceId: "0123456789abcdef0123456789abcdef", commandId: "7" } },
    { canViewHits: false, canViewList: false, canOpenDeviceAgent: true },
  );
  assert.equal(inboxTarget.kind === "route" ? inboxTarget.routeName : inboxTarget.kind, "device-agent-detail");
  // 推送 data 本身（没有 deviceId）在收件箱规则下也不会跳：两边口径一致
  assert.deepEqual(
    resolveNotificationTarget(
      { type: "device-agent.photo-uploaded", data: { notificationId: "n1", type: "device-agent.photo-uploaded" } },
      { canViewHits: false, canViewList: false, canOpenDeviceAgent: true },
    ),
    { kind: "none" },
  );
}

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
      { canViewHits: true, canViewList: true, canOpenDeviceAgent: true },
      { canViewHits: true, canViewList: false, canOpenDeviceAgent: false },
      { canViewHits: false, canViewList: true, canOpenDeviceAgent: false },
    ];
    for (const access of combos) {
      const visibleTabs: FaceHubTabKey[] = [];
      if (access.canViewHits) visibleTabs.push("hits");
      if (access.canViewList) visibleTabs.push("list");
      const inboxTarget = resolveNotificationTarget({ type: "face.unwelcome-hit" }, access);
      assert.equal(inboxTarget.kind, "route");
      if (inboxTarget.kind !== "route" || inboxTarget.routeName !== "face-hub") {
        assert.fail("疑似命中在收件箱里必须进 face-hub");
      }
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
// 两者都在后端推送豁免表里：锁屏显示原文，电池告警的推送 data 带 deviceId / storeCode / alertType。
{
  const deviceId = "0f3c2a9b8d7e6f5a4b3c2d1e0f9a8b7c";
  const batteryList = { kind: "device-agent", href: "/device-agent?filter=battery" } as const;
  const batteryDetail = { kind: "device-agent", href: `/device-agent/detail?deviceId=${deviceId}&tab=battery` } as const;
  const canOpen = { canViewHits: false, canViewList: false, canOpenDeviceAgent: true };

  // 电池告警：data 带合法 deviceId → 直达该平板的「电池」页签，与收件箱点同一条的落点一致
  const alertData = { notificationId: "n1", type: "device-agent.battery-alert", deviceId, storeCode: "1042", alertType: "OVERHEAT" };
  assert.deepEqual(resolvePushTarget("device-agent.battery-alert", alertData), batteryDetail);
  assert.deepEqual(resolvePushTarget("  device-agent.battery-alert ", alertData), batteryDetail, "类型前后空白容忍");
  assert.deepEqual(
    resolvePushTarget("device-agent.battery-alert", { ...alertData, deviceId: `  ${deviceId.toUpperCase()} ` }),
    batteryDetail,
    "deviceId 去空白、转小写后再拼路径",
  );
  const inboxAlert = resolveNotificationTarget({ type: "device-agent.battery-alert", data: { deviceId, storeCode: "1042", alertType: "OVERHEAT" } }, canOpen);
  assert.deepEqual(inboxAlert, { kind: "route", routeName: "device-agent-detail", params: { deviceId, tab: "battery" } });
  if (inboxAlert.kind === "route" && inboxAlert.routeName === "device-agent-detail") {
    assert.equal(buildDeviceAgentDetailHref(inboxAlert.params.deviceId, inboxAlert.params.tab), batteryDetail.href, "推送与收件箱同一落点");
  }

  // 缺 deviceId（如仍按敏感处理的旧后端只带 notificationId 与 type）或 deviceId 不合法 → 收件箱，不拼出坏路径
  for (const data of [
    { notificationId: "n1", type: "device-agent.battery-alert" },
    { ...alertData, deviceId: "" },
    { ...alertData, deviceId: "not-a-device" },
    { ...alertData, deviceId: "../device-agent" },
    { ...alertData, deviceId: 12345 },
    {},
    null,
    "device-agent.battery-alert",
    undefined,
  ]) {
    assert.deepEqual(resolvePushTarget("device-agent.battery-alert", data), INBOX, `data=${JSON.stringify(data)} 落到收件箱`);
  }

  // 每日汇总：落点不依赖 data → 直接进设备管家列表 · 只看电池异常，与收件箱点同一条一致
  assert.deepEqual(resolvePushTarget("device-agent.battery-daily", { notificationId: "n2", type: "device-agent.battery-daily" }), batteryList);
  assert.deepEqual(resolvePushTarget("  device-agent.battery-daily ", {}), batteryList, "前后空白容忍");
  assert.deepEqual(resolvePushTarget("device-agent.battery-daily"), batteryList, "data 省略也可以");
  const inboxDaily = resolveNotificationTarget({ type: "device-agent.battery-daily", data: { date: "2026-12-06" } }, canOpen);
  assert.ok(inboxDaily.kind === "route" && inboxDaily.routeName === "device-agent-list");
  if (inboxDaily.kind === "route" && inboxDaily.routeName === "device-agent-list") {
    assert.equal(buildDeviceAgentListHref(inboxDaily.params.filter), batteryList.href, "推送与收件箱同一落点");
  }
  // 进不了设备管家：收件箱只标已读；推送交给列表页自己显示「没有权限」
  assert.deepEqual(
    resolveNotificationTarget({ type: "device-agent.battery-daily" }, { canViewHits: true, canViewList: true, canOpenDeviceAgent: false }),
    { kind: "none" },
  );
}

// 收银屏消息被确认（pos-message.acknowledged，不在敏感前缀里，推送 data 带 messageId）→ 这条消息的详情；
// messageId 缺失或不合法 → 通知收件箱。与收件箱里点同一条通知落在同一页。
{
  const messageId = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const detail = { kind: "pos-messages", href: `/pos-messages/detail?id=${messageId}` } as const;
  const data = { notificationId: "n1", type: "pos-message.acknowledged", messageId, storeCode: "1013", deviceCode: "POS_1013_0256" };
  assert.deepEqual(resolvePushTarget("pos-message.acknowledged", data), detail);
  assert.deepEqual(resolvePushTarget("  pos-message.acknowledged ", data), detail, "类型前后空白容忍");
  assert.deepEqual(resolvePushTarget("pos-message.acknowledged", { ...data, messageId: ` ${messageId.toUpperCase()} ` }), detail, "编号去空白、转小写");
  for (const bad of [
    undefined,
    null,
    "messageId",
    {},
    { notificationId: "n1", type: "pos-message.acknowledged" },
    { ...data, messageId: "" },
    { ...data, messageId: 42 },
    { ...data, messageId: "../pos-messages/new" },
    { ...data, messageId: messageId.replace(/-/g, "") },
    { ...data, messageId: `${messageId}/revoke` },
  ]) {
    assert.deepEqual(resolvePushTarget("pos-message.acknowledged", bad), INBOX, `data=${JSON.stringify(bad)} 落到收件箱`);
  }
  // 只认这一个类型：同前缀的其它类型（将来新增的）仍落收件箱，等有了明确去向再加。
  assert.deepEqual(resolvePushTarget("pos-message.something-new", data), INBOX);
  assert.deepEqual(resolvePushTarget("pos-message.", data), INBOX);

  const canOpen = { canViewHits: false, canViewList: false, canOpenDeviceAgent: false, canOpenPosMessages: true };
  const inboxTarget = resolveNotificationTarget({ type: "pos-message.acknowledged", data: { messageId, storeCode: "1013", deviceCode: "POS_1013_0256" } }, canOpen);
  assert.deepEqual(inboxTarget, { kind: "route", routeName: "pos-message-detail", params: { messageId } });
  if (inboxTarget.kind === "route" && inboxTarget.routeName === "pos-message-detail") {
    assert.equal(buildPosMessageDetailHref(inboxTarget.params.messageId), detail.href, "推送与收件箱同一落点");
  }
  assert.ok(detail.href.startsWith(`${POS_MESSAGES_ROUTES.detail}?`));
}

// 群聊：未接来电去通话记录，新消息进那个群；编号不合法时落收件箱，不拼进路径。
{
  const conversationId = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const missedCallId = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  assert.deepEqual(resolvePushTarget("chat.message", { conversationId, missedCallId }), { kind: "chat", href: "/chat/calls" });
  assert.deepEqual(resolvePushTarget("chat.message", { conversationId }), { kind: "chat", href: `/chat/room?id=${conversationId}` });
  assert.deepEqual(resolvePushTarget("chat.message", { conversationId, missedCallId: "x" }), { kind: "chat", href: `/chat/room?id=${conversationId}` });
  for (const bad of [undefined, null, "x", {}, { conversationId: 42 }, { conversationId: [conversationId] }, { conversationId: "../settings" }]) {
    assert.deepEqual(resolvePushTarget("chat.message", bad), INBOX, `data=${JSON.stringify(bad)} 落到收件箱`);
  }
}

// ───────── 贺卡填报任务 ─────────
{
  const data = { notificationId: "n1", type: "seasonal-card.task", taskGuid: "t", cardType: "1", storeCode: "1013" };
  assert.deepEqual(resolvePushTarget(" seasonal-card.task ", data), { kind: "seasonal-cards", href: "/(shell)/seasonal-cards?storeCode=1013" });
  assert.deepEqual(resolvePushTarget("seasonal-card.task"), { kind: "seasonal-cards", href: "/(shell)/seasonal-cards" }, "管几家店的没有 storeCode");
  assert.deepEqual(resolvePushTarget("seasonal-card.other", data), INBOX);
}

console.log("push-routing.test.ts: ok");
