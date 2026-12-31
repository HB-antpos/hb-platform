#!/usr/bin/env node
// 把仓库订货网页窗口的 HID 扫码识别脚本（content/shop-scan-entry.js + 浏览器订货插件的 lib/barcode-scan.js）
// 打成一段脚本，写进 src/features/ordering/generated/ordering-shop-scan.generated.ts，供 App 注入网页。
//
// 中文注释：
// 1. 入口或插件的 barcode-scan.js 改了要重新跑：node apps/pos-ipad/scripts/build-ordering-shop-scan.mjs
// 2. 生成文件里记了源文件哈希；测试只重算哈希比对，CI 不需要 esbuild。
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const appRoot = path.resolve(here, '..');
export const entryFile = path.join(appRoot, 'src/features/ordering/content/shop-scan-entry.js');
export const outputFile = path.join(appRoot, 'src/features/ordering/generated/ordering-shop-scan.generated.ts');

/** 参与打包的全部源文件（按相对路径排序后算哈希，顺序稳定）。 */
export function listSourceFiles() {
  return [
    entryFile,
    path.resolve(appRoot, '../supplier-order-extension/src/lib/barcode-scan.js'),
  ].sort();
}

export async function computeSourceHash() {
  const hash = createHash('sha256');
  for (const file of listSourceFiles()) {
    hash.update(path.relative(appRoot, file).split(path.sep).join('/'));
    hash.update('\0');
    hash.update(await readFile(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function build() {
  const esbuild = await import('esbuild');
  const result = await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    write: false,
    format: 'iife',
    target: ['es2020', 'safari15'],
    minify: true,
    legalComments: 'none',
  });
  const script = result.outputFiles[0].text.trim();
  const sourceHash = await computeSourceHash();
  const output = [
    '// 自动生成，请勿手改：node apps/pos-ipad/scripts/build-ordering-shop-scan.mjs',
    '// 内容 = 仓库订货网页窗口的 HID 扫码识别（content/shop-scan-entry.js + 浏览器订货插件 lib/barcode-scan.js）。',
    `export const ORDERING_SHOP_SCAN_SOURCE_HASH = ${JSON.stringify(sourceHash)};`,
    `export const ORDERING_SHOP_SCAN_SCRIPT = ${JSON.stringify(script)};`,
    '',
  ].join('\n');
  await writeFile(outputFile, output);
  console.log(`已生成 ${path.relative(process.cwd(), outputFile)}（${script.length} 字符，hash ${sourceHash.slice(0, 12)}）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await build();
}
