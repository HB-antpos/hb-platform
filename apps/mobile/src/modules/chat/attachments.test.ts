// 图片和语音：上传的顺序和失败、气泡大小、时长；以及按住录音的先后顺序。
import assert from "node:assert/strict";
import test from "node:test";
import {
  createAttachmentUpload,
  describeFile,
  diskFileName,
  fileIconOf,
  fitImage,
  formatDuration,
  MAX_VOICE_MS,
  readAttachment,
  readFileInfo,
} from "./attachments";
import { ChatError, isRejected } from "./errors";
import { ROOM_ID } from "./test-data";
import type { PresignRequest } from "./types";
import { createVoiceRecorder } from "./voice-recorder";

const uploadFailed = (error: unknown) => error instanceof ChatError && error.code === "CHAT_UPLOAD_FAILED";

test("上传：按文件真实大小要地址，再用签名里的格式传上去", async () => {
  const requests: PresignRequest[] = [];
  const puts: unknown[] = [];
  const presign = async (request: PresignRequest) => {
    requests.push(request);
    return { attachmentId: "f1", uploadUrl: "https://cos/x", contentType: "audio/mp4" };
  };
  const voice = { kind: "voice" as const, uri: "file:///a.m4a", width: null, height: null, durationMs: 3200 };
  const upload = createAttachmentUpload({
    presign,
    readFile: async () => ({ size: 1234 }),
    put: async (...args) => {
      puts.push(args);
      return { ok: true };
    },
  });
  assert.equal(await upload(ROOM_ID, voice), "f1");
  assert.deepEqual(requests, [
    { conversationId: ROOM_ID, kind: "voice", contentType: "audio/mp4", sizeBytes: 1234, width: null, height: null, durationMs: 3200 },
  ]);
  assert.deepEqual(puts, [["https://cos/x", "audio/mp4", { size: 1234 }]]);

  // 文件：带上文件名，大小以真正读到的为准。
  await upload(ROOM_ID, { kind: "file", uri: "file:///a.pdf", name: "a.pdf", sizeBytes: 1, width: null, height: null, durationMs: null });
  assert.deepEqual(requests[1], {
    conversationId: ROOM_ID, kind: "file", contentType: "application/octet-stream", name: "a.pdf", sizeBytes: 1234, width: null, height: null, durationMs: null,
  });

  const failing = (readFile: () => Promise<{ size: number }>, put: () => Promise<{ ok: boolean }>) =>
    createAttachmentUpload({ presign, readFile, put })(ROOM_ID, voice);
  const broken = async () => {
    throw new Error("断网");
  };
  await assert.rejects(failing(async () => ({ size: 0 }), async () => ({ ok: true })), uploadFailed, "空文件");
  await assert.rejects(failing(broken, async () => ({ ok: true })), uploadFailed, "读不到文件");
  await assert.rejects(failing(async () => ({ size: 9 }), async () => ({ ok: false })), uploadFailed, "对象存储拒绝");
  await assert.rejects(failing(async () => ({ size: 9 }), broken), uploadFailed, "上传中断网");
});

test("重发要不要重新传：只有服务端明确拒绝才重新传", () => {
  assert.equal(isRejected(new ChatError("CHAT_INVALID_REQUEST", 400)), true);
  assert.equal(isRejected(new ChatError("CHAT_ATTACHMENT_NOT_FOUND", 404)), true);
  assert.equal(isRejected(new ChatError("CHAT_TOO_MANY_REQUESTS", 429)), false);
  assert.equal(isRejected(new ChatError("CHAT_UNAVAILABLE", 502)), false);
  assert.equal(isRejected(new ChatError("CHAT_NETWORK")), false);
});

test("气泡：图片按比例缩小，太扁的留出最小边；时长写成分秒", () => {
  assert.deepEqual(fitImage(2000, 1000), { width: 200, height: 100 });
  assert.deepEqual(fitImage(1000, 2000), { width: 120, height: 240 });
  assert.deepEqual(fitImage(4000, 100), { width: 200, height: 72 });
  assert.deepEqual(fitImage(0, 0), { width: 200, height: 200 });
  assert.equal(formatDuration(300), "0:01");
  assert.equal(formatDuration(8400), "0:08");
  assert.equal(formatDuration(60_000), "1:00");
  assert.equal(readAttachment(null), null);
  assert.equal(readAttachment({ width: 3 }), null);
  assert.deepEqual(readAttachment({ attachmentId: "f1", width: 8, height: null, durationMs: -1 }), { attachmentId: "f1", width: 8, height: 0, durationMs: 0 });
});

