import assert from "node:assert/strict";
import type { AxiosRequestConfig } from "axios";
import { fromByteArray } from "base64-js";
import { CREATE_ENTRY_TIMEOUT_MS, IMAGE_TIMEOUT_MS, createFaceMatchApi, detectImageMime, type FaceMatchHttp } from "./api-core";
import { THUMBNAIL_BATCH_MAX } from "./constants";
import { FACE_HIT_NOTIFICATION_TYPE } from "./hit-unread";
import { buildCameraEnabledRequest } from "./cameras-logic";
import type { CreateEntryInput } from "./entry-form";
import { classifyReviewImageError } from "./errors";
import { normalizeFaceStoreProfile } from "./normalize";
import { buildProfileUpdateRequest, profileToEditValues } from "./profile-form";

interface Recorded {
  method: "get" | "post" | "put";
  url: string;
  data?: unknown;
  config?: AxiosRequestConfig;
}

function fakeHttp(reply: (call: Recorded) => unknown | Promise<unknown>) {
  const calls: Recorded[] = [];
  const handle = async (call: Recorded) => {
    calls.push(call);
    return { data: await reply(call) };
  };
  const http: FaceMatchHttp = {
    get: (url, config) => handle({ method: "get", url, config }),
    post: (url, data, config) => handle({ method: "post", url, data, config }),
    put: (url, data, config) => handle({ method: "put", url, data, config }),
  };
  return { http, calls };
}

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

