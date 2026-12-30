import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveContentWidth, WIDE_CONTENT_MAX_WIDTH } from "./wide-content";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (relativePath: string) => readFileSync(resolve(mobileRoot, relativePath), "utf8");

test("内容栏宽度：不限宽的设备等于窗口宽度，限宽的设备不超过上限", () => {
  assert.equal(resolveContentWidth(390, false), 390, "iPhone 保持窗口宽度");
  assert.equal(resolveContentWidth(1180, false), 1180, "不限宽时再宽也不裁");
  assert.equal(resolveContentWidth(820, true), WIDE_CONTENT_MAX_WIDTH, "iPad 竖屏收进内容栏");
  assert.equal(resolveContentWidth(1180, true), WIDE_CONTENT_MAX_WIDTH, "iPad 横屏收进内容栏");
  assert.equal(resolveContentWidth(507, true), 507, "iPad 分屏窄窗口比内容栏还窄时用窗口宽度");
});

test("内容栏上限与底部弹层既有的限宽一致", () => {
  assert.equal(WIDE_CONTENT_MAX_WIDTH, 680);
  assert.match(read("src/components/ui/BusinessSheet.tsx"), /maxWidth: 680/);
});

test("只在原生运行的 iPad 上限宽：其余设备壳层与整页都保持原样", () => {
  const frame = read("src/shared/layout/WideContentFrame.tsx");
  assert.match(frame, /IS_WIDE_CONTENT_DEVICE = Platform\.OS === "ios" && Platform\.isPad;/);
  // 非 iPad：高阶组件原样返回传入的页面，渲染树不多一层。
  assert.match(frame, /if \(!IS_WIDE_CONTENT_DEVICE\) \{\s+return Screen;\s+\}/);
  assert.match(frame, /wideContentColumnStyle = IS_WIDE_CONTENT_DEVICE\s+\? .*\s+: null;/);
});

test("壳层页面、底部导航和壳层外的整页都接到同一条内容栏", () => {
  const shell = read("app/(shell)/_layout.tsx");
  assert.match(shell, /<WideContentFrame>[\s\S]*<Stack[\s\S]*<\/WideContentFrame>/);
  // 底部导航在内容栏外：底色保持通栏，只有页签行与内容栏对齐。
  assert.ok(shell.indexOf("</WideContentFrame>") < shell.indexOf("<PrimaryTabBar"));
  assert.match(read("src/components/navigation/PrimaryTabBar.tsx"), /style=\{\[styles\.row, wideContentColumnStyle\]\}/);

  assert.match(read("app/privacy.tsx"), /export default withWideContentFrame\(PrivacyScreen\);/);
  assert.match(read("app/(auth)/change-password.tsx"), /export default withWideContentFrame\(ChangePasswordScreen\);/);
  assert.match(read("app/(auth)/reset-password.tsx"), /export default withWideContentFrame\(ResetPasswordScreen\);/);
  assert.match(
    read("src/modules/network-test/NetworkTestScreen.tsx"),
    /export const NetworkTestScreen = withWideContentFrame\(NetworkTestScreenContent\);/,
  );
});

test("react-native-paper 补丁：弹窗只在 iPad 上收进内容栏，宽度与应用内常量一致", () => {
  const patch = read("patches/react-native-paper+5.15.2.patch");
  assert.equal((patch.match(/^diff --git /gm) ?? []).length, 1, "补丁只应改 Modal.tsx 一个文件");
  assert.match(patch, /^diff --git a\/node_modules\/react-native-paper\/src\/components\/Modal\.tsx /m);
  assert.match(patch, /Platform\.OS === 'ios' && Platform\.isPad/);

  const patchedWidth = patch.match(/^\+const HB_WIDE_CONTENT_MAX_WIDTH = (\d+);$/m);
  assert.ok(patchedWidth, "补丁里要有内容栏宽度常量");
  assert.equal(Number(patchedWidth[1]), WIDE_CONTENT_MAX_WIDTH, "补丁里的宽度要和 wide-content.ts 保持一致");
});
