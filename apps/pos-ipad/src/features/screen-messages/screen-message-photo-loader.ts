/** 单张照片的上限与超时：抓拍图几百 KB，超过这个数就是异常。 */
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const PHOTO_TIMEOUT_MS = 15_000;

export type ScreenMessagePhotoLoader = (
  url: string,
  signal: AbortSignal,
) => Promise<string>;

/**
 * 把名单比对的照片取到内存里，返回 data URI。
 *
 * 不能把地址直接交给 <Image>：安卓的图片组件会把下载的图写进磁盘缓存，人脸照片不允许落盘。
 * 地址里带一次性令牌，错误信息和日志都不带地址。
 */
export const loadScreenMessagePhoto: ScreenMessagePhotoLoader = async (
  url,
  signal,
) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort);
  if (signal.aborted) abort();
  const timeout = setTimeout(abort, PHOTO_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`SCREEN_MESSAGE_PHOTO_HTTP_${response.status}`);
    }
    const blob = await response.blob();
    if (blob.size === 0 || blob.size > MAX_PHOTO_BYTES) {
      throw new Error("SCREEN_MESSAGE_PHOTO_SIZE");
    }
    return await readAsDataUri(blob);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
};

function readAsDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("SCREEN_MESSAGE_PHOTO_READ"));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === "string" && result.startsWith("data:image/")) {
        resolve(result);
      } else {
        reject(new Error("SCREEN_MESSAGE_PHOTO_TYPE"));
      }
    };
    reader.readAsDataURL(blob);
  });
}
