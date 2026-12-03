import { Buffer } from "node:buffer";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SAMPLE_RATE = 22_050;
const OUTPUT_DIRECTORY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../assets/sounds",
);
const buttonCueNames = ["tap", "key", "navigate", "danger"];
/** 全部提示音同一响度：发声段均方根 -14.2 dBFS（门店里听得见）。 */
const TARGET_RMS = 10 ** (-14.2 / 20);
const ATTACK_SECONDS = 0.015;
const RELEASE_SECONDS = 0.045;

/**
 * 单个柔和音：正弦、升余弦缓起缓收，不带硬边。
 * 报错类的低音带少量二次泛音，平板小喇叭上才听得清。
 */
function tone(frequency, duration = 0.1, harmonic = 0) {
  const samples = Array.from({ length: Math.round(duration * SAMPLE_RATE) }, (_, index) => {
    const time = index / SAMPLE_RATE;
    const ramp = Math.min(1, time / ATTACK_SECONDS, Math.max(0, duration - time) / RELEASE_SECONDS);
    const phase = 2 * Math.PI * frequency * time;
    return (Math.sin(phase) + harmonic * Math.sin(2 * phase)) * (0.5 - 0.5 * Math.cos(Math.PI * ramp));
  });
  const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
  return samples.map((value) => (value * TARGET_RMS) / rms);
}

function pause(duration) {
  return new Array(Math.round(duration * SAMPLE_RATE)).fill(0);
}

/**
 * 所有声音均由本脚本生成：单声道、无语音且不依赖第三方采样。
 * 音色都柔和，靠声数和走向区分含义：成功是单声，需要收银员挑选是上行两声，失败是下行或重复。
 */
const buttonCue = [tone(600)];
const specialCues = {
  "query-found": [tone(700, 0.09)],
  "query-empty": [tone(440, 0.1, 0.1)],
  "query-error": [
    tone(390, 0.08, 0.2),
    pause(0.045),
    tone(390, 0.08, 0.2),
    pause(0.045),
    tone(390, 0.1, 0.2),
  ],
  "choice-needed": [tone(600, 0.09), pause(0.04), tone(900, 0.11)],
  "cart-added": [tone(800)],
  "cart-incremented": [tone(800, 0.07)],
  "cart-not-found": [tone(560, 0.1, 0.1), pause(0.04), tone(390, 0.14, 0.15)],
  "cart-failed-blocked": [tone(360, 0.1, 0.25), pause(0.06), tone(360, 0.12, 0.25)],
};

function renderPcm(segments) {
  const samples = segments.flat();
  const pcm = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => {
    pcm.writeInt16LE(Math.round(value * 32_767), index * 2);
  });
  return pcm;
}

function wavFile(pcm) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

await mkdir(OUTPUT_DIRECTORY, { recursive: true });
const buttonPcm = renderPcm(buttonCue);
await Promise.all(
  [
    ...buttonCueNames.map((cueName) => [cueName, buttonPcm]),
    ...Object.entries(specialCues).map(([cueName, segments]) => [
      cueName,
      renderPcm(segments),
    ]),
  ].map(async ([cueName, pcm]) => {
    await writeFile(resolve(OUTPUT_DIRECTORY, `${cueName}.wav`), wavFile(pcm));
  }),
);
