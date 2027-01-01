// 库存模块的源码约定：文案都走 i18n 而且中英文齐全、没有多余的键；扫码开关和离开守卫照全仓的写法。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(moduleDir, "../../..");
const read = (path: string) => readFileSync(join(mobileRoot, path), "utf8");

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const sources = new Map(
  readdirSync(moduleDir)
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.ts$/.test(name) && name !== "test-data.ts")
    .map((name) => [name, stripComments(readFileSync(join(moduleDir, name), "utf8"))]),
);

type Tree = { [key: string]: string | Tree };
const locales = { zh: JSON.parse(read("src/locales/zh/screens/storeInventory.json")) as Tree, en: JSON.parse(read("src/locales/en/screens/storeInventory.json")) as Tree };
const common = { zh: JSON.parse(read("src/locales/zh/common.json")) as Tree, en: JSON.parse(read("src/locales/en/common.json")) as Tree };

function flatten(tree: Tree, prefix = ""): string[] {
  return Object.entries(tree).flatMap(([key, value]) => (typeof value === "string" ? [prefix + key] : flatten(value, `${prefix}${key}.`)));
}

/** 带单复数的键在文案里是 xxx_one / xxx_other，代码里写 xxx。 */
const withoutPlural = (key: string) => key.replace(/_(one|other)$/, "");

/** t("…")、tr("…")、fallbackKey: "…" 里写死的键，加上错误码对照表里的。 */
function usedKeys(): Set<string> {
  const keys = new Set<string>();
  for (const [name, code] of sources) {
    for (const match of code.matchAll(/\b(?:t|tr)\(\s*"([^"]+)"|fallbackKey: "([^"]+)"/g)) keys.add(match[1] ?? match[2]);
    if (name === "errors.ts") for (const match of code.matchAll(/"(errors\.\w+)"/g)) keys.add(match[1]);
  }
  return keys;
}

test("页面和组件里没有写死的中文", () => {
  for (const [name, code] of sources) {
    if (!name.endsWith(".tsx")) continue;
    assert.equal(code.split("\n").find((line) => /[㐀-鿿＀-￯]/.test(line)), undefined, name);
  }
});

test("用到的文案键中英文都有，也没有没人用的键", () => {
  const used = usedKeys();
  assert.ok(used.size > 150, "应当扫到大量文案键");
  const ours = new Set<string>();
  for (const key of used) {
    const isCommon = key.startsWith("common:");
    const name = key.replace(/^(common|storeInventory):/, "");
    // salesOrders 的键是打开整张小票时用的，那边有自己的测试。
    if (key.startsWith("salesOrders:")) continue;
    for (const lang of ["zh", "en"] as const) {
      const available = new Set(flatten(isCommon ? common[lang] : locales[lang]).map(withoutPlural));
      assert.ok(available.has(name), `${lang} 缺少 ${key}`);
    }
    if (!isCommon) ours.add(name);
  }
  assert.deepEqual(flatten(locales.zh).map(withoutPlural).filter((key) => !ours.has(key)), []);
});

test("扫码：请求在途只暂停交付，不能写进 enabled", () => {
  const stocks = sources.get("stocks-screen.tsx") ?? "";
  const options = /useHidBarcodeScanner\(\{([\s\S]*?)\}\)/.exec(stocks)?.[1] ?? "";
  assert.match(options, /enabled: focused && !inputFocused && !cameraVisible && !sortVisible,/);
  assert.match(options, /paused: resolving,/);
});

test("离开守卫：先解除拦截，再原样重发", () => {
  const guard = sources.get("use-leave-guard.ts") ?? "";
  // SDK 58：拦截还开着时重发同一个动作会再被拦、再重发，页面卡死。
  assert.match(guard, /const disablePrevention = usePreventRemove\(/);
  assert.match(guard, /disablePrevention\(\);\s*navigation\.dispatch\(\{ \.\.\.action, source: action\.source \}\)/);
  assert.doesNotMatch(guard, /navigation\.dispatch\(data\.action\)/);
});

test("签收会自动入库：两个签收页签完，库存的缓存一起作废", () => {
  for (const name of ["ReceiveScreen", "ReceiveOrderScreen"]) {
    const refresh = /const refreshLists = ([\s\S]*?)\n  \}/.exec(stripComments(read(`src/modules/packing/screens/${name}.tsx`)))?.[1] ?? "";
    assert.match(refresh, /invalidateQueries\(\{ queryKey: storeInventoryKeys\.all \}\)/, name);
  }
});

test("库存数字（含折合几套）只走 StockNumber 和 formatStock，预测的不会漏掉「≈」", () => {
  for (const [name, code] of sources) {
    if (name === "ui.tsx") continue;
    assert.doesNotMatch(code, /formatQuantity\((?:figures|item|child|option)\.(?:quantity|setQuantity)\)/, name);
  }
});
