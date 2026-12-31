import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptsDirectory, "..");
const read = (file) => readFileSync(path.join(projectRoot, file), "utf8");

// 在临时目录里放一份检查脚本和指定 runtime 的 strings.xml，不受仓库当前版本号影响。
function runChecker(runtimeVersion, env) {
  const root = mkdtempSync(path.join(os.tmpdir(), "hb-play-store-"));
  try {
    mkdirSync(path.join(root, "scripts"));
    cpSync(path.join(scriptsDirectory, "check-play-store-build.mjs"), path.join(root, "scripts/check.mjs"));
    const values = path.join(root, "android/app/src/main/res/values");
    mkdirSync(values, { recursive: true });
    writeFileSync(
      path.join(values, "strings.xml"),
      `<resources><string name="expo_runtime_version" translatable="false">${runtimeVersion}</string></resources>`,
    );
    return spawnSync(process.execPath, [path.join(root, "scripts/check.mjs")], {
      env: { PATH: process.env.PATH, ...env },
      encoding: "utf8",
    }).status;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const playStore = { EAS_BUILD_PLATFORM: "android", EAS_BUILD_PROFILE: "play-store", HB_PLAY_STORE_BUILD: "true" };

test("只约束商店版安卓构建", () => {
  assert.equal(runChecker("1.0.18", {}), 0);
  assert.equal(runChecker("1.0.18", { EAS_BUILD_PLATFORM: "android", EAS_BUILD_PROFILE: "production" }), 0);
});

test("商店版不得沿用没有开关的 runtime，也不得漏掉去权限标记", () => {
  assert.equal(runChecker("1.0.18", playStore), 1);
  assert.equal(runChecker("1.0.19", playStore), 0);
  assert.equal(runChecker("1.0.19", { ...playStore, HB_PLAY_STORE_BUILD: "" }), 1);
});

test("商店版出 AAB 并去掉安装权限，现有 APK 配置不受影响", () => {
  const { build } = JSON.parse(read("eas.json"));
  assert.equal(build["play-store"].android.buildType, "app-bundle");
  assert.equal(build["play-store"].env.HB_PLAY_STORE_BUILD, "true");
  assert.equal(build.production.android.buildType, "apk");
  assert.equal(build.production.env.HB_PLAY_STORE_BUILD, undefined);
  assert.match(
    read("android/app/src/playStore/AndroidManifest.xml"),
    /android\.permission\.REQUEST_INSTALL_PACKAGES" tools:node="remove"/,
  );
  assert.match(
    read("android/app/build.gradle"),
    /System\.getenv\('HB_PLAY_STORE_BUILD'\) == 'true'\) \{\s*release \{\s*manifest\.srcFile 'src\/playStore\/AndroidManifest\.xml'/,
  );
});
