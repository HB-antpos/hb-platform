// 登记和「待认领」用的照片：拍一张或从相册选，压到长边 1600 的 JPEG 再用。
// 相机、相册、压缩都等到要用时才加载，打开页面不用等它们。
import { File, Paths } from "expo-file-system";

const MAX_SIDE = 1600;
const QUALITY = 0.8;

export type PhotoSource = "camera" | "library";
/** 没拿到照片是因为什么，话由页面说。 */
export type PhotoProblem = "camera-permission" | "library-permission" | "failed";

/** 拍一张，或者从相册选几张。返回压好的照片在 App 缓存目录里的地址；人点了取消的是空的。 */
export async function pickPhotos(source: PhotoSource, limit: number): Promise<{ uris: string[]; problem: PhotoProblem | null }> {
  const uris: string[] = [];
  try {
    const ImagePicker = await import("expo-image-picker");
    const isCamera = source === "camera";
    const permission = isCamera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return { uris, problem: isCamera ? "camera-permission" : "library-permission" };
    // 不要 EXIF：里面有拍摄地点。
    const options = { mediaTypes: ["images" as const], allowsEditing: false, quality: 1, exif: false, base64: false };
    const result = isCamera
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync({
        ...options,
        allowsMultipleSelection: limit > 1,
        selectionLimit: limit,
        orderedSelection: true,
      });
    // 有的系统不理会张数限制。
    for (const { uri, width, height } of result.canceled ? [] : result.assets.slice(0, limit)) {
      uris.push(await shrink(uri, width, height));
    }
    return { uris, problem: null };
  } catch {
    // 前面压好的照样能用。
    return { uris, problem: "failed" };
  }
}

async function shrink(uri: string, width: number, height: number): Promise<string> {
  const { manipulateAsync, SaveFormat } = await import("expo-image-manipulator");
  // 个别相册不给宽高，先读一遍图片本身的。
  const size = width > 0 && height > 0 ? { width, height } : await manipulateAsync(uri);
  const scale = Math.min(1, MAX_SIDE / Math.max(size.width, size.height));
  const photo = await manipulateAsync(uri, [{ resize: { width: Math.round(size.width * scale) } }], {
    compress: QUALITY,
    format: SaveFormat.JPEG,
  });
  return photo.uri;
}

export function readPhoto(uri: string): Promise<ArrayBuffer> {
  return new File(uri).arrayBuffer();
}

/** 用完了删掉。只删 App 自己缓存目录里的，绝不碰相册原图。 */
export function deletePhoto(uri: string): void {
  if (!uri.startsWith(Paths.cache.uri)) return;
  try {
    new File(uri).delete();
  } catch {
    // 删不掉就留给系统清缓存。
  }
}
