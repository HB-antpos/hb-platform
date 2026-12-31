import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");
const kotlin = "android/src/main/java/expo/modules/hbintercom/";
const [bridge, types, config, manifest, gradle, podspec, ktModule, ktService, ktPush, ktAdts, ktApi, swiftModule, swiftEngine, swiftSupport] =
  await Promise.all([
    read("src/HBIntercomModule.ts"),
    read("src/HBIntercom.types.ts"),
    read("expo-module.config.json"),
    read("android/src/main/AndroidManifest.xml"),
    read("android/build.gradle"),
    read("ios/HBIntercom.podspec"),
    read(`${kotlin}HBIntercomModule.kt`),
    read(`${kotlin}HBIntercomService.kt`),
    read(`${kotlin}HBIntercomPush.kt`),
    read(`${kotlin}HBIntercomAdts.kt`),
    read(`${kotlin}HBIntercomApi.kt`),
    read("ios/HBIntercomModule.swift"),
    read("ios/HBIntercomEngine.swift"),
    read("ios/HBIntercomSupport.swift"),
  ]);

test("bridge is optional so older native builds keep working", () => {
  assert.match(bridge, /requireOptionalNativeModule<HBIntercomNativeModule>\("HBIntercom"\)/);
  assert.match(ktModule, /Name\("HBIntercom"\)/);
  assert.match(swiftModule, /Name\("HBIntercom"\)/);
});

test("both platforms expose the same functions and events as the TypeScript bridge", () => {
  for (const name of ["start", "stop", "getStatus", "handleTalk", "beginTalk", "endTalk"]) {
    assert.match(bridge, new RegExp(`\\b${name}\\(`), `TS 缺 ${name}`);
    assert.match(ktModule, new RegExp(`AsyncFunction\\("${name}"\\)`), `安卓缺 ${name}`);
    assert.match(swiftModule, new RegExp(`AsyncFunction\\("${name}"\\)`), `iOS 缺 ${name}`);
  }
  const events = 'Events("onTalk", "onTalkEnded", "onTalkRejected", "onSessionEnded")';
  assert.ok(ktModule.includes(events));
  assert.ok(swiftModule.includes(events));
  for (const name of ["onTalk", "onTalkEnded", "onTalkRejected", "onSessionEnded"]) {
    assert.match(types, new RegExp(`\\b${name}\\(event:`));
  }
});

test("both platforms agree on the audio framing (AAC-LC 16 kHz mono ADTS, 4 frames per chunk)", () => {
  assert.match(ktAdts, /SAMPLE_RATE = 16_000/);
  assert.match(swiftSupport, /sampleRate = 16_000\.0/);
  assert.match(ktAdts, /FRAMES_PER_CHUNK = 4/);
  assert.match(swiftSupport, /framesPerChunk = 4/);
  // 同步字 + MPEG-4 无 CRC，两端写头的方式必须一样
  for (const source of [ktAdts, swiftSupport]) {
    assert.match(source, /0xF1/);
    assert.match(source, /0xFC/);
    assert.match(source, /0xF6\) != 0xF0/);
  }
});

test("native calls only the intercom realtime endpoints with the intercom token", () => {
  assert.match(ktApi, /\/intercom\/rt\/\$path/);
  assert.match(ktApi, /"Authorization", "Intercom \$\{session\.token\}"/);
  assert.match(swiftSupport, /\/intercom\/rt\/\\\(path\)/);
  assert.match(swiftSupport, /"Intercom \\\(session\.token\)", forHTTPHeaderField: "Authorization"/);
  // 登录令牌不进原生层
  for (const source of [ktApi, ktModule, swiftSupport, swiftModule]) assert.doesNotMatch(source, /Bearer/);
});

