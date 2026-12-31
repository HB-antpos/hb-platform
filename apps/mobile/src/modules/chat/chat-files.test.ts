// 文件消息在手机上的文件：选、留着、下载、删。原生文件系统换成一个真的临时目录。
import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL, fileURLToPath } from "node:url";
import type { AttachmentFile } from "./types";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "chat-files-"));
const cache = path.join(root, "cache");
/** 安卓选择器给的地址看不出文件名，真正的名字只有系统知道。 */
const contentNames = new Map<string, string>();
const resolve = (uri: string) => (uri.startsWith("content:") ? path.join(root, "content", uri.split("/").pop()!) : fileURLToPath(uri));
const join = (parts: (string | { uri: string })[]) => {
  const [first, ...rest] = parts.map((part) => (typeof part === "string" ? part : part.uri));
  return rest.length ? pathToFileURL(path.join(resolve(first), ...rest)).href : first;
};

class FakeDirectory {
  uri: string;
  constructor(...parts: (string | { uri: string })[]) { this.uri = join(parts); }
  get exists() { return fs.existsSync(resolve(this.uri)); }
  create({ idempotent = false } = {}) {
    if (this.exists && !idempotent) throw new Error("已经有了");
    fs.mkdirSync(resolve(this.uri), { recursive: true });
  }
  delete() { fs.rmSync(resolve(this.uri), { recursive: true }); }
  list() { return fs.readdirSync(resolve(this.uri)).map((name) => new FakeFile(this, name)); }
}
class FakeFile {
  static picked: string[] | null = null;
  static opened: string[] = [];
  static downloads: string[] = [];
  static previewable = true;
  uri: string;
  constructor(...parts: (string | { uri: string })[]) { this.uri = join(parts); }
  get exists() { return fs.existsSync(resolve(this.uri)); }
  delete() { fs.rmSync(resolve(this.uri)); }
  get name() { return path.basename(resolve(this.uri)); }
  get size() { return fs.statSync(resolve(this.uri)).size; }
  get parentDirectory() { return new FakeDirectory(pathToFileURL(path.dirname(resolve(this.uri))).href); }
  private target(directory: FakeDirectory) { return path.join(resolve(directory.uri), contentNames.get(this.uri) ?? this.name); }
  async copy(directory: FakeDirectory) { fs.copyFileSync(resolve(this.uri), this.target(directory)); }
  /** 和原生一样，挪完自己指到新位置。 */
  async move(directory: FakeDirectory) {
    const target = this.target(directory);
    fs.renameSync(resolve(this.uri), target);
    this.uri = pathToFileURL(target).href;
  }
  async canPreview() { return FakeFile.previewable; }
  async preview() { FakeFile.opened.push(this.name); }
  static async pickFileAsync() {
    return this.picked ? { canceled: false, result: this.picked.map((uri) => new FakeFile(uri)) } : { canceled: true, result: null };
  }
  static async downloadFileAsync(url: string, target: FakeFile) {
    this.downloads.push(url);
    fs.writeFileSync(resolve(target.uri), "x".repeat(10));
    return target;
  }
}

const shared: string[] = [];
const mockModule = (name: string, exports: object) => {
  const filename = require.resolve(name);
  const module = new Module(filename);
  module.filename = filename;
  module.loaded = true;
  module.exports = exports;
  require.cache[filename] = module;
};
let nextId = 0;
mockModule("expo-crypto", { randomUUID: () => `pick-${++nextId}` });
mockModule("expo-file-system", { Directory: FakeDirectory, File: FakeFile, Paths: { cache: { uri: pathToFileURL(cache).href } } });
mockModule("expo-sharing", { shareAsync: async (uri: string) => void shared.push(path.basename(resolve(uri))) });

