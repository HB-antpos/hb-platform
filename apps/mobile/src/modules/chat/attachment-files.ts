// 图片和语音在手机上的文件：选图、拍照、压缩、用完删掉；三种附件的上传也在这里。文件消息的见 chat-files.ts。
// 不写日志：上传地址里带签名，文件内容是聊天内容。
import { File, Paths } from "expo-file-system";
import { reviewAwareFetch } from "@/modules/ios-review/network";
import { processCashPhoto } from "@/modules/store-cash/image-processing";
import { createAttachmentUpload, MAX_PHOTOS_PER_PICK } from "./attachments";
import { releaseChatFile } from "./chat-files";
import { chatApi } from "./client";
import type { AttachmentFile } from "./types";

const UPLOAD_TIMEOUT_MS = 90_000;
/** 图片和语音都在 5 MB 以内；更大的只有文件，多等一会儿。 */
const LARGE_BYTES = 5 * 1024 * 1024;
const LARGE_UPLOAD_TIMEOUT_MS = 5 * 60_000;

export const uploadAttachment = createAttachmentUpload<Blob>({
  presign: chatApi.presign,
  readFile: async (uri) => (await reviewAwareFetch(uri)).blob(),
  put: async (url, contentType, body) => {
    // 一条队伍里后面的消息都在等它，卡住了要能放弃。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), body.size > LARGE_BYTES ? LARGE_UPLOAD_TIMEOUT_MS : UPLOAD_TIMEOUT_MS);
    try {
      return await reviewAwareFetch(url, { method: "PUT", headers: { "Content-Type": contentType }, body, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  },
});

/** 自己刚发出去的图片先用手机上的那份显示，不用等重新下载。只在内存里，重开 App 就没了。 */
const localImages = new Map<string, string>();
export const localImageUri = (attachmentId: string) => localImages.get(attachmentId) ?? null;

export function releaseAttachmentFile(file: AttachmentFile, attachmentId: string | null) {
  if (file.kind === "file") void releaseChatFile(file.uri, attachmentId);
  else if (file.kind === "image" && attachmentId) localImages.set(attachmentId, file.uri);
  else deleteCacheFile(file.uri);
}

/** 只删 App 自己缓存目录里的，绝不碰相册原图。 */
export function deleteCacheFile(uri: string) {
  if (!uri.startsWith(Paths.cache.uri)) return;
  try {
    new File(uri).delete();
  } catch {
    // 删不掉就留给系统清缓存。
  }
}

/** 要提示的文案键。 */
export type PhotoProblem = "photo.cameraPermission" | "photo.libraryPermission" | "photo.failed";

/**
 * 从相册选（最多 9 张）或拍一张，压成 5 MB 以内的 JPEG，压好一张就交出去一张，不用等全部压完。
 * 个别图片打不开时其余的照发，最后返回要提示的问题；没问题返回 null。
 */
export async function pickPhotos(source: "camera" | "library", onPhoto: (file: AttachmentFile) => void): Promise<PhotoProblem | null> {
  let problem: PhotoProblem | null = null;
  try {
    const ImagePicker = await import("expo-image-picker");
    const camera = source === "camera";
    const permission = camera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return camera ? "photo.cameraPermission" : "photo.libraryPermission";
    // 不要 EXIF：里面有拍摄地点。
    const options = { mediaTypes: ["images" as const], allowsEditing: false, quality: 1, exif: false, base64: false };
    const result = camera
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync({
          ...options,
          allowsMultipleSelection: true,
          selectionLimit: MAX_PHOTOS_PER_PICK,
          orderedSelection: true,
        });
    for (const asset of result.canceled ? [] : result.assets.slice(0, MAX_PHOTOS_PER_PICK)) {
      try {
        const photo = await processCashPhoto({ uri: asset.uri, width: asset.width, height: asset.height });
        onPhoto({ kind: "image", uri: photo.uri, width: Math.round(photo.width), height: Math.round(photo.height), durationMs: null });
      } catch {
        problem = "photo.failed";
      }
    }
  } catch {
    problem = "photo.failed";
  }
  return problem;
}
