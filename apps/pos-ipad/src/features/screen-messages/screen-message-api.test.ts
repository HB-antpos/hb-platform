import assert from "node:assert/strict";
import test from "node:test";

import {
  HbposScreenMessageApi,
  normalizeScreenMessageSync,
} from "./screen-message-api";

import {
  HbposApiError,
  type HbposTransport,
  type HbposTransportRequest,
} from "@/core/api/hbpos-api";

function transportReturning(
  respond: (request: HbposTransportRequest) => unknown,
): { transport: HbposTransport; requests: HbposTransportRequest[] } {
  const requests: HbposTransportRequest[] = [];
  return {
    requests,
    transport: {
      request: async <T>(request: HbposTransportRequest) => {
        requests.push(request);
        return { status: 200, data: respond(request) as T };
      },
    },
  };
}

test("拉取：带上次的指纹；启动后第一次（空串）不带指纹；每次都声明本机会显示比对照片", async () => {
  const { requests, transport } = transportReturning(() => ({
    success: true,
    data: {
      changed: false,
      hash: "abc",
      messages: null,
      serverTimeUtc: "2026-12-09T04:08:00Z",
    },
  }));
  const api = new HbposScreenMessageApi(transport);

  const first = await api.fetchPending("");
  assert.equal(requests[0]?.method, "GET");
  assert.equal(
    requests[0]?.url,
    "/api/v1/stores/current/screen-messages/pending",
  );
  assert.deepEqual(requests[0]?.params, { caps: "face-hit" });
  assert.deepEqual(first, {
    changed: false,
    hash: "abc",
    messages: null,
    serverTimeMs: Date.UTC(2026, 11, 9, 4, 8, 0),
  });

  await api.fetchPending("abc");
  assert.deepEqual(requests[1]?.params, { caps: "face-hit", knownHash: "abc" });
});

test("打开了充气预定才声明 booking，并把预定原样带出来；消息照旧整理", async () => {
  const bookings = [{ bookingGuid: "b1" }];
  const { requests, transport } = transportReturning(() => ({
    success: true,
    data: { changed: true, hash: "h", messages: [], serverTimeUtc: null, bookings },
  }));
  const api = new HbposScreenMessageApi(transport);
  const sync = await api.fetchPending("abc", { balloonBookings: true });
  assert.deepEqual(requests[0]?.params, { caps: "face-hit,booking", knownHash: "abc" });
  assert.deepEqual(sync.balloonBookings, bookings);
  assert.deepEqual(sync.messages, []);
  const off = await api.fetchPending("abc", { balloonBookings: false });
  assert.deepEqual(requests[1]?.params, { caps: "face-hit", knownHash: "abc" });
  assert.equal("balloonBookings" in off, false);
});

test("拉取结果整理成状态机用的结构，坏数据整条丢弃", () => {
  const sync = normalizeScreenMessageSync({
    changed: true,
    hash: "h1",
    serverTimeUtc: "2026-12-09T04:08:00+00:00",
    messages: [
      {
        id: "m1",
        body: "下午 2 点 Toll 送货 3 板",
        isUrgent: true,
        senderName: " Sean（总部） ",
        targetAllDevices: true,
        createdAtUtc: "2026-12-09T04:05:00+00:00",
        expiresAtUtc: "2026-12-09T13:59:59+00:00",
        images: [
          { id: "i1", url: "https://files.example.test/a.jpg", width: 1200, height: 900 },
          { id: "i2", url: "javascript:alert(1)", width: 1, height: 1 },
          { id: "", url: "https://files.example.test/b.jpg" },
          { id: "i4", url: "https://files.example.test/c.jpg", width: null, height: 0 },
        ],
      },
      // 没有 id、没有发送时间的都不要。
      { id: "", body: "x", createdAtUtc: "2026-12-09T04:05:00Z" },
      { id: "m3", body: "x", createdAtUtc: "not-a-date" },
      null,
    ],
  });
  assert.equal(sync.changed, true);
  assert.equal(sync.hash, "h1");
  assert.deepEqual(sync.messages, [
    {
      id: "m1",
      body: "下午 2 点 Toll 送货 3 板",
      isUrgent: true,
      senderName: "Sean（总部）",
      targetAllDevices: true,
      createdAtMs: Date.UTC(2026, 11, 9, 4, 5, 0),
      expiresAtMs: Date.UTC(2026, 11, 9, 13, 59, 59),
      images: [
        { id: "i1", url: "https://files.example.test/a.jpg", width: 1200, height: 900 },
        { id: "i4", url: "https://files.example.test/c.jpg", width: null, height: null },
      ],
    },
  ]);
});

