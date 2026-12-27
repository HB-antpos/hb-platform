// 拍下来的照片：转正、裁成 3:4、压到几百 KB，只留在内存里。
// 相机和压缩在缓存目录留下的文件马上删掉，不合格的照片不会留在手机上。
import { toByteArray } from "base64-js";
import { isAppCacheFile } from "@/modules/face-match/photo-runtime";
import { cropToPortrait } from "./logic";

export interface CapturedPhoto {
  bytes: ArrayBuffer;
  previewUri: string;
}

const LONG_ENOUGH_WIDTH = 1200;

export async function prepareCapturedPhoto(uri: string): Promise<CapturedPhoto> {
  const [{ manipulateAsync, SaveFormat }, fileSystem] = await Promise.all([
    import("expo-image-manipulator"),
    import("expo-file-system/legacy"),
  ]);
  const temporary = [uri];
  try {
    // 第一步先转正并缩小：相机报的宽高在部分安卓机上是转正前的，拿来算裁切会裁错方向。
    const upright = await manipulateAsync(uri, [{ resize: { width: LONG_ENOUGH_WIDTH } }], { compress: 1, format: SaveFormat.JPEG });
    temporary.push(upright.uri);
    const photo = await manipulateAsync(upright.uri, [{ crop: cropToPortrait(upright.width, upright.height) }], {
      compress: 0.82,
      format: SaveFormat.JPEG,
      base64: true,
    });
    temporary.push(photo.uri);
    if (!photo.base64) throw new Error("Image manipulator returned no data.");
    const { buffer, byteOffset, byteLength } = toByteArray(photo.base64);
    return {
      bytes: buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer,
      previewUri: `data:image/jpeg;base64,${photo.base64}`,
    };
  } finally {
    for (const file of temporary) {
      // 删不掉不影响流程，系统清缓存时会带走。
      if (isAppCacheFile(file, fileSystem.cacheDirectory)) void fileSystem.deleteAsync(file, { idempotent: true }).catch(() => undefined);
    }
  }
}