async function run() {
  // ───────── 文件头识别 ─────────
  assert.equal(detectImageMime(JPEG), "image/jpeg");
  assert.equal(detectImageMime(PNG), "image/png");
  assert.equal(detectImageMime(Uint8Array.from([0x47, 0x49, 0x46, 0x38])), null, "GIF 不是服务端会返回的类型");
  assert.equal(detectImageMime(new TextEncoder().encode('{"success":false}')), null, "JSON 错误体不会被当成图片");
  assert.equal(detectImageMime(new Uint8Array(0)), null);

  // ───────── 配置、档案 ─────────
  {
    const { http, calls } = fakeHttp(() => ({ enabled: true, permissions: { unwelcomeReview: true } }));
    const api = createFaceMatchApi(http);
    const config = await api.getConfig();
    assert.equal(config.permissions.unwelcomeReview, true);
    assert.equal(calls[0].url, "/react/v1/face-match/config");
    assert.equal(calls[0].method, "get");
    assert.equal((calls[0].config?.headers as Record<string, string>)["Cache-Control"], "no-store", "所有请求带 no-store");
  }
  {
    const { http, calls } = fakeHttp(() => ({ storeCode: "10/08", mode: 1 }));
    const api = createFaceMatchApi(http);
    await api.getProfile("10/08");
    assert.equal(calls[0].url, "/react/v1/face-match/profiles/10%2F08", "门店编码做 URL 编码");
    const profile = normalizeFaceStoreProfile({ storeCode: "1008", mode: 2, piaReference: "PIA-1", legalSignoffAt: "2026-09-20T03:00:00Z" });
    const request = buildProfileUpdateRequest(profile, { ...profileToEditValues(profile), mode: 0 });
    await api.updateProfile("1008", request);
    assert.equal(calls[1].method, "put");
    assert.equal(calls[1].url, "/react/v1/face-match/profiles/1008");
    assert.deepEqual(calls[1].data, request, "PUT 请求体原样发送");
    assert.equal((calls[1].data as typeof request).piaReference, "PIA-1", "未编辑的合规字段随请求带回");
  }

  // ───────── 列表查询参数与 Web 一致 ─────────
  {
    const { http, calls } = fakeHttp(() => ({ items: [{ entryId: "e1" }], page: 2, pageSize: 20, hasMore: true }));
    const api = createFaceMatchApi(http);
    const page = await api.listEntries({ status: 0, storeCode: "1008", page: 2, pageSize: 20 });
    assert.deepEqual(calls[0].config?.params, { status: "0", storeCode: "1008", page: 2, pageSize: 20 });
    assert.equal(calls[0].url, "/react/v1/face-match/unwelcome/entries");
    assert.equal(page.items[0].entryId, "e1");
    assert.equal(page.hasMore, true);
    await api.listTasks({ page: 1, pageSize: 20 });
    assert.equal(calls[1].url, "/react/v1/face-match/unwelcome/tasks");
    assert.deepEqual(calls[1].config?.params, { status: undefined, storeCode: undefined, page: 1, pageSize: 20 });
  }

  // ───────── 批准 / 撤回 / 备注 / 复核 ─────────
  {
    const { http, calls } = fakeHttp(() => ({ entryId: "e/1", taskId: "t1" }));
    const api = createFaceMatchApi(http);
    await api.approveEntry("e/1");
    assert.equal(calls[0].url, "/react/v1/face-match/unwelcome/entries/e%2F1/approve");
    assert.equal(calls[0].data, undefined);
    await api.withdrawEntry("e1", "录入有误");
    assert.equal(calls[1].url, "/react/v1/face-match/unwelcome/entries/e1/withdraw");
    assert.deepEqual(calls[1].data, { reason: "录入有误" });
    await api.setDisputeNote("e1", "已联系");
    assert.equal(calls[2].url, "/react/v1/face-match/unwelcome/entries/e1/dispute-note");
    assert.deepEqual(calls[2].data, { note: "已联系" });
    await api.reviewTask("t1", "notMatch");
    assert.equal(calls[3].url, "/react/v1/face-match/unwelcome/tasks/t1/review");
    assert.deepEqual(calls[3].data, { verdict: "notMatch" });
    await api.reviewTask("t1", "match");
    assert.deepEqual(calls[4].data, { verdict: "match" });
    // 续期：POST .../renew，请求体只有新的到期时刻；响应归一化成条目（含 canRenew / renewableUntilUtc）
    const renewed = await api.renewEntry("e/1", "2027-06-01T14:00:00.000Z");
    assert.equal(calls[5].method, "post");
    assert.equal(calls[5].url, "/react/v1/face-match/unwelcome/entries/e%2F1/renew", "条目编号做 URL 编码");
    assert.deepEqual(calls[5].data, { expiresAtUtc: "2027-06-01T14:00:00.000Z" });
    assert.equal((calls[5].config?.headers as Record<string, string>)["Cache-Control"], "no-store");
    assert.equal(renewed.entryId, "e/1");
    assert.equal(renewed.canRenew, false, "响应里没有 canRenew 时按 false");
  }

  // ───────── 提交条目：multipart 字节、长超时、禁止 axios 再序列化 ─────────
  {
    const { http, calls } = fakeHttp(() => ({ entryId: "new1", status: 0 }));
    const api = createFaceMatchApi(http);
    const input: CreateEntryInput = {
      incidentCategory: 1,
      categoryNote: null,
      evidenceRef: "INC-1",
      storeScope: ["1008"],
      expiresAtUtc: "2026-12-30T13:00:00.000Z",
      photos: [{ key: "k", base64: fromByteArray(JPEG), byteSize: JPEG.length, width: 1, height: 1, previewDataUri: "data:image/jpeg;base64,AA==" }],
    };
    const created = await api.createEntry(input);
    assert.equal(created.entryId, "new1");
    const call = calls[0];
    assert.equal(call.url, "/react/v1/face-match/unwelcome/entries");
    assert.ok(call.data instanceof ArrayBuffer, "请求体是内存里的 ArrayBuffer，不是文件地址");
    const headers = call.config?.headers as Record<string, string>;
    assert.match(headers["Content-Type"], /^multipart\/form-data; boundary=----HbFaceMatch[0-9a-f]{16}$/);
    assert.equal(call.config?.timeout, CREATE_ENTRY_TIMEOUT_MS);
    assert.equal(call.config?.transformRequest instanceof Array, true);
    const identity = (call.config?.transformRequest as ((data: unknown) => unknown)[])[0];
    assert.equal(identity(call.data), call.data, "transformRequest 原样透传");
    const text = Buffer.from(call.data as ArrayBuffer).toString("latin1");
    assert.ok(text.includes('name="photos"; filename="photo-1.jpg"'));
    assert.ok(text.includes('name="storeScope"\r\n\r\n1008\r\n'));
  }

  // ───────── 图片：带登录态的请求取字节 → data URI；不拼进 URL 查询串；关闭中心日志 ─────────
  {
    const { http, calls } = fakeHttp((call) => (call.url.endsWith("/image") ? JPEG.buffer.slice(0) : PNG.buffer.slice(0)));
    const api = createFaceMatchApi(http);
    const capture = await api.fetchTaskImage("task-123");
    assert.equal(capture, `data:image/jpeg;base64,${fromByteArray(JPEG)}`);
    const reference = await api.fetchReferenceImage("task-123", 2);
    assert.equal(reference, `data:image/png;base64,${fromByteArray(PNG)}`);
    assert.equal(calls[0].url, "/react/v1/face-match/unwelcome/tasks/task-123/image");
    assert.equal(calls[1].url, "/react/v1/face-match/unwelcome/tasks/task-123/reference/2");
    for (const call of calls) {
      assert.equal(call.url.includes("?"), false, "图片地址不带任何查询串");
      assert.equal(call.config?.responseType, "arraybuffer");
      assert.equal(call.config?.params, undefined);
      const headers = call.config?.headers as Record<string, string>;
      assert.equal(headers["Cache-Control"], "no-store");
      assert.equal(headers["X-Skip-Center-Log"], "1", "图片请求不进中心日志上报");
      assert.equal(headers.Accept, "image/jpeg, image/png");
      assert.equal(call.config?.timeout, IMAGE_TIMEOUT_MS);
    }
  }

  // 名单条目参考照片：GET /unwelcome/entries/{entryId}/photos/{index}，同样取字节 → data URI、no-store、不进中心日志、不带查询串
  {
    const entryId = "3f2b9c1a-7d4e-4a10-9b8c-1234567890ab";
    const { http, calls } = fakeHttp(() => JPEG.buffer.slice(0));
    const api = createFaceMatchApi(http);
    const uri = await api.fetchEntryPhoto(entryId, 4);
    assert.equal(uri, `data:image/jpeg;base64,${fromByteArray(JPEG)}`);
    assert.equal(calls[0].method, "get");
    assert.equal(calls[0].url, `/react/v1/face-match/unwelcome/entries/${entryId}/photos/4`);
    assert.equal(calls[0].config?.responseType, "arraybuffer");
    assert.equal(calls[0].config?.params, undefined, "图片地址不带查询参数");
    assert.equal(calls[0].config?.timeout, IMAGE_TIMEOUT_MS);
    const headers = calls[0].config?.headers as Record<string, string>;
    assert.equal(headers["Cache-Control"], "no-store");
    assert.equal(headers["X-Skip-Center-Log"], "1", "条目照片请求不进中心日志上报");
    assert.equal(headers.Accept, "image/jpeg, image/png");
    const signal = new AbortController().signal;
    await api.fetchEntryPhoto(entryId, 0, signal);
    assert.equal(calls[1].config?.signal, signal, "关闭弹框时能中止请求");
    for (const [bad, index] of [["../../etc", 0], ["a/b", 0], ["", 0], ["x".repeat(65), 0], ["e1?x=1", 0], [entryId, -1], [entryId, 10], [entryId, 1.5], [entryId, Number.NaN]] as const) {
      await assert.rejects(() => api.fetchEntryPhoto(bad, index), (error) => classifyReviewImageError(error) === "gone", `${bad} ${index}`);
    }
    assert.equal(calls.length, 2, "校验失败不会向服务端发任何请求");
  }

  // 返回的不是图片字节：当作失败，不当图片显示
  {
    const { http } = fakeHttp(() => new TextEncoder().encode('{"success":true}').buffer);
    const api = createFaceMatchApi(http);
    await assert.rejects(
      () => api.fetchTaskImage("t1"),
      (error) => (error as { code?: string }).code === "FACE_MATCH_IMAGE_UNSUPPORTED" && classifyReviewImageError(error) === "failed",
    );
  }

  // 路径里的编号先校验（第二道防线）：非法编号不发请求
  {
    const { http, calls } = fakeHttp(() => JPEG.buffer.slice(0));
    const api = createFaceMatchApi(http);
    for (const bad of ["../../etc", "a/b", "", "x".repeat(65), "t1?x=1", "t 1"]) {
      await assert.rejects(() => api.fetchTaskImage(bad), (error) => classifyReviewImageError(error) === "gone", bad);
      await assert.rejects(() => api.fetchReferenceImage(bad, 0), (error) => classifyReviewImageError(error) === "gone", bad);
    }
    for (const badIndex of [-1, 10, 1.5, Number.NaN]) {
      await assert.rejects(() => api.fetchReferenceImage("t1", badIndex), (error) => classifyReviewImageError(error) === "gone");
    }
    assert.equal(calls.length, 0, "校验失败不会向服务端发任何请求");
  }

  // 失败响应是二进制 JSON：错误码仍然能被识别（响应体没有被篡改）
  {
    const body = new TextEncoder().encode('{"success":false,"errorCode":"FACE_MATCH_FORBIDDEN"}').buffer;
    const http: FaceMatchHttp = {
      get: async () => {
        throw Object.assign(new Error("x"), { response: { status: 403, data: body } });
      },
      post: async () => ({ data: null }),
      put: async () => ({ data: null }),
    };
    const api = createFaceMatchApi(http);
    await assert.rejects(() => api.fetchTaskImage("t1"), (error) => classifyReviewImageError(error) === "forbidden");
  }

  // ───────── 抓拍与比对结果：列表查询参数；图片接口只有编号、不带查询串 ─────────
  {
    const { http, calls } = fakeHttp(() => ({
      items: [{ captureId: "c1", storeCode: "1042", faceImageId: "f1", sceneImageId: "s1", evaluated: true, decision: "staff" }],
      page: 1,
      pageSize: 20,
      hasMore: false,
    }));
    const api = createFaceMatchApi(http);
    const page = await api.listCaptureResults({
      storeCode: "1042",
      decision: "newVisitor",
      hitOnly: false,
      fromUtc: "2026-10-13T13:00:00.000Z",
      toUtc: "2026-10-14T13:00:00.000Z",
      page: 1,
      pageSize: 20,
    });
    assert.equal(calls[0].url, "/react/v1/face-match/results");
    assert.deepEqual(calls[0].config?.params, {
      storeCode: "1042",
      decision: "newVisitor",
      hitOnly: undefined,
      fromUtc: "2026-10-13T13:00:00.000Z",
      toUtc: "2026-10-14T13:00:00.000Z",
      page: 1,
      pageSize: 20,
    });
    assert.equal((calls[0].config?.headers as Record<string, string>)["Cache-Control"], "no-store");
    assert.equal(page.items[0].faceImageId, "f1");
    await api.listCaptureResults({ hitOnly: true, page: 2, pageSize: 20 });
    assert.deepEqual(calls[1].config?.params, {
      storeCode: undefined,
      decision: undefined,
      hitOnly: true,
      fromUtc: undefined,
      toUtc: undefined,
      page: 2,
      pageSize: 20,
    });
  }
  {
    const { http, calls } = fakeHttp(() => JPEG.buffer.slice(0));
    const api = createFaceMatchApi(http);
    const uri = await api.fetchCaptureImage("a1B2c3", "img9");
    assert.equal(uri, `data:image/jpeg;base64,${fromByteArray(JPEG)}`);
    assert.equal(calls[0].url, "/react/v1/face-match/results/a1B2c3/images/img9");
    assert.equal(calls[0].url.includes("?"), false, "图片地址不带任何查询串");
    assert.equal(calls[0].config?.responseType, "arraybuffer");
    assert.equal(calls[0].config?.params, undefined);
    const headers = calls[0].config?.headers as Record<string, string>;
    assert.equal(headers["Cache-Control"], "no-store");
    assert.equal(headers["X-Skip-Center-Log"], "1", "图片请求不进中心日志上报");
    assert.equal(calls[0].config?.timeout, IMAGE_TIMEOUT_MS);
    // 编号只允许 1–32 位字母数字（与服务端 IdPattern 一致），非法编号不发请求
    for (const bad of ["", "a/b", "../x", "a-b", "x".repeat(33), "t 1", "t?x=1"]) {
      await assert.rejects(() => api.fetchCaptureImage(bad, "img9"), (error) => classifyReviewImageError(error) === "gone", bad);
      await assert.rejects(() => api.fetchCaptureImage("a1B2c3", bad), (error) => classifyReviewImageError(error) === "gone", bad);
    }
    assert.equal(calls.length, 1, "校验失败不会向服务端发任何请求");
  }

  // ───────── 黑名单命中流：列表参数 / 汇总 / 标记已读 / 命中图 / 全部已读 ─────────
  {
    const { http, calls } = fakeHttp(() => ({
      items: [{ taskId: "a".repeat(32), captureId: null, unread: true, notificationId: "n1", canReview: true }, { storeCode: "no-task-id" }],
      page: 1,
      pageSize: 20,
      hasMore: true,
    }));
    const api = createFaceMatchApi(http);
    const page = await api.listHits({ storeCode: "1042", hitStatus: "unread", fromUtc: "2026-10-13T13:00:00.000Z", toUtc: "2026-10-14T13:00:00.000Z", page: 1, pageSize: 20 });
    assert.equal(calls[0].method, "get");
    assert.equal(calls[0].url, "/react/v1/face-match/results/hits");
    assert.deepEqual(calls[0].config?.params, {
      storeCode: "1042",
      hitStatus: "unread",
      fromUtc: "2026-10-13T13:00:00.000Z",
      toUtc: "2026-10-14T13:00:00.000Z",
      page: 1,
      pageSize: 20,
    });
    assert.equal((calls[0].config?.headers as Record<string, string>)["Cache-Control"], "no-store");
    assert.equal(page.items.length, 1, "没有任务编号的行被丢弃");
    assert.equal(page.items[0].unread, true);
    assert.equal(page.items[0].canReview, true);
    assert.equal(page.hasMore, true);
    await api.listHits({ hitStatus: "all", page: 2, pageSize: 20 });
    assert.deepEqual(calls[1].config?.params, { storeCode: undefined, hitStatus: undefined, fromUtc: undefined, toUtc: undefined, page: 2, pageSize: 20 }, "全部状态是默认值，不发");
  }
  {
    const { http, calls } = fakeHttp(() => ({ total: 5, unread: 3, pending: 2, autoConfirmed: 2, confirmed: 0, dismissed: 1 }));
    const api = createFaceMatchApi(http);
    const summary = await api.getHitSummary({ storeCode: "1042", fromUtc: "2026-10-13T13:00:00.000Z", toUtc: "2026-10-14T13:00:00.000Z" });
    assert.equal(calls[0].url, "/react/v1/face-match/results/hits/summary");
    assert.deepEqual(calls[0].config?.params, { storeCode: "1042", fromUtc: "2026-10-13T13:00:00.000Z", toUtc: "2026-10-14T13:00:00.000Z" }, "汇总只带门店与时间");
    assert.deepEqual(summary, { total: 5, unread: 3, pending: 2, autoConfirmed: 2, confirmed: 0, dismissed: 1 });
    await api.getHitSummary({});
    assert.deepEqual(calls[1].config?.params, { storeCode: undefined, fromUtc: undefined, toUtc: undefined });
  }
  {
    const taskId = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
    const { http, calls } = fakeHttp(() => ({ unreadCount: 2 }));
    const api = createFaceMatchApi(http);
    const unreadCount = await api.markHitRead(taskId);
    assert.equal(unreadCount, 2, "返回该类型的剩余未读数");
    assert.equal(calls[0].method, "post");
    assert.equal(calls[0].url, `/react/v1/face-match/results/hits/${taskId}/read`);
    assert.equal(calls[0].data, undefined, "标记已读没有请求体");
    assert.equal((calls[0].config?.headers as Record<string, string>)["Cache-Control"], "no-store");
    // 编号校验：非法编号不发请求
    for (const bad of ["", "a/b", "../x", "a b", "t?x=1", "x".repeat(65)]) {
      await assert.rejects(() => api.markHitRead(bad), (error) => (error as { code?: string }).code === "FACE_MATCH_INVALID_ID", JSON.stringify(bad));
    }
    assert.equal(calls.length, 1, "校验失败不会向服务端发任何请求");
  }
  {
    const taskId = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
    const { http, calls } = fakeHttp(() => JPEG.buffer.slice(0));
    const api = createFaceMatchApi(http);
    const uri = await api.fetchHitImage(taskId);
    assert.equal(uri, `data:image/jpeg;base64,${fromByteArray(JPEG)}`);
    assert.equal(calls[0].method, "get");
    assert.equal(calls[0].url, `/react/v1/face-match/results/hits/${taskId}/image`);
    assert.equal(calls[0].url.includes("?"), false, "图片地址不带任何查询串");
    assert.equal(calls[0].config?.responseType, "arraybuffer");
    assert.equal(calls[0].config?.params, undefined);
    const headers = calls[0].config?.headers as Record<string, string>;
    assert.equal(headers["Cache-Control"], "no-store");
    assert.equal(headers["X-Skip-Center-Log"], "1", "命中图请求不进中心日志上报");
    assert.equal(calls[0].config?.timeout, IMAGE_TIMEOUT_MS);
    for (const bad of ["", "a/b", "../x", "a b", "t?x=1", "x".repeat(65)]) {
      await assert.rejects(() => api.fetchHitImage(bad), (error) => classifyReviewImageError(error) === "gone", JSON.stringify(bad));
    }
    assert.equal(calls.length, 1, "校验失败不会向服务端发任何请求");
    // 响应不是图片：不当图片显示
    const html = fakeHttp(() => new TextEncoder().encode("<html>").buffer.slice(0));
    await assert.rejects(() => createFaceMatchApi(html.http).fetchHitImage(taskId), (error) => classifyReviewImageError(error) === "failed");
  }
  {
    // 命中详情补充信息：只取参考照片张数，收件人展示名丢弃（App 不显示姓名）
    const taskId = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
    const { http, calls } = fakeHttp(() => ({
      taskId,
      targetPhotoCount: 3,
      notificationRevoked: false,
      recipients: [{ displayName: "Alice", read: true, readAtUtc: "2026-11-30T01:00:00Z" }],
    }));
    const api = createFaceMatchApi(http);
    const detail = await api.getHitDetail(taskId);
    assert.deepEqual(
      detail,
      { taskId, targetPhotoCount: 3, photoAlertEnabled: false, mergedCount: 0, lastCapturedAtUtc: null, reviewedByName: null, reviewedAtUtc: null, posShown: false, posAcks: [] },
      "收件人姓名不进内存与缓存；旧后端没有照片提醒字段时按没开处理",
    );
    assert.equal(JSON.stringify(detail).includes("Alice"), false);
    assert.equal(calls[0].method, "get");
    assert.equal(calls[0].url, `/react/v1/face-match/results/hits/${taskId}/detail`);
    assert.equal((calls[0].config?.headers as Record<string, string>)["Cache-Control"], "no-store");
    for (const bad of ["", "a/b", "../x", "t?x=1"]) {
      await assert.rejects(() => api.getHitDetail(bad), (error) => (error as { code?: string }).code === "FACE_MATCH_INVALID_ID", JSON.stringify(bad));
    }
    assert.equal(calls.length, 1, "校验失败不会向服务端发任何请求");
    const missing = fakeHttp(() => ({ taskId }));
    assert.equal((await createFaceMatchApi(missing.http).getHitDetail(taskId)).targetPhotoCount, 0, "缺字段按 0 张，不请求参考照片");
  }
  {
    // 命中的名单参考照片：GET /results/hits/{taskId}/reference/{index}（referenceView，服务端写审计），与复核弹框的 /unwelcome/tasks/... 分开
    const taskId = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
    const { http, calls } = fakeHttp(() => PNG.buffer.slice(0));
    const api = createFaceMatchApi(http);
    const uri = await api.fetchHitReferenceImage(taskId, 0);
    assert.equal(uri, `data:image/png;base64,${fromByteArray(PNG)}`);
    assert.equal(calls[0].url, `/react/v1/face-match/results/hits/${taskId}/reference/0`);
    assert.equal(calls[0].config?.responseType, "arraybuffer");
    assert.equal(calls[0].config?.params, undefined, "图片地址不带查询参数");
    const headers = calls[0].config?.headers as Record<string, string>;
    assert.equal(headers["Cache-Control"], "no-store");
    assert.equal(headers["X-Skip-Center-Log"], "1", "参考照片请求不进中心日志上报");
    for (const [bad, index] of [["a/b", 0], [taskId, -1], [taskId, 1.5], [taskId, 10]] as const) {
      await assert.rejects(() => api.fetchHitReferenceImage(bad, index), (error) => classifyReviewImageError(error) === "gone", `${bad} ${index}`);
    }
    assert.equal(calls.length, 1, "校验失败不会向服务端发任何请求");
  }
  {
    // 「全部标为已读」：POST /notifications/read-all?type=face.unwelcome-hit（只标命中通知），返回条数与该类型的剩余未读数
    const { http, calls } = fakeHttp(() => ({ updated: 3, unreadCount: 0 }));
    const api = createFaceMatchApi(http);
    const result = await api.markAllHitsRead();
    assert.deepEqual(result, { updated: 3, unreadCount: 0 });
    assert.equal(FACE_HIT_NOTIFICATION_TYPE, "face.unwelcome-hit");
    assert.equal(calls[0].method, "post");
    assert.equal(calls[0].url, "/react/v1/notifications/read-all");
    assert.deepEqual(calls[0].config?.params, { type: "face.unwelcome-hit" });
    assert.equal(calls[0].data, undefined);
  }

  // ───────── 缩略图批量接口：POST /results/thumbnails，≤30 项，编号只放请求体 ─────────
  {
    const { http, calls } = fakeHttp((call) => ({
      items: (call.data as { items: { kind: string; id: string }[] }).items.map((item) => ({
        kind: item.kind,
        id: item.id,
        status: item.id === "gone1" ? "gone" : item.id === "none1" ? "none" : "ok",
        imageBase64: item.id === "gone1" || item.id === "none1" ? null : "/9j/AAAA",
      })),
    }));
    const api = createFaceMatchApi(http);
    const controller = new AbortController();
    const results = await api.fetchThumbnails(
      [
        { kind: "capture", id: "c1" },
        { kind: "hit", id: "0a1b2c3d4e5f60718293a4b5c6d7e8f9" },
        { kind: "capture", id: "gone1" },
        { kind: "capture", id: "none1" },
      ],
      controller.signal,
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "post");
    assert.equal(calls[0].url, "/react/v1/face-match/results/thumbnails");
    assert.equal(calls[0].url.includes("?"), false);
    assert.deepEqual(calls[0].data, {
      items: [
        { kind: "capture", id: "c1" },
        { kind: "hit", id: "0a1b2c3d4e5f60718293a4b5c6d7e8f9" },
        { kind: "capture", id: "gone1" },
        { kind: "capture", id: "none1" },
      ],
    });
    const headers = calls[0].config?.headers as Record<string, string>;
    assert.equal(headers["Cache-Control"], "no-store");
    assert.equal(headers["X-Skip-Center-Log"], "1", "缩略图批请求不进中心日志上报");
    assert.equal(calls[0].config?.timeout, IMAGE_TIMEOUT_MS);
    assert.equal(calls[0].config?.signal, controller.signal, "清空时可中止在途请求");
    assert.deepEqual(results.map((item) => [item.kind, item.id, item.status]), [
      ["capture", "c1", "ok"],
      ["hit", "0a1b2c3d4e5f60718293a4b5c6d7e8f9", "ok"],
      ["capture", "gone1", "gone"],
      ["capture", "none1", "none"],
    ]);
    assert.equal(results[0].imageBase64, "/9j/AAAA");
    assert.equal(results[2].imageBase64, null);
  }
  {
    // 恰好 30 项可以发；31 项是调用方的编程错误，直接抛错而不是悄悄截断，也不发请求
    const { http, calls } = fakeHttp(() => ({ items: [] }));
    const api = createFaceMatchApi(http);
    assert.equal(THUMBNAIL_BATCH_MAX, 30);
    const thirty = Array.from({ length: 30 }, (_, index) => ({ kind: "capture" as const, id: `c${index}` }));
    await api.fetchThumbnails(thirty);
    assert.equal(calls.length, 1);
    assert.equal((calls[0].data as { items: unknown[] }).items.length, 30);
    await assert.rejects(() => api.fetchThumbnails([...thirty, { kind: "capture", id: "c30" }]), (error) => (error as { code?: string }).code === "FACE_MATCH_THUMBNAIL_BATCH_TOO_LARGE");
    assert.equal(calls.length, 1, "超限不发请求");
    // 空入参不发请求
    assert.deepEqual(await api.fetchThumbnails([]), []);
    assert.equal(calls.length, 1);
  }
  {
    // 编号格式不对的项不发给服务端，按 denied 处理（保持入参顺序）；其余项照常请求
    const { http, calls } = fakeHttp((call) => ({
      items: (call.data as { items: { kind: string; id: string }[] }).items.map((item) => ({ kind: item.kind, id: item.id, status: "ok", imageBase64: "/9j/AAAA" })),
    }));
    const api = createFaceMatchApi(http);
    const results = await api.fetchThumbnails([
      { kind: "capture", id: "a/b" },
      { kind: "capture", id: "ok1" },
      { kind: "hit", id: "../x" },
      { kind: "capture", id: "x".repeat(33) },
    ]);
    assert.deepEqual((calls[0].data as { items: unknown[] }).items, [{ kind: "capture", id: "ok1" }], "只发合法的项");
    assert.deepEqual(results.map((item) => [item.id, item.status]), [["a/b", "denied"], ["ok1", "ok"], ["../x", "denied"], ["x".repeat(33), "denied"]]);
    assert.equal(results[0].imageBase64, null);
    // 全都不合法：不发请求
    const none = fakeHttp(() => ({ items: [] }));
    const denied = await createFaceMatchApi(none.http).fetchThumbnails([{ kind: "hit", id: "" }]);
    assert.equal(none.calls.length, 0);
    assert.deepEqual(denied, [{ kind: "hit", id: "", status: "denied", imageBase64: null }]);
    // 请求体只含 kind + id，入参里多带的字段不会被发出去
    const extra = fakeHttp(() => ({ items: [] }));
    await createFaceMatchApi(extra.http).fetchThumbnails([{ kind: "capture", id: "c1", note: "x", imageBase64: "leak" } as never]);
    assert.deepEqual(extra.calls[0].data, { items: [{ kind: "capture", id: "c1" }] });
  }
  {
    // 服务端少回了一项：结果里不编造它（调用方把缺失项当作没有图）；多回了不在请求里的项：忽略
    const { http } = fakeHttp(() => ({ items: [{ kind: "capture", id: "c1", status: "ok", imageBase64: "/9j/AAAA" }, { kind: "capture", id: "stranger", status: "ok", imageBase64: "/9j/BBBB" }] }));
    const results = await createFaceMatchApi(http).fetchThumbnails([{ kind: "capture", id: "c1" }, { kind: "capture", id: "c2" }]);
    assert.deepEqual(results.map((item) => item.id), ["c1"]);
  }

  // ───────── 名单条目缩略图：走条目自己的接口，只发编号，结果 kind 固定为 entry ─────────
  {
    const E1 = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
    const E2 = "ffeeddccbbaa99887766554433221100";
    const E3 = "11111111111111111111111111111111";
    const { http, calls } = fakeHttp((call) => ({
      items: (call.data as { entryIds: string[] }).entryIds.map((id) => ({
        kind: "entry",
        id,
        status: id === E2 ? "gone" : "ok",
        imageBase64: id === E2 ? null : "/9j/AAAA",
      })),
    }));
    const api = createFaceMatchApi(http);
    const controller = new AbortController();
    const results = await api.fetchEntryThumbnails([E1, "../x", E2, E3], controller.signal);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "post");
    assert.equal(calls[0].url, "/react/v1/face-match/unwelcome/entries/thumbnails");
    assert.equal(calls[0].url.includes("?"), false, "编号只放请求体，不拼进 URL");
    assert.deepEqual(calls[0].data, { entryIds: [E1, E2, E3] }, "只发合法的编号");
    const headers = calls[0].config?.headers as Record<string, string>;
    assert.equal(headers["Cache-Control"], "no-store");
    assert.equal(headers["X-Skip-Center-Log"], "1", "条目缩略图批请求不进中心日志上报");
    assert.equal(calls[0].config?.timeout, IMAGE_TIMEOUT_MS);
    assert.equal(calls[0].config?.signal, controller.signal, "清空时可中止在途请求");
    assert.deepEqual(results.map((item) => [item.kind, item.id, item.status, item.imageBase64]), [
      ["entry", E1, "ok", "/9j/AAAA"],
      ["entry", "../x", "denied", null],
      ["entry", E2, "gone", null],
      ["entry", E3, "ok", "/9j/AAAA"],
    ]);

    // 空入参 / 全都不合法：不发请求；超过 30 个是调用方的编程错误，直接抛错
    assert.deepEqual(await api.fetchEntryThumbnails([]), []);
    assert.deepEqual(await api.fetchEntryThumbnails(["a/b"]), [{ kind: "entry", id: "a/b", status: "denied", imageBase64: null }]);
    assert.equal(calls.length, 1);
    const many = Array.from({ length: THUMBNAIL_BATCH_MAX + 1 }, (_, index) => `e${index}`);
    await assert.rejects(() => api.fetchEntryThumbnails(many), (error) => (error as { code?: string }).code === "FACE_MATCH_THUMBNAIL_BATCH_TOO_LARGE");
    assert.equal(calls.length, 1, "超限不发请求");

    // 服务端回了别的种类或不在请求里的条目：一律不采用；少回的不编造
    const odd = fakeHttp(() => ({ items: [{ kind: "capture", id: E1, status: "ok", imageBase64: "/9j/AAAA" }, { kind: "entry", id: E3, status: "ok", imageBase64: "/9j/BBBB" }] }));
    assert.deepEqual(await createFaceMatchApi(odd.http).fetchEntryThumbnails([E1, E2]), []);

    // 反过来：抓拍 / 命中的缩略图接口不接受 entry，直接当 denied、不发请求（两类编号不混发）
    const mixed = fakeHttp(() => ({ items: [] }));
    assert.deepEqual(await createFaceMatchApi(mixed.http).fetchThumbnails([{ kind: "entry", id: E1 }]), [{ kind: "entry", id: E1, status: "denied", imageBase64: null }]);
    assert.equal(mixed.calls.length, 0);
  }

  // ───────── 摄像头：只读列表 + 启停（整体替换时带回其余字段） ─────────
  {
    const { http, calls } = fakeHttp((call) => (call.method === "get" ? { items: [{ cameraId: "c1", storeCode: "1008", enabled: true }] } : { cameraId: "c1", storeCode: "1008", enabled: false }));
    const api = createFaceMatchApi(http);
    const list = await api.listCameras();
    assert.equal(calls[0].url, "/react/v1/face-cameras");
    assert.equal(list.items.length, 1);
    const camera = list.items[0];
    const updated = await api.updateCamera("c/1", buildCameraEnabledRequest({ ...camera, note: "Front", deviceModel: "M1", macAddress: "AA" }, false));
    assert.equal(calls[1].method, "put");
    assert.equal(calls[1].url, "/react/v1/face-cameras/c%2F1");
    assert.deepEqual(calls[1].data, { storeCode: "1008", note: "Front", deviceModel: "M1", macAddress: "AA", enabled: false });
    assert.equal(updated.enabled, false);
    // 没有「查看 / 修改令牌」的方法：令牌只在新增 / 重新生成的那一次响应里出现
    const methods = Object.keys(api);
    assert.equal(methods.some((name) => /^(get|read|view|set|update)(Camera)?(Token|Secret|Url)/i.test(name)), false);
  }

  // ───────── 摄像头：新增（响应带一次性地址；不进中心日志；响应里的 token 字段不保留） ─────────
  {
    const { http, calls } = fakeHttp(() => ({
      camera: { cameraId: "store1008-door-01", storeCode: "1008", enabled: true },
      token: "TOKEN-SHOULD-NOT-BE-KEPT",
      cameraUrl: "https://example.test/api/face-ingest/store1008-door-01/TOKEN-SHOULD-NOT-BE-KEPT",
    }));
    const api = createFaceMatchApi(http);
    const result = await api.createCamera({ cameraId: "store1008-door-01", storeCode: "1008", note: null, deviceModel: "DS-2CD", macAddress: null });
    assert.equal(calls[0].method, "post");
    assert.equal(calls[0].url, "/react/v1/face-cameras");
    assert.deepEqual(calls[0].data, { cameraId: "store1008-door-01", storeCode: "1008", note: null, deviceModel: "DS-2CD", macAddress: null });
    const headers = calls[0].config?.headers as Record<string, string>;
    assert.equal(headers["X-Skip-Center-Log"], "1", "含 token 的响应不进中心日志");
    assert.equal(headers["Cache-Control"], "no-store");
    assert.deepEqual(Object.keys(result).sort(), ["camera", "cameraUrl"], "只保留摄像头与地址，单独的 token 字段不保留");
    assert.equal(result.camera.cameraId, "store1008-door-01");
    assert.ok(result.cameraUrl.endsWith("TOKEN-SHOULD-NOT-BE-KEPT"));
  }
  {
    // 响应缺地址：抛固定错误码（消息里没有任何响应内容），由页面提示「先刷新核对」
    const { http } = fakeHttp(() => ({ camera: { cameraId: "c1", storeCode: "1008" } }));
    await assert.rejects(
      () => createFaceMatchApi(http).createCamera({ cameraId: "c1", storeCode: "1008", note: null, deviceModel: null, macAddress: null }),
      (error: unknown) => (error as { code?: string }).code === "FACE_CAMERA_SECRET_MISSING" && (error as Error).message === "FACE_CAMERA_SECRET_MISSING",
    );
  }

  // ───────── 摄像头：重新生成令牌（POST、无请求体、不进中心日志、编号先校验） ─────────
  {
    const { http, calls } = fakeHttp(() => ({ camera: { cameraId: "c-1", storeCode: "1008" }, cameraUrl: "https://example.test/x/NEWTOKEN" }));
    const api = createFaceMatchApi(http);
    const result = await api.rotateCameraToken("c-1");
    assert.equal(calls[0].method, "post");
    assert.equal(calls[0].url, "/react/v1/face-cameras/c-1/rotate-token");
    assert.equal(calls[0].data, undefined);
    assert.equal((calls[0].config?.headers as Record<string, string>)["X-Skip-Center-Log"], "1");
    assert.equal(result.cameraUrl, "https://example.test/x/NEWTOKEN");
    await assert.rejects(() => api.rotateCameraToken("../etc"), (error: unknown) => (error as { code?: string }).code === "FACE_MATCH_INVALID_ID");
    await assert.rejects(() => api.rotateCameraToken("Bad Id"), (error: unknown) => (error as { code?: string }).code === "FACE_MATCH_INVALID_ID");
    assert.equal(calls.length, 1, "不合法的编号不发请求");
  }

  // ───────── 摄像头：最近抓拍（元数据，GET + 分页参数 + no-store） ─────────
  {
    const { http, calls } = fakeHttp(() => ({
      items: [
        { captureId: "cap1", receivedAtUtc: "2026-10-16T01:00:00Z", faceCount: 2, parseStatus: 0, isDuplicate: false, images: [{ imageId: "img1", kind: 0, storage: "cos", byteSize: 10, faceIndex: 0 }] },
        { captureId: "cap2", receivedAtUtc: "2026-10-16T00:59:00Z", faceCount: 0, parseStatus: 9, isDuplicate: true, images: [] },
      ],
      page: 2,
      pageSize: 20,
      hasMore: true,
      canViewImages: true,
      storeMode: "capture",
      lastSeenAtUtc: "2026-10-16T01:00:00Z",
    }));
    const page = await createFaceMatchApi(http).listCameraCaptures("c-1", 2, 20);
    assert.equal(calls[0].method, "get");
    assert.equal(calls[0].url, "/react/v1/face-cameras/c-1/captures");
    assert.deepEqual(calls[0].config?.params, { page: 2, pageSize: 20 });
    assert.equal((calls[0].config?.headers as Record<string, string>)["Cache-Control"], "no-store");
    assert.equal(page.items.length, 2);
    assert.equal(page.items[0].images.length, 1);
    assert.equal(page.items[1].parseStatus, null, "不认识的解析状态保留为 null，不假装成某一种");
    assert.equal(page.hasMore, true);
    assert.equal(page.storeMode, "capture");
  }
  {
    // canViewImages=false：即使服务端误带 images 也丢弃
    const { http } = fakeHttp(() => ({
      items: [{ captureId: "cap1", faceCount: 1, images: [{ imageId: "img1", kind: 0, storage: "cos" }] }],
      canViewImages: false,
    }));
    const page = await createFaceMatchApi(http).listCameraCaptures("c-1", 1, 20);
    assert.equal(page.canViewImages, false);
    assert.deepEqual(page.items[0].images, []);
    await assert.rejects(() => createFaceMatchApi(http).listCameraCaptures("../x", 1, 20), (error: unknown) => (error as { code?: string }).code === "FACE_MATCH_INVALID_ID");
  }

  // ───────── 摄像头：抓拍图片内容（字节 → data URI；编号先校验；不带查询串；不进中心日志） ─────────
  {
    const { http, calls } = fakeHttp(() => JPEG.buffer.slice(JPEG.byteOffset, JPEG.byteOffset + JPEG.byteLength));
    const api = createFaceMatchApi(http);
    const uri = await api.fetchCameraCaptureImage("c-1", "cap1", "img1");
    assert.ok(uri.startsWith("data:image/jpeg;base64,"));
    assert.equal(calls[0].url, "/react/v1/face-cameras/c-1/captures/cap1/images/img1/content");
    assert.equal(calls[0].config?.params, undefined, "图片地址不带查询串");
    assert.equal(calls[0].config?.responseType, "arraybuffer");
    assert.equal((calls[0].config?.headers as Record<string, string>)["X-Skip-Center-Log"], "1");
    for (const [camera, capture, image] of [["../c", "cap1", "img1"], ["c-1", "cap/1", "img1"], ["c-1", "cap1", "img1?x=1"], ["c-1", "", "img1"]]) {
      await assert.rejects(() => api.fetchCameraCaptureImage(camera, capture, image), (error: unknown) => (error as { code?: string }).code === "FACE_MATCH_IMAGE_GONE");
    }
    assert.equal(calls.length, 1, "不合法的编号不发请求");
  }
}

