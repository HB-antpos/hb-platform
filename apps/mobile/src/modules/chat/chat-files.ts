// 文件消息在手机上的文件：从本地选、发出去、下载、打开。
// 都放在 App 自己的缓存目录里，退出登录、换账号时和聊天记录一起删（local-history-runtime.ts）。
// 不写日志：文件名和下载地址都是聊天内容。
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import { diskFileName, MAX_FILES_PER_PICK, type ChatFileInfo } from "./attachments";
import type { AttachmentFile } from "./types";

/** 选好了、还没发出去的。每个文件单独一个目录，重名不会互相盖掉。 */
const outbox = () => new Directory(Paths.cache, "chat-outbox");
/** 发出去的和下载过的，按附件编号分目录，再点就不用重新下载。 */
const received = () => new Directory(Paths.cache, "chat-files");
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/** 要提示的文案键。 */
export type FileProblem = "file.tooLarge" | "file.empty" | "file.failed";

function deleteDirectory(directory: Directory) {
  try {
    if (directory.exists) directory.delete();
  } catch {
    // 删不掉就留给系统清缓存。
  }
}

export function deleteChatFiles() {
  deleteDirectory(outbox());
  deleteDirectory(received());
}

/** 「发送中」只记在内存里：App 被关掉时没发完的，再打开就没人管了。这次启动第一次选文件时清掉，那时还没有在发的。 */
let leftoversCleared = false;

/**
 * 从手机里选文件，最多 9 个。太大的、空的、打不开的跳过，其余照发，最后返回要提示的问题；没问题返回 null。
 * 选择器打不开和用户点取消，系统都说成「取消」，分不出来，按取消算。
 */
export async function pickFiles(maxBytes: number, onFile: (file: AttachmentFile) => void): Promise<FileProblem | null> {
  if (!leftoversCleared) {
    leftoversCleared = true;
    deleteDirectory(outbox());
  }
  const picked = await File.pickFileAsync({ multipleFiles: true });
  const sources = picked.canceled ? [] : picked.result;
  // iOS 给的是系统另存的临时副本，不发的也占着地方，最后要删。先记下地址：挪动以后 source 会指到新位置。
  const copies = sources.map((source) => source.uri).filter((uri) => uri.startsWith("file:"));
  let problem: FileProblem | null = null;
  for (const source of sources.slice(0, MAX_FILES_PER_PICK)) {
    const directory = new Directory(outbox(), Crypto.randomUUID());
    try {
      // 先看大小，免得把几个 GB 的视频复制一遍。有的网盘报不出大小，复制完再看一次。
      if (source.size > maxBytes) {
        problem = "file.tooLarge";
        continue;
      }
      directory.create({ intermediates: true });
      // 安卓给的是 content:// 地址，里面没有文件名；放进目录时系统会用真正的文件名。iOS 的副本直接挪，不占两份。
      if (source.uri.startsWith("file:")) await source.move(directory);
      else await source.copy(directory);
      const file = directory.list().find((item) => item instanceof File);
      const size = file?.size ?? 0;
      if (!file || size === 0 || size > maxBytes) {
        problem = !file ? "file.failed" : size === 0 ? "file.empty" : "file.tooLarge";
        deleteDirectory(directory);
        continue;
      }
      onFile({ kind: "file", uri: file.uri, name: file.name, sizeBytes: size, width: null, height: null, durationMs: null });
    } catch {
      problem = "file.failed";
      deleteDirectory(directory);
    }
  }
  for (const uri of copies) {
    try {
      const copy = new File(uri);
      if (copy.exists) copy.delete();
    } catch {
      // 删不掉就留给系统清。
    }
  }
  return problem;
}

/** 发出去以后留着，自己点开不用再下载；没发出去、被删掉的一起删。 */
export async function releaseChatFile(uri: string, attachmentId: string | null): Promise<void> {
  const file = new File(uri);
  const directory = file.parentDirectory;
  try {
    if (attachmentId) {
      const kept = new Directory(received(), attachmentId);
      kept.create({ intermediates: true, idempotent: true });
      await file.move(kept);
    }
  } catch {
    // 没留成就以后重新下载。
  }
  deleteDirectory(directory);
}

/** 大小对不上的是没下载完的，不能用。 */
function findLocalFile({ attachmentId, sizeBytes }: ChatFileInfo): File | null {
  const directory = new Directory(received(), attachmentId);
  if (!directory.exists) return null;
  const file = directory.list().find((item) => item instanceof File);
  return file && file.size === sizeBytes ? file : null;
}

async function download(info: ChatFileInfo, url: string): Promise<File> {
  const directory = new Directory(received(), info.attachmentId);
  deleteDirectory(directory);
  directory.create({ intermediates: true });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    return await File.downloadFileAsync(url, new File(directory, diskFileName(info.name)), { idempotent: true, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 打开收到的文件：手机上有就直接开，没有先下载。
 * @param loadUrl 要下载时才去要地址。
 * @param isWanted 下载完时人可能已经离开这一页，或者又点了别的文件，那就不弹出来。
 */
export async function openChatFile(info: ChatFileInfo, loadUrl: (attachmentId: string) => Promise<string>, isWanted: () => boolean): Promise<void> {
  const file = findLocalFile(info) ?? (await download(info, await loadUrl(info.attachmentId)));
  if (!isWanted()) return;
  if (await file.canPreview().catch(() => false)) return file.preview();
  // 手机上没有能打开它的 App：交给系统分享，可以存下来或发到别处。
  await shareAsync(file.uri);
}
