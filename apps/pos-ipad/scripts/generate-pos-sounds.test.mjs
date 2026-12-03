import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const appDirectory = resolve(scriptDirectory, "..");
const soundsDirectory = resolve(appDirectory, "assets/sounds");
const buttonCueNames = ["tap", "key", "navigate", "danger"];
const specialCueNames = [
  "query-found",
  "query-empty",
  "query-error",
  "choice-needed",
  "cart-added",
  "cart-incremented",
  "cart-not-found",
  "cart-failed-blocked",
];
const cueNames = [...buttonCueNames, ...specialCueNames];
const specialPcmHashes = {
  "query-found": "6acceb36b4750ba1f9e3b48fab636b8f763db1c0b864c15a6ee06d1dc3cb77ef",
  "query-empty": "aba4c6caa2b31a28910e299379fe349f89b1807f5b4641886adceae9a31b351a",
  "query-error": "b775bf10d30b9cae8b7fa44161be5cf21ae31da74b7f7aabb4ea1f06910d9e1b",
  "choice-needed": "fb6356e2defd57c9a43434bd4142902b6c94d542348415603a6fb3a0017df1ee",
  "cart-added": "00169fc3ec5c60c142c2c1dbf7bc1a5765ff8f7acd739357e8134d9c14ab6f90",
  "cart-incremented": "2038bdf8ba89e64dbc531ff6d390cd3498793156e477dc6c7b4545160a04d6dc",
  "cart-not-found": "aebf94e97e80ad5654d2e1f4b7b8d3b56b7e5d9a46e41b0327a853f3c77ea083",
  "cart-failed-blocked": "4aa33df5579a11148812787f850aed5e1482092a7b48753ed8de9260af6b1a81",
};

test("POS 音效资源保持 12 个原创单声道 PCM WAV，且生成脚本存在", async () => {
  await stat(resolve(scriptDirectory, "generate-pos-sounds.mjs"));
  const wavFiles = (await readdir(soundsDirectory))
    .filter((fileName) => fileName.endsWith(".wav"))
    .sort();
  assert.deepEqual(
    wavFiles,
    cueNames.map((cueName) => `${cueName}.wav`).sort(),
  );

  for (const cueName of cueNames) {
    const data = await readFile(resolve(soundsDirectory, `${cueName}.wav`));
    assert.equal(data.subarray(0, 4).toString("ascii"), "RIFF", cueName);
    assert.equal(data.subarray(8, 12).toString("ascii"), "WAVE", cueName);
    assert.equal(data.subarray(12, 16).toString("ascii"), "fmt ", cueName);
    assert.equal(data.readUInt32LE(16), 16, cueName);
    assert.equal(data.readUInt16LE(20), 1, cueName);
    assert.equal(data.readUInt16LE(22), 1, cueName);
    assert.equal(data.readUInt32LE(24), 22_050, cueName);
    assert.equal(data.readUInt32LE(28), 44_100, cueName);
    assert.equal(data.readUInt16LE(32), 2, cueName);
    assert.equal(data.readUInt16LE(34), 16, cueName);
    assert.equal(data.subarray(36, 40).toString("ascii"), "data", cueName);
    assert.equal(data.readUInt32LE(40), data.length - 44, cueName);
    assert.equal(data.readUInt32LE(4), data.length - 8, cueName);
    assert.ok(data.length > 44, cueName);
  }
});

function loudness(pcm) {
  let peak = 0;
  let squares = 0;
  for (let offset = 0; offset < pcm.length; offset += 2) {
    const sample = pcm.readInt16LE(offset) / 32_767;
    peak = Math.max(peak, Math.abs(sample));
    squares += sample * sample;
  }
  return {
    peakDb: 20 * Math.log10(peak),
    rmsDb: 10 * Math.log10(squares / (pcm.length / 2)),
    sampleCount: pcm.length / 2,
  };
}

async function readPcm(cueName) {
  return (await readFile(resolve(soundsDirectory, `${cueName}.wav`))).subarray(44);
}

test("四个普通按钮 cue 使用同一份 PCM，响度对齐加购提示音且音色柔和", async () => {
  const payloads = await Promise.all(buttonCueNames.map(readPcm));
  for (const payload of payloads.slice(1)) {
    assert.deepEqual(payload, payloads[0]);
  }

  const button = loudness(payloads[0]);
  const added = loudness(await readPcm("cart-added"));
  assert.equal(button.sampleCount, added.sampleCount);
  // 0.5 dB 以内人耳分不出大小。
  assert.ok(Math.abs(button.rmsDb - added.rmsDb) <= 0.5, `${button.rmsDb} vs ${added.rmsDb}`);
  // 留足余量不削波。
  assert.ok(button.peakDb <= -6, String(button.peakDb));

  const samples = Array.from({ length: button.sampleCount }, (_, i) => payloads[0].readInt16LE(i * 2));
  const peak = Math.max(...samples.map(Math.abs));
  // 缓起缓收：开头和结尾 5ms 都不到峰值的四成。
  const edge = Math.round(0.005 * 22_050);
  assert.ok(Math.max(...samples.slice(0, edge).map(Math.abs)) <= peak * 0.4);
  assert.ok(Math.max(...samples.slice(-edge).map(Math.abs)) <= peak * 0.4);
  // 约 600Hz（100ms 内约 120 次过零），明显低于加购音。
  const crossings = samples.filter((value, i) => i > 0 && value < 0 !== samples[i - 1] < 0).length;
  assert.ok(crossings >= 110 && crossings <= 125, String(crossings));
});

test("八个特殊节点 cue 彼此独立，且不复用普通按钮点击 PCM", async () => {
  const buttonPcm = (
    await readFile(resolve(soundsDirectory, `${buttonCueNames[0]}.wav`))
  )
    .subarray(44)
    .toString("base64");
  const specialPayloads = new Set();

  for (const cueName of specialCueNames) {
    const pcmData = (
      await readFile(resolve(soundsDirectory, `${cueName}.wav`))
    ).subarray(44);
    const pcmBase64 = pcmData.toString("base64");
    const pcmHash = createHash("sha256").update(pcmData).digest("hex");
    assert.equal(pcmHash, specialPcmHashes[cueName], cueName);
    assert.notEqual(pcmBase64, buttonPcm, cueName);
    assert.equal(
      specialPayloads.has(pcmBase64),
      false,
      `${cueName} 的 PCM 数据与其他特殊 cue 重复`,
    );
    specialPayloads.add(pcmBase64);
  }

  assert.equal(specialPayloads.size, specialCueNames.length);
});

test("全部提示音缓起缓收、不削波，发声段响度一致", async () => {
  const edge = Math.round(0.005 * 22_050);
  for (const cueName of cueNames) {
    const pcm = await readPcm(cueName);
    const samples = Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2) / 32_767);
    const peak = Math.max(...samples.map(Math.abs));
    assert.ok(peak <= 0.5, `${cueName} 峰值 ${peak}`);
    assert.ok(Math.max(...samples.slice(0, edge).map(Math.abs)) <= peak * 0.4, `${cueName} 起音太硬`);
    assert.ok(Math.max(...samples.slice(-edge).map(Math.abs)) <= peak * 0.4, `${cueName} 收音太硬`);
    // 停顿段是精确的 0，只量发声部分。
    const voiced = samples.filter((value) => value !== 0);
    const rmsDb = 10 * Math.log10(voiced.reduce((sum, value) => sum + value * value, 0) / voiced.length);
    assert.ok(Math.abs(rmsDb + 14.2) <= 0.5, `${cueName} 响度 ${rmsDb}`);
  }
});
