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

/**
 * 所有声音均由本脚本生成：短促、单声道、无语音且不依赖第三方采样。
 * 特殊节点 cue 保留各自的频率、时长和泛音比例，方便在嘈杂门店中区分。
 */
const specialCues = {
  "query-found": { duration: 0.09, frequency: 880, harmonic: 0.14 },
  "query-empty": { duration: 0.08, frequency: 470, harmonic: 0.1 },
  "query-error": { duration: 0.12, frequency: 290, harmonic: 0.24 },
  "cart-added": { duration: 0.1, frequency: 790, harmonic: 0.16 },
  "cart-incremented": { duration: 0.07, frequency: 830, harmonic: 0.12 },
  "cart-not-found": { duration: 0.1, frequency: 380, harmonic: 0.16 },
  "cart-failed-blocked": { duration: 0.13, frequency: 250, harmonic: 0.22 },
};

/**
 * 四个普通按钮共用一个短音。时长、包络和振幅与「加购」提示音一致（响度相同，门店里听得见），
 * 只用更高的音高与之区分。
 */
const buttonCue = { duration: 0.1, frequency: 1_300, harmonic: 0.12 };

function renderPcm({ duration, frequency, harmonic }) {
  const sampleCount = Math.round(duration * SAMPLE_RATE);
  const pcm = Buffer.alloc(sampleCount * 2);

  for (let index = 0; index < sampleCount; index += 1) {
    const progress = index / sampleCount;
    const fadeIn = Math.min(1, progress * 40);
    const fadeOut = Math.min(1, (1 - progress) * 18);
    const envelope = fadeIn * fadeOut;
    const phase = (2 * Math.PI * frequency * index) / SAMPLE_RATE;
    const sample =
      (Math.sin(phase) + harmonic * Math.sin(phase * 2)) * envelope * 0.28;
    pcm.writeInt16LE(Math.round(sample * 32_767), index * 2);
  }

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
const buttonClickPcm = renderPcm(buttonCue);
await Promise.all(
  [
    ...buttonCueNames.map((cueName) => [cueName, buttonClickPcm]),
    ...Object.entries(specialCues).map(([cueName, cue]) => [
      cueName,
      renderPcm(cue),
    ]),
  ].map(async ([cueName, pcm]) => {
    await writeFile(resolve(OUTPUT_DIRECTORY, `${cueName}.wav`), wavFile(pcm));
  }),
);
