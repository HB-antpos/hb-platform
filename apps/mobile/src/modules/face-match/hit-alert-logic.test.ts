import assert from "node:assert/strict";
import { HIT_ALERT_MAX_AGE_MS, resolveReadOnlyReason, selectAlertCandidates } from "./hit-alert-logic";
import type { FaceHitResult } from "./types";

const NOW = Date.parse("2026-12-24T03:00:00Z");
const hit = (taskId: string, ageMs: number, extra: Partial<FaceHitResult> = {}): FaceHitResult =>
  ({ taskId, capturedAtUtc: new Date(NOW - ageMs).toISOString(), unread: true, imageAvailable: true, ...extra }) as FaceHitResult;
const ids = (items: FaceHitResult[], handled: string[] = []) => selectAlertCandidates(items, new Set(handled), NOW).map((item) => item.taskId);

assert.deepEqual(ids([hit("old", 60_000), hit("new", 1_000)]), ["new", "old"], "最新的先弹");
assert.deepEqual(ids([hit("a", 1_000), hit("b", 2_000)], ["a"]), ["b"], "弹过的（含「稍后看」）不再弹");
assert.deepEqual(ids([hit("read", 1_000, { unread: false }), hit("gone", 1_000, { imageAvailable: false })]), [], "已读、图片已删除的不弹");
assert.equal(HIT_ALERT_MAX_AGE_MS, 14 * 24 * 60 * 60 * 1000, "两周内还没看的都弹");
assert.deepEqual(ids([hit("hour", 77 * 60_000), hit("days", 3 * 24 * 60 * 60_000)]), ["hour", "days"], "过了 30 分钟、隔了几天的也补弹");
assert.deepEqual(ids([hit("edge", HIT_ALERT_MAX_AGE_MS), hit("late", HIT_ALERT_MAX_AGE_MS + 1)]), ["edge"], "超过两周不补弹");
assert.deepEqual(ids([hit("bad", 0, { capturedAtUtc: "" })]), [], "时间无效的不弹");

// 只能看的原因：能判断时没有；系统自动确认、同事处理过、没有复核权限各写各的提示
assert.equal(resolveReadOnlyReason({ canReview: true, reviewStatus: 0, autoConfirmed: false }), null);
assert.equal(resolveReadOnlyReason({ canReview: false, reviewStatus: 2, autoConfirmed: true }), "autoConfirmed");
assert.equal(resolveReadOnlyReason({ canReview: false, reviewStatus: 2, autoConfirmed: false }), "reviewed");
assert.equal(resolveReadOnlyReason({ canReview: false, reviewStatus: 1, autoConfirmed: false }), "reviewed");
assert.equal(resolveReadOnlyReason({ canReview: false, reviewStatus: 0, autoConfirmed: false }), "noPermission", "待复核但自己没有复核权限");

console.log("hit-alert-logic.test.ts: ok");
