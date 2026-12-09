import assert from "node:assert/strict";
import {
  normalizePosMessageDetail,
  normalizePosMessageDevices,
  normalizePosMessagePage,
  normalizePosMessageStores,
  normalizePosMessageSummary,
  normalizePosMessageUploadSignature,
  POS_MESSAGE_PAGE_SIZE,
} from "./api";

// 接口返回值一律按不可信输入规范化：字段缺失、类型不对、取值不认识都不能让页面崩，也不能显示成比实际更乐观的状态。

// ───────── 分店 ─────────
assert.deepEqual(
  normalizePosMessageStores([{ storeCode: " 1013 ", storeName: " Kotara " }, { storeCode: 1009 }, { storeName: "没有编号" }, null, "x"]),
  [{ storeCode: "1013", storeName: "Kotara" }, { storeCode: "1009", storeName: "1009" }],
  "没有编号的丢掉；没有名称用编号顶上",
);
assert.deepEqual(normalizePosMessageStores(null), []);
assert.deepEqual(normalizePosMessageStores({ items: [] }), [], "不是数组按空处理");

// ───────── 设备 ─────────
assert.deepEqual(
  normalizePosMessageDevices([
    {
      deviceCode: "POS_1013_0256",
      deviceSystem: "AndroidTablet",
      isOnline: true,
      lastHeartbeatAt: "2026-12-09T03:16:00Z",
      currentCashierName: "Amy",
      appVersion: "1.0.14",
      supported: true,
    },
    { deviceCode: "POS_1013_1120", deviceSystem: "iPadOS", isOnline: false, lastHeartbeatAt: "2026-12-09T01:03:00", currentCashierName: " ", appVersion: null, supported: false },
    { deviceCode: "POS_1013_0931" },
    { deviceSystem: "Windows" },
  ]),
  [
    {
      deviceCode: "POS_1013_0256",
      deviceSystem: "AndroidTablet",
      isOnline: true,
      lastHeartbeatAt: "2026-12-09T03:16:00Z",
      currentCashierName: "Amy",
      appVersion: "1.0.14",
      supported: true,
    },
    {
      deviceCode: "POS_1013_1120",
      deviceSystem: "iPadOS",
      isOnline: false,
      // 没有时区标记的时间补 Z，按 UTC 解析
      lastHeartbeatAt: "2026-12-09T01:03:00Z",
      currentCashierName: null,
      appVersion: null,
      supported: false,
    },
    // 缺字段：按离线、支持处理（宁可少提示「版本太旧」，也不把正常设备标错）
    { deviceCode: "POS_1013_0931", deviceSystem: "", isOnline: false, lastHeartbeatAt: null, currentCashierName: null, appVersion: null, supported: true },
  ],
);

// ───────── 消息摘要 ─────────
const rawSummary = {
  id: " 0f8fad5b-d9cb-469f-a165-70867728950e ",
  storeCode: "1013",
  storeName: "Kotara",
  targetAllDevices: false,
  deviceCodes: ["POS_1013_0256", " ", 7, null],
  body: "下午 2 点 Toll 送货 3 板\n请留一个人在后门收货",
  isUrgent: true,
  ackMode: "each",
  senderName: " Sean ",
  createdAtUtc: "2026-12-09T03:05:00.123",
  expiresAtUtc: "2026-12-09T12:59:59Z",
  revokedAtUtc: null,
  status: "active",
  images: [
    { id: "img-1", url: "https://files.example/1.jpg", width: 1600, height: 1200 },
    { id: "img-2", url: "", width: 10, height: 10 },
    { id: "img-3", url: "https://files.example/3.jpg", width: 0, height: "abc" },
  ],
  counts: { total: 3, acked: 1, showing: "1", undelivered: -4 },
};
assert.deepEqual(normalizePosMessageSummary(rawSummary), {
  id: "0f8fad5b-d9cb-469f-a165-70867728950e",
  storeCode: "1013",
  storeName: "Kotara",
  targetAllDevices: false,
  deviceCodes: ["POS_1013_0256", "7"],
  body: "下午 2 点 Toll 送货 3 板\n请留一个人在后门收货",
  isUrgent: true,
  ackMode: "each",
  senderName: "Sean",
  createdAtUtc: "2026-12-09T03:05:00.123Z",
  expiresAtUtc: "2026-12-09T12:59:59Z",
  revokedAtUtc: null,
  status: "active",
  images: [
    { id: "img-1", url: "https://files.example/1.jpg", width: 1600, height: 1200 },
    { id: "img-3", url: "https://files.example/3.jpg", width: null, height: null },
  ],
  counts: { total: 3, acked: 1, showing: 1, undelivered: 0 },
});
{
  // 不认识的取值按最保守的处理：状态按已结束（不显示撤回、不自动刷新），确认方式按「一台确认即可」。
  const odd = normalizePosMessageSummary({ id: "x", status: "paused", ackMode: "majority" });
  assert.equal(odd.status, "expired");
  assert.equal(odd.ackMode, "any");
  assert.equal(odd.storeName, "", "没有分店编号也没有名称");
  assert.deepEqual(odd.counts, { total: 0, acked: 0, showing: 0, undelivered: 0 });
  assert.deepEqual(odd.images, []);
  assert.equal(odd.createdAtUtc, "");
  assert.equal(normalizePosMessageSummary(null).id, "", "整个不是对象也不抛错");
}
for (const status of ["active", "acked", "expired", "revoked"]) assert.equal(normalizePosMessageSummary({ status }).status, status);

