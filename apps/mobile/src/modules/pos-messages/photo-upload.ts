// 收银屏消息的图片直传：复用现金模块的单张上传流程（store-cash/photo-upload.ts 的 uploadSinglePhoto：读大小 → 申请签名 → PUT），
// 只在这里做一层薄适配，不改现金模块的行为：
//   - 签名接口换成 POST /pos-messages/upload-signature，请求里多带文件名和压缩后的宽高；
//   - 响应的 { imageId, uploadUrl } 映射到现金流程用的 { attachmentGuid, url }，所以上传成功后 PhotoDraft.attachmentGuid 就是发送时要带的 imageId。
// 依赖全部通过参数注入，便于纯逻辑测试；运行时实现见 photo-upload-runtime.ts。
import { photosNeedingUpload, type PhotoDraft } from "../store-cash/photo-drafts";
import { uploadSinglePhoto, type PhotoUploadPatch } from "../store-cash/photo-upload";
import type { PosMessageImageContentType, PosMessageUploadSignature, PosMessageUploadSignatureRequest } from "./types";

/** 压缩结果固定是 JPEG（见 store-cash/image-processing.ts）。 */
export const POS_MESSAGE_IMAGE_CONTENT_TYPE: PosMessageImageContentType = "image/jpeg";

export interface PosMessagePhotoUploadDeps {
  /** 读取本地文件的真实字节大小；签名请求以实际字节为准。 */
  readFileSize(uri: string): Promise<number>;
  requestSignature(request: PosMessageUploadSignatureRequest): Promise<PosMessageUploadSignature>;
  /** 用签名里的 method + headers 把文件传到 uploadUrl。 */
  putFile(uri: string, signature: PosMessageUploadSignature): Promise<void>;
}

/** 上传文件名：只用于服务端记录，按顺序编号即可（真正的对象路径由服务端生成）。 */
export function buildPosMessageImageFileName(index: number): string {
  return `pos-message-${index + 1}.jpg`;
}

function positiveInt(value: number): number | undefined {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

/**
 * 上传还没成功的那些图片（ready / failed），一张一张传（最多 3 张，不值得并发）：
 * - 已 uploaded 的绝不重复上传（它的 imageId 还没用过，可以直接发送）；uploading 的不重复触发；
 * - 每张的状态变化通过 onPatch 即时回调，界面逐张显示进度；
 * - 一张失败不影响其余继续；返回值 allUploaded 表示这一批是否全部成功。
 * onlyKey 给了就只传这一张（缩略图上点「重试」）。
 */
export async function uploadPosMessagePhotos(
  photos: readonly PhotoDraft[],
  deps: PosMessagePhotoUploadDeps,
  onPatch: (key: string, patch: PhotoUploadPatch) => void,
  onlyKey?: string,
): Promise<{ allUploaded: boolean; failedKeys: string[] }> {
  const queue = photosNeedingUpload(photos).filter((photo) => !onlyKey || photo.key === onlyKey);
  const failedKeys: string[] = [];

  for (const photo of queue) {
    onPatch(photo.key, { status: "uploading", failureStage: undefined });
    const index = photos.findIndex((item) => item.key === photo.key);
    let signature: PosMessageUploadSignature | null = null;
    const result = await uploadSinglePhoto(photo, {
      contentType: POS_MESSAGE_IMAGE_CONTENT_TYPE,
      readFileSize: deps.readFileSize,
      requestSignature: async ({ fileSize }) => {
        signature = await deps.requestSignature({
          fileName: buildPosMessageImageFileName(index),
          contentType: POS_MESSAGE_IMAGE_CONTENT_TYPE,
          sizeBytes: fileSize,
          width: positiveInt(photo.width),
          height: positiveInt(photo.height),
        });
        return { attachmentGuid: signature.imageId, url: signature.uploadUrl, headers: signature.headers, expiresAtUtc: signature.expiresAtUtc };
      },
      putFile: async (uri) => {
        if (!signature) throw new Error("missing upload signature");
        await deps.putFile(uri, signature);
      },
    });
    if (result.status === "uploaded") {
      onPatch(photo.key, { status: "uploaded", attachmentGuid: result.attachmentGuid, failureStage: undefined });
    } else {
      failedKeys.push(photo.key);
      onPatch(photo.key, { status: "failed", failureStage: result.failureStage });
    }
  }

  const queued = new Set(queue.map((photo) => photo.key));
  // 不在这次队列里的必须本来就已上传；否则（如只重试了一张、别的还没传）不算全部完成。
  const othersUploaded = photos.every((photo) => queued.has(photo.key) || photo.status === "uploaded");
  return { allUploaded: othersUploaded && failedKeys.length === 0, failedKeys };
}