// ───────── 抓拍「设为员工」：请求形状 ─────────
async function runStaffEnroll() {
  const { http, calls } = fakeHttp((call) => {
    if (call.url.endsWith("/staff")) return [{ userGuid: "u1", displayName: "Alex", enrollmentState: "active", requiresNswNotice: true }, { displayName: "缺编号的丢弃" }];
    if (call.url.endsWith("/consents") && call.method === "get") return [{ consentId: "c1", userGuid: "u1" }];
    if (call.url.endsWith("/consents")) return { consentId: "c2", userGuid: "u1", active: true };
    return { enrollmentId: "e1", userGuid: "u1", photoCount: 2 };
  });
  const api = createFaceMatchApi(http);

  const list = await api.listStaff("1013", "  al ");
  assert.equal(list.length, 1);
  assert.equal(list[0].enrollmentState, "active");
  assert.equal(calls[0].url, "/react/v1/face-match/staff");
  assert.deepEqual(calls[0].config?.params, { storeCode: "1013", keyword: "al" });
  assert.equal((calls[0].config?.headers as Record<string, string>)["Cache-Control"], "no-store");
  await api.listStaff("1013", "   ");
  assert.deepEqual(calls[1].config?.params, { storeCode: "1013" }, "空关键字不带参数");

  const consents = await api.listConsents("u1");
  assert.equal(consents[0].active, false, "没有明确 active=true 的记录当作不可用");
  assert.deepEqual(calls[2].config?.params, { userGuid: "u1" });

  await api.createElectronicConsent({ userGuid: "u1", consentVersion: "v2", signedAtUtc: "2026-12-03T01:00:00.000Z", nswNoticeDate: "" });
  assert.equal(calls[3].url, "/react/v1/face-match/consents");
  const body = new TextDecoder().decode(new Uint8Array(calls[3].data as ArrayBuffer));
  for (const [name, value] of [["userGuid", "u1"], ["consentVersion", "v2"], ["signedAtUtc", "2026-12-03T01:00:00.000Z"], ["method", "electronic"]]) {
    assert.ok(body.includes(`name="${name}"\r\n\r\n${value}\r\n`), `缺字段 ${name}`);
  }
  assert.equal(body.includes("nswNoticeDate"), false, "没有通知日期就不带该字段");
  assert.equal(body.includes("filename="), false, "手机端的电子同意不带任何文件");

  const enrollment = await api.enrollFromCapture({ userGuid: "u1", consentId: null, captureId: "cap1", imageId: "img1" });
  assert.equal(enrollment.photoCount, 2);
  assert.equal(calls[4].url, "/react/v1/face-match/enrollments/from-capture");
  assert.deepEqual(calls[4].data, { userGuid: "u1", consentId: null, captureId: "cap1", imageId: "img1" }, "只传编号，不传图片字节");
  assert.equal(calls[4].config?.timeout, CREATE_ENTRY_TIMEOUT_MS);
}

run().then(runStaffEnroll).then(
  () => console.log("api-core.test.ts: ok"),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
