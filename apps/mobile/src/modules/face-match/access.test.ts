import assert from "node:assert/strict";
import {
  canSubmitEntries,
  canViewFaceCaptureResults,
  canViewFaceHits,
  canViewFaceMatchSettings,
  canViewFaceUnwelcome,
  getVisibleUnwelcomeTabs,
  hasFaceHitsPermission,
  isWriteBlocked,
  resolveSettingsSections,
} from "./access";
import { FACE_MATCH_PERMISSIONS } from "./constants";
import { normalizeFaceMatchConfig } from "./normalize";

const has = (...codes: string[]) => (permission: string) => codes.includes(permission);

// 权限码与后端 Permissions.FaceMatch.* / FaceCapture.Cameras.Manage 一致（2026-11-30 拆分新增 Settings.Manage / Hits.View / Notify）
assert.deepEqual(FACE_MATCH_PERMISSIONS, {
  manage: "FaceMatch.Manage",
  settingsManage: "FaceMatch.Settings.Manage",
  unwelcomeManage: "FaceMatch.Unwelcome.Manage",
  unwelcomeApprove: "FaceMatch.Unwelcome.Approve",
  unwelcomeReview: "FaceMatch.Unwelcome.Review",
  hitsView: "FaceMatch.Unwelcome.Hits.View",
  hitsNotify: "FaceMatch.Unwelcome.Notify",
  camerasManage: "FaceCapture.Cameras.Manage",
  imagesView: "FaceCapture.Images.View",
});

// ───────── 名单页入口：名单 Manage / Approve / Review 任一 ─────────
for (const code of ["FaceMatch.Unwelcome.Manage", "FaceMatch.Unwelcome.Approve", "FaceMatch.Unwelcome.Review"]) {
  assert.equal(canViewFaceUnwelcome(true, has(code), false), true, code);
}
// 员工登记 / 设置 / 摄像机管理 / 客流统计 / 抓拍图查看 / 只读看命中 / 收命中通知都不能打开名单页
for (const code of [
  "FaceMatch.Manage", "FaceMatch.Settings.Manage", "FaceCapture.Cameras.Manage", "StoreTraffic.View", "FaceCapture.Images.View",
  "FaceMatch.Unwelcome.Hits.View", "FaceMatch.Unwelcome.Notify",
]) {
  assert.equal(canViewFaceUnwelcome(true, has(code), false), false, code);
}
assert.equal(canViewFaceUnwelcome(false, has("FaceMatch.Unwelcome.Review"), false), false, "未登录");
assert.equal(canViewFaceUnwelcome(true, has("FaceMatch.Unwelcome.Review"), true), false, "iOS 审核离线会话不进入");
assert.equal(canViewFaceUnwelcome(true, has(), false), false);

// ───────── 设置页入口：FaceMatch.Settings.Manage 或 Cameras.Manage 任一（FaceMatch.Manage 拆分后不再能打开） ─────────
assert.equal(canViewFaceMatchSettings(true, has("FaceMatch.Settings.Manage"), false), true);
assert.equal(canViewFaceMatchSettings(true, has("FaceCapture.Cameras.Manage"), false), true);
for (const code of ["FaceMatch.Manage", "FaceMatch.Unwelcome.Manage", "FaceMatch.Unwelcome.Approve", "FaceMatch.Unwelcome.Review", "StoreTraffic.View"]) {
  assert.equal(canViewFaceMatchSettings(true, has(code), false), false, code);
}
assert.equal(canViewFaceMatchSettings(false, has("FaceMatch.Settings.Manage"), false), false);
assert.equal(canViewFaceMatchSettings(true, has("FaceMatch.Settings.Manage"), true), false);

// ───────── 设置页两个区域各自需要自己的权限：门店档案 = Settings.Manage，摄像头 = Cameras.Manage ─────────
assert.deepEqual(resolveSettingsSections(has("FaceMatch.Settings.Manage")), { profile: true, cameras: false });
assert.deepEqual(resolveSettingsSections(has("FaceMatch.Manage")), { profile: false, cameras: false }, "员工登记权限不再能改门店档案");
assert.deepEqual(resolveSettingsSections(has("FaceCapture.Cameras.Manage")), { profile: false, cameras: true });
assert.deepEqual(resolveSettingsSections(has("FaceMatch.Settings.Manage", "FaceCapture.Cameras.Manage")), { profile: true, cameras: true });

