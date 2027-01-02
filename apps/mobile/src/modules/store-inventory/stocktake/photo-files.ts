// 待认领的照片：断网时先放在 App 自己的文档目录里（系统清缓存不会清掉它），传上去之后才删。
// 只记文件名，不记完整地址：iOS 更新 App 之后，这个目录的地址会变。
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { readPhoto } from "../photos";

const folder = () => new Directory(Paths.document, "store-stocktake");
const fileOf = (name: string) => new File(folder(), name);

/** 把刚拍好的从缓存目录挪过来，返回文件名。 */
export async function keepPhoto(uri: string): Promise<string> {
  folder().create({ intermediates: true, idempotent: true });
  const name = `${Crypto.randomUUID()}.jpg`;
  await new File(uri).move(fileOf(name));
  return name;
}

export const keptPhotos = {
  read: (name: string) => readPhoto(fileOf(name).uri),
  remove(name: string) {
    try {
      fileOf(name).delete();
    } catch {
      // 已经不在了。
    }
  },
};