test("a lock-screen talk never names a target, an in-app talk always does", () => {
  // 锁屏 / 通知上选不了人：请求里不写说给谁，由服务端决定，不能误播给全店。
  assert.match(swiftEngine, /if source == \.developerRequest \{\s*target = self\.talkTarget\.map \{ \["toUserGuid": \$0\] \} \?\? \["toEveryone": true\]/);
  assert.match(ktService, /getBooleanExtra\(EXTRA_FROM_APP, false\) != true\) return body/);
  assert.match(ktService, /serviceAction\(1, ACTION_TALK_START/);
  // 点名时两端都要在锁屏 / 通知上注明
  assert.match(swiftEngine, /pushPayload\["directed"\] as\? String == "true"/);
  assert.match(ktPush, /data\["directed"\] == "true"/);
});

test("push tokens are reported with the kinds the chat service accepts", () => {
  assert.match(ktPush, /put\("kind", "fcm"\)/);
  assert.match(swiftEngine, /"kind": "apns-ptt"/);
  assert.match(swiftEngine, /"sandbox": HBIntercomStore\.usesSandboxPush/);
});

test("a closed push only ends the session it names", () => {
  assert.match(ktPush, /!sessionId\.equals\(session\.sessionId, ignoreCase = true\)\) return/);
  assert.match(swiftEngine, /closedId\?\.caseInsensitiveCompare\(session\.sessionId\) == \.orderedSame/);
});

test("Android: FCM service extends the Expo one and hands other messages back", () => {
  assert.match(ktPush, /class HBIntercomMessagingService : ExpoFirebaseMessagingService\(\)/);
  assert.match(ktPush, /null -> super\.onMessageReceived\(remoteMessage\)/);
  assert.match(ktPush, /super\.onNewToken\(token\)/);
  assert.match(gradle, /host\.exp\.exponent:expo\.modules\.notifications:/);
  // 不写 priority：默认 0 才能压过 expo-notifications 自己声明的 -1
  const service = manifest.match(/<service\s+android:name="\.HBIntercomMessagingService"[\s\S]*?<\/service>/)?.[0] ?? "";
  assert.match(service, /com\.google\.firebase\.MESSAGING_EVENT/);
  assert.doesNotMatch(service, /android:priority/);
  assert.match(service, /android:exported="false"/);
});

test("Android: foreground service declares both types and the matching permissions", () => {
  assert.match(manifest, /android:name="\.HBIntercomService"[\s\S]*?android:foregroundServiceType="mediaPlayback\|microphone"/);
  for (const permission of [
    "RECORD_AUDIO",
    "POST_NOTIFICATIONS",
    "FOREGROUND_SERVICE",
    "FOREGROUND_SERVICE_MEDIA_PLAYBACK",
    "FOREGROUND_SERVICE_MICROPHONE",
  ]) assert.match(manifest, new RegExp(`android\\.permission\\.${permission}"`));
  assert.match(ktService, /FOREGROUND_SERVICE_TYPE_MICROPHONE/);
  assert.match(ktService, /FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK/);
  // 起来就先进前台，否则系统几秒后结束 App
  assert.match(ktService, /ServiceCompat\.startForeground\(this, NOTIFICATION_ID/);
  assert.match(ktService, /STOP_FOREGROUND_DETACH/);
});

test("iOS: channel manager is created at launch and follows the PushToTalk rules", () => {
  assert.match(config, /"appDelegateSubscribers": \["HBIntercomAppDelegateSubscriber"\]/);
  assert.match(swiftModule, /class HBIntercomAppDelegateSubscriber: ExpoAppDelegateSubscriber/);
  assert.match(swiftModule, /HBIntercomEngine\.shared\.setup\(\)/);
  assert.match(podspec, /'PushToTalk'/);
  // 不自己激活音频，等系统的 didActivate
  assert.doesNotMatch(swiftEngine, /setActive\(/);
  assert.match(swiftEngine, /didActivate audioSession/);
  // 放完清掉发言人，否则「对话」按钮一直是灰的
  assert.match(swiftEngine, /setActiveRemoteParticipant\(nil, channelUUID: active\)/);
  assert.match(swiftEngine, /\.playAndRecord, mode: \.default, options: \[\.defaultToSpeaker/);
});