test("changed 为 true 却没带列表：按没变处理，不清空屏幕", () => {
  const sync = normalizeScreenMessageSync({ changed: true, hash: "h2" });
  assert.equal(sync.changed, false);
  assert.equal(sync.messages, null);
  assert.equal(sync.serverTimeMs, null);
});

test("确认：请求体带收银员、收起次数和版本号；成功返回 acked", async () => {
  const { requests, transport } = transportReturning(() => ({
    success: true,
    data: { id: "m 1", ackedAtUtc: "2026-12-09T04:10:00Z" },
  }));
  const api = new HbposScreenMessageApi(transport);
  const input = {
    cashierId: "1001",
    cashierName: "Amy",
    minimizeCount: 2,
    appVersion: "0.2.0 (22)",
  };

  assert.equal(await api.acknowledge("m 1", input), "acked");
  assert.equal(requests[0]?.method, "POST");
  assert.equal(
    requests[0]?.url,
    "/api/v1/stores/current/screen-messages/m%201/ack",
  );
  assert.deepEqual(requests[0]?.data, input);
});

test("确认：服务端返回 404 → gone；网关的 404、断网、其他错误照常抛出", async () => {
  const input = {
    cashierId: null,
    cashierName: null,
    minimizeCount: 0,
    appVersion: null,
  };
  const failing = (error: unknown) =>
    new HbposScreenMessageApi({
      request: async () => {
        throw error;
      },
    });

  assert.equal(
    await failing(
      new HbposApiError("消息不存在、已撤回或已过期", {
        kind: "http",
        status: 404,
        code: "SCREEN_MESSAGE_NOT_FOUND",
        apiEnvelope: true,
      }),
    ).acknowledge("m1", input),
    "gone",
  );
  await assert.rejects(
    failing(
      new HbposApiError("Not Found", {
        kind: "http",
        status: 404,
        apiEnvelope: false,
      }),
    ).acknowledge("m1", input),
  );
  await assert.rejects(
    failing(
      new HbposApiError("网络连接失败", {
        kind: "transport",
        code: "NO_HTTP_RESPONSE",
      }),
    ).acknowledge("m1", input),
  );
  await assert.rejects(
    failing(
      new HbposApiError("Server error", {
        kind: "http",
        status: 500,
        apiEnvelope: true,
      }),
    ).acknowledge("m1", input),
  );
});

test("比对提醒：带上相似度、抓拍时间和两张照片的标签；普通消息没有这些字段", () => {
  const sync = normalizeScreenMessageSync({
    changed: true,
    hash: "h2",
    messages: [
      {
        id: "f1",
        body: "Possible match. Please check the two photos.",
        createdAtUtc: "2026-12-24T03:32:00Z",
        expiresAtUtc: "2026-12-24T04:02:00Z",
        kind: "face-hit",
        scorePercent: 97,
        capturedAtUtc: "2026-12-24T03:31:48Z",
        images: [
          { id: "a", url: "https://files.example.test/a", role: "reference" },
          { id: "b", url: "https://files.example.test/b", role: "capture" },
          { id: "c", url: "https://files.example.test/c", role: "other" },
        ],
      },
      { id: "m1", body: "x", createdAtUtc: "2026-12-24T03:32:00Z", kind: "future-kind" },
    ],
  });
  const [faceHit, plain] = sync.messages ?? [];
  assert.deepEqual(faceHit?.faceHit, {
    scorePercent: 97,
    capturedAtMs: Date.UTC(2026, 11, 24, 3, 31, 48),
  });
  assert.deepEqual(
    faceHit?.images.map((image) => image.role),
    ["reference", "capture", undefined],
  );
  assert.equal(plain && "faceHit" in plain, false);
});
