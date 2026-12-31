// EAS 构建钩子（package.json 的 eas-build-pre-install）：只约束 Google Play 版（play-store）安卓构建。
//
// 商店版靠 JS 读取原生常量 selfUpdateSupported 来停用 APK 自更新。下列 runtime 的线上热更新早于这段代码，
// 商店版若沿用它们，第一次热更新就会换回「自己下载安装 APK」的旧 JS，违反商店规定。必须先升 runtime 再构建。
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RUNTIMES_WITHOUT_STORE_GATE = ["1.0.18"];

const { EAS_BUILD_PLATFORM, EAS_BUILD_PROFILE, HB_PLAY_STORE_BUILD } = process.env;

if (EAS_BUILD_PLATFORM !== "android" || EAS_BUILD_PROFILE !== "play-store") {
  console.log("跳过 Google Play 版构建配置校验。");
  process.exit(0);
}

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const strings = readFileSync(path.join(projectRoot, "android/app/src/main/res/values/strings.xml"), "utf8");
const runtimeVersion = strings.match(/<string name="expo_runtime_version"[^>]*>([^<]+)<\/string>/)?.[1]?.trim();

const failures = [];
if (HB_PLAY_STORE_BUILD !== "true") {
  failures.push("HB_PLAY_STORE_BUILD 必须为 true，否则安装包仍会带安装 APK 的权限");
}
if (!runtimeVersion) {
  failures.push("读不到安卓原生 expo_runtime_version");
} else if (RUNTIMES_WITHOUT_STORE_GATE.includes(runtimeVersion)) {
  failures.push(`runtime ${runtimeVersion} 的线上热更新没有商店版开关，请先升 runtime 再构建`);
}

if (failures.length > 0) {
  console.error("Google Play 版构建配置校验失败：");
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}

console.log("Google Play 版构建配置校验通过。");
