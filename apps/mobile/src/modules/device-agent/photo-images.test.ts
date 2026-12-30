import assert from "node:assert/strict";
import { createDeviceAgentPhotoImageLoader } from "./photo-images";

// 可控的假取图：记录每次调用，由测试决定何时成功 / 失败。
function createFakeFetch() {
  const calls: { photoId: string; signal: AbortSignal; resolve: (uri: string) => void; reject: (error: unknown) => void }[] = [];
  const fetchImage = (photoId: string, signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      calls.push({ photoId, signal, resolve, reject });
    });
  return { calls, fetchImage };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function main() {
  // ───────── 同一张图在本屏内只取一次（每取一次主后台都记一条「查看」） ─────────
  {
    const fake = createFakeFetch();
    let changes = 0;
    const loader = createDeviceAgentPhotoImageLoader({ fetchImage: fake.fetchImage, onChange: () => (changes += 1) });
    loader.load("p1");
    loader.load("p1");
    assert.equal(fake.calls.length, 1, "正在取的不重复取");
    assert.deepEqual(loader.get("p1"), { status: "loading" });
    fake.calls[0].resolve("data:image/jpeg;base64,AAA");
    await flush();
    assert.deepEqual(loader.get("p1"), { status: "ready", uri: "data:image/jpeg;base64,AAA" });
    loader.load("p1");
    assert.equal(fake.calls.length, 1, "取到过的不再取（看大图复用同一份）");
    assert.ok(changes >= 2, "开始取、取到都要通知重绘");
    assert.equal(loader.get("p2"), undefined, "没取过的是 undefined");
  }

  // ───────── 失败可以重试；重试成功后照常缓存 ─────────
  {
    const fake = createFakeFetch();
    const loader = createDeviceAgentPhotoImageLoader({ fetchImage: fake.fetchImage, onChange: () => undefined });
    loader.load("p1");
    const failure = Object.assign(new Error("DEVICE_AGENT_PHOTO_NOT_FOUND"), { code: "DEVICE_AGENT_PHOTO_NOT_FOUND" });
    fake.calls[0].reject(failure);
    await flush();
    assert.deepEqual(loader.get("p1"), { status: "error", error: failure });
    loader.load("p1");
    assert.equal(fake.calls.length, 2, "失败过的可以再取");
    fake.calls[1].resolve("data:image/jpeg;base64,BBB");
    await flush();
    assert.equal(loader.get("p1")?.status, "ready");
  }

  // ───────── 取图函数同步抛错也按失败处理，不炸页面 ─────────
  {
    const loader = createDeviceAgentPhotoImageLoader({
      fetchImage: () => {
        throw new Error("boom");
      },
      onChange: () => undefined,
    });
    loader.load("p1");
    await flush();
    assert.equal(loader.get("p1")?.status, "error");
  }

  // ───────── 离开页面：取消在途请求、清空缓存，之后才到的结果丢弃，不再取 ─────────
  {
    const fake = createFakeFetch();
    let changes = 0;
    const loader = createDeviceAgentPhotoImageLoader({ fetchImage: fake.fetchImage, onChange: () => (changes += 1) });
    loader.load("p1");
    loader.load("p2");
    fake.calls[0].resolve("data:image/jpeg;base64,AAA");
    await flush();
    const before = changes;
    loader.dispose();
    assert.equal(fake.calls[1].signal.aborted, true, "在途请求被取消");
    assert.equal(loader.get("p1"), undefined, "取到的 data: 地址随页面释放");
    fake.calls[1].resolve("data:image/jpeg;base64,LATE");
    await flush();
    assert.equal(loader.get("p2"), undefined, "释放后才到的结果丢弃");
    assert.equal(changes, before, "释放后不再通知重绘");
    loader.load("p3");
    assert.equal(fake.calls.length, 2, "释放后不再取图");
    loader.dispose();
  }

  console.log("device-agent photo-images ok");
}

void main();
