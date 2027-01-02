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

/** 各目录里 t() 用的是哪份文案。子目录里 tr() 是各页共用的 storeInventory。 */
const NAMESPACES = { "": "storeInventory", "stocktake/": "storeStocktake", "adjustments/": "storeStockAdjust" };
type Directory = keyof typeof NAMESPACES;

/** 源码，键是「子目录/文件名」。测试和测试用的造数、假后端不算。 */
const sources = new Map(
  Object.keys(NAMESPACES).flatMap((directory) =>
    readdirSync(join(moduleDir, directory))
      .filter((name) => /\.tsx?$/.test(name) && !/\.test\.ts$/.test(name) && !name.startsWith("test-"))
      .map((name): [string, string] => [directory + name, stripComments(readFileSync(join(moduleDir, directory, name), "utf8"))])),
);

type Tree = { [key: string]: string | Tree };
const LANGUAGES = ["zh", "en"] as const;
const readLocale = (language: string, namespace: string) =>
  JSON.parse(read(`src/locales/${language}/${namespace === "common" ? "" : "screens/"}${namespace}.json`)) as Tree;

function flatten(tree: Tree, prefix = ""): string[] {
  return Object.entries(tree).flatMap(([key, value]) => (typeof value === "string" ? [prefix + key] : flatten(value, `${prefix}${key}.`)));
}

/** 带单复数的键在文案里是 xxx_one / xxx_other，代码里写 xxx。 */
const withoutPlural = (key: string) => key.replace(/_(one|other)$/, "");

/** 代码里写死的键，写成「文案文件:键」：t("…")、tr("…")、fallbackKey: "…"，加上错误码对照表里的。 */
function usedKeys(): Set<string> {
  const keys = new Set<string>();
  for (const [name, code] of sources) {
    const own = NAMESPACES[name.slice(0, name.indexOf("/") + 1) as Directory];
    const add = (key: string, namespace: string) => keys.add(key.includes(":") ? key : `${namespace}:${key}`);
    for (const [, call, key] of code.matchAll(/\b(t|tr)\(\s*"([^"]+)"/g)) add(key, call === "t" ? own : "storeInventory");
    for (const [, key] of code.matchAll(/fallbackKey: "([^"]+)"/g)) add(key, "storeInventory");
    if (name === "errors.ts") for (const [, key] of code.matchAll(/"(errors\.\w+)"/g)) add(key, "storeInventory");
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
  assert.ok(used.size > 400, "应当扫到大量文案键");
  for (const language of LANGUAGES) {
    const available = new Set(["common", ...Object.values(NAMESPACES)].flatMap((namespace) =>
      flatten(readLocale(language, namespace)).map((key) => `${namespace}:${withoutPlural(key)}`)));
    // salesOrders 的键是打开整张小票时用的，那边有自己的测试。
    const missing = [...used].filter((key) => !key.startsWith("salesOrders:") && !available.has(key));
    assert.deepEqual(missing, [], `${language} 缺少`);
    assert.deepEqual([...available].filter((key) => !key.startsWith("common:") && !used.has(key)), [], `${language} 里没人用`);
    // 唯一拼出来的键：上次盘点是星期几。
    for (let day = 0; day < 7; day += 1) assert.ok(available.has(`common:dateWheel.weekdays.${day}`));
  }
});

test("扫码：请求在途只暂停交付，不能写进 enabled", () => {
  const expected: Record<string, [enabled: string, paused: string]> = {
    "stocks-screen.tsx": ["focused && !inputFocused && !cameraVisible && !sortVisible", "resolving"],
    "stocktake/count-entry.tsx": ["focused && !inputFocused && !cameraVisible && !voidVisible", "working"],
    "adjustments/adjust-screen.tsx": ["focused && !isTyping && !cameraVisible", "working || busy"],
  };
  const scanners = [...sources].filter(([, code]) => code.includes("useHidBarcodeScanner({"));
  assert.deepEqual(scanners.map(([name]) => name).sort(), Object.keys(expected).sort());
  for (const [name, code] of scanners) {
    const options = /useHidBarcodeScanner\(\{([\s\S]*?)\}\)/.exec(code)?.[1] ?? "";
    assert.deepEqual([/enabled: (.*),/.exec(options)?.[1], /paused: (.*),/.exec(options)?.[1]], expected[name], name);
  }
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
