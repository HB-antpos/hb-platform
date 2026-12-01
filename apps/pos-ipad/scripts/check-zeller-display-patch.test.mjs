import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// 守住 Zeller SDK 弹层补丁（安卓整屏发灰）：依赖没重装、SDK 升级或补丁被删时在这里失败。
// 发 OTA 前也应在发布用的工作区里跑一次：node --test apps/pos-ipad/scripts/check-zeller-display-patch.test.mjs
const require = createRequire(import.meta.url);
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(appRoot, "..", "..");
const packageName = "@zeller-public/payments-sdk-react-native";
const sdkRoot = dirname(require.resolve(`${packageName}/package.json`, { paths: [appRoot] }));
const patchPath = join(
  repositoryRoot,
  "patches",
  "@zeller-public+payments-sdk-react-native+0.2.5.patch",
);
// 打包器可能取 ESM 或 CommonJS 入口，两份都必须打上补丁。
const displayFiles = ["lib/module/provider/display.js", "lib/commonjs/provider/display.js"];

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** 补丁里每个 hunk 打完后的文本都应原样出现在已安装文件里。 */
function assertPatchMatchesInstalledSource(patch, targetPath, installedSource) {
  const diffMarker = `diff --git a/${targetPath} b/${targetPath}`;
  const diffStart = patch.indexOf(diffMarker);
  assert.notEqual(diffStart, -1, `补丁缺少目标文件: ${targetPath}`);
  const nextDiff = patch.indexOf("\ndiff --git ", diffStart + diffMarker.length);
  const fileDiff = patch.slice(diffStart, nextDiff === -1 ? undefined : nextDiff);
  const hunks = fileDiff.split(/^@@[^\n]*@@[^\n]*\n/gm).slice(1);
  assert.ok(hunks.length > 0, `补丁缺少 hunk: ${targetPath}`);
  for (const hunk of hunks) {
    const expected = hunk
      .split("\n")
      .filter((line) => line.startsWith(" ") || line.startsWith("+"))
      .map((line) => line.slice(1))
      .join("\n")
      .trimEnd();
    assert.ok(
      installedSource.includes(expected),
      `已安装的 SDK 没打上补丁（先在仓库根目录跑 npm install）: ${targetPath}`,
    );
  }
}

test("Zeller SDK 版本未变，根目录安装时会重放补丁", () => {
  assert.equal(
    readJson(join(sdkRoot, "package.json")).version,
    "0.2.5",
    "升级 Zeller SDK 时必须重新核对弹层遮罩并更新补丁",
  );
  assert.equal(readJson(join(appRoot, "package.json")).dependencies?.[packageName], "0.2.5");
  assert.equal(
    readJson(join(repositoryRoot, "package.json")).scripts?.postinstall,
    "patch-package --patch-dir patches --error-on-fail",
  );
});

test("两份打包入口都不在隐藏时挂遮罩，安卓从不挂 BlurView", () => {
  const patch = readFileSync(patchPath, "utf8");
  for (const file of displayFiles) {
    const source = readFileSync(join(sdkRoot, file), "utf8");
    assertPatchMatchesInstalledSource(patch, `node_modules/${packageName}/${file}`, source);
    assert.match(source, /const overlay = hidden \? null : [\w.]*Platform\.OS === "android"/, file);
    // 整个文件只能有这一处渲染 BlurView，且在非安卓分支。
    assert.equal(source.match(/jsxs?\)?\((?:_blur\.)?BlurView\b/g)?.length, 1, file);
  }
});

test("弹层组件只有一份：SDK 入口仍从补过的目录取 Display", () => {
  const manifest = readJson(join(sdkRoot, "package.json"));
  assert.equal(manifest.exports?.["."]?.import?.default, "./lib/module/index.js");
  assert.equal(manifest.exports?.["."]?.require?.default, "./lib/commonjs/index.js");
  for (const provider of ["lib/module/provider.js", "lib/commonjs/provider.js"]) {
    assert.match(readFileSync(join(sdkRoot, provider), "utf8"), /\.\/provider\/display\.js/);
  }
});
