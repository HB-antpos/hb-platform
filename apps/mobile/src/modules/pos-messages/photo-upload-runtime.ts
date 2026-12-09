// 图片直传的运行时实现：读本地文件 → 向主后台申请签名 → 对预签名地址 PUT（带返回的全部请求头）。
// 写法与 store-cash/photo-upload-runtime.ts 相同（那边的读文件 / PUT 没有导出，且绑着现金的签名类型与日志来源）；
// 与纯流程（photo-upload.ts）分开，让流程可以在 Node 下用假依赖测试。
import { reviewAwareFetch } from "@/modules/ios-review/network";
import { reportExternalFetchFailure } from "@/shared/logging/external-fetch-log";
import { CASH_IMAGE_MAX_BYTES } from "../store-cash/constants";
import { requestPosMessageUploadSignature } from "./api";
import type { PosMessagePhotoUploadDeps } from "./photo-upload";
import type { PosMessageUploadSignature } from "./types";

const UPLOAD_SOURCE = "pos-messages.upload";

async function readBlob(uri: string): Promise<Blob> {
  const response = await reviewAwareFetch(uri);
  return response.blob();
}

async function readFileSize(uri: string): Promise<number> {
  const blob = await readBlob(uri);
  // 压缩链已保证不超过 5 MiB（与现金单据照片同一上限，服务端也按这个数拒绝），这里是最后一道防线。
  if (!blob.size || blob.size > CASH_IMAGE_MAX_BYTES) throw new Error("invalid image size");
  return blob.size;
}

async function putFile(uri: string, signature: PosMessageUploadSignature): Promise<void> {
  const blob = await readBlob(uri);
  let response: Response;
  try {
    response = await reviewAwareFetch(signature.uploadUrl, {
      method: signature.method,
      // 预签名 URL 把这些头都签进去了，缺一个对象存储就会拒绝
      headers: signature.headers,
      body: blob,
    });
  } catch (error) {
    reportExternalFetchFailure({
      message: "收银屏消息图片上传请求失败",
      sourceType: UPLOAD_SOURCE,
      requestMethod: signature.method,
      requestUrl: signature.uploadUrl,
      error,
      fileUri: uri,
    });
    throw error;
  }
  if (!response.ok) {
    reportExternalFetchFailure({
      message: "收银屏消息图片上传失败",
      sourceType: UPLOAD_SOURCE,
      requestMethod: signature.method,
      requestUrl: signature.uploadUrl,
      statusCode: response.status,
      fileUri: uri,
    });
    throw new Error(`Upload failed with status ${response.status}`);
  }
}

/** 每张图申请一次签名；失败重试会重新申请，不复用过期签名。 */
export const posMessagePhotoUploadDeps: PosMessagePhotoUploadDeps = {
  readFileSize,
  requestSignature: requestPosMessageUploadSignature,
  putFile,
};
