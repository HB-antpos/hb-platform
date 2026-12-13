/**
 * 组合根接线契约。
 *
 * 中文注释：`createProductionPosRuntimeServices` 只把它认识的依赖传出去。多传一个键时，
 * 如果写在条件展开 `...(cond ? { x } : {})` 里，TypeScript 的多余属性检查查不到，
 * 这个服务就静默丢失——安卓「远程协助」卡片因此在真机上从未出现过。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import ts from "typescript";

function parse(file: string): ts.SourceFile {
  const path = join(process.cwd(), "src/core/runtime", file);
  return ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
}

function find<T extends ts.Node>(root: ts.Node, match: (node: ts.Node) => node is T): T[] {
  const found: T[] = [];
  const visit = (node: ts.Node) => {
    if (match(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

/** 展开表达式本身能给出的对象字面量（只看括号和三元分支，不下钻到属性值里）。 */
function spreadBranches(expression: ts.Expression): ts.ObjectLiteralExpression[] {
  if (ts.isParenthesizedExpression(expression)) return spreadBranches(expression.expression);
  if (ts.isConditionalExpression(expression)) {
    return [...spreadBranches(expression.whenTrue), ...spreadBranches(expression.whenFalse)];
  }
  return ts.isObjectLiteralExpression(expression) ? [expression] : [];
}

/** 对象字面量里写出的键，连同 `...(条件 ? { 键 } : {})` 这类展开里的键。 */
function literalKeys(literal: ts.ObjectLiteralExpression): string[] {
  return literal.properties.flatMap((property) => {
    if (ts.isSpreadAssignment(property)) {
      return spreadBranches(property.expression).flatMap(literalKeys);
    }
    return property.name && ts.isIdentifier(property.name) ? [property.name.text] : [];
  });
}

const runtime = parse("expo-pos-runtime.ts");
const composition = parse("production-pos-service-composition.ts");
const core = find(runtime, ts.isFunctionDeclaration).find(
  (node) => node.name?.text === "createExpoPosRuntimeServicesCore",
)!;

test("the composition root passes no dependency the production composition does not declare", () => {
  const call = find(core, ts.isCallExpression).find(
    (node) => node.expression.getText(runtime) === "createProductionPosRuntimeServices",
  )!;
  const passed = literalKeys(call.arguments[0] as ts.ObjectLiteralExpression);
  const alias = find(composition, ts.isTypeAliasDeclaration).find(
    (node) => node.name.text === "ProductionPosRuntimeCompositionDependencies",
  )!;
  // 只取依赖类型自身的成员（属性与方法两种写法都要算）。
  const isMember = (node: ts.Node): node is ts.PropertySignature | ts.MethodSignature =>
    ts.isPropertySignature(node) || ts.isMethodSignature(node);
  const declared = new Set(
    find(alias, isMember)
      .filter((node) => ts.isTypeLiteralNode(node.parent) && ts.isTypeReferenceNode(node.parent.parent) && node.parent.parent.parent === alias)
      .map((node) => node.name.getText(composition)),
  );
  assert.ok(passed.length > 20 && declared.size > 20, "解析不到组合依赖，契约测试需要跟着改");
  assert.deepEqual(passed.filter((key) => !declared.has(key)), []);
});

test("remote assist is attached to the services the app actually reads", () => {
  const returned = find(core, ts.isReturnStatement)
    .map((node) => node.expression)
    .filter((node): node is ts.ObjectLiteralExpression => node !== undefined && ts.isObjectLiteralExpression(node))
    .map(literalKeys)
    .find((keys) => keys.includes("deviceSession"));
  assert.ok(returned?.includes("remoteAssist"), "返回的运行时服务里没有 remoteAssist");
});

test("every printer consumer shares the auto-reconnecting adapter", () => {
  // 有使用方绕过它直接拿原始适配器时，后台重连会和打印、开钱箱撞在一起（原生层只许一次连接）。
  const raw = find(core, ts.isCallExpression).filter(
    (node) => node.expression.getText(runtime) === "createLazyExpoPrinterAdapter",
  );
  assert.equal(raw.length, 1);
  const owner = raw[0]!.parent.parent.parent;
  assert.ok(
    ts.isNewExpression(owner) && owner.expression.getText(runtime) === "PrinterAutoReconnect",
    "原始打印适配器只能交给 PrinterAutoReconnect",
  );
  const calls = find(core, ts.isCallExpression).map((node) => node.expression.getText(runtime));
  assert.ok(calls.includes("printerReconnect.start"), "没有启动打印机自动重连");
  assert.ok(calls.includes("printerReconnect.dispose"), "关闭运行时没有停掉打印机自动重连");
});