// ───────── 命中流：Images.View / Hits.View / Review / Notify 任一（与后端 hitsView 同口径） ─────────
for (const code of ["FaceCapture.Images.View", "FaceMatch.Unwelcome.Hits.View", "FaceMatch.Unwelcome.Review", "FaceMatch.Unwelcome.Notify"]) {
  assert.equal(hasFaceHitsPermission(has(code)), true, code);
  assert.equal(canViewFaceHits(true, has(code), false), true, code);
  assert.equal(canViewFaceHits(false, has(code), false), false, `${code}：未登录`);
  assert.equal(canViewFaceHits(true, has(code), true), false, `${code}：iOS 审核离线会话`);
}
for (const code of ["FaceMatch.Manage", "FaceMatch.Settings.Manage", "FaceMatch.Unwelcome.Manage", "FaceMatch.Unwelcome.Approve", "FaceCapture.Cameras.Manage", "StoreTraffic.View"]) {
  assert.equal(hasFaceHitsPermission(has(code)), false, `${code} 不能看命中流`);
}
assert.deepEqual(resolveSettingsSections(has()), { profile: false, cameras: false });

// ───────── 名单页分区按 /config 权限标志 ─────────
{
  const flags = (partial: Record<string, boolean>) => normalizeFaceMatchConfig({ enabled: true, permissions: partial }).permissions;
  assert.deepEqual(getVisibleUnwelcomeTabs(flags({ unwelcomeManage: true })), ["entries"]);
  assert.deepEqual(getVisibleUnwelcomeTabs(flags({ unwelcomeApprove: true })), ["entries"]);
  assert.deepEqual(getVisibleUnwelcomeTabs(flags({ unwelcomeReview: true })), ["review"]);
  assert.deepEqual(getVisibleUnwelcomeTabs(flags({ unwelcomeManage: true, unwelcomeReview: true })), ["entries", "review"]);
  assert.deepEqual(getVisibleUnwelcomeTabs(flags({ manage: true, trafficView: true })), [], "档案管理 / 客流统计不产生名单分区");
  assert.deepEqual(getVisibleUnwelcomeTabs(flags({ settingsManage: true, hitsView: true, hitsNotify: true, referenceView: true })), [], "设置 / 只读看命中 / 收通知不产生名单分区（复核仍只认 Review）");
  assert.deepEqual(getVisibleUnwelcomeTabs(flags({})), []);
}

// ───────── 只读与提交条件 ─────────
assert.equal(isWriteBlocked(null), true);
assert.equal(isWriteBlocked({ enabled: false }), true);
assert.equal(isWriteBlocked({ enabled: true }), false);
{
  const base = { enabled: true, objectStoreConfigured: true, permissions: { manage: false, settingsManage: false, trafficView: false, unwelcomeManage: true, unwelcomeApprove: false, unwelcomeReview: false, hitsView: false, hitsNotify: false, referenceView: false } };
  assert.equal(canSubmitEntries(base), true);
  assert.equal(canSubmitEntries({ ...base, enabled: false }), false);
  assert.equal(canSubmitEntries({ ...base, objectStoreConfigured: false }), false, "私有桶未配置不能提交带照片的条目");
  assert.equal(canSubmitEntries({ ...base, permissions: { ...base.permissions, unwelcomeManage: false } }), false);
  assert.equal(canSubmitEntries(null), false);
}

console.log("access.test.ts: ok");

// ───────── 「抓拍与比对」入口：只认 FaceCapture.Images.View（结果里的照片是生物识别信息） ─────────
assert.equal(canViewFaceCaptureResults(true, has("FaceCapture.Images.View"), false), true);
for (const code of ["FaceMatch.Manage", "FaceMatch.Unwelcome.Review", "FaceMatch.Unwelcome.Hits.View", "FaceMatch.Unwelcome.Notify", "FaceCapture.Cameras.Manage", "StoreTraffic.View"]) {
  assert.equal(canViewFaceCaptureResults(true, has(code), false), false, `${code} 不能打开抓拍与比对`);
}
assert.equal(canViewFaceCaptureResults(false, has("FaceCapture.Images.View"), false), false, "未登录不可见");
assert.equal(canViewFaceCaptureResults(true, has("FaceCapture.Images.View"), true), false, "iOS 审核模式不可见");