const load = () => import("./chat-files");
const put = (directory: string, name: string, size: number) => {
  fs.mkdirSync(path.join(root, directory), { recursive: true });
  fs.writeFileSync(path.join(root, directory, name), "x".repeat(size));
  return path.join(root, directory, name);
};
const outbox = () => (fs.existsSync(path.join(cache, "chat-outbox")) ? fs.readdirSync(path.join(cache, "chat-outbox")) : []);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test("选文件：安卓用系统里真正的文件名；太大、空的跳过，其余照发，不留下没用的", async () => {
  const { pickFiles } = await load();
  put(path.join("cache", "chat-outbox", "上次没发完"), "旧.pdf", 5);
  put("content", "1234", 10);
  contentNames.set("content://docs/1234", "圣诞 排班 100%#1.xlsx");
  const ios = put("tmp", "报价单.pdf", 5);
  FakeFile.picked = ["content://docs/1234", pathToFileURL(put("tmp", "太大.mov", 21)).href, pathToFileURL(put("tmp", "空.txt", 0)).href, pathToFileURL(ios).href];
  const files: AttachmentFile[] = [];
  assert.equal(await pickFiles(20, (file) => files.push(file)), "file.empty");
  assert.deepEqual(files.map(({ kind, name, sizeBytes }) => [kind, name, sizeBytes]), [["file", "圣诞 排班 100%#1.xlsx", 10], ["file", "报价单.pdf", 5]]);
  assert.equal(outbox().length, 2, "只留要发的两个，上次没发完的清掉");
  assert.equal(fs.existsSync(path.join(root, "content", "1234")), true, "安卓的原件不能动");
  assert.deepEqual(fs.readdirSync(path.dirname(ios)), [], "iOS 给的临时副本，发的挪走，不发的删掉");

  FakeFile.picked = ["content://docs/gone"];
  assert.equal(await pickFiles(20, () => assert.fail("读不到的不能发")), "file.failed");
  FakeFile.picked = null;
  assert.equal(await pickFiles(20, () => assert.fail("取消了不能发")), null);
});

test("发出去的留着直接打开；删掉没发的；没下载完的重新下载；退出时都删掉", async () => {
  const { deleteChatFiles, openChatFile, pickFiles, releaseChatFile } = await load();
  deleteChatFiles();
  const urls: string[] = [];
  const loadUrl = async (id: string) => {
    urls.push(id);
    return `https://cos/${id}`;
  };
  const wanted = () => true;
  FakeFile.picked = [pathToFileURL(put("tmp", "a.pdf", 5)).href, pathToFileURL(put("tmp", "b.pdf", 5)).href];
  const files: AttachmentFile[] = [];
  await pickFiles(20, (file) => files.push(file));
  await releaseChatFile(files[0].uri, "sent");
  await releaseChatFile(files[1].uri, null);
  assert.deepEqual(outbox(), []);
  await openChatFile({ attachmentId: "sent", name: "a.pdf", sizeBytes: 5 }, loadUrl, wanted);
  assert.deepEqual([FakeFile.opened, urls], [["a.pdf"], []]);

  // 收到的：第一次下载，第二次不用；路径分隔符不能带到别的目录去。
  const received = { attachmentId: "got", name: "../../c.pdf", sizeBytes: 10 };
  await openChatFile(received, loadUrl, wanted);
  await openChatFile(received, loadUrl, wanted);
  assert.deepEqual([urls, FakeFile.downloads], [["got"], ["https://cos/got"]]);
  assert.deepEqual(fs.readdirSync(path.join(cache, "chat-files", "got")), ["_.._c.pdf"]);
  // 上次下到一半，大小对不上。
  fs.writeFileSync(path.join(cache, "chat-files", "got", "_.._c.pdf"), "x");
  await openChatFile(received, loadUrl, wanted);
  assert.equal(urls.length, 2);

  // 人已经离开就不弹出来；没有能打开的 App 就交给系统分享。
  const before = FakeFile.opened.length;
  await openChatFile(received, loadUrl, () => false);
  assert.equal(FakeFile.opened.length, before);
  FakeFile.previewable = false;
  await openChatFile(received, loadUrl, wanted);
  assert.deepEqual(shared, ["_.._c.pdf"]);

  deleteChatFiles();
  assert.deepEqual(fs.readdirSync(cache), []);
});
