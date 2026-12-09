import assert from "node:assert/strict";
import { collectAttachmentGuids, createPhotoDraft, patchPhoto, type PhotoDraft } from "../store-cash/photo-drafts";
import type { PhotoUploadPatch } from "../store-cash/photo-upload";
import { buildPosMessageImageFileName, uploadPosMessagePhotos, type PosMessagePhotoUploadDeps } from "./photo-upload";
import type { PosMessageUploadSignature, PosMessageUploadSignatureRequest } from "./types";

const photo = (key: string, patch: Partial<PhotoDraft> = {}): PhotoDraft => ({
  ...createPhotoDraft(key, { uri: `file://${key}.jpg`, width: 1600, height: 1200, fileSize: 999 }),
  ...patch,
});

function makeDeps(options: { failUploadFor?: Set<string>; failSignatureAt?: Set<number>; failReadFor?: Set<string> } = {}) {
  const calls = { signatures: [] as PosMessageUploadSignatureRequest[], puts: [] as string[] };
  const deps: PosMessagePhotoUploadDeps = {
    // 实际字节数取自地址长度，便于确认签名请求用的是读到的真实大小而不是草稿里声明的 999
    readFileSize: async (uri) => {
      if (options.failReadFor?.has(uri)) throw new Error("read failed");
      return uri.length;
    },
    requestSignature: async (request) => {
      calls.signatures.push(request);
      const order = calls.signatures.length;
      if (options.failSignatureAt?.has(order)) throw new Error("signature failed");
      const signature: PosMessageUploadSignature = {
        imageId: `img-${order}`,
        uploadUrl: `https://storage.example/put/${order}`,
        method: "PUT",
        headers: { "Content-Type": "image/jpeg" },
        expiresAtUtc: "2026-12-09T03:10:00Z",
      };
      return signature;
    },
    putFile: async (uri, signature) => {
      calls.puts.push(`${uri}->${signature.uploadUrl}|${signature.imageId}|${signature.headers["Content-Type"]}`);
      if (options.failUploadFor?.has(uri)) throw new Error("upload failed");
    },
  };
  return { deps, calls };
}

/** 模拟页面：把每次回调的补丁应用到草稿列表上。 */
function track(initial: PhotoDraft[]) {
  let photos = initial;
  const history: [string, PhotoUploadPatch][] = [];
  const onPatch = (key: string, patch: PhotoUploadPatch) => {
    history.push([key, patch]);
    photos = patchPhoto(photos, key, patch);
  };
  return { onPatch, history, current: () => photos };
}

