// 订货推荐模块的源码约定：文案都走 i18n 而且中英文齐全、没有多余的键；
// 别的页面不引用这个模块（没启用库存的分店不会多一条请求）；App 里不做「重新计算」；复制的清单不带进货价。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
const locales = { zh: JSON.parse(read("src/locales/zh/screens/storeReorder.json")) as Tree, en: JSON.parse(read("src/locales/en/screens/storeReorder.json")) as Tree };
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
  assert.ok([...sources.keys()].filter((name) => name.endsWith(".tsx")).length >= 8, "应当扫到各个页面和组件");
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
    const name = key.replace(/^(common|storeReorder):/, "");
    for (const lang of ["zh", "en"] as const) {
      const available = new Set(flatten(isCommon ? common[lang] : locales[lang]).map(withoutPlural));
      assert.ok(available.has(name), `${lang} 缺少 ${key}`);
    }
    if (!isCommon) ours.add(name);
  }
  assert.deepEqual(flatten(locales.zh).map(withoutPlural).filter((key) => !ours.has(key)), []);
  assert.deepEqual(flatten(locales.en).sort(), flatten(locales.zh).sort(), "中英文的键一样多");
});

test("菜单标题、工作台入口的文案中英文都有", () => {
  for (const lang of ["zh", "en"] as const) {
    const expected = lang === "zh" ? "订货推荐" : "Reorder suggestions";
    assert.equal((common[lang].tabs as Tree).storeReorder, expected);
    assert.equal(((JSON.parse(read(`src/locales/${lang}/screens/workbench.json`)) as Tree).routes as Tree).storeReorder, expected);
    assert.equal(locales[lang].title, expected);
  }
});

test("借用库存页的说法时补上命名空间：useTranslation 只认第一个命名空间，不会自己去别的里面找", () => {
  const labels = sources.get("labels.ts") ?? "";
  assert.match(labels, /tr\(key\.includes\(":"\) \? key : `storeInventory:\$\{key\}`, options\)/);
  // 库存那几个标签函数都要经过 inventoryTr，不能直接把订货推荐的 tr 传进去。
  for (const call of labels.matchAll(/\b(dateLabel|supplierLabel|sourceLabel|coverLabel)\(([^;]*?)\);/g)) {
    assert.match(call[2], /inventoryTr\(tr\),?\s*$/, call[0]);
  }
  assert.match(sources.get("ui.tsx") ?? "", /useAppTranslation\(\["storeReorder", "storeInventory", "common"\]\)/);
});

test("App 里不做「重新计算」：整个模块没有往 refresh 发请求的地方", () => {
  for (const [name, code] of sources) {
    assert.doesNotMatch(code, /["'`/]refresh["'`/]|reorder\/refresh/, name);
  }
  assert.doesNotMatch(sources.get("api.ts") ?? "", /refresh/i);
});

test("复制的订货清单不带进货价：拼清单的函数不碰进货价和金额", () => {
  const logic = sources.get("logic.ts") ?? "";
  const listText = /export function buildOrderListText\([\s\S]*?\n\}\n/.exec(logic)?.[0] ?? "";
  const lineName = /export function orderLineName\([\s\S]*?\n\}\n/.exec(logic)?.[0] ?? "";
  assert.ok(listText.length > 0 && lineName.length > 0);
  // 「$」后面跟着「{」的是模板字符串，不是金额。
  for (const code of [listText, lineName]) assert.doesNotMatch(code, /price|amount|formatMoney|\$(?!\{)/i);
  // 页面上只有这一处往剪贴板里写。
  const copies = [...sources].filter(([, code]) => /Clipboard\.setStringAsync/.test(code)).map(([name]) => name);
  assert.deepEqual(copies, ["supplier-screen.tsx"]);
  assert.match(sources.get("supplier-screen.tsx") ?? "", /Clipboard\.setStringAsync\(buildOrderListText\(/);
});

test("只有订货推荐自己的页面会去取订货推荐的数：别的页面（包括工作台）不引用这个模块", () => {
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", "app", "src"], { cwd: mobileRoot, encoding: "utf8" })
    .split("\n")
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));
  assert.ok(files.length > 500, "应当扫到整个 App 的源码");
  const importers = files
    .filter((file) => !file.startsWith("src/modules/store-reorder/") && /["'](?:@\/modules|\.\.?(?:\/\.\.)*(?:\/modules)?)\/store-reorder\//.test(stripComments(read(file))))
    .sort();
  assert.deepEqual(importers, [
    // 两个路由文件只做转发；审核模式的演示数据只引用类型。
    "app/(shell)/store-reorder/index.tsx",
    "app/(shell)/store-reorder/supplier.tsx",
    "src/modules/ios-review/store-reorder-routes.ts",
  ]);
  assert.match(read("src/modules/ios-review/store-reorder-routes.ts"), /import type \{[^}]*\} from "\.\.\/store-reorder\/types";/);
  assert.doesNotMatch(stripComments(read("src/modules/ios-review/store-reorder-routes.ts")), /import \{[^}]*\} from "\.\.\/store-reorder\//);
  // 工作台不预取、不加角标。
  assert.doesNotMatch(read("src/modules/workbench/workbench-screen.tsx"), /store-reorder|storeReorder/);
});

test("取数都只在页面在前台时发，换了分店或供应商用新的缓存键", () => {
  const hooks = sources.get("use-store-reorder.ts") ?? "";
  for (const name of ["useReorderOverview", "useReorderItems", "useReorderOpportunities", "usePlacedOrders", "useOrderCart"]) {
    const body = new RegExp(`export function ${name}\\([\\s\\S]*?\\n\\}\\n`).exec(hooks)?.[0] ?? "";
    assert.match(body, /const focused = useIsFocused\(\);/, name);
    assert.match(body, /enabled: (?:enabled && )?focused && Boolean\(/, name);
    assert.match(body, /queryKey(?:: storeReorderKeys\.\w+\(storeCode|,)/, name);
  }
  // 供应商明细：分店和供应商一变整块重来，上一家改过的数量不留。
  assert.match(sources.get("supplier-screen.tsx") ?? "", /<SupplierBody key=\{`\$\{store\.storeCode\}\|\$\{supplierCode\}`\}/);
  assert.match(sources.get("home-screen.tsx") ?? "", /<HomeBody key=\{store\.storeCode\}/);
});
