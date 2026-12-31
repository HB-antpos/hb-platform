import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 源码契约：useHidBarcodeScanner 的 enabled 里不能放「请求在途」这类短暂忙碌标志。
 *
 * enabled 变 false 会拆掉原生按键监听，期间按下的键全部丢失；蓝牙 HID 枪连扫时，
 * 上一枪的查询还没回来、下一枪已经开始敲字，恢复监听后只收到后半段，残码会被当成新条码去查。
 * 短暂忙碌要写进 paused（保持监听、扫完时仍在忙就整码丢弃），见 use-hid-barcode-scanner.ts。
 */

const currentDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(currentDir, "../../..");

function listSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = resolve(dir, name);
    if (statSync(path).isDirectory()) {
      files.push(...listSourceFiles(path));
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      files.push(path);
    }
  }
  return files;
}

/** 取对象字面量里某个属性的值表达式：按括号深度扫到顶层逗号或对象结束为止。 */
function readPropertyExpression(objectSource: string, key: string): string | null {
  const match = new RegExp(`(?:^|[\\s{,])${key}:`).exec(objectSource);
  if (!match) return null;
  let depth = 0;
  let index = match.index + match[0].length;
  const start = index;
  for (; index < objectSource.length; index += 1) {
    const char = objectSource[index];
    if (char === "(" || char === "[" || char === "{") depth += 1;
    if (char === ")" || char === "]" || char === "}") {
      if (depth === 0) break;
      depth -= 1;
    }
    if (char === "," && depth === 0) break;
  }
  return objectSource.slice(start, index).trim();
}

/** 取 useHidBarcodeScanner({ ... }) 的参数对象源码（不含外层花括号）。 */
function readHookArguments(source: string): string[] {
  const usages: string[] = [];
  const marker = "useHidBarcodeScanner({";
  let from = 0;
  for (;;) {
    const at = source.indexOf(marker, from);
    if (at === -1) break;
    let depth = 0;
    let index = at + marker.length;
    for (; index < source.length; index += 1) {
      const char = source[index];
      if (char === "{" || char === "(" || char === "[") depth += 1;
      if (char === "}" || char === ")" || char === "]") {
        if (depth === 0) break;
        depth -= 1;
      }
    }
    usages.push(source.slice(at + marker.length, index));
    from = index;
  }
  return usages;
}

// 「!loading」「!periodLoading」「!resolving」「!saving」「!busy」这类取反的忙碌标志；
// 函数调用（如商品维护的 !isProductQueryBusy({ ignoreLookupInFlight: true })，只看弹层 / 保存）不在此列。
const BUSY_FLAG_IN_ENABLED = /!\s*(\w*(?:[Ll]oading|[Rr]esolving|[Ss]aving|[Bb]usy|[Ss]ubmitting|[Pp]ending))\b(?!\s*\()/;

const hookFile = resolve(currentDir, "use-hid-barcode-scanner.ts");
const usages: { file: string; args: string }[] = [];
for (const file of [...listSourceFiles(resolve(mobileRoot, "app")), ...listSourceFiles(resolve(mobileRoot, "src"))]) {
  if (file === hookFile) continue;
  for (const args of readHookArguments(readFileSync(file, "utf8"))) {
    usages.push({ file: relative(mobileRoot, file), args });
  }
}

// 防止扫描逻辑失效后空跑通过：当前至少有 20 处调用。
assert.ok(usages.length >= 20, `只找到 ${usages.length} 处 useHidBarcodeScanner 调用，扫描逻辑可能失效`);

for (const { file, args } of usages) {
  const enabled = readPropertyExpression(args, "enabled");
  if (enabled === null) continue;
  const busyFlag = BUSY_FLAG_IN_ENABLED.exec(enabled)?.[1];
  assert.equal(
    busyFlag,
    undefined,
    `${file}：HID 扫码的 enabled 里有忙碌标志 ${busyFlag}，请求在途会拆掉监听、截断下一枪；改写进 paused`,
  );
}

// 已知的忙碌页面必须把忙碌标志写进 paused（防止从 enabled 删掉后忘了暂停，导致忙碌期间照常交付）。
const expectedPaused: Record<string, string> = {
  "src/modules/product-insights/ProductInsightsScreen.tsx": "loading || periodLoading",
  "src/modules/warehouse-product-insights/WarehouseProductInsightsScreen.tsx": "loading",
  "src/modules/seasonal-product-insights/SeasonalProductInsightsScreen.tsx": "loading",
  "src/modules/sales-orders/SalesOrdersScreen.tsx": "loading",
  "src/modules/packing/screens/PackingHomeScreen.tsx": "resolving",
  "src/modules/packing/screens/ReceiveScreen.tsx": "saving",
  "src/modules/packing/screens/CartonSealedView.tsx": "Boolean(busy)",
  "src/modules/warehouse-picking/screens/PickOrderListView.tsx": "resolving",
  "src/modules/warehouse-picking/screens/PickerConfirmView.tsx": "resolving",
  "app/(shell)/product-query.tsx": "scannerInputBlocked",
};
for (const [file, expected] of Object.entries(expectedPaused)) {
  const fileUsages = usages.filter((usage) => usage.file === file);
  assert.equal(fileUsages.length, 1, `${file} 应恰有一处 useHidBarcodeScanner 调用`);
  assert.equal(
    readPropertyExpression(fileUsages[0].args, "paused"),
    expected,
    `${file}：请求在途时必须用 paused 暂停交付`,
  );
}

console.log(`hid-scanner-busy-pause-source.test.ts: ok (${usages.length} usages)`);