async function main() {
  assert.equal(buildPosMessageImageFileName(0), "pos-message-1.jpg");
  assert.equal(buildPosMessageImageFileName(2), "pos-message-3.jpg");

  // ───────── 全部成功：签名请求带文件名、类型、真实大小、宽高；上传成功后草稿里的 attachmentGuid 就是 imageId ─────────
  {
    const { deps, calls } = makeDeps();
    const state = track([photo("a"), photo("b")]);
    const result = await uploadPosMessagePhotos(state.current(), deps, state.onPatch);
    assert.deepEqual(result, { allUploaded: true, failedKeys: [] });
    assert.deepEqual(calls.signatures, [
      { fileName: "pos-message-1.jpg", contentType: "image/jpeg", sizeBytes: "file://a.jpg".length, width: 1600, height: 1200 },
      { fileName: "pos-message-2.jpg", contentType: "image/jpeg", sizeBytes: "file://b.jpg".length, width: 1600, height: 1200 },
    ]);
    assert.deepEqual(calls.puts, [
      "file://a.jpg->https://storage.example/put/1|img-1|image/jpeg",
      "file://b.jpg->https://storage.example/put/2|img-2|image/jpeg",
    ]);
    assert.deepEqual(state.current().map((item) => [item.key, item.status, item.attachmentGuid]), [["a", "uploaded", "img-1"], ["b", "uploaded", "img-2"]]);
    assert.deepEqual(collectAttachmentGuids(state.current()), ["img-1", "img-2"], "发送时按顺序带上 imageId");
    // 每张先标「上传中」再标结果，界面逐张显示进度
    assert.deepEqual(state.history.map(([key, patch]) => `${key}:${patch.status}`), ["a:uploading", "a:uploaded", "b:uploading", "b:uploaded"]);
  }

  // ───────── 宽高无效不带（服务端字段是可选的） ─────────
  {
    const { deps, calls } = makeDeps();
    const state = track([photo("a", { width: 0, height: Number.NaN })]);
    await uploadPosMessagePhotos(state.current(), deps, state.onPatch);
    assert.equal(calls.signatures[0].width, undefined);
    assert.equal(calls.signatures[0].height, undefined);
  }

  // ───────── 一张失败不影响其余；失败阶段写回草稿 ─────────
  {
    const { deps, calls } = makeDeps({ failUploadFor: new Set(["file://b.jpg"]), failSignatureAt: new Set([3]), failReadFor: new Set(["file://d.jpg"]) });
    const state = track([photo("a"), photo("b"), photo("c"), photo("d")]);
    const result = await uploadPosMessagePhotos(state.current(), deps, state.onPatch);
    assert.deepEqual(result, { allUploaded: false, failedKeys: ["b", "c", "d"] });
    assert.deepEqual(
      state.current().map((item) => [item.key, item.status, item.failureStage]),
      [["a", "uploaded", undefined], ["b", "failed", "upload"], ["c", "failed", "signature"], ["d", "failed", "read"]],
    );
    assert.equal(calls.signatures.length, 3, "读文件失败的那张不申请签名");
    assert.equal(calls.puts.length, 2, "签名失败的那张不上传");
    assert.equal(collectAttachmentGuids(state.current()), null, "有没传完的图就不能发送");

    // 再发一次：已上传的不重复上传，只补失败的；文件名按它在列表里的位置
    const retry = makeDeps();
    const second = await uploadPosMessagePhotos(state.current(), retry.deps, state.onPatch);
    assert.deepEqual(second, { allUploaded: true, failedKeys: [] });
    assert.deepEqual(retry.calls.signatures.map((request) => request.fileName), ["pos-message-2.jpg", "pos-message-3.jpg", "pos-message-4.jpg"]);
    assert.equal(state.current()[0].attachmentGuid, "img-1", "第一张还是第一次传上去的那个");
    assert.deepEqual(state.current().map((item) => item.status), ["uploaded", "uploaded", "uploaded", "uploaded"]);
  }

  // ───────── 只重试某一张（缩略图上点「重试」）：别的没传完就不算全部完成 ─────────
  {
    const { deps, calls } = makeDeps();
    const state = track([photo("a", { status: "failed", failureStage: "upload" }), photo("b", { status: "failed", failureStage: "upload" })]);
    const result = await uploadPosMessagePhotos(state.current(), deps, state.onPatch, "a");
    assert.deepEqual(result, { allUploaded: false, failedKeys: [] });
    assert.equal(calls.signatures.length, 1);
    assert.deepEqual(state.current().map((item) => item.status), ["uploaded", "failed"]);
    assert.equal(state.current()[0].failureStage, undefined, "重试成功后清掉失败阶段");
  }

  // ───────── 正在上传的不重复触发；没有图时直接算完成 ─────────
  {
    const { deps, calls } = makeDeps();
    const state = track([photo("a", { status: "uploading" }), photo("b", { status: "uploaded", attachmentGuid: "img-9" })]);
    const result = await uploadPosMessagePhotos(state.current(), deps, state.onPatch);
    assert.equal(calls.signatures.length, 0);
    assert.equal(result.allUploaded, false, "还有一张在传，不能当成全部完成");
    assert.deepEqual(await uploadPosMessagePhotos([], deps, state.onPatch), { allUploaded: true, failedKeys: [] });
  }

  console.log("photo-upload.test.ts: ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
