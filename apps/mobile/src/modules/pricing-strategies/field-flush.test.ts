import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFieldFlushRegistry } from "./field-flush";

/**
 * 区间面板关闭前提交草稿（11-30 线上问题：在成率框输入后键盘未收起就点「完成」，输入被丢，保存的仍是旧值）。
 */

// —— 登记表：全部提交、任何一个失败即返回 false、注销后不再调用 ——
{
  const registry = createFieldFlushRegistry();
  const calls: string[] = [];
  const offA = registry.register(() => {
    calls.push("a");
    return true;
  });
  registry.register(() => {
    calls.push("b");
    return true;
  });
  assert.equal(registry.flushAll(), true);
  assert.deepEqual(calls, ["a", "b"]);

  offA();
  calls.length = 0;
  assert.equal(registry.flushAll(), true);
  assert.deepEqual(calls, ["b"], "注销后的输入框不再被提交");
}
{
  const registry = createFieldFlushRegistry();
  let laterCalled = false;
  registry.register(() => false);
  registry.register(() => {
    laterCalled = true;
    return true;
  });
  assert.equal(registry.flushAll(), false, "有一个校验不通过，面板就不能关");
  assert.equal(laterCalled, true, "失败不短路，其余输入框照样提交");
}
{
  // 提交过程中有输入框注销（重渲染），不影响本轮遍历
  const registry = createFieldFlushRegistry();
  let offB: () => void = () => undefined;
  let bCalls = 0;
  registry.register(() => {
    offB();
    return true;
  });
  offB = registry.register(() => {
    bCalls += 1;
    return true;
  });
  assert.equal(registry.flushAll(), true);
  assert.equal(bCalls, 1);
  assert.equal(registry.flushAll(), true);
  assert.equal(bCalls, 1, "已注销的不会在下一轮再被调用");
}

// —— 源码接线：面板的所有关闭入口都先提交；输入框登记到所在面板 ——
const moduleDir = dirname(fileURLToPath(import.meta.url));
const sheet = readFileSync(resolve(moduleDir, "IntervalSheet.tsx"), "utf8");
assert.match(sheet, /const finish = \(\) => \{\s*if \(flushRegistry\.flushAll\(\)\) onClose\(\);\s*\};/);
assert.match(sheet, /onDismiss=\{finish\}/, "右上角关闭 / 遮罩 / 安卓返回也要先提交");
assert.match(sheet, /styles\.done\]\} onPress=\{finish\}/, "底部「完成」要先提交");
assert.doesNotMatch(sheet, /onDismiss=\{onClose\}|onPress=\{onClose\}/, "不能绕过提交直接关闭");
assert.match(sheet, /<FieldFlushContext\.Provider value=\{flushRegistry\}>/);
const shared = readFileSync(resolve(moduleDir, "shared.tsx"), "utf8");
assert.match(shared, /useEffect\(\(\) => flushRegistry\?\.register\(\(\) => commitRef\.current\(\)\), \[flushRegistry\]\);/);
assert.match(shared, /return onCommit\(parsed\);/, "提交结果要回传给登记表，校验失败时面板保持打开");

console.log("pricing-strategies field-flush.test.ts: ok");