// ───────── 列表（翻页） ─────────
{
  const page = normalizePosMessagePage({ items: [rawSummary, { body: "没有编号的不要" }], total: 37, page: 2, pageSize: 20 });
  assert.equal(page.items.length, 1);
  assert.deepEqual([page.total, page.page, page.pageSize], [37, 2, 20]);
  const empty = normalizePosMessagePage(undefined);
  assert.deepEqual(empty, { items: [], total: 0, page: 1, pageSize: POS_MESSAGE_PAGE_SIZE });
  assert.equal(normalizePosMessagePage({ items: [rawSummary], page: 0, pageSize: 0 }).page, 1, "页码至少是 1");
  assert.equal(normalizePosMessagePage({ items: [rawSummary] }).total, 1, "缺 total 按本页条数");
}

// ───────── 详情与回执 ─────────
{
  const detail = normalizePosMessageDetail({
    ...rawSummary,
    canRevoke: true,
    receipts: [
      {
        deviceCode: "POS_1013_0256",
        deviceSystem: "AndroidTablet",
        state: "acked",
        deliveredAtUtc: "2026-12-09T03:05:00Z",
        ackedAtUtc: "2026-12-09T03:12:00",
        ackedByCashierName: "Amy",
        minimizeCount: 1,
        isOnline: true,
        lastHeartbeatAt: "2026-12-09T03:16:00Z",
        supported: true,
      },
      { deviceCode: "POS_1013_1120", state: "queued", minimizeCount: -2 },
      { state: "acked" },
    ],
  });
  assert.equal(detail.canRevoke, true);
  assert.equal(detail.id, "0f8fad5b-d9cb-469f-a165-70867728950e");
  assert.deepEqual(detail.receipts, [
    {
      deviceCode: "POS_1013_0256",
      deviceSystem: "AndroidTablet",
      state: "acked",
      deliveredAtUtc: "2026-12-09T03:05:00Z",
      ackedAtUtc: "2026-12-09T03:12:00Z",
      ackedByCashierName: "Amy",
      minimizeCount: 1,
      isOnline: true,
      lastHeartbeatAt: "2026-12-09T03:16:00Z",
      supported: true,
    },
    // 不认识的回执状态按「未送达」：不会让人误以为已经有人看到
    {
      deviceCode: "POS_1013_1120",
      deviceSystem: null,
      state: "undelivered",
      deliveredAtUtc: null,
      ackedAtUtc: null,
      ackedByCashierName: null,
      minimizeCount: 0,
      isOnline: false,
      lastHeartbeatAt: null,
      supported: true,
    },
  ]);
  const bare = normalizePosMessageDetail({ id: "x" });
  assert.equal(bare.canRevoke, false, "缺 canRevoke 按不能撤回");
  assert.deepEqual(bare.receipts, []);
}

// ───────── 上传签名 ─────────
assert.deepEqual(
  normalizePosMessageUploadSignature({
    imageId: " img-1 ",
    uploadUrl: "https://storage.example/put/1",
    method: "POST",
    headers: { "Content-Type": "image/jpeg", "x-amz-acl": "private", empty: "", nested: { a: 1 } },
    expiresAtUtc: "2026-12-09T03:10:00",
  }),
  {
    imageId: "img-1",
    uploadUrl: "https://storage.example/put/1",
    method: "PUT",
    headers: { "Content-Type": "image/jpeg", "x-amz-acl": "private" },
    expiresAtUtc: "2026-12-09T03:10:00Z",
  },
  "契约固定用 PUT；只保留字符串请求头",
);
assert.throws(() => normalizePosMessageUploadSignature({ uploadUrl: "https://storage.example/put/1" }), /Invalid upload signature/);
assert.throws(() => normalizePosMessageUploadSignature({ imageId: "img-1" }), /Invalid upload signature/);
assert.throws(() => normalizePosMessageUploadSignature(null), /Invalid upload signature/);

console.log("api-normalization.test.ts: ok");
