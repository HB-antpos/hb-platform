import assert from "node:assert/strict";
import test from "node:test";

import {
  reportRestartBlock,
  resetRestartBlockReportForTest,
} from "./restart-block-diagnostics";

test("更新被拦只在原因变化时写一条中心日志；同步类短暂繁忙不写；日志异常不外抛", () => {
  resetRestartBlockReportForTest();
  const entries: { category: string; properties: Record<string, string> }[] = [];
  const log = {
    record(entry: { category: string; properties: Readonly<Record<string, string>> }) {
      entries.push({ category: entry.category, properties: { ...entry.properties } });
    },
  };
  const linkly = {
    canRestart: false as const,
    reason: "unresolved-payment" as const,
    detail: "payment-linkly-ack" as const,
  };

  reportRestartBlock(log, linkly, "ota-card");
  reportRestartBlock(log, linkly, "apk-card");
  reportRestartBlock(log, { canRestart: false, reason: "sync-audit-in-flight" }, "ota-card");
  assert.deepEqual(entries, [
    {
      category: "app-update.restart-blocked",
      properties: { reason: "unresolved-payment", detail: "payment-linkly-ack", source: "ota-card" },
    },
  ]);

  // 放行后再次被拦（同一原因）要重新记一条。
  reportRestartBlock(log, { canRestart: true, reason: null }, "ota-card");
  reportRestartBlock(log, linkly, "ota-restart");
  reportRestartBlock(log, { canRestart: false, reason: "active-cart" }, "ota-card");
  assert.equal(entries.length, 3);
  assert.equal(entries[2]?.properties.detail, "none");

  assert.doesNotThrow(() =>
    reportRestartBlock(
      { record() { throw new Error("log down"); } },
      { canRestart: false, reason: "fulfilment-in-flight" },
      "ota-card",
    ),
  );
});
