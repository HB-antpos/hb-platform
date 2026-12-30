import assert from "node:assert/strict";
import { HIT_ALERT_MAX_AGE_MS, selectAlertCandidates } from "./hit-alert-logic";
import type { FaceHitResult } from "./types";

const NOW = Date.parse("2026-12-24T03:00:00Z");
const hit = (taskId: string, ageMs: number, extra: Partial<FaceHitResult> = {}): FaceHitResult =>
  ({ taskId, capturedAtUtc: new Date(NOW - ageMs).toISOString(), unread: true, imageAvailable: true, ...extra }) as FaceHitResult;
const ids = (items: FaceHitResult[], handled: string[] = []) => selectAlertCandidates(items, new Set(handled), NOW).map((item) => item.taskId);

assert.deepEqual(ids([hit("old", 60_000), hit("new", 1_000)]), ["new", "old"], "最新的先弹");
assert.deepEqual(ids([hit("a", 1_000), hit("b", 2_000)], ["a"]), ["b"], "弹过的（含「稍后看」）不再弹");
assert.deepEqual(ids([hit("read", 1_000, { unread: false }), hit("gone", 1_000, { imageAvailable: false })]), [], "已读、图片已删除的不弹");
assert.deepEqual(ids([hit("edge", HIT_ALERT_MAX_AGE_MS), hit("late", HIT_ALERT_MAX_AGE_MS + 1)]), ["edge"], "超过 30 分钟不补弹");
assert.deepEqual(ids([hit("bad", 0, { capturedAtUtc: "" })]), [], "时间无效的不弹");

console.log("hit-alert-logic.test.ts: ok");
