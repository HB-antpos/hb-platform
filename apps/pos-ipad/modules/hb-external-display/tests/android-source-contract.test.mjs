import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// pos-ipad 没有安卓 Gradle CI 车道：Kotlin 单测只在本机跑，这里用源码契约在 Node 车道兜住关键约束。
const moduleRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const kotlinRoot = "android/src/main/java/expo/modules/hbexternaldisplay";

async function read(relativePath) {
  return readFile(path.join(moduleRoot, relativePath), "utf8");
}

async function readKotlin(name) {
  return read(`${kotlinRoot}/${name}.kt`);
}

/** 去掉 Kotlin 注释，只对代码做“不得出现”的断言（注释里会解释为什么不能用某些 API）。 */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");
}

function quotedStrings(source) {
  return new Set([...source.matchAll(/"([a-z]+(?:-[a-z]+)+)"/gu)].map((match) => match[1]));
}

test("安卓模块与 iOS 同名、同事件、同函数，且所有函数都在主线程执行", async () => {
  const [kotlinModule, swiftModule] = await Promise.all([
    readKotlin("HBExternalDisplayModule"),
    read("ios/HBExternalDisplayModule.swift"),
  ]);

  assert.match(kotlinModule, /Name\("HBExternalDisplay"\)/);
  assert.match(kotlinModule, /STATUS_EVENT = "onStatusChanged"/);
  assert.match(kotlinModule, /SNAPSHOT_EVENT = "onSnapshotChanged"/);
  const swiftFunctions = [...swiftModule.matchAll(/AsyncFunction\("(\w+)"\)/gu)].map(
    (match) => match[1],
  );
  const kotlinFunctions = [...kotlinModule.matchAll(/AsyncFunction\("(\w+)"\)/gu)].map(
    (match) => match[1],
  );
  assert.deepEqual(new Set(kotlinFunctions), new Set(swiftFunctions));
  // 每个 AsyncFunction 块都切到主线程（状态机只在主线程读写）。
  const blocks = kotlinModule.split(/AsyncFunction\("/u).slice(1);
  assert.equal(blocks.length, kotlinFunctions.length);
  for (const block of blocks) {
    assert.match(block, /\}\.runOnQueue\(Queues\.MAIN\)/u);
  }
  // producer epoch 必须与 Queues.MAIN 同一个调度器建立，保证先于 JS 调用。
  assert.match(kotlinModule, /OnCreate \{[\s\S]*?appContext\.mainQueue\.launch \{[\s\S]*?beginProducerSession/u);
  assert.match(kotlinModule, /"EXTERNAL_DISPLAY_INVALID_SNAPSHOT"/);
});

test("状态机的事件名与原因码与 iOS 协调器一致", async () => {
  const [session, swiftCoordinator] = await Promise.all([
    readKotlin("HBExternalDisplaySession"),
    read("ios/HBExternalDisplayCoordinator.swift"),
  ]);
  const kotlinStrings = quotedStrings(session);

  for (const reason of quotedStrings(swiftCoordinator)) {
    assert.ok(kotlinStrings.has(reason), `安卓状态机缺少 iOS 的原因码 / 事件：${reason}`);
  }
  for (const event of ["connected", "disconnected", "ready", "failed", "enabledChanged", "resolutionChanged"]) {
    assert.match(session, new RegExp(`"${event}"`));
  }
  // ready 只能在 JS 注册与首帧握手之后。
  assert.match(session, /reactSurfaceReady && slots\.values\.all \{ it\.reactSurfaceRendered \}/u);
  assert.match(session, /snapshot\.revision <= latestRevision/u);
});

test("外屏用 Presentation 承载：只认 presentation 屏、支持热插拔、不抢焦点不接触摸、Activity 销毁前收起", async () => {
  const [coordinator, presentation] = await Promise.all([
    readKotlin("HBExternalDisplayCoordinator"),
    readKotlin("HBExternalDisplayPresentation"),
  ]);

  assert.match(coordinator, /DisplayManager\.DISPLAY_CATEGORY_PRESENTATION/);
  assert.match(coordinator, /registerDisplayListener\(displayListener, mainHandler\)/);
  assert.match(coordinator, /override fun onDisplayAdded/);
  assert.match(coordinator, /override fun onDisplayRemoved/);
  assert.match(coordinator, /override fun onDisplayChanged/);
  assert.match(coordinator, /onActivityPreDestroyed/);
  assert.match(coordinator, /MAXIMUM_REBUILDS_PER_WINDOW/);
  assert.match(presentation, /: Presentation\(/);
  assert.match(presentation, /FLAG_NOT_FOCUSABLE/);
  assert.match(presentation, /FLAG_NOT_TOUCHABLE/);
});

test("第二个 React surface 复用已运行的 ReactHost，不重走主 root 启动链", async () => {
  const [view, reactSurface] = await Promise.all([
    readKotlin("HBExternalDisplayView"),
    read(
      "../../src/core/peripherals/customer-display/native/external-display-react-surface.tsx",
    ),
  ]);

  assert.match(view, /HB_EXTERNAL_DISPLAY_SURFACE_MODULE_NAME = "HBExternalDisplay"/);
  assert.match(reactSurface, /const surfaceModuleName = "HBExternalDisplay";/);
  assert.match(view, /\(activity\.application as\? ReactApplication\)\?\.reactHost/);
  assert.match(view, /reactHost\.currentReactContext == null\) return "react-host-unavailable"/);
  // context 用主 Activity：与 RN 全局 PixelUtil 同一密度，外屏文字不会相对方框放大。
  assert.match(view, /reactHost\.createSurface\(\s*activity,/u);
  assert.doesNotMatch(
    stripComments(view),
    /startReactNative|ReactActivityDelegate|ReactNativeHost\b|reactHost\.start\(/u,
  );
  assert.match(view, /surface\.stop\(\)/);
});

test("关闭客显时整屏黑底而不是收起 Presentation（避免回落到镜像收银主屏）", async () => {
  const view = await readKotlin("HBExternalDisplayView");
  const setContentVisible = view.slice(
    view.indexOf("fun setContentVisible"),
    view.indexOf("// MARK: - 状态"),
  );

  assert.match(setContentVisible, /Color\.BLACK/);
  assert.match(setContentVisible, /INVISIBLE/);
  assert.doesNotMatch(stripComments(setContentVisible), /dismiss|cancel\(/u);
});

test("广告只读本地文件：图片后台按比例解码，视频静音循环并按 iOS 规则重试", async () => {
  const [view, models] = await Promise.all([
    readKotlin("HBExternalDisplayView"),
    readKotlin("HBExternalDisplayModels"),
  ]);

  assert.doesNotMatch(stripComments(view), /https?:|openConnection|URL\(/u);
  assert.match(view, /BitmapFactory\.decodeFile/);
  assert.match(view, /inSampleSize/);
  assert.match(view, /advertImageDecoder\.execute/);
  assert.match(view, /setVolume\(0f, 0f\)/);
  assert.match(view, /isLooping = true/);
  assert.match(view, /VIDEO_STARTUP_TIMEOUT_MS = 5_000L/);
  assert.match(view, /VIDEO_RETRY_DELAY_MS = 750L/);
  assert.match(view, /"advert-video-playback-failed"/);
  assert.match(view, /"advert-video-retry-exhausted"/);
  assert.match(view, /"advert-file-unavailable"/);
  assert.match(view, /"advert-image-unavailable"/);
  assert.match(models, /"file"\.equals\(parsed\.scheme, ignoreCase = true\)/);
  assert.match(models, /parsed\.rawQuery != null/);
});

test("几何公式与可见行数常量与 TS / iOS 同步", async () => {
  const [metrics, models, swiftModels] = await Promise.all([
    readKotlin("HBExternalDisplayLayoutMetrics"),
    readKotlin("HBExternalDisplayModels"),
    read("ios/HBExternalDisplayModels.swift"),
  ]);

  assert.match(swiftModels, /hbExternalDisplayVisibleItemLimit = 6/);
  assert.match(models, /HB_EXTERNAL_DISPLAY_VISIBLE_ITEM_LIMIT = 6/);
  assert.match(metrics, /height \/ 768\.0/);
  assert.match(metrics, /min\(max\(768\.0 \* width \/ height, 1024\.0\), 1366\.0\)/);
  assert.match(metrics, /0\.60 \+ 0\.08 \* \(\(1366\.0 - canvasWidth\) \/ \(1366\.0 - 1024\.0\)\)/);
  assert.match(metrics, /152\.0 \* s/);
  assert.match(metrics, /contentWidth \* \(1 - cartShare\) - margin/);
});
