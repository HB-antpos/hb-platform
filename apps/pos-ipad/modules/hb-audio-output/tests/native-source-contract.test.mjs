import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const moduleRoot = new URL("../", import.meta.url);
const appRoot = new URL("../../../", import.meta.url);
const read = (base, path) => readFile(new URL(path, base), "utf8");
const require = createRequire(import.meta.url);
const expoAudioRoot = dirname(
  require.resolve("expo-audio/package.json", { paths: [fileURLToPath(appRoot)] }),
);

const [moduleConfig, nativeModule, gradle, bridge, provider, expoAudioGradle, expoAudioPlayer] =
  await Promise.all([
    read(moduleRoot, "expo-module.config.json"),
    read(moduleRoot, "android/src/main/java/expo/modules/hbaudiooutput/HBAudioOutputModule.kt"),
    read(moduleRoot, "android/build.gradle"),
    read(appRoot, "src/ui/feedback/native-audio-output.ts"),
    read(appRoot, "src/ui/feedback/pos-sound-provider.tsx"),
    readFile(join(expoAudioRoot, "android/build.gradle"), "utf8"),
    readFile(join(expoAudioRoot, "android/src/main/java/expo/modules/audio/AudioPlayer.kt"), "utf8"),
  ]);

test("the audio output module is registered for Android only and is optional for JS", () => {
  const config = JSON.parse(moduleConfig);
  assert.deepEqual(config.platforms, ["android"]);
  assert.deepEqual(config.android.modules, ["expo.modules.hbaudiooutput.HBAudioOutputModule"]);
  assert.match(bridge, /Platform\.OS !== "android"/u);
  // 旧安卓原生包没有这个模块，新 JS 经 OTA 发过去时必须拿到 null 而不是抛错。
  assert.match(bridge, /requireOptionalNativeModule/u);
});

test("module and function names agree between Kotlin and TypeScript", () => {
  const kotlinName = /Name\("([^"]+)"\)/u.exec(nativeModule)?.[1];
  const tsName = /AUDIO_OUTPUT_NATIVE_MODULE_NAME = "([^"]+)"/u.exec(bridge)?.[1];
  assert.equal(kotlinName, "HBAudioOutput");
  assert.equal(tsName, kotlinName);
  assert.match(nativeModule, /AsyncFunction\("keepOffHdmi"\)/u);
  assert.match(bridge, /keepOffHdmi\(player\)/u);
  // ExoPlayer 绑定主线程。
  assert.match(nativeModule, /\.runOnQueue\(Queues\.MAIN\)/u);
});

test("every preloaded cue player is handed to the router", () => {
  assert.match(provider, /createdPlayers\.push\(player\);[\s\S]{0,160}keepPlayerOffHdmi\(player\);/u);
});

test("the module still fits the expo-audio player it is handed", () => {
  // 原生端把 expo-audio 的播放器当 SharedRef<ExoPlayer> 用；升级 expo-audio 后形状变了会静默失效。
  assert.match(expoAudioPlayer, /\) : SharedRef<ExoPlayer>\(/u);
  const expoAudioMedia3 = /androidxMedia3Version = "([^"]+)"/u.exec(expoAudioGradle)?.[1];
  const moduleMedia3 = /androidx\.media3:media3-exoplayer:([\d.]+)/u.exec(gradle)?.[1];
  assert.ok(expoAudioMedia3);
  assert.equal(moduleMedia3, expoAudioMedia3);
});
