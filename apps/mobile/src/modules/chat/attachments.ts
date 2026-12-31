// 图片、语音和文件的上传：要上传地址 → 直接传到对象存储。真正的读文件和网络由 attachment-files.ts 注入，方便单测。
import { formatFileSize } from "@/modules/mail/logic";
import type { ChatApi } from "./api";
import { ChatError, UPLOAD_FAILED } from "./errors";
import type { AttachmentFile, AttachmentKind } from "./types";

/** 服务端只收这几种格式，见 AttachmentService.cs。文件不管什么格式都写成同一种，打开时按文件名认。 */
export const ATTACHMENT_CONTENT_TYPES: Record<AttachmentKind, string> = {
  image: "image/jpeg",
  voice: "audio/mp4",
  file: "application/octet-stream",
};
/** 一次最多从相册选几张。 */
export const MAX_PHOTOS_PER_PICK = 9;
/** 一次最多选几个文件。 */
export const MAX_FILES_PER_PICK = 9;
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

export interface ChatFileInfo {
  attachmentId: string;
  name: string;
  sizeBytes: number;
}

/** 从消息的附加数据里取出文件；缺编号或文件名的当作看不了。 */
export function readFileInfo(payload: Record<string, unknown> | null): ChatFileInfo | null {
  const { attachmentId, name, sizeBytes } = payload ?? {};
  if (typeof attachmentId !== "string" || !attachmentId || typeof name !== "string" || !name) return null;
  return { attachmentId, name, sizeBytes: typeof sizeBytes === "number" && sizeBytes > 0 ? sizeBytes : 0 };
}

/** 小写的扩展名，不带点；没有或不像扩展名时为空。 */
export const extensionOf = (name: string) => /[^.]\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toLowerCase() ?? "";

/** 文件名下面那行小字：「XLSX · 12.3 KB」。 */
export const describeFile = (name: string, sizeBytes: number) =>
  [extensionOf(name).toUpperCase(), sizeBytes > 0 ? formatFileSize(sizeBytes) : ""].filter(Boolean).join(" · ");

/** 存到手机上用的名字。文件名是别人起的：去掉路径分隔符和开头的点，免得写到别的目录；太长的截短（一个汉字占 3 字节，系统最多 255 字节），扩展名留着。 */
export function diskFileName(name: string): string {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^[.\s]+/, "");
  const extension = extensionOf(safe);
  const base = Array.from(extension ? safe.slice(0, -extension.length - 1) : safe).slice(0, 60).join("") || "file";
  return extension ? `${base}.${extension}` : base;
}

const FILE_ICONS: readonly (readonly [icon: FileIcon, extensions: readonly string[]])[] = [
  ["file-pdf-box", ["pdf"]],
  ["file-excel-outline", ["xls", "xlsx", "xlsm", "csv", "numbers"]],
  ["file-word-outline", ["doc", "docx", "pages", "rtf"]],
  ["file-powerpoint-outline", ["ppt", "pptx", "key"]],
  ["file-image-outline", ["jpg", "jpeg", "png", "gif", "webp", "heic", "bmp", "svg"]],
  ["file-video-outline", ["mp4", "mov", "m4v", "avi", "mkv", "webm"]],
  ["file-music-outline", ["mp3", "m4a", "wav", "aac", "ogg"]],
  ["folder-zip-outline", ["zip", "rar", "7z", "gz", "tar"]],
  ["file-document-outline", ["txt", "md", "log", "json", "xml"]],
];

type FileIcon =
  | "file-pdf-box" | "file-excel-outline" | "file-word-outline" | "file-powerpoint-outline" | "file-image-outline"
  | "file-video-outline" | "file-music-outline" | "folder-zip-outline" | "file-document-outline" | "file-outline";

export function fileIconOf(name: string): FileIcon {
  const extension = extensionOf(name);
  return FILE_ICONS.find(([, extensions]) => extensions.includes(extension))?.[0] ?? "file-outline";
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
