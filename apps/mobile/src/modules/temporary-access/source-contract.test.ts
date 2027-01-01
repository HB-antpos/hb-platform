import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { emitApiForbidden, subscribeApiForbidden } from "@/shared/api/forbidden-events";
import { TEMPORARY_ACCESS_FEATURE_KEYS } from "./types";

const root = resolve(__dirname, "../../..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

test("403 通知：订阅期间收到，退订后收不到", () => {
  let count = 0;
  const unsubscribe = subscribeApiForbidden(() => { count += 1; });
  emitApiForbidden();
  unsubscribe();
  emitApiForbidden();
  assert.equal(count, 1);
});

test("接口层只在 403 时通知", () => {
  assert.match(read("src/shared/api/client.ts"), /if \(error\.response\?\.status === 403\) \{[\s\S]{0,160}?emitApiForbidden\(\);/);
});

test("打卡成功后强制刷新，且不阻塞打卡自己的刷新", () => {
  assert.match(
    read("src/components/attendance/AttendanceScreen.tsx"),
    /refresh: \(\) => \{[\s\S]{0,160}?void refreshTemporaryAccessAfterPunch\(\);\s*return timing\.measure\("refresh", invalidateEmployeeData\);/,
  );
  assert.match(read("src/modules/temporary-access/refresh.ts"), /refresher\.refresh\(\{ force: true \}\)/);
});

test("菜单请求声明本版 App 能处理临时页面", () => {
  assert.match(read("src/modules/navigation/api.ts"), /"\/navigation\/app-menu", \{\s*params: \{ temporaryAccess: true \}/);
});

test("静默刷新菜单：失败不改任何状态，期间登出或换账号则丢弃结果", () => {
  const store = read("src/modules/navigation/store.ts");
  const quiet = store.slice(store.indexOf("async refreshQuietly()"), store.indexOf("replaceMenu(items) {"));
  const failure = quiet.slice(quiet.indexOf("} catch (error) {"), quiet.indexOf("if (requestGeneration !== generation"));
  assert.match(failure, /return false;/);
  assert.doesNotMatch(failure, /set\(/);
  assert.doesNotMatch(quiet, /requestGeneration \+= 1/);
  assert.equal((quiet.match(/requestGeneration !== generation/g) ?? []).length, 2, "每次等待之后都要核对代号");
  // 两条写缓存的路径都必须先去掉临时页面。
  assert.equal((store.match(/asyncStorageNavigationMenuCache\s*\.save\(/g) ?? []).length, 1);
  assert.match(store, /function saveMenuCache[\s\S]{0,120}?withoutTemporaryMenuItems\(items\)/);
});

test("离线恢复账号时不带上次的临时权限", () => {
  assert.match(read("src/store/auth-store.ts"), /user: \{ \.\.\.cachedUser, temporaryAccess: \[\] \}/);
});

test("外壳在路由纠偏之前处理失效页面", () => {
  const layout = read("app/(shell)/_layout.tsx");
  const syncAt = layout.indexOf("useTemporaryAccessSync({");
  assert.notEqual(syncAt, -1);
  assert.ok(syncAt < layout.indexOf("const shouldWaitForNavigation ="));
});

test("价格更新页：临时进入时只能操作授权的店", () => {
  const screen = read("src/modules/price-updates/price-updates-screen.tsx");
  assert.match(screen, /const temporary = useIsTemporaryRoute\("price-updates"\);/);
  assert.match(screen, /resolveTemporaryStoreScope\(\{\s*temporary,[\s\S]*?featureKey: "price-updates",/);
});

test("商品进销、季节商品页：临时进入时只能查授权的店", () => {
  for (const [file, key] of [
    ["src/modules/product-insights/ProductInsightsScreen.tsx", "product-insights"],
    ["src/modules/seasonal-product-insights/SeasonalProductInsightsScreen.tsx", "seasonal-product-insights"],
  ]) {
    const screen = read(file);
    assert.match(screen, new RegExp(`const temporary = useIsTemporaryRoute\\("${key}"\\);`), file);
    assert.match(screen, new RegExp(`resolveTemporaryStoreScope\\(\\{\\s*temporary,[\\s\\S]*?featureKey: "${key}",`), file);
  }
  // 季节商品有独立的页面门禁，临时进入时也要放行，否则店员打开只看到「没有权限」。
  assert.match(
    read("src/modules/seasonal-product-insights/SeasonalProductInsightsScreen.tsx"),
    /if \(!temporary && !canViewSeasonalProductInsights\(/,
  );
});

test("人员详情两个版本都只在有授予权限时显示入口", () => {
  for (const file of ["store-person-detail.tsx", "admin-person-detail.tsx"]) {
    assert.match(
      read(`src/modules/people/detail/${file}`),
      /\{permissions\.canGrantTemporaryAccess \? \(\s*<TemporaryAccessEntry/,
      file,
    );
  }
});

test("中英文案齐全：每种状态和失效原因都有", () => {
  for (const language of ["zh", "en"]) {
    const locale = JSON.parse(read(`src/locales/${language}/screens/temporaryAccess.json`));
    for (const reason of ["clockedOut", "storeClosed", "waitingClockIn", "ended", "offShift"]) {
      assert.equal(typeof locale.lost.reasons[reason], "string", `${language} lost.reasons.${reason}`);
    }
    for (const key of TEMPORARY_ACCESS_FEATURE_KEYS) {
      assert.equal(typeof locale.manage.features[key], "string", `${language} manage.features.${key}`);
    }
  }
});