test("文件：读附加数据、下面那行小字、图标、存到手机上的名字", () => {
  assert.deepEqual(readFileInfo({ attachmentId: "f1", name: "a.pdf", sizeBytes: 9 }), { attachmentId: "f1", name: "a.pdf", sizeBytes: 9 });
  for (const payload of [null, { name: "a.pdf" }, { attachmentId: "f1" }, { attachmentId: "f1", name: "" }]) assert.equal(readFileInfo(payload), null);
  assert.equal(describeFile("排班表.XLSX", 12_595), "XLSX · 12.3 KB");
  assert.equal(describeFile("README", 0), "");
  assert.deepEqual(["a.PDF", "b.csv", "c.tar.gz", ".bashrc", "没有扩展名", "x.中文"].map(fileIconOf), [
    "file-pdf-box", "file-excel-outline", "folder-zip-outline", "file-outline", "file-outline", "file-outline",
  ]);
  assert.equal(diskFileName("../../etc/passwd"), "_.._etc_passwd");
  assert.equal(diskFileName(".."), "file");
  assert.equal(diskFileName("报价 100%.pdf"), "报价 100%.pdf");
  const long = diskFileName(`${"字".repeat(250)}.xlsx`);
  assert.ok(long.endsWith("字.xlsx") && Buffer.byteLength(long) <= 255);
});

function setupRecorder({ permission = "granted" as "granted" | "asked" | "denied", startFails = false } = {}) {
  const events: string[] = [];
  const clock = { now: 1000, tick: () => {}, ready: () => {} };
  const started = new Promise<void>((resolve) => {
    clock.ready = resolve;
  });
  const recorder = createVoiceRecorder({
    ensurePermission: async () => permission,
    start: async () => {
      events.push("开始");
      await started;
      if (startFails) throw new Error("麦克风被占用");
    },
    stop: async () => {
      events.push("停止");
      return "file:///v.m4a";
    },
    discardFile: () => events.push("删掉"),
    onChange: ({ recording }) => events.push(recording ? "录音中" : "空闲"),
    onRecorded: ({ durationMs }) => events.push(`发 ${durationMs}`),
    onProblem: (problem) => events.push(problem),
    now: () => clock.now,
    repeat: (run) => {
      clock.tick = run;
      return () => {
        clock.tick = () => {};
      };
    },
  });
  return { recorder, events, clock };
}

test("按住录音：松开就发，上滑不发并删掉，太短不发", async () => {
  const sent = setupRecorder();
  sent.clock.ready();
  await sent.recorder.press();
  sent.clock.now += 2500;
  await sent.recorder.release();
  assert.deepEqual(sent.events, ["录音中", "开始", "空闲", "停止", "发 2500"]);

  const cancelled = setupRecorder();
  cancelled.clock.ready();
  await cancelled.recorder.press();
  cancelled.clock.now += 2500;
  await cancelled.recorder.cancel();
  assert.deepEqual(cancelled.events.slice(2), ["空闲", "停止", "删掉"]);

  const short = setupRecorder();
  short.clock.ready();
  await short.recorder.press();
  short.clock.now += 400;
  await short.recorder.release();
  assert.deepEqual(short.events.slice(2), ["空闲", "停止", "删掉", "voice.tooShort"]);
});

test("手指比麦克风快：还没准备好就松开，准备完马上收掉，麦克风不会一直开着", async () => {
  for (const [action, problems] of [["release", ["voice.tooShort"]], ["cancel", []]] as const) {
    const run = setupRecorder();
    const pressing = run.recorder.press();
    await Promise.resolve();
    await run.recorder[action]();
    assert.equal(run.events.at(-1), "空闲", "松手就收掉浮层，不等麦克风");
    run.clock.ready();
    await pressing;
    assert.deepEqual(run.events.filter((event) => event.startsWith("发")), []);
    assert.deepEqual(run.events.filter((event) => event.startsWith("voice.")), problems);
    assert.equal(run.events.includes("开始"), run.events.includes("停止"), "开始了就一定停");
    // 收掉以后还能再录。
    await run.recorder.press();
    run.clock.now += 1500;
    await run.recorder.release();
    assert.equal(run.events.at(-1), "发 1500");
  }
});

test("录满一分钟自动发，之后松手不会再发一条", async () => {
  const run = setupRecorder();
  run.clock.ready();
  await run.recorder.press();
  run.clock.now += MAX_VOICE_MS + 150;
  run.clock.tick();
  await run.recorder.release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(run.events.filter((event) => event.startsWith("发")), [`发 ${MAX_VOICE_MS}`]);
});

test("没有权限、刚授权、麦克风打不开：各有提示，都不发", async () => {
  for (const [permission, problem] of [["denied", "voice.permissionDenied"], ["asked", "voice.permissionGranted"]] as const) {
    const run = setupRecorder({ permission });
    await run.recorder.press();
    assert.deepEqual(run.events, [problem]);
  }
  const broken = setupRecorder({ startFails: true });
  broken.clock.ready();
  await broken.recorder.press();
  assert.deepEqual(broken.events, ["录音中", "开始", "停止", "空闲", "voice.failed"]);
});
