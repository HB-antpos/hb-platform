// 图片和语音的上传：要上传地址 → 直接传到对象存储。真正的读文件和网络由 attachment-files.ts 注入，方便单测。
import type { ChatApi } from "./api";
import { ChatError, UPLOAD_FAILED } from "./errors";
import type { AttachmentFile, AttachmentKind } from "./types";

/** 服务端只收这两种格式，见 AttachmentService.cs。 */
export const ATTACHMENT_CONTENT_TYPES: Record<AttachmentKind, string> = { image: "image/jpeg", voice: "audio/mp4" };
/** 一次最多从相册选几张。 */
export const MAX_PHOTOS_PER_PICK = 9;
/** 服务端收 1000–61000 毫秒；录音到 60 秒自动停。 */
export const MIN_VOICE_MS = 1_000;
export const MAX_VOICE_MS = 60_000;

interface UploadDeps<TBlob extends { size: number }> {
  presign: ChatApi["presign"];
  readFile: (uri: string) => Promise<TBlob>;
  put: (url: string, contentType: string, blob: TBlob) => Promise<{ ok: boolean }>;
}

export function createAttachmentUpload<TBlob extends { size: number }>({ presign, readFile, put }: UploadDeps<TBlob>) {
  return async (conversationId: string, { uri, ...file }: AttachmentFile): Promise<string> => {
    // 只读一次：报给服务端的大小和真正上传的必须是同一份内容。
    const blob = await readFile(uri).catch(() => null);
    if (!blob?.size) throw new ChatError(UPLOAD_FAILED);
    const ticket = await presign({
      ...file,
      conversationId,
      contentType: ATTACHMENT_CONTENT_TYPES[file.kind],
      sizeBytes: blob.size,
    });
    // 地址里签了格式，上传时的 Content-Type 要和它一模一样。
    const result = await put(ticket.uploadUrl, ticket.contentType, blob).catch(() => null);
    if (!result?.ok) throw new ChatError(UPLOAD_FAILED);
    return ticket.attachmentId;
  };
}

export interface AttachmentInfo {
  attachmentId: string;
  width: number;
  height: number;
  durationMs: number;
}

/** 从消息的附加数据里取出图片或语音；缺编号的当作看不了。 */
export function readAttachment(payload: Record<string, unknown> | null): AttachmentInfo | null {
  const positive = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
  const attachmentId = payload?.attachmentId;
  if (typeof attachmentId !== "string" || !attachmentId) return null;
  return {
    attachmentId,
    width: positive(payload?.width),
    height: positive(payload?.height),
    durationMs: positive(payload?.durationMs),
  };
}

const MAX_IMAGE_WIDTH = 200;
const MAX_IMAGE_HEIGHT = 240;
const MIN_IMAGE_SIDE = 72;

/** 气泡里图片的大小：按原比例缩进框里，太扁太长的留出最小边，多出来的裁掉。 */
export function fitImage(width: number, height: number): { width: number; height: number } {
  if (!width || !height) return { width: MAX_IMAGE_WIDTH, height: MAX_IMAGE_WIDTH };
  const scale = Math.min(MAX_IMAGE_WIDTH / width, MAX_IMAGE_HEIGHT / height);
  return {
    width: Math.max(MIN_IMAGE_SIDE, Math.round(width * scale)),
    height: Math.max(MIN_IMAGE_SIDE, Math.round(height * scale)),
  };
}

/** 「0:08」。不足 1 秒按 1 秒写。 */
export function formatDuration(durationMs: number): string {
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
